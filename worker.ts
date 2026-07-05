import dotenv from "dotenv";
dotenv.config();

import { Worker } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import cron from "node-cron";
import { launchCampaignAction } from "./app/actions/campaign-actions";
import { compileWhatsAppMessage, getTemplateVariableMap } from "./lib/whatsapp-utils";
import { uwaSendQueue } from "./lib/queue";
import { getUnofficialRouting, sendViaStackpost } from "./lib/wa-engine";

const prisma = new PrismaClient();

const connection = new IORedis(process.env.REDIS_URL || "redis://127.0.0.1:6379", {
    maxRetriesPerRequest: null
});

// Separate, non-blocking connection for the per-tenant U-WA pacing cursor
// (don't issue plain commands on a connection a BullMQ Worker uses for blocking ops).
const redisCursor = new IORedis(process.env.REDIS_URL || "redis://127.0.0.1:6379", {
    maxRetriesPerRequest: null
});
// Dedicated connection for the paced U-WA send Worker (each Worker needs its own).
const uwaConnection = new IORedis(process.env.REDIS_URL || "redis://127.0.0.1:6379", {
    maxRetriesPerRequest: null
});

console.log("🚀 Worker Started [v3-DICT-FIRST]: Listening for Automation Events & Scheduled Tasks...");

// =========================================================
// 📡 UNOFFICIAL WA SEND (with retry on transient ack timeouts)
// =========================================================
// The Baileys engine waits for WhatsApp's SERVER_ACK before returning success.
// On a flaky session that ack can time out (HTTP 502 { pending:true }) even though
// a retry moments later — on a freshly reconnected socket — succeeds. So we retry
// transient failures here instead of immediately writing a hard "Failed" log.
const BAILEYS_ENGINE_URL = process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001";

function isRetryableEngineFailure(status: number, result: any): boolean {
    // 463 reach-out timelock: retrying DEEPENS the lock — never retry.
    if (result?.code === 463 || result?.timelocked || result?.retryable === false) return false;
    if (status === 0) return true;                       // network error reaching the engine
    if (status === 502 && result?.pending) return true;  // ack timeout — message may still deliver
    if (status === 500) return true;                     // socket timeout / transient engine error
    const err = String(result?.error || "").toLowerCase();
    return err.includes("did not acknowledge") || err.includes("socket timeout");
    // NOT retryable: "not registered on WhatsApp" / "Needs re-scan" / 463 timelock (definitive).
}

async function sendUnofficialWA(
    tenantId: number | string,
    to: string,
    message: string,
    opts: { attempts?: number; delayMs?: number } = {}
): Promise<{ ok: boolean; result: any; status: number; attempts: number }> {
    const attempts = opts.attempts ?? 3;
    const delayMs = opts.delayMs ?? 3000;
    let last: { ok: boolean; result: any; status: number } = { ok: false, result: { error: "Native Engine Error" }, status: 0 };

    // Route by the tenant's unofficial provider (baileys local engine vs stackpost gateway).
    const routing = await getUnofficialRouting(tenantId);
    const engineSendUrl = `${BAILEYS_ENGINE_URL}/api/whatsapp/send`;

    for (let i = 0; i < attempts; i++) {
        if (i > 0) await new Promise(r => setTimeout(r, delayMs));
        try {
            // ── STACKPOST (wapptwo HTTP gateway) ──
            if (routing.provider === "stackpost") {
                if (!routing.instanceId || !routing.accessToken) {
                    return { ok: false, result: { error: "Stackpost selected but Instance ID / Access Token not set." }, status: 0, attempts: i + 1 };
                }
                const r = await sendViaStackpost(routing.instanceId, routing.accessToken, to, message);
                if (r.ok) return { ok: true, result: { success: true, wamid: r.wamid }, status: r.status, attempts: i + 1 };
                last = { ok: false, result: { error: r.error, code: r.code, pending: r.pending }, status: r.status };
                if (!r.pending) break; // SESSION_INITIALIZING is transient → retry; anything else → stop
                console.warn(`[U-WA][stackpost] Tenant ${tenantId} attempt ${i + 1}/${attempts}: ${r.error}`);
                continue;
            }

            // ── BAILEYS (local engine, /api/whatsapp/send) ──
            const res = await fetch(engineSendUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ tenantId: String(tenantId), to, message })
            });
            const result: any = await res.json().catch(() => ({}));
            const status: number = res.status;
            if (res.ok && result.success) return { ok: true, result, status, attempts: i + 1 };
            last = { ok: false, result, status };
            if (!isRetryableEngineFailure(status, result)) break; // definitive failure — stop
            console.warn(`[U-WA] Tenant ${tenantId} send attempt ${i + 1}/${attempts} failed (retryable): ${result?.error}`);
        } catch (e: any) {
            last = { ok: false, result: { error: e.message }, status: 0 };
            console.warn(`[U-WA] Tenant ${tenantId} send attempt ${i + 1}/${attempts} network error: ${e.message}`);
        }
    }
    return { ...last, attempts };
}

// =========================================================
// 🧠 DYNAMIC DICTIONARY CACHING
// =========================================================
let dictionaryCache: any[] = [];
let lastCacheFetch = 0;
const CACHE_TTL = 60 * 1000;

const getDictionary = async () => {
    const now = Date.now();
    if (dictionaryCache.length > 0 && (now - lastCacheFetch < CACHE_TTL)) {
        return dictionaryCache;
    }
    console.log("🔄 Fetching Variable Dictionary from DB... [v2-INDUSTRY]");
    try {
        dictionaryCache = await prisma.industry_variables.findMany({ where: { is_active: true } });
        lastCacheFetch = now;
        console.log(`📚 Dictionary loaded: ${dictionaryCache.length} rows from industry_variables`);
    } catch (err) {
        console.error("❌ Error fetching dictionary:", err);
    }
    return dictionaryCache;
};

const ensureArray = (val: any): string[] => {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === "string") {
        try { return JSON.parse(val); } catch (e) { return []; }
    }
    return [];
};

// =========================================================
// 🧩 DICTIONARY WALK — the single source of truth for alias resolution.
//   Given a mapped key, find the dictionary row that OWNS it (it's the
//   master_key, OR it's listed in that row's aliases), then try the
//   master_key + every alias against the payload (exact, then
//   case-insensitive) and return the first value found.
//   This is what makes pending→pending_amount, package_expiry→end_date,
//   etc. resolve WITHOUT hand-coding every key.
// =========================================================
const resolveViaDictionary = (mapKey: string, payload: any, dictionary: any[]): string | null => {
    const mk = String(mapKey).toLowerCase();
    const row = dictionary.find((v: any) =>
        String(v.master_key).toLowerCase() === mk ||
        ensureArray(v.aliases).some((a: string) => String(a).toLowerCase() === mk)
    );
    if (!row) return null;

    const candidates = Array.from(new Set([row.master_key, ...ensureArray(row.aliases), mapKey]));
    for (const cand of candidates) {
        // exact key
        if (payload[cand] !== undefined && payload[cand] !== null && String(payload[cand]).trim() !== "") {
            return String(payload[cand]);
        }
        // case-insensitive key
        const lc = String(cand).toLowerCase();
        const hit = Object.keys(payload).find((k) => k.toLowerCase() === lc);
        if (hit && payload[hit] !== undefined && payload[hit] !== null && String(payload[hit]).trim() !== "") {
            return String(payload[hit]);
        }
    }
    if (row.default_val) return String(row.default_val);
    return null;
};

// 🟢 perfectly parses both Database fields and Custom Text
const parseValue = async (mapKey: string, payload: any, event: any, clientSettings?: any): Promise<string> => {
    let val: string | null = null;

    // ── BUSINESS NAME → branch override > event row > payload > blank ──
    if (mapKey === "business_name" || mapKey === "system.name") {
        // Check branch-level override first
        if (event && event.branch_id && event.client_id) {
            const branchRow = await prisma.client_branches.findFirst({
                where: { client_id: event.client_id, branch_id: String(event.branch_id) },
                select: { business_name: true }
            });
            if (branchRow?.business_name?.trim()) {
                val = branchRow.business_name.trim();
            }
        }
        if (!val && event && event.business_name && event.business_name !== "Unknown") {
            val = String(event.business_name);
        }
        if (!val) {
            const bName = payload.business_name || payload.bussiness_name;
            if (bName) val = String(bName);
        }
    }

    // ── BUSINESS PHONE → branch override > admin user phone > payload ──
    else if (mapKey === "business_phone" || mapKey === "system.phone") {
        // Check branch-level override first
        if (event && event.branch_id && event.client_id) {
            const branchRow = await prisma.client_branches.findFirst({
                where: { client_id: event.client_id, branch_id: String(event.branch_id) },
                select: { business_phone: true }
            });
            if (branchRow?.business_phone?.trim()) {
                val = branchRow.business_phone.trim();
            }
        }
        if (!val && event.client_id) {
            const adminUser = await prisma.user.findFirst({
                where: { tenant_id: event.client_id },
                select: { phone: true },
                orderBy: { id: 'asc' }
            });
            if (adminUser?.phone) val = String(adminUser.phone);
        }
        if (!val) {
            val = clientSettings?.business_phone || payload.business_phone || payload.contact_no || null;
        }
        if (val) {
            const digits = String(val).replace(/\D/g, "");
            if (digits) val = `+${digits}`;
        }
    }

    else if (mapKey === "appointment_date" || mapKey === "appointment.date") {
        val = payload.appointment_date || payload.date || null;
    }
    else if (mapKey === "appointment_time" || mapKey === "appointment.time") {
        val = payload.appointment_time || null;
    }
    else if (mapKey === "client_name" || mapKey === "client.name" || mapKey === "name") {
        const cName = payload.client_name || payload.name || payload.customer_name;
        if (cName) val = String(cName);
    }
    else if (mapKey === "paid_amount" || mapKey === "payment.paid" || mapKey === "paid" || mapKey === "amount_paid") {
        const amt = payload.paid_amount ?? payload.paid ?? payload.amount_paid ?? payload.amount ?? payload.bill_amount;
        if (amt !== undefined && amt !== null && amt !== "") val = String(amt);
    }
    else if (mapKey === "inv_link" || mapKey === "invoice.link" || mapKey === "link") {
        const link = payload.inv_link || payload.invoice_link || payload.bill_link || payload.link;
        if (link) val = String(link);
    }
    else if (mapKey === "appointment_datetime" || mapKey === "appointment.datetime") {
        if (payload.appointment_date && payload.appointment_time) {
            val = `${payload.appointment_date} at ${payload.appointment_time}`;
        } else {
            val = payload.appointment_date || payload.appointment_datetime || payload.date || null;
        }
    }

    // ========================================================================
    // 🟢 GYM date/amount safety-net branches (fast path). These stay as a
    // first-pass optimisation, but even if one is missing/wrong, the
    // DICTIONARY WALK below now guarantees correct alias resolution.
    // ========================================================================
    else if (mapKey === "expiry_date" || mapKey === "expiry") {
        const v = payload.expiry_date || payload.expiry || payload.package_end_date || payload.end_date || payload.valid_till || payload.valid_upto;
        if (v) val = String(v);
    }
    else if (mapKey === "package_end_date" || mapKey === "end_date" || mapKey === "package_expiry") {
        const v = payload.package_end_date || payload.end_date || payload.expiry_date || payload.expiry || payload.package_expiry;
        if (v) val = String(v);
    }
    else if (mapKey === "package_start_date" || mapKey === "start_date") {
        const v = payload.package_start_date || payload.start_date || payload.join_date;
        if (v) val = String(v);
    }
    else if (mapKey === "due_date" || mapKey === "installment_date") {
        const v = payload.due_date || payload.installment_date || payload.next_due_date;
        if (v) val = String(v);
    }
    else if (mapKey === "installment_paid_date") {
        const v = payload.installment_paid_date || payload.paid_date || payload.payment_date;
        if (v) val = String(v);
    }
    else if (mapKey === "followup_date" || mapKey === "schedule_date") {
        const v = payload.followup_date || payload.schedule_date || payload.next_followup;
        if (v) val = String(v);
    }
    else if (mapKey === "create_date" || mapKey === "enquiry_date") {
        const v = payload.create_date || payload.enquiry_date || payload.created_at;
        if (v) val = String(v);
    }
    else if (mapKey === "bill_date") {
        const v = payload.bill_date || payload.date || payload.invoice_date;
        if (v) val = String(v);
    }
    else if (mapKey === "payment_date") {
        const v = payload.payment_date || payload.paid_date || payload.date;
        if (v) val = String(v);
    }
    else if (mapKey === "dob" || mapKey === "date_of_birth") {
        const v = payload.dob || payload.date_of_birth || payload.birth_date;
        if (v) val = String(v);
    }
    else if (mapKey === "date_of_anniversary" || mapKey === "anniversary") {
        const v = payload.date_of_anniversary || payload.anniversary || payload.anniversary_date;
        if (v) val = String(v);
    }
    else if (mapKey === "pending" || mapKey === "pending_amount" || mapKey === "due") {
        const v = payload.pending ?? payload.pending_amount ?? payload.due ?? payload.balance ?? payload.due_amount;
        if (v !== undefined && v !== null && v !== "") val = String(v);
    }
    else if (mapKey === "price") {
        const v = payload.price ?? payload.renewal_amount ?? payload.amount ?? payload.package_price;
        if (v !== undefined && v !== null && v !== "") val = String(v);
    }
    else if (mapKey === "amount") {
        const v = payload.amount ?? payload.bill_amount ?? payload.paid;
        if (v !== undefined && v !== null && v !== "") val = String(v);
    }
    else if (mapKey === "package_name" || mapKey === "package") {
        const v = payload.package_name || payload.package || payload.plan_name;
        if (v) val = String(v);
    }
    else if (mapKey === "bill_type" || mapKey === "type") {
        const v = payload.bill_type || payload.type;
        if (v) val = String(v);
    }
    else if (mapKey === "phone" || mapKey === "client_phone") {
        const v = payload.phone || payload.client_phone || payload.mobile || payload.contact;
        if (v) val = String(v);
    }

    // ── 🟢 DICTIONARY WALK (now the PRIMARY alias resolver) ──
    // Runs whenever the fast-path branches above didn't produce a value.
    // Resolves master_key + ALL aliases against the payload, so any mapping
    // that points at a master or any of its aliases will fill correctly —
    // this is what keeps the worker in lockstep with the Test preview.
    if (!val) {
        const dictionary = await getDictionary();
        const dictVal = resolveViaDictionary(mapKey, payload, dictionary);
        if (dictVal) val = dictVal;
    }

    // ── Last resort: the exact mapped key on the payload ──
    if (!val && payload[mapKey] !== undefined && payload[mapKey] !== null && payload[mapKey] !== "") {
        val = String(payload[mapKey]);
    }

    // Evaluate Custom Text BEFORE blanking unknown variables
    if (val === null || val === "" || val === undefined) {
        const isCustomText = (str: string): boolean => {
            if (!str) return false;
            if (/\s/.test(str)) return true;
            if (/[+:/\\!@#,;?="'()&<>%*$^[\]{}`~|]/.test(str)) return true;
            if (!isNaN(Number(str))) return true;
            if (/[A-Z]/.test(str)) return true;
            if (str.includes('.')) {
                const prefix = str.split('.')[0];
                const variableNamespaces = new Set([
                    "client", "system", "appointment", "service", "reminder",
                    "enquiry", "consultation", "invoice", "bill", "payment",
                    "wallet", "membership", "package", "discount", "jobcard",
                    "delivery", "pet", "dayboarding", "points", "end",
                    "emr", "advance", "balance", "staff"
                ]);
                if (!variableNamespaces.has(prefix.toLowerCase())) return true;
            }
            return false;
        };

        if (isCustomText(mapKey)) return mapKey;
        if (mapKey.includes("_") || mapKey.includes(".")) return "";
        return mapKey;
    }

    return val;
};

// ============================================================================
// 1. BULLMQ WORKER: OMNI-CHANNEL BROADCAST ENGINE
// ============================================================================
const worker = new Worker("whatsapp-events", async (job) => {
    const { eventId } = job.data;
    console.log(`\n🔔 Picked up Event ID: ${eventId} [OMNI-CHANNEL MODE]`);

    try {
        const event = await prisma.events.findUnique({ where: { event_id: eventId } });
        if (!event) throw new Error("Event not found in DB");

        const payload = JSON.parse(event.data);
        const clientRecord = await prisma.client.findUnique({ where: { id: event.client_id } });
        const clientSettings = await prisma.tenant.findUnique({ where: { id: event.client_id } });

        if (!clientRecord || !clientSettings) throw new Error(`Client or Tenant ID ${event.client_id} not found.`);

        let searchEventName = event.event_type;
        let masterEvent = await prisma.master_events.findUnique({
            where: { event_key: searchEventName.toLowerCase() }
        });

        if (!masterEvent) {
            const formattedLabel = searchEventName.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
            masterEvent = await prisma.master_events.create({
                data: { event_key: searchEventName.toLowerCase(), event_label: formattedLabel },
            });
        }
        searchEventName = masterEvent.event_label;

        // 🟢 FIXED: Fetch all rules, and if triggered by a specific CRON rule, isolate it.
        const rules = await prisma.automation_rule.findMany({
            where: { tenant_id: Number(event.client_id), event_type: searchEventName }
        });

        let activeRules = rules.filter((r: any) => r.is_active === true || r.is_active === 1 || r.is_active === "1");

        const targetRuleId = payload.rule_id || payload.configId;
        if (targetRuleId) {
            activeRules = activeRules.filter(r => r.id === Number(targetRuleId));
        }

        const channelLogs: { channel: string, status: string, rule_id?: number, external_id?: string, event_id?: number }[] = [];
        const addLog = (channel: string, status: string, rule_id?: number, external_id?: string) => {
            channelLogs.push({ channel, status, rule_id, external_id, event_id: eventId });
            console.log(`[${channel}] ${status}`);
        };

        for (const rule of activeRules) {
            let ch = rule.channel || "WhatsApp";
            if (ch === "WhatsApp" && rule.email_template_name && !rule.template_name) ch = "Email";
            if (ch === "WhatsApp" && rule.sms_template_name && !rule.template_name) ch = "SMS";

            try {
                // =========================================================
                // ✉️ EMAIL CHANNEL
                // =========================================================
                if (ch === "Email") {
                    if (!clientRecord.email_active) addLog("EMAIL", "Skipped: Email toggle is OFF", rule.id);
                    else if (!clientSettings.brevo_api_key) addLog("EMAIL", "Skipped: Missing Brevo API Key", rule.id);
                    else if (!payload.email) addLog("EMAIL", "Skipped: No email address in payload", rule.id);
                    else if (!rule.email_template_name) addLog("EMAIL", "Skipped: No Email template configured", rule.id);
                    else {
                        const emailTmpl = await prisma.email_template.findFirst({
                            where: { tenant_id: event.client_id, name: rule.email_template_name }
                        });

                        if (emailTmpl) {
                            const emailMappings = JSON.parse(emailTmpl.mappings || "{}");
                            const brevoParams: Record<string, any> = {};
                            const emailParamsPromise = Object.keys(emailMappings).map(async brevoVar => {
                                const mapKey = emailMappings[brevoVar];
                                brevoParams[brevoVar] = await parseValue(mapKey, payload, event, clientSettings);
                            });
                            await Promise.all(emailParamsPromise);

                            const emailPayload = {
                                templateId: Number(emailTmpl.template_id),
                                to: [{ email: payload.email, name: payload.name || "Customer" }],
                                params: brevoParams,
                                sender: { email: clientSettings.brevo_sender_email || "hello@yourbusiness.com", name: clientSettings.brevo_sender_name || clientSettings.business_name || "Your Business" }
                            };

                            const emailRes = await fetch("https://api.brevo.com/v3/smtp/email", {
                                method: "POST", headers: { "Accept": "application/json", "Content-Type": "application/json", "api-key": clientSettings.brevo_api_key }, body: JSON.stringify(emailPayload)
                            });
                            const emailResult = await emailRes.json();

                            if (emailResult.messageId) addLog("EMAIL", "Sent (Email)", rule.id, emailResult.messageId);
                            else addLog("EMAIL", `Failed: Brevo API Error - ${JSON.stringify(emailResult)}`, rule.id);
                        } else {
                            addLog("EMAIL", "Skipped: Template not found in DB", rule.id);
                        }
                    }
                }

                // =========================================================
                // 💬 SMS CHANNEL
                // =========================================================
                else if (ch === "SMS") {
                    let rawPhone = String(payload.phone || "");
                    let cleanedPhone = rawPhone.replace(/\D/g, '');
                    let formattedPhone = cleanedPhone.length === 10 ? `91${cleanedPhone}` : cleanedPhone.length === 11 && cleanedPhone.startsWith("0") ? `91${cleanedPhone.substring(1)}` : cleanedPhone;

                    if (!clientRecord.sms_active) addLog("SMS", "Skipped: SMS toggle is OFF", rule.id);
                    else if (!payload.phone) addLog("SMS", "Skipped: No phone number in payload", rule.id);
                    else if (!rule.sms_template_name) addLog("SMS", "Skipped: No SMS template configured", rule.id);
                    else {
                        let kaleyraSid = clientSettings.kaleyra_sid;
                        let kaleyraApiKey = clientSettings.kaleyra_api_key;
                        const senderId = clientSettings.kaleyra_sender_id;

                        if (clientSettings.use_global_sms) {
                            const sysSid = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_SID" } });
                            const sysKey = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_API_KEY" } });
                            kaleyraSid = sysSid?.key_value || kaleyraSid;
                            kaleyraApiKey = sysKey?.key_value || kaleyraApiKey;
                        }

                        if (!kaleyraSid || !kaleyraApiKey || !senderId) addLog("SMS", "Skipped: Missing Kaleyra credentials", rule.id);
                        else {
                            const smsTmpl = await prisma.sms_template.findFirst({ where: { tenant_id: event.client_id, name: rule.sms_template_name } });
                            if (smsTmpl && smsTmpl.status === "APPROVED") {
                                let finalMessage = smsTmpl.content;
                                const smsMappings = JSON.parse(smsTmpl.mappings || "{}");
                                const smsSortedKeys = Object.keys(smsMappings).sort((a, b) => parseInt(a) - parseInt(b));

                                // sequential replace — resolve each var then replace the next placeholder
                                for (const key of smsSortedKeys) {
                                    const mapKey = smsMappings[key];
                                    const v = await parseValue(mapKey, payload, event, clientSettings);
                                    finalMessage = finalMessage.replace(/{#[a-zA-Z0-9_]+#}/, v);
                                }

                                payload.compiled_sms = finalMessage;

                                const smsParams = new URLSearchParams();
                                smsParams.append('to', formattedPhone); smsParams.append('sender', senderId); smsParams.append('body', finalMessage); smsParams.append('type', 'TXN');
                                if (smsTmpl.dlt_id) smsParams.append('template_id', smsTmpl.dlt_id);

                                const smsRes = await fetch(`https://api.kaleyra.io/v1/${kaleyraSid}/messages`, {
                                    method: 'POST', headers: { 'api-key': kaleyraApiKey, 'Content-Type': 'application/x-www-form-urlencoded' }, body: smsParams.toString()
                                });
                                const smsResult = await smsRes.json();
                                if (smsRes.ok && smsResult.data?.[0]?.message_id) addLog("SMS", "Sent (SMS)", rule.id, smsResult.data[0].message_id);
                                else addLog("SMS", `Failed: Kaleyra Error - ${JSON.stringify(smsResult)}`, rule.id);
                            } else {
                                addLog("SMS", "Skipped: Template not found or not approved", rule.id);
                            }
                        }
                    }
                }

                // =========================================================
                // 📱 WHATSAPP CHANNELS (O-WA & U-WA)
                // =========================================================
                else if (ch === "WhatsApp" || ch === "Unofficial WA") {
                    let rawPhone = String(payload.phone || "");
                    let cleanedPhone = rawPhone.replace(/\D/g, '');
                    let formattedPhone = cleanedPhone.length === 10 ? `91${cleanedPhone}` : cleanedPhone.length === 11 && cleanedPhone.startsWith("0") ? `91${cleanedPhone.substring(1)}` : cleanedPhone;

                    if (!payload.phone) {
                        addLog(ch === "WhatsApp" ? "O-WA" : "U-WA", "Skipped: No phone number in payload", rule.id);
                        continue;
                    }

                    // 🟢 FIX: find the client's mapped template by exact name, then the
                    // u_ prefixed copy, then strip-u_, BEFORE falling back to system.
                    const tplName = rule.template_name as string;
                    const nameVariants = Array.from(new Set([
                        tplName,
                        tplName?.startsWith("u_") ? tplName.slice(2) : "u_" + tplName,
                    ].filter(Boolean)));

                    let dbTmpl: any = null;
                    for (const nm of nameVariants) {
                        dbTmpl = await prisma.whatsapp_template.findFirst({ where: { tenant_id: event.client_id, name: nm } });
                        if (dbTmpl) break;
                    }

                    if (!dbTmpl && clientRecord.unofficial_wa_active) {
                        const sysTmpl = await prisma.system_template.findFirst({ where: { name: tplName } });
                        if (sysTmpl) dbTmpl = { ...sysTmpl, tenant_id: event.client_id, status: "APPROVED", language: "en", is_mapped: 1, copied_from_tenant: null, copied_at: null, copied_from_id: null } as any;
                    }

                    if (!dbTmpl) {
                        addLog(ch === "WhatsApp" ? "O-WA" : "U-WA", `Skipped: Template '${rule.template_name}' not found`, rule.id);
                        continue;
                    }

                    let parameters: { type: string, text: string }[] = [];
                    let headerParams: any[] = [];
                    let bodyParams: any[] = [];
                    let buttonParams: { index: string, param: any }[] = [];

                    const mappings = (typeof dbTmpl.mappings === 'string' ? JSON.parse(dbTmpl.mappings) : dbTmpl.mappings) || {};
                    const totalExpectedVars = dbTmpl.total_variables || 0;

                    const emptyVars: string[] = [];
                    for (let i = 1; i <= totalExpectedVars; i++) {
                        const mapKey = mappings[String(i)];
                        const val = mapKey ? await parseValue(mapKey, payload, event, clientSettings) : " ";
                        if (mapKey && (val === null || val === undefined || String(val).trim() === "")) {
                            emptyVars.push(`{{${i}}}->${mapKey}`);
                        }
                        parameters.push({ type: "text", text: val || " " });
                    }

                    const dbComponents = typeof dbTmpl.components === 'string' ? JSON.parse(dbTmpl.components) : dbTmpl.components;
                    const varMap = getTemplateVariableMap(dbComponents);

                    let buttonIndices: Record<string, string> = {};
                    if (dbComponents && Array.isArray(dbComponents)) {
                        dbComponents.forEach((comp: any) => {
                            if (comp.type === "BUTTONS" && Array.isArray(comp.buttons)) {
                                comp.buttons.forEach((btn: any, idx: number) => {
                                    if (btn.type === "URL" && btn.url && typeof btn.url === 'string' && btn.url.includes("{{")) {
                                        const matches = btn.url.match(/\{\{(\d+)\}\}/g);
                                        if (matches) matches.forEach((m: string) => { buttonIndices[m.replace(/\D/g, '')] = String(idx); });
                                    }
                                });
                            }
                        });
                    }

                    for (let i = 1; i <= totalExpectedVars; i++) {
                        if (varMap[String(i)] === "HEADER") headerParams.push(parameters[i - 1]);
                        else if (varMap[String(i)] === "BUTTON") buttonParams.push({ index: buttonIndices[String(i)] || "0", param: parameters[i - 1] });
                        else bodyParams.push(parameters[i - 1]);
                    }

                    const compiledDataForText: Record<string, string> = {};
                    parameters.forEach((p, idx) => { compiledDataForText[String(idx + 1)] = p.text; });

                    let renderedText = "";
                    const dbHeaderText = dbComponents.find((c: any) => c.type === "HEADER" && c.format === "TEXT");
                    if (dbHeaderText?.text) {
                        let headerText = dbHeaderText.text;
                        Object.keys(compiledDataForText).forEach(key => { headerText = headerText.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), compiledDataForText[key]); });
                        renderedText += `*${headerText}*\n\n`;
                    }
                    const dbBodyText = dbComponents.find((c: any) => c.type === "BODY");
                    if (dbBodyText?.text) {
                        let bodyText = dbBodyText.text;
                        Object.keys(compiledDataForText).forEach(key => { bodyText = bodyText.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), compiledDataForText[key]); });
                        renderedText += bodyText;
                    }
                    const dbFooterText = dbComponents.find((c: any) => c.type === "FOOTER");
                    if (dbFooterText?.text) renderedText += `\n\n_${dbFooterText.text}_`;

                    // 👉 UNOFFICIAL WA EXECUTION
                    if (ch === "Unofficial WA") {
                        if (!clientRecord.unofficial_wa_active) addLog("U-WA", "Skipped: U-WA toggle is OFF", rule.id);
                        else if (clientSettings.wa_unofficial_status !== 'CONNECTED') addLog("U-WA", "Skipped: U-WA is not connected", rule.id);
                        else {
                            // PACED SEND: don't send inline — the worker runs at concurrency 1,
                            // so blocking here for the delay would freeze every client. Instead
                            // enqueue with a per-tenant spacing delay (Redis cursor) so THIS
                            // client's U-WA messages go out one at a time, `delay` seconds apart.
                            // Per-client pacing (raw read — column not in Prisma schema). 0 = immediate.
                            const dRows: any[] = await prisma.$queryRawUnsafe(
                                `SELECT wa_unofficial_delay_seconds AS d FROM tenant WHERE id = ? LIMIT 1`,
                                Number(event.client_id)
                            );
                            const dRaw = dRows?.[0]?.d;
                            const delaySec = (dRaw === null || dRaw === undefined) ? 120 : Math.max(0, Number(dRaw) || 0);
                            const cursorKey = `uwa:next:${event.client_id}`;
                            const nowMs = Date.now();
                            const prev = Number(await redisCursor.get(cursorKey)) || 0;
                            const earliest = Math.max(nowMs, prev);
                            const jobDelay = earliest - nowMs;
                            // advance the cursor so the next message for this tenant waits `delay` more
                            await redisCursor.set(cursorKey, String(earliest + delaySec * 1000), "PX", delaySec * 1000 + 3_600_000);
                            await uwaSendQueue.add("send", {
                                tenantId: event.client_id,
                                to: formattedPhone,
                                message: renderedText,
                                rule_id: rule.id,
                                event_id: eventId,
                            }, { delay: jobDelay, removeOnComplete: true, removeOnFail: 500 });
                            payload.compiled_message = renderedText;
                            payload.had_empty_var = emptyVars.length > 0;
                            payload.empty_vars = emptyVars;
                            const etaSec = Math.round(jobDelay / 1000);
                            addLog("U-WA", etaSec > 0 ? `Queued (paced) — sending in ~${etaSec}s` : "Queued (paced) — sending now", rule.id);
                        }
                    }

                    // 👉 OFFICIAL WA EXECUTION
                    if (ch === "WhatsApp") {
                        if (!clientRecord.whatsapp_active) {
                            addLog("O-WA", "Skipped: O-WA toggle is OFF", rule.id);
                        } else {
                            const isAocActive = clientSettings.use_aoc === 1;
                            const activePlatform = isAocActive ? "AOC" : "META DIRECT";
                            const sanitizeAocParam = (text: string) => (text && text.trim().length > 0) ? text : "-";

                            if (isAocActive) {
                                if (!clientSettings.aoc_api_key || !clientSettings.aoc_phone_number) {
                                    addLog("O-WA", "Skipped: Missing AOC credentials", rule.id);
                                } else {
                                    const aocComponents: any = {};
                                    const flatParams: string[] = [];

                                    headerParams.forEach(p => { if (p.type === "text") flatParams.push(sanitizeAocParam(p.text)); });
                                    bodyParams.forEach(p => { if (p.type === "text") flatParams.push(sanitizeAocParam(p.text)); });
                                    if (flatParams.length > 0) aocComponents.body = { params: flatParams };

                                    if (buttonParams.length > 0) {
                                        aocComponents.button = {
                                            sub_type: "url",
                                            index: buttonParams[0].index,
                                            params: [sanitizeAocParam(buttonParams[0].param.text)]
                                        };
                                    }

                                    const metaHeader = dbComponents.find((c: any) => c.type === "HEADER");
                                    if (metaHeader && ["IMAGE", "DOCUMENT", "VIDEO"].includes(metaHeader.format)) {
                                        const mediaType = metaHeader.format.toLowerCase();
                                        const mediaLink = payload.media_url || payload.image_url || payload.document_url || payload.video_url || payload.link;
                                        if (mediaLink) aocComponents.header = { type: mediaType, [mediaType]: { link: mediaLink, ...(mediaType === "document" && { filename: "Document" }) } };
                                    }

                                    const aocPayload = {
                                        from: `+${clientSettings.aoc_phone_number.replace(/\D/g, "")}`,
                                        campaignName: searchEventName.replace(/\s+/g, '_').toLowerCase(),
                                        to: `+${formattedPhone}`,
                                        templateName: dbTmpl.name,
                                        type: "template",
                                        language: { code: dbTmpl.language || "en_US" },
                                        components: aocComponents
                                    };

                                    const aRes = await fetch("https://api.aoc-portal.com/v1/whatsapp", {
                                        method: "POST", headers: { "apikey": clientSettings.aoc_api_key, "Content-Type": "application/json" },
                                        body: JSON.stringify(aocPayload)
                                    });
                                    const aResult = await aRes.json();

                                    if (aRes.ok && aResult.data?.[0]?.messageId) {
                                        payload.compiled_message = renderedText;
                                        payload.had_empty_var = emptyVars.length > 0;
                                        payload.empty_vars = emptyVars;
                                        addLog("O-WA", "Sent (Official)", rule.id, aResult.data[0].messageId);
                                        await prisma.client.update({
                                            where: { id: event.client_id },
                                            data: { last_official_sent_at: new Date(), last_official_error: null, official_platform: activePlatform }
                                        }).catch(() => null);
                                    } else {
                                        const errMsg = aResult.message || aResult.error || "Unknown Error";
                                        addLog("O-WA", `Failed: AOC Error - ${errMsg}`, rule.id);
                                        await prisma.client.update({
                                            where: { id: event.client_id },
                                            data: { last_official_error: errMsg, last_official_error_at: new Date(), official_platform: activePlatform }
                                        }).catch(() => null);
                                    }
                                }
                            } else {
                                // Direct Meta API
                                if (!clientSettings.meta_token || !clientSettings.phone_number_id) {
                                    addLog("O-WA", "Skipped: Missing Meta credentials", rule.id);
                                } else {
                                    let finalMetaComponents: any[] = [];
                                    if (dbTmpl.category === "AUTHENTICATION") {
                                        const otpCode = payload.otp || payload[mappings["1"]] || "123456";
                                        finalMetaComponents = [
                                            { type: "body", parameters: [{ type: "text", text: String(otpCode) }] },
                                            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: String(otpCode) }] }
                                        ];
                                    } else {
                                        if (headerParams.length > 0) finalMetaComponents.push({ type: "header", parameters: headerParams });
                                        if (bodyParams.length > 0) finalMetaComponents.push({ type: "body", parameters: bodyParams });

                                        if (buttonParams.length > 0) {
                                            buttonParams.forEach(bp => {
                                                finalMetaComponents.push({
                                                    type: "button", sub_type: "url", index: bp.index, parameters: [bp.param]
                                                });
                                            });
                                        }
                                    }

                                    const metaPayload = {
                                        messaging_product: "whatsapp", to: formattedPhone, type: "template",
                                        template: { name: dbTmpl.name, language: { code: dbTmpl.language || "en_US" }, components: finalMetaComponents }
                                    };

                                    const mRes = await fetch(`https://graph.facebook.com/v18.0/${clientSettings.phone_number_id}/messages`, {
                                        method: "POST", headers: { "Authorization": `Bearer ${clientSettings.meta_token}`, "Content-Type": "application/json" },
                                        body: JSON.stringify(metaPayload)
                                    });
                                    const mResult = await mRes.json();

                                    if (mResult.error) {
                                        const errCode = mResult.error.code;
                                        const fullErr = [131056, 131057, 4, 130429].includes(errCode) ? "Insufficient Meta Balance" : `Meta Error ${errCode} - ${mResult.error.message}`;
                                        addLog("O-WA", `Failed: ${fullErr}`, rule.id);
                                        await prisma.client.update({
                                            where: { id: event.client_id },
                                            data: { last_official_error: fullErr, last_official_error_at: new Date(), official_platform: activePlatform }
                                        }).catch(() => null);
                                    } else if (mResult.messages?.[0]?.id) {
                                        payload.compiled_message = renderedText;
                                        payload.had_empty_var = emptyVars.length > 0;
                                        payload.empty_vars = emptyVars;
                                        addLog("O-WA", "Sent (Official)", rule.id, mResult.messages[0].id);
                                        await prisma.client.update({
                                            where: { id: event.client_id },
                                            data: { last_official_sent_at: new Date(), last_official_error: null, official_platform: activePlatform }
                                        }).catch(() => null);
                                    } else {
                                        addLog("O-WA", "Failed: Unknown Meta API response", rule.id);
                                        await prisma.client.update({
                                            where: { id: event.client_id },
                                            data: { last_official_error: "Unknown Meta API response", last_official_error_at: new Date(), official_platform: activePlatform }
                                        }).catch(() => null);
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (err: any) {
                addLog(ch, `Failed: ${err.message}`, rule.id);
            }
        }

        // =========================================================
        // 💾 COMMIT OMNI-CHANNEL AUDIT TRAIL TO DATABASE
        // =========================================================
        await prisma.events.update({
            where: { event_id: eventId },
            data: { status: "Processed: Omni-Channel Evaluated", data: JSON.stringify(payload) }
        });

        const logPromises = channelLogs.map(log => {
            return prisma.automation_log.create({
                data: {
                    tenant_id: Number(event.client_id),
                    rule_id: log.rule_id ? Number(log.rule_id) : null,
                    event_id: log.event_id,
                    external_id: log.external_id || `log_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
                    status: `[${log.channel}] ${log.status}`
                }
            }).catch(e => console.error(`Failed to write ${log.channel} log:`, e.message));
        });

        await Promise.all(logPromises);
        console.log("✅ Omni-Channel Evaluation Complete & Logs Saved.");

    } catch (err: any) {
        console.error(`❌ Job Failed: ${err.message}`);
        await prisma.events.update({
            where: { event_id: eventId },
            data: { status: `Failed: System Error - ${err.message.substring(0, 200)}` }
        }).catch(() => null);
    }
}, { connection: connection as any });

worker.on('error', err => console.error("❌ Worker Error:", err));

// ============================================================================
// 📤 PACED U-WA SEND WORKER
// Delivers queued unofficial-WhatsApp messages. Per-tenant spacing is already
// applied at enqueue time (via the Redis cursor + BullMQ delay), so this just
// sends when a job becomes ready and writes the automation_log. Concurrency is
// high so DIFFERENT tenants send in parallel; WITHIN a tenant they're spaced.
// ============================================================================
const uwaSendWorker = new Worker("uwa-send", async (job) => {
    const { tenantId, to, message, rule_id, event_id } = job.data as {
        tenantId: number; to: string; message: string; rule_id?: number; event_id?: number;
    };
    const send = await sendUnofficialWA(tenantId, to, message);
    const status = send.ok
        ? `[U-WA] Sent (Unofficial)`
        : `[U-WA] Failed: ${send.result?.error || 'Native Engine Error'}`;
    await prisma.automation_log.create({
        data: {
            tenant_id: Number(tenantId),
            rule_id: rule_id ? Number(rule_id) : null,
            event_id: event_id ?? null,
            external_id: send.ok
                ? (send.result?.wamid || `unofficial_${Date.now()}`)
                : `log_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            status,
        }
    }).catch(e => console.error("U-WA paced log write failed:", e.message));
    console.log(`[U-WA paced] tenant ${tenantId} → ${send.ok ? "Sent" : "Failed"}`);
}, { connection: uwaConnection as any, concurrency: 20 });
uwaSendWorker.on('error', err => console.error("❌ U-WA Send Worker Error:", err));

// ============================================================================
// 🧹 DEFAULTER SWEEP CRON JOB (Runs at 10:00 AM and 10:00 PM IST)
// ============================================================================
cron.schedule("0 10,22 * * *", async () => {
    console.log("\n🧹 [DEFAULTER SWEEP] Running Deep Audit to catch silent failures...");
    try {
        const clients = await prisma.client.findMany({
            where: { whatsapp_active: true }
        });

        for (const client of clients) {
            const lastOfficialLog = await prisma.automation_log.findFirst({
                where: { tenant_id: client.id, status: { startsWith: "[O-WA]" } },
                orderBy: { created_at: "desc" }
            });

            if (lastOfficialLog) {
                const isError = lastOfficialLog.status.toLowerCase().includes("fail") || lastOfficialLog.status.toLowerCase().includes("error");

                if (isError) {
                    const cleanError = lastOfficialLog.status.replace(/^\[O-WA\]\s*(Failed:\s*)?/i, '');
                    await prisma.client.update({
                        where: { id: client.id },
                        data: {
                            last_official_error: cleanError,
                            last_official_error_at: lastOfficialLog.created_at
                        }
                    }).catch(() => null);
                } else if (lastOfficialLog.status.toLowerCase().includes("sent")) {
                    await prisma.client.update({
                        where: { id: client.id },
                        data: {
                            last_official_sent_at: lastOfficialLog.created_at,
                            last_official_error: null
                        }
                    }).catch(() => null);
                }
            }
        }
        console.log("✅ [DEFAULTER SWEEP] Deep Audit Complete!");
    } catch (error) {
        console.error("❌ Fatal Error in Defaulter Sweep:", error);
    }
}, { timezone: "Asia/Kolkata" });

// ============================================================================
// 📊 DAILY STATS CRON JOB (Runs every day at 6:00 PM IST)
// ============================================================================
// cron.schedule("0 18 * * *", async () => {
//     console.log("\n📊 [6:00 PM] Starting Daily System Stats Cron Job...");

//     const todayStart = new Date();
//     todayStart.setHours(0, 0, 0, 0);

//     try {
//         const clients = await prisma.client.findMany({
//             where: {
//                 active: 1,
//                 OR: [{ whatsapp_active: true }, { unofficial_wa_active: true }]
//             }
//         });

//         console.log(`Found ${clients.length} active clients with WhatsApp enabled.`);

//         for (const client of clients) {
//             try {
//                 const tenant = await prisma.tenant.findUnique({ where: { id: client.id } });
//                 if (!tenant) {
//                     console.log(`⚠️ Skipped Client ${client.id}: Tenant settings not found.`);
//                     continue;
//                 }

//                 const ownerPhone = client.cont || tenant.business_phone;
//                 if (!ownerPhone) {
//                     console.log(`⚠️ Skipped Client ${client.id}: No owner phone number found.`);
//                     continue;
//                 }

//                 const cleaned = String(ownerPhone).replace(/\D/g, "");
//                 let formattedOwnerPhone;
//                 if (cleaned.length === 10) {
//                     formattedOwnerPhone = `91${cleaned}`;
//                 } else if (cleaned.length === 11 && cleaned.startsWith("0")) {
//                     formattedOwnerPhone = `91${cleaned.slice(1)}`;
//                 } else if (cleaned.length === 12 && cleaned.startsWith("91")) {
//                     formattedOwnerPhone = cleaned;
//                 } else {
//                     console.log(`⚠️ Skipped Client ${client.id}: Unrecognised phone format "${cleaned}"`);
//                     continue;
//                 }

//                 const [autoMessages, campMessages, newClients, newWalkins] = await Promise.all([
//                     prisma.automation_log.count({
//                         where: {
//                             tenant_id: client.id,
//                             created_at: { gte: todayStart },
//                             OR: [
//                                 { status: { startsWith: "[O-WA] Sent" } },
//                                 { status: { startsWith: "[U-WA] Sent" } }
//                             ]
//                         }
//                     }),
//                     prisma.campaign_log.count({
//                         where: {
//                             tenant_id: client.id,
//                             created_at: { gte: todayStart },
//                             status: "SENT"
//                         }
//                     }),
//                     Promise.resolve(0),
//                     Promise.resolve(0)
//                 ]);

//                 const totalWaSent = autoMessages + campMessages;
//                 const totalCollection = "N/A";
//                 const statsText = `*Daily Stats*\n\nTotal Sent: ${totalWaSent}\nCollection: ${totalCollection}\nNew Clients: ${newClients}\nWalk-ins: ${newWalkins}`;

//                 const unofficialReady = client.unofficial_wa_active && tenant.wa_unofficial_status === "CONNECTED";

//                 if (unofficialReady) {
//                     console.log(`📤 Sending Stats to Client ${client.id} via Unofficial WA...`);
//                     const statsSend = await sendUnofficialWA(client.id, formattedOwnerPhone, statsText);
//                     if (statsSend.ok) {
//                         console.log(`✅ Success (Unofficial) for Client ${client.id}`);
//                     } else {
//                         console.error(`❌ Failed (Unofficial) for Client ${client.id}:`, statsSend.result);
//                     }

//                 } else if (client.whatsapp_active) {
//                     const isAocActive = tenant.use_aoc === 1 && tenant.aoc_api_key && tenant.aoc_phone_number;

//                     if (isAocActive) {
//                         const payload = {
//                             from: `+${tenant.aoc_phone_number!.replace(/\D/g, "")}`,
//                             campaignName: "daily_stats_cron",
//                             to: `+${formattedOwnerPhone}`,
//                             templateName: "stats",
//                             type: "template",
//                             language: { code: "en" },
//                             components: {
//                                 body: {
//                                     params: [String(totalWaSent), String(totalCollection), String(newClients), String(newWalkins)]
//                                 }
//                             }
//                         };
//                         console.log(`📤 Sending Stats to Client ${client.id} via AOC...`);
//                         const res = await fetch("https://api.aoc-portal.com/v1/whatsapp", {
//                             method: "POST",
//                             headers: { apikey: tenant.aoc_api_key as string, "Content-Type": "application/json" },
//                             body: JSON.stringify(payload)
//                         });
//                         const json = await res.json().catch(() => ({}));
//                         if (res.ok && !json.error) {
//                             console.log(`✅ Success (AOC) for Client ${client.id}`);
//                         } else {
//                             console.error(`❌ Failed (AOC) for Client ${client.id}:`, json.message || json.error);
//                         }

//                     } else if (tenant.meta_token && tenant.phone_number_id) {
//                         const payload = {
//                             messaging_product: "whatsapp",
//                             to: formattedOwnerPhone,
//                             type: "template",
//                             template: {
//                                 name: "stats",
//                                 language: { code: "en" },
//                                 components: [{
//                                     type: "body",
//                                     parameters: [
//                                         { type: "text", text: String(totalWaSent) },
//                                         { type: "text", text: String(totalCollection) },
//                                         { type: "text", text: String(newClients) },
//                                         { type: "text", text: String(newWalkins) }
//                                     ]
//                                 }]
//                             }
//                         };
//                         console.log(`📤 Sending Stats to Client ${client.id} via Meta...`);
//                         const res = await fetch(`https://graph.facebook.com/v18.0/${tenant.phone_number_id}/messages`, {
//                             method: "POST",
//                             headers: { Authorization: `Bearer ${tenant.meta_token}`, "Content-Type": "application/json" },
//                             body: JSON.stringify(payload)
//                         });
//                         const json = await res.json().catch(() => ({}));
//                         if (!json.error) {
//                             console.log(`✅ Success (Meta) for Client ${client.id}`);
//                         } else {
//                             console.error(`❌ Failed (Meta) for Client ${client.id}:`, json.error?.message || "Unknown error");
//                         }

//                     } else {
//                         console.log(`⚠️ Skipped Client ${client.id}: Missing Meta or AOC credentials.`);
//                     }
//                 }

//             } catch (innerError) {
//                 console.error(`❌ Crash while processing Client ${client.id}:`, innerError);
//             } finally {
//                 await new Promise(resolve => setTimeout(resolve, 500));
//             }
//         }

//         console.log("🏁 Daily Stats Cron Job Finished!");

//     } catch (error) {
//         console.error("❌ Fatal Error in Daily Stats Cron:", error);
//     }
// }, {
//     timezone: "Asia/Kolkata"
// });

// ============================================================================
// 3. CAMPAIGN WORKER: PROCESSES DELAYED / SCHEDULED CAMPAIGNS
// ============================================================================
const campaignWorker = new Worker("campaign-queue", async (job) => {
    console.log(`\n⏰ Processing Scheduled Campaign: '${job.data.templateName}' for '${job.data.groupName}'`);

    try {
        const executePayload = { ...job.data, scheduleType: "now" };
        const result = await launchCampaignAction(executePayload);

        if (result.success) {
            console.log(`✅ Scheduled Campaign Complete! ${result.sentCount} messages delivered.`);
        } else {
            console.error(`❌ Scheduled Campaign Failed:`, result.error);
        }
    } catch (error) {
        console.error(`❌ Scheduled Campaign Error:`, error);
    }
}, { connection: connection as any });

campaignWorker.on('error', err => console.error("❌ Campaign Worker Error:", err));