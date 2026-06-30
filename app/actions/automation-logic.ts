"use server";

import { requireWriteAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { dispatchWhatsApp } from "./whatsapp-actions";
import { getTemplateVariableCounts, compileWhatsAppMessage } from "@/lib/whatsapp-utils";
import { testKaleyraSmsAction } from "./sms-actions";
import { eventQueue } from "@/lib/queue";

// Helper to add delays between messages to avoid rate limits
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ============================================================================
// 0. DICTIONARY (industry_variables) — cached, shared resolver, matches worker
//    Lets the manual Send Test + cron processor resolve aliases
//    (package_expiry → package_end_date → end_date, pending → pending_amount …)
//    EXACTLY like the live worker and the Test preview.
// ============================================================================
let _dictCache: any[] = [];
let _dictFetchedAt = 0;
const _DICT_TTL = 60 * 1000;

async function getDictionary(): Promise<any[]> {
  const now = Date.now();
  if (_dictCache.length > 0 && now - _dictFetchedAt < _DICT_TTL) return _dictCache;
  try {
    _dictCache = await prisma.industry_variables.findMany({ where: { is_active: true } });
    _dictFetchedAt = now;
  } catch (e) {
    console.error("automation-logic: dictionary load failed", e);
  }
  return _dictCache;
}

function ensureArray(val: any): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try { return JSON.parse(val); } catch { return []; }
  }
  return [];
}

// Walk the dictionary for ONE mapped key. Finds the row that OWNS the key
// (master_key OR alias), then tries master_key + all aliases against the
// payload (exact then case-insensitive). Returns first non-empty value.
function resolveViaDict(mapKey: string, payload: any, dictionary: any[]): string | null {
  if (!dictionary || dictionary.length === 0) return null;
  const mk = String(mapKey).toLowerCase();
  const row = dictionary.find((v: any) =>
    String(v.master_key).toLowerCase() === mk ||
    ensureArray(v.aliases).some((a: string) => String(a).toLowerCase() === mk)
  );
  if (!row) return null;

  const candidates = Array.from(new Set([row.master_key, ...ensureArray(row.aliases), mapKey]));
  for (const cand of candidates) {
    if (payload[cand] !== undefined && payload[cand] !== null && String(payload[cand]).trim() !== "") {
      return String(payload[cand]);
    }
    const lc = String(cand).toLowerCase();
    const hit = Object.keys(payload).find((k) => k.toLowerCase() === lc);
    if (hit && payload[hit] !== undefined && payload[hit] !== null && String(payload[hit]).trim() !== "") {
      return String(payload[hit]);
    }
  }
  if (row.default_val) return String(row.default_val);
  return null;
}

// Find a tenant's WhatsApp template by name, tolerant of the u_ prefix split.
// System fallback only when explicitly allowed (Unofficial WA), matching the
// worker's behaviour — Official WA must have a real tenant template.
async function findWhatsAppTemplate(tenantId: number, templateName: string, allowSystemFallback = false) {
  const variants = Array.from(new Set([
    templateName,
    templateName?.startsWith("u_") ? templateName.slice(2) : "u_" + templateName,
  ].filter(Boolean)));

  for (const nm of variants) {
    const t = await prisma.whatsapp_template.findFirst({ where: { tenant_id: tenantId, name: nm } });
    if (t) return t as any;
  }

  if (allowSystemFallback) {
    const sys = await prisma.system_template.findFirst({ where: { name: templateName } });
    if (sys) {
      return { ...sys, tenant_id: tenantId, status: "APPROVED", language: (sys as any).language || "en", is_mapped: 1 } as any;
    }
  }
  return null;
}

// ============================================================================
// 1. EVENT NAME NORMALIZER (Dynamic via master_events)
// ============================================================================
async function normalizeEventName(apiEvent: string): Promise<string> {
  const masterEvent = await prisma.master_events.findUnique({
    where: { event_key: apiEvent.toLowerCase() },
  });

  if (masterEvent) {
    return masterEvent.event_label;
  }

  // Auto-save new event if it doesn't exist
  const formattedLabel = apiEvent
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

  try {
    const newMaster = await prisma.master_events.create({
      data: {
        event_key: apiEvent.toLowerCase(),
        event_label: formattedLabel,
      },
    });
    return newMaster.event_label;
  } catch (e) {
    // Handle race conditions where two processes try to create the same event
    const retry = await prisma.master_events.findUnique({
      where: { event_key: apiEvent.toLowerCase() },
    });
    return retry?.event_label || formattedLabel;
  }
}

// ============================================================================
// 2. SHARED VARIABLE RESOLVER (FIXED: NO MORE N/A OR DB KEYS)
//    Now accepts an optional `dictionary` (industry_variables rows). When the
//    hardcoded branches + smart search don't produce a value, it walks the
//    dictionary (master_key + aliases vs payload) before blanking.
// ============================================================================
function isCustomText(str: string): boolean {
  if (!str) return false;
  // If it has spaces, it is custom text
  if (/\s/.test(str)) return true;
  // If it contains symbols/punctuation common in text/URLs but not in variables
  if (/[+:/\\!@#,;?="'()&<>%*$^[\]{}`~|]/.test(str)) return true;
  // If it's a number (e.g., "50", "100.5")
  if (!isNaN(Number(str))) return true;
  // If it has uppercase letters (capitalized text like "Hello", "Spa", "Active")
  if (/[A-Z]/.test(str)) return true;
  // If it contains a dot, check if it starts with a known variable namespace
  if (str.includes('.')) {
    const prefix = str.split('.')[0];
    const variableNamespaces = new Set([
      "client", "system", "appointment", "service", "reminder",
      "enquiry", "consultation", "invoice", "bill", "payment",
      "wallet", "membership", "package", "discount", "jobcard",
      "delivery", "pet", "dayboarding", "points", "end",
      "emr", "advance", "balance", "staff"
    ]);
    if (!variableNamespaces.has(prefix.toLowerCase())) {
      return true;
    }
  }
  return false;
}

// 🟢 fetch the tenant's owner phone — the SAME source the worker uses for
// business_phone. Used to inject business_phone into the payload before the
// (synchronous) resolveVariable runs, so preview/test match the live send.
async function getBusinessPhone(clientId?: number): Promise<string> {
  if (!clientId) return "";
  try {
    const adminUser = await prisma.user.findFirst({
      where: { tenant_id: clientId },
      select: { phone: true },
      orderBy: { id: "asc" },
    });
    return adminUser?.phone ? String(adminUser.phone) : "";
  } catch {
    return "";
  }
}

function resolveVariable(mapKey: string, payload: any, eventData: any = {}, dictionary?: any[]): string {
  if (!mapKey) return " ";

  let val: any = null;

  // 1. Check our hardcoded mapping list first (Best for standard keys)
  if (mapKey === "client.name" || mapKey === "client_name" || mapKey === "name") val = payload.client_name || payload.name || "Customer";
  // 🟢 FIXED: Added client_phone
  else if (mapKey === "client.phone" || mapKey === "phone" || mapKey === "client_phone") val = payload.client_phone || payload.phone || " ";
  // 🟢 FIXED: business_name prefers event.business_name (matches the worker)
  else if (mapKey === "system.name" || mapKey === "business_name") val = eventData.business_name || payload.bussiness_name || payload.business_name || " ";
  else if (mapKey === "appointment.date" || mapKey === "appdate" || mapKey === "appointment_date") val = payload.appointment_date || payload.consultation_date || payload.enquiry_date || payload.date || " ";
  else if (mapKey === "enquiry" || mapKey === "enquiry_details" || mapKey === "enquiry_for") val = payload.enquiry_for || payload.enquiry || " ";
  else if (mapKey === "service_name" || mapKey === "appointment.service" || mapKey === "service.name") val = payload.service_name || " ";
  else if (mapKey === "appointment.id" || mapKey === "appointment_id") val = payload.appointment_id || " ";
  else if (mapKey === "reminder.date" || mapKey === "reminder_date" || mapKey === "followup_date") val = payload.reminder_date || payload.followup_date || " ";
  else if (mapKey === "appointment.time" || mapKey === "appointment_time") val = payload.appointment_time || " ";
  // 🟢 FIXED: handle BOTH dot and underscore forms, with date-only fallback
  else if (mapKey === "appointment.datetime" || mapKey === "appointment_datetime") {
    if (payload.appointment_date && payload.appointment_time) val = `${payload.appointment_date} at ${payload.appointment_time}`;
    else val = payload.appointment_date || payload.appointment_datetime || payload.date || " ";
  }
  else if (mapKey === "enquiry.date" || mapKey === "enquiry_date" || mapKey === "create_date") val = payload.enquiry_date || payload.create_date || " ";
  else if (mapKey === "consultation_date" || mapKey === "consultation.date") val = payload.consultation_date || " ";
  else if (mapKey === "invoice.amount" || mapKey === "bill.amount" || mapKey === "bill_amount") val = payload.bill_amount || payload.paid || payload.paid_amount || payload.pending || payload.amount || "0";
  else if (mapKey === "bill.date" || mapKey === "invoice.date" || mapKey === "bill_date") val = payload.bill_date || payload.payment_date || " ";
  else if (mapKey === "bill.paid_amount" || mapKey === "payment.paid" || mapKey === "paid") val = payload.paid || payload.paid_amount || "0";
  else if (mapKey === "bill.pending_amount" || mapKey === "payment.due" || mapKey === "due" || mapKey === "pending") val = payload.pending !== undefined ? payload.pending : (payload.pending_amount || payload.due || "0");
  else if (mapKey === "invoice.link" || mapKey === "bill.invoice_link" || mapKey === "inv_link" || mapKey === "invoice_link" || mapKey === "bill_link") val = payload.inv_link || payload.invoice_link || payload.bill_link || payload.link || " ";
  else if (mapKey === "feedback.link" || mapKey === "bill.feedback_link") val = payload.feedback_link || " ";
  else if (mapKey === "wallet.amount" || mapKey === "wallet.credit_amount") val = payload.credit_amount || "0";
  else if (mapKey === "wallet.balance") val = payload.balance || "0";
  // 🟢 FIXED: Added start_date
  else if (mapKey === "membership.start_date" || mapKey === "start_date") val = payload.start_date || payload.new_membership || " ";
  else if (mapKey === "membership.expiry_date" || mapKey === "package.expiry" || mapKey === "expiry_date" || mapKey === "expiry") val = payload.expiry_date || payload.expiry || payload.package_end_date || payload.end_date || " ";
  else if (mapKey === "membership.name" || mapKey === "membership_name") val = payload.membership_name || " ";
  else if (mapKey === "discount.package" || mapKey === "package_discount") val = payload.package_discount || "0";
  else if (mapKey === "package.name") val = payload.package || payload.package_name || "your package";
  else if (mapKey === "package.service" || mapKey === "package.service_name") val = payload.service_name || " ";
  else if (mapKey === "package.left" || mapKey === "package.service_left") val = payload.service_left !== undefined ? payload.service_left : "0";
  else if (mapKey === "discount.service") val = payload.service_discount || "0";
  else if (mapKey === "discount.product") val = payload.product_discount || "0";
  else if (mapKey === "jobcard.link" || mapKey === "jobcard_link") val = payload.jobcard_link || " ";
  else if (mapKey === "vehicle.number" || mapKey === "vehicle_number") val = payload.vehicle_number || " ";
  else if (mapKey === "jobcard.id" || mapKey === "jobcard_id") val = payload.jobcard_id || " ";
  else if (mapKey === "delivery.date" || mapKey === "delivery_date") val = payload.delivery_date || " ";
  else if (mapKey === "jobcard.status" || mapKey === "jobcard_status") val = payload.jobcard_status || " ";
  else if (mapKey === "estimate.link" || mapKey === "estimate_link" || mapKey === "consent.link" || mapKey === "consent_link") val = payload.estimate_link || payload.consent_link || " ";
  else if (mapKey === "pet_name" || mapKey === "pet.name") val = payload.pet_name || " ";
  else if (mapKey === "dayboarding.pickup" || mapKey === "pick_up") val = payload.pick_up || " ";
  else if (mapKey === "dayboarding.dropoff" || mapKey === "drop_off") val = payload.drop_off || " ";
  else if (mapKey === "points.earned" || mapKey === "earned_points") val = payload.earned_points || "0";
  else if (mapKey === "points.used" || mapKey === "used_points") val = payload.used_points || "0";
  else if (mapKey === "points.total" || mapKey === "total_points" || mapKey === "client.rewards") val = payload.total_points || "0";
  else if (mapKey === "points.remaining" || mapKey === "remaining_points") val = payload.remaining_points !== undefined ? payload.remaining_points : "0";
  else if (mapKey === "points.source") val = payload.earned_at || payload.redeemed_at || " ";
  else if (mapKey === "link") val = payload.link || " ";
  else if (mapKey === "branch" || mapKey === "branch_name") val = payload.branch || " ";
  else if (mapKey === "end.date" || mapKey === "end_date" || mapKey === "package_end_date" || mapKey === "package_expiry") val = payload.end_date || payload.package_end_date || payload.expiry_date || payload.expiry || " ";
  else if (mapKey === "bill.type" || mapKey === "bill_type") val = payload.bill_type || " ";
  // 🟢 FIXED: business_phone now reads injected payload.business_phone / contact_no
  // (the value is injected upstream from user.phone in getTestPreviewAction /
  //  triggerAutomationManual, matching the worker's source).
  else if (mapKey === "system.phone" || mapKey === "business_phone") {
    const raw = payload.business_phone || payload.contact_no || "";
    const digits = String(raw).replace(/\D/g, "");
    val = digits ? `+${digits}` : " ";
  }
  else if (mapKey === "system.location" || mapKey === "business_location") val = payload.business_location || " ";
  else if (mapKey === "emr.date" || mapKey === "date") val = payload.date || " ";
  else if (mapKey === "emr.link") val = payload.link || payload.report || " ";
  else if (mapKey === "advance.amount" || mapKey === "advance_payment") val = Array.isArray(payload.advance_payment) ? payload.advance_payment[0] : (payload.advance_payment || "0");
  else if (mapKey === "balance.amount" || mapKey === "balance") val = payload.balance !== undefined ? payload.balance : "0";
  else if (mapKey === "price" || mapKey === "amount" || mapKey === "package.price") val = payload.price || payload.amount || "0";
  // 🟢 FIXED: Added payment_mode, invoice_no, employee_name
  else if (mapKey === "payment_method" || mapKey === "payment.method" || mapKey === "payment_mode") val = payload.payment_mode || payload.payment_method || " ";
  else if (mapKey === "invoice_number" || mapKey === "invoice.number" || mapKey === "invoice_no") val = payload.invoice_no || payload.invoice_number || " ";
  else if (mapKey === "staff_name" || mapKey === "staff.name" || mapKey === "employee_name") val = payload.employee_name || payload.staff_name || payload.trainer_name || " ";
  else if (mapKey === "emr_link1" || mapKey === "emr.link1") val = payload.emr_link1 || " ";
  else if (mapKey === "emr_link2" || mapKey === "emr.link2") val = payload.emr_link2 || " ";
  else if (mapKey === "emr_link3" || mapKey === "emr.link3") val = payload.emr_link3 || " ";


  // 2. SMART SEARCH: If not found in hardcoded list, search the payload for the key directly
  if (val === null || val === undefined || val === " ") {
    // Exact match
    if (payload[mapKey] !== undefined && payload[mapKey] !== null) {
      val = payload[mapKey];
    }
    // Case-insensitive match
    else {
      const payloadKeys = Object.keys(payload);
      const foundKey = payloadKeys.find(k => k.toLowerCase() === mapKey.toLowerCase());
      if (foundKey) {
        val = payload[foundKey];
      }
      // Nested key match (e.g., client.name)
      else if (mapKey.includes('.')) {
        val = mapKey.split('.').reduce((o, i) => (o ? o[i] : null), payload);
      }
    }
  }

  // 2.5 🟢 DICTIONARY WALK — when still blank, resolve via industry_variables
  // (master_key + aliases). This makes package_expiry → end_date, etc. fill
  // on the manual + cron paths too, matching the worker and the preview.
  if ((val === null || val === undefined || val === "" || val === " ") && dictionary && dictionary.length) {
    const dv = resolveViaDict(mapKey, payload, dictionary);
    if (dv) val = dv;
  }

  // FINAL SANITIZATION: Never send the literal key name or N/A
  if (val === "" || val === null || val === undefined || val === " ") {
    if (isCustomText(mapKey)) {
      val = mapKey;
    } else {
      val = " ";
    }
  } else if (val === mapKey && !isCustomText(mapKey)) {
    val = " ";
  }

  return String(val);
}

// Helper to build a unified object for compiling strings
function buildCompileData(payload: any, eventData: any, dbMappings: Record<string, string>, templateComponents: any[] = [], dictionary?: any[]) {
  const compileData: Record<string, string> = {};

  // 1. Fill from DB Mappings
  Object.keys(dbMappings).forEach(key => {
    compileData[dbMappings[key]] = resolveVariable(dbMappings[key], payload, eventData, dictionary);
  });

  // 2. HEURISTIC FALLBACK: If some variables in the template aren't mapped, try to guess them
  if (templateComponents.length > 0) {
    const regex = /{{(\d+)}}/g;
    templateComponents.forEach(comp => {
      if (comp.text) {
        let match;
        while ((match = regex.exec(comp.text)) !== null) {
          const varIndex = match[1];
          // If this index is NOT in our mappings, apply heuristics
          if (!dbMappings[varIndex]) {
            let guessedKey = "";
            const eventType = (eventData.event_type || "").toLowerCase();

            if (varIndex === "1") guessedKey = "client.name";
            else if (varIndex === "2") guessedKey = "system.name";
            else if (varIndex === "3") {
              if (eventType.includes("bill") || eventType.includes("invoice")) guessedKey = "invoice.link";
              else if (eventType.includes("appoint") || eventType.includes("visit")) guessedKey = "appointment.date";
              else guessedKey = "link";
            }
            else if (varIndex === "4") {
              if (eventType.includes("bill") || eventType.includes("invoice")) guessedKey = "invoice.amount";
              else if (eventType.includes("appoint") || eventType.includes("visit")) guessedKey = "appointment.time";
            }
            else if (varIndex === "5") {
              if (eventType.includes("bill") || eventType.includes("invoice")) guessedKey = "feedback.link";
            }

            if (guessedKey) {
              const val = resolveVariable(guessedKey, payload, eventData, dictionary);
              // Only apply if we actually found something better than a space
              if (val && val !== " ") {
                compileData[`guessed_${varIndex}`] = val;
                // Add to a temporary mapping so compileWhatsAppMessage can find it
                dbMappings[varIndex] = `guessed_${varIndex}`;
                compileData[`guessed_${varIndex}`] = val;
              }
            }
          }
        }
      }
    });
  }

  return compileData;
}
// ============================================================================
// 3. MANUAL TEST TRIGGER (Multi-Channel)
// ============================================================================
export async function triggerAutomationManual(ruleId: number | string, customEmail?: string, customPhone?: string) {
  await requireWriteAccess();
  const rId = Number(ruleId);
  if (isNaN(rId)) return { success: false, error: "Invalid Rule ID" };

  try {
    const rule = await prisma.automation_rule.findUnique({
      where: { id: rId },
      include: { tenant: true }
    });
    if (!rule || !rule.tenant) throw new Error("Rule not found.");

    const channel = (rule as any).channel || (rule.email_template_name ? "Email" : "WhatsApp");

    // 🟢 Load the dictionary once for this trigger
    const dictionary = await getDictionary();

    const recentEvents = await prisma.events.findMany({
      where: { client_id: rule.tenant.id },
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    const normalizeET = (s: string) => s.toLowerCase().replace(/[_ ]+/g, " ").trim();
    const recentEvent = recentEvents.find(e => normalizeET(e.event_type) === normalizeET(rule.event_type)) || null;

    let payload: any = {
      name: "Test User",
      phone: customPhone || "919999999999",
      email: customEmail || "testuser@example.com",
      bill_date: new Date().toLocaleDateString('en-IN'),
      amount: "500", paid: "500", pending: "0",
      inv_link: "https://example.com/invoice",
      feedback_link: "https://example.com/feedback"
    };

    if (recentEvent && recentEvent.data) {
      try {
        const parsedData = typeof recentEvent.data === 'string' ? JSON.parse(recentEvent.data) : recentEvent.data;
        payload = { ...payload, ...parsedData };
        if (customEmail) payload.email = customEmail;
        if (customPhone) payload.phone = customPhone;
        if (!payload.email) payload.email = "testuser@example.com";
      } catch (e) {
        console.warn("Manual Test: Failed to parse recent event JSON");
      }
    }

    // 🟢 Branch-level identity overrides (takes precedence over master)
    let branchOverrideName: string | null = null;
    let branchOverridePhone: string | null = null;

    if (recentEvent?.branch_id) {
      const branchOverrides = await prisma.client_branches.findFirst({
        where: {
          client_id: rule.tenant.id,
          branch_id: String(recentEvent.branch_id),
        },
        select: { business_name: true, business_phone: true }
      });
      if (branchOverrides) {
        branchOverrideName = branchOverrides.business_name?.trim() || null;
        branchOverridePhone = branchOverrides.business_phone?.trim() || null;
      }
    }

    // business_name precedence: branch override > existing payload > event > tenant > ""
    if (branchOverrideName) {
      payload.business_name = branchOverrideName;
    } else {
      payload.business_name = payload.business_name || recentEvent?.business_name || (rule.tenant as any).business_name || "";
    }

    // business_phone precedence: branch override > existing payload > master admin user
    if (branchOverridePhone) {
      payload.business_phone = branchOverridePhone;
    } else if (!payload.business_phone) {
      const bizPhone = await getBusinessPhone(rule.tenant.id);
      if (bizPhone) payload.business_phone = bizPhone;
    }

    let rawPhone = String(payload.phone || "919999999999");
    let cleanedPhone = rawPhone.replace(/\D/g, '');
    let formattedPhone = cleanedPhone;
    if (cleanedPhone.length === 10) formattedPhone = `91${cleanedPhone}`;
    else if (cleanedPhone.length === 11 && cleanedPhone.startsWith("0")) formattedPhone = `91${cleanedPhone.substring(1)}`;

    let logs: string[] = [];

    // --- EMAIL ---
    if (channel === "Email" && rule.email_template_name) {
      if (!rule.tenant.brevo_api_key) logs.push("Brevo API Key is missing.");
      else {
        const emailTmpl = await prisma.email_template.findFirst({
          where: { tenant_id: rule.tenant.id, name: rule.email_template_name }
        });

        if (emailTmpl) {
          const emailMappings = JSON.parse(emailTmpl.mappings || "{}");
          const brevoParams: Record<string, any> = {};
          Object.keys(emailMappings).forEach(v => {
            brevoParams[v] = resolveVariable(emailMappings[v], payload, recentEvent || {}, dictionary);
          });

          const emailPayload = {
            templateId: Number(emailTmpl.template_id),
            to: [{ email: payload.email, name: payload.name || "Customer" }],
            params: brevoParams,
            sender: {
              email: rule.tenant.brevo_sender_email || "hello@yourbusiness.com",
              name: rule.tenant.brevo_sender_name || rule.tenant.business_name || "Your Business"
            }
          };

          const response = await fetch("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: { "Accept": "application/json", "Content-Type": "application/json", "api-key": rule.tenant.brevo_api_key },
            body: JSON.stringify(emailPayload)
          });
          const result = await response.json();

          if (response.ok && result.messageId) {
            logs.push("Email Sent Successfully!");
          } else {
            const errMsg = result.message || JSON.stringify(result);
            logs.push(`Brevo Error: ${errMsg}`);
            // 🟢 Surface in Errors Dashboard
            await prisma.automation_log.create({
              data: {
                tenant_id: rule.tenant.id,
                rule_id: rule.id,
                event_id: null,
                external_id: `manual_test_${Date.now()}`,
                status: `[EMAIL] Failed (Manual Test): ${errMsg}`,
              } as any,
            }).catch(e => console.warn("Failed to log manual test error:", e.message));
          }
        } else logs.push("Email Template not found.");
      }
    }
    // --- SMS ---
    else if (channel === "SMS" && (rule as any).sms_template_name) {
      const smsTmpl = await prisma.sms_template.findFirst({
        where: { tenant_id: rule.tenant.id, name: (rule as any).sms_template_name }
      });

      if (smsTmpl) {
        const mappings = JSON.parse(smsTmpl.mappings || "{}");
        let compiledSmsContent = smsTmpl.content;
        const smsMatches = compiledSmsContent.match(/{#[a-zA-Z0-9_]+#}/g) || [];

        smsMatches.forEach((match: string, i: number) => {
          const mappedKey = mappings[String(i + 1)];
          const resolvedVal = mappedKey ? resolveVariable(mappedKey, payload, recentEvent || {}, dictionary) : "";
          compiledSmsContent = compiledSmsContent.replace(match, resolvedVal);
        });

        const res = await testKaleyraSmsAction(String(rule.tenant.id), formattedPhone, compiledSmsContent, smsTmpl.dlt_id || undefined);
        if (res.success) {
          logs.push("SMS Sent Successfully!");
        } else {
          logs.push(`SMS Error: ${res.error}`);
          await prisma.automation_log.create({
            data: {
              tenant_id: rule.tenant.id,
              rule_id: rule.id,
              event_id: null,
              external_id: `manual_test_${Date.now()}`,
              status: `[SMS] Failed (Manual Test): ${res.error}`,
            } as any,
          }).catch(e => console.warn("Failed to log manual test error:", e.message));
        }
      } else logs.push("SMS Template not found.");
    }
    // --- WHATSAPP (Official or Unofficial) ---
    else if ((channel === "WhatsApp" || channel === "Unofficial WA") && rule.template_name) {

      // 🟢 FIX: tolerant lookup (exact → u_ prefix → strip u_), system fallback for U-WA
      const waTemplateData = await findWhatsAppTemplate(rule.tenant.id, rule.template_name as string, channel === "Unofficial WA");

      if (!waTemplateData) {
        const errMsg = "WhatsApp Template not found in Tenant or System DB.";
        logs.push(errMsg);
        await prisma.automation_log.create({
          data: {
            tenant_id: rule.tenant.id,
            rule_id: rule.id,
            event_id: null,
            external_id: `manual_test_${Date.now()}`,
            status: `[${channel === "Unofficial WA" ? "U-WA" : "O-WA"}] Failed (Manual Test): ${errMsg}`,
          } as any,
        }).catch(e => console.warn("Failed to log manual test error:", e.message));
      } else {
        const mappings = (typeof waTemplateData.mappings === 'string' ? JSON.parse(waTemplateData.mappings) : waTemplateData.mappings) || {} as Record<string, string>;
        const componentsJson = typeof waTemplateData.components === 'string' ? JSON.parse(waTemplateData.components) : waTemplateData.components;

        const counts = getTemplateVariableCounts(componentsJson as any[]);
        const headerParams = [];
        const bodyParams = [];

        // Split parameters into Header and Body components based on counts
        for (let k = 1; k <= counts.headerVars; k++) {
          const mappedKey = mappings[String(k)];
          const val = mappedKey ? resolveVariable(mappedKey, payload, recentEvent || {}, dictionary) : "-";
          headerParams.push({ type: "text", text: String(val) });
        }

        for (let k = counts.headerVars + 1; k <= counts.total; k++) {
          const mappedKey = mappings[String(k)];
          const val = mappedKey ? resolveVariable(mappedKey, payload, recentEvent || {}, dictionary) : "-";
          bodyParams.push({ type: "text", text: String(val) });
        }

        const compiledComponents = [];
        if (headerParams.length > 0) compiledComponents.push({ type: "header", parameters: headerParams });
        if (bodyParams.length > 0) compiledComponents.push({ type: "body", parameters: bodyParams });

        // Compile text for unofficial route
        const bodyComp = (componentsJson as any[]).find((c: any) => c.type === "BODY");
        const rawBodyTemplate = bodyComp?.text || "";
        const mappedDataForCompile = buildCompileData(payload, recentEvent || {}, mappings, componentsJson as any[], dictionary);
        const compiledTextString = compileWhatsAppMessage(rawBodyTemplate, mappings, { ...payload, ...mappedDataForCompile });

        const officialPayload = {
          name: waTemplateData.name,
          language: { code: waTemplateData.language || "en_US" },
          components: compiledComponents
        };

        if (channel === "Unofficial WA") {
          if (rule.tenant.wa_unofficial_status !== 'CONNECTED') {
            logs.push("Unofficial WA requested but device is UNLINKED.");
          } else {
            const result = await dispatchWhatsApp(rule.tenant, formattedPhone, compiledTextString, officialPayload, channel);
            if (result.success) {
              logs.push("Unofficial WhatsApp Sent Successfully!");
            } else {
              const errMsg = 'error' in result ? String(result.error) : 'Unknown error';
              logs.push(`Unofficial WA Error: ${errMsg}`);
              await prisma.automation_log.create({
                data: {
                  tenant_id: rule.tenant.id,
                  rule_id: rule.id,
                  event_id: null,
                  external_id: `manual_test_${Date.now()}`,
                  status: `[U-WA] Failed (Manual Test): ${errMsg}`,
                } as any,
              }).catch(e => console.warn("Failed to log manual test error:", e.message));
            }
          }
        } else if (channel === "WhatsApp") {
          const result = await dispatchWhatsApp(rule.tenant, formattedPhone, compiledTextString, officialPayload, channel);

          if (result.success) {
            logs.push("Official WhatsApp Sent Successfully!");
            // 🟢 FIXED: Do NOT update last_official_sent_at or clear the error here.
            // A manual test is just a probe and shouldn't take the client out of the defaulters list.
          } else {
            const errorMsg = 'error' in result ? String(result.error) : 'Unknown error';
            logs.push(`Official WA Error: ${errorMsg}`);
            // 🟢 FIXED: Hard-save the Meta error to the DB so the Defaulter panel updates instantly!
            await prisma.client.update({
              where: { id: rule.tenant.id },
              data: {
                last_official_error: errorMsg,
                last_official_error_at: new Date()
              }
            }).catch(() => null);
            // 🟢 Surface in Errors Dashboard
            await prisma.automation_log.create({
              data: {
                tenant_id: rule.tenant.id,
                rule_id: rule.id,
                event_id: null,
                external_id: `manual_test_${Date.now()}`,
                status: `[O-WA] Failed (Manual Test): ${errorMsg}`,
              } as any,
            }).catch(e => console.warn("Failed to log manual test error:", e.message));
          }
        }
      }
    }

    if (logs.length === 0) return { success: false, error: "No valid templates or channels assigned." };
    const hasSuccess = logs.some(l => l.includes("Successfully"));
    return { success: hasSuccess, error: hasSuccess ? logs.join(" | ") : logs.join(" | ") };

  } catch (error: any) {
    console.error("Manual Trigger Error:", error);
    return { success: false, error: error.message };
  }
}
// ============================================================================
// 4. MAIN PROCESSOR (Runs via Cron/Server Action for LIVE events)
// ============================================================================
export async function processTenantAutomation(tenantId: number) {
  const id = Number(tenantId);
  if (isNaN(id)) return { success: false, error: "Invalid Tenant ID" };

  const tenant = await prisma.tenant.findUnique({
    where: { id: id },
    include: { automation_rules: { where: { is_active: true } } }
  });
  const clientRecord = await prisma.client.findUnique({ where: { id: id } });

  if (!tenant || !clientRecord || !tenant.automation_rules || tenant.automation_rules.length === 0) return { success: true };

  // 🟢 Load the dictionary once for this processing run
  const dictionary = await getDictionary();

  const pendingEvents = await prisma.events.findMany({
    where: { client_id: id, status: { in: ["Pending", "received", "pending"] } },
    orderBy: { created_at: 'asc' }
  });

  if (pendingEvents.length === 0) return { success: true };
  console.log(`[${id}] 🚀 Processing ${pendingEvents.length} pending events...`);

  for (let i = 0; i < pendingEvents.length; i++) {
    const event = pendingEvents[i];
    const statusLogs: string[] = [];

    try {
      const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      const phoneNumber = payload.phone || payload.cont;
      const emailAddress = payload.email;

      // 🟢 Branch-level identity overrides (takes precedence over master)
      let branchOverrideName: string | null = null;
      let branchOverridePhone: string | null = null;

      if (event.branch_id) {
        const branchOverrides = await prisma.client_branches.findFirst({
          where: {
            client_id: id,
            branch_id: String(event.branch_id),
          },
          select: { business_name: true, business_phone: true }
        });
        if (branchOverrides) {
          branchOverrideName = branchOverrides.business_name?.trim() || null;
          branchOverridePhone = branchOverrides.business_phone?.trim() || null;
        }
      }

      // business_name precedence: branch override > existing payload > event snapshot > tenant > ""
      if (branchOverrideName) {
        payload.business_name = branchOverrideName;
      } else if (!payload.business_name) {
        payload.business_name = event.business_name || tenant.business_name || "";
      }

      // business_phone precedence: branch override > existing payload > master admin user
      if (branchOverridePhone) {
        payload.business_phone = branchOverridePhone;
      } else if (!payload.business_phone) {
        const bp = await getBusinessPhone(id);
        if (bp) payload.business_phone = bp;
      }

      const normalizedEventName = await normalizeEventName(event.event_type);
      const activeRulesForEvent = tenant.automation_rules.filter((r: any) =>
        r.event_type.toLowerCase() === normalizedEventName.toLowerCase()
      );

      if (activeRulesForEvent.length === 0) {
        console.log(`⏭️ Skipped: No active rule for '${normalizedEventName}' (Event ID: ${event.event_id})`);
        await prisma.events.update({ where: { event_id: event.event_id }, data: { status: "Skipped: No Rule" } });
        continue;
      }

      // Loop through EVERY rule matching this event
      for (const rule of activeRulesForEvent) {
        const channel = (rule as any).channel || (rule.email_template_name ? "Email" : "WhatsApp");

        // ---------------------------------------------
        // EXECUTE: EMAIL
        // ---------------------------------------------
        if (channel === "Email" && clientRecord.email_active && emailAddress && rule.email_template_name && tenant.brevo_api_key) {
          const emailTmpl = await prisma.email_template.findFirst({
            where: { tenant_id: id, name: rule.email_template_name }
          });

          if (emailTmpl) {
            const emailMappings = JSON.parse(emailTmpl.mappings || "{}");
            const brevoParams: Record<string, any> = {};
            Object.keys(emailMappings).forEach(v => {
              brevoParams[v] = resolveVariable(emailMappings[v], payload, event, dictionary);
            });

            const emailPayload = {
              templateId: Number(emailTmpl.template_id),
              to: [{ email: emailAddress, name: payload.name || "Customer" }],
              params: brevoParams
            };

            try {
              const emailResponse = await fetch("https://api.brevo.com/v3/smtp/email", {
                method: "POST",
                headers: { "Accept": "application/json", "Content-Type": "application/json", "api-key": tenant.brevo_api_key },
                body: JSON.stringify(emailPayload)
              });
              const result = await emailResponse.json();

              if (result.messageId) {
                statusLogs.push("Email Sent");
                payload.email_message_id = result.messageId;
              } else {
                statusLogs.push("Email Failed");
                console.error(`❌ Email API Error:`, result);
              }
            } catch (err) {
              statusLogs.push("Email Error");
            }
          }
        }

        // ---------------------------------------------
        // EXECUTE: SMS
        // ---------------------------------------------
        else if (channel === "SMS" && phoneNumber && (rule as any).sms_template_name) {
          let rawPhone = String(phoneNumber || "");
          let formattedPhone = rawPhone.replace(/\D/g, '');
          if (formattedPhone.length === 10) formattedPhone = `91${formattedPhone}`;
          else if (formattedPhone.length === 11 && formattedPhone.startsWith("0")) formattedPhone = `91${formattedPhone.substring(1)}`;

          const smsTmpl = await prisma.sms_template.findFirst({
            where: { tenant_id: id, name: (rule as any).sms_template_name }
          });

          if (smsTmpl) {
            const mappings = JSON.parse(smsTmpl.mappings || "{}");
            let compiledSmsContent = smsTmpl.content;
            const smsMatches = compiledSmsContent.match(/{#[a-zA-Z0-9_]+#}/g) || [];

            smsMatches.forEach((match: string, i: number) => {
              const mappedKey = mappings[String(i + 1)];
              const resolvedVal = mappedKey ? resolveVariable(mappedKey, payload, event, dictionary) : "";
              compiledSmsContent = compiledSmsContent.replace(match, resolvedVal);
            });

            payload.compiled_message = compiledSmsContent; // Store for logs

            const res = await testKaleyraSmsAction(String(id), formattedPhone, compiledSmsContent, smsTmpl.dlt_id || undefined);
            if (res.success) {
              statusLogs.push("SMS Sent");
              await prisma.automation_log.create({
                data: { tenant_id: id, rule_id: rule.id, event_id: event.event_id, external_id: `evt_${event.event_id}`, status: "SENT" }
              });
            } else {
              statusLogs.push("SMS Failed");
            }
          }
        }

        // ---------------------------------------------
        // EXECUTE: WHATSAPP (Official or Unofficial)
        // ---------------------------------------------
        else if ((channel === "WhatsApp" || channel === "Unofficial WA") && clientRecord.whatsapp_active && phoneNumber && rule.template_name) {
          // 🟢 FIX: tolerant lookup (exact → u_ prefix → strip u_), system fallback for U-WA
          const waTemplateData = await findWhatsAppTemplate(id, rule.template_name as string, channel === "Unofficial WA");

          if (waTemplateData && waTemplateData.components) {
            const componentsJson = typeof waTemplateData.components === 'string' ? JSON.parse(waTemplateData.components) : waTemplateData.components;
            const counts = getTemplateVariableCounts(componentsJson as any[]);
            const mappings = (typeof waTemplateData.mappings === 'string' ? JSON.parse(waTemplateData.mappings) : waTemplateData.mappings) || {} as Record<string, string>;

            const headerParams = [];
            const bodyParams = [];

            // 🟢 FIXED: Handle both Header and Body variables correctly
            for (let k = 1; k <= counts.headerVars; k++) {
              const mappedKey = mappings[String(k)];
              const val = mappedKey ? resolveVariable(mappedKey, payload, event, dictionary) : "-";
              headerParams.push({ type: "text", text: String(val) });
            }

            for (let k = counts.headerVars + 1; k <= counts.total; k++) {
              const mappedKey = mappings[String(k)];
              const val = mappedKey ? resolveVariable(mappedKey, payload, event, dictionary) : "-";
              bodyParams.push({ type: "text", text: String(val) });
            }

            const components = [];
            if (headerParams.length > 0) components.push({ type: "header", parameters: headerParams });
            if (bodyParams.length > 0) components.push({ type: "body", parameters: bodyParams });

            let rawPhone = String(phoneNumber || "");
            let formattedPhone = rawPhone.replace(/\D/g, '');
            if (formattedPhone.length === 10) formattedPhone = `91${formattedPhone}`;
            else if (formattedPhone.length === 11 && formattedPhone.startsWith("0")) formattedPhone = `91${formattedPhone.substring(1)}`;

            const bodyComp = (componentsJson as any[]).find((c: any) => c.type === "BODY");
            const headerComp = (componentsJson as any[]).find((c: any) => c.type === "HEADER" && c.format === "TEXT");
            const rawBodyTemplate = bodyComp?.text || "";
            // 🟢 FIXED: Inline compilation to ensure latest logic is used
            const mappedDataForCompile = buildCompileData(payload, event, mappings, componentsJson as any[], dictionary);

            let fullCompiledText = "";
            if (headerComp?.text) {
              let hText = headerComp.text;
              const hMatches = hText.match(/{{[0-9]+}}/g) || [];
              hMatches.forEach((m: string) => {
                const idx = m.replace(/[{}]/g, '');
                const mKey = mappings[idx];
                const val = mKey ? mappedDataForCompile[mKey] : "";
                hText = hText.replace(m, val || "");
              });
              fullCompiledText += "*" + hText + "*\n\n";
            }

            let bText = rawBodyTemplate;
            const bMatches = bText.match(/{{[0-9]+}}/g) || [];
            bMatches.forEach((m: string) => {
              const idx = m.replace(/[{}]/g, '');
              const mKey = mappings[idx];
              const val = mKey ? mappedDataForCompile[mKey] : "";
              bText = bText.replace(m, val || "");
            });
            fullCompiledText += bText;

            payload.compiled_message = fullCompiledText; // Store for logs

            const officialPayload = {
              name: waTemplateData.name,
              language: { code: waTemplateData.language || "en_US" },
              components: components
            };

            let result: any;

            if (channel === "Unofficial WA" || tenant.wa_unofficial_status === 'CONNECTED') {
              if (tenant.wa_unofficial_status !== 'CONNECTED') {
                statusLogs.push("Unofficial WA Skipped (Unlinked)");
                result = { success: false };
              } else {
                result = await dispatchWhatsApp(tenant, formattedPhone, fullCompiledText, officialPayload, channel);
                if (result.success) statusLogs.push("Unofficial WA Sent");
                else statusLogs.push("Unofficial WA Failed");
              }
            } else {
              result = await dispatchWhatsApp(tenant, formattedPhone, fullCompiledText, officialPayload, channel);
              if (result.success) statusLogs.push("Official WA Sent");
              else statusLogs.push("Official WA Failed");
            }

            if (result.success) {
              payload.wamid = 'messageId' in result ? result.messageId : (result.data?.messages?.[0]?.id ?? null);
              await prisma.automation_log.create({
                data: { tenant_id: id, rule_id: rule.id, event_id: event.event_id, external_id: `evt_${event.event_id}`, status: "SENT" }
              });
            }
          }
        }
      } // End of rule loop

      // E. UPDATE FINAL EVENT STATUS
      if (statusLogs.length === 0) {
        await prisma.events.update({
          where: { event_id: event.event_id },
          data: { status: "Skipped: Channels Off or Missing Contact Info" }
        });
      } else {
        await prisma.events.update({
          where: { event_id: event.event_id },
          data: {
            status: statusLogs.join(" & "),
            data: JSON.stringify(payload)
          }
        });
      }

    } catch (err: any) {
      console.error(`❌ Crash on Event ${event.event_id}:`, err.message);
      await prisma.events.update({
        where: { event_id: event.event_id },
        data: { status: `Failed: ${err.message}` }
      });
    }

    if (i < pendingEvents.length - 1) await delay(10000);
  }

  return { success: true };
}

// ============================================================================
// 5. GET AUTOMATIONS
// ============================================================================
export async function getClientAutomations(tenantId: number | string) {
  const id = Number(tenantId);
  if (isNaN(id)) return [];
  try {
    return await prisma.automation_rule.findMany({
      where: { tenant_id: id },
      include: { logs: { take: 5, orderBy: { created_at: 'desc' } } },
      orderBy: { id: "desc" },
    });
  } catch (error) {
    return [];
  }
}

// ============================================================================
// 6. SAVE AUTOMATION
// ============================================================================
export async function saveAutomationAction(tenantId: number | string, formData: FormData) {
  await requireWriteAccess();
  const id = Number(tenantId);
  if (isNaN(id)) return { error: "Invalid Tenant ID" };

  try {
    const eventType = formData.get("eventType") as string || formData.get("event_type") as string;
    const channel = formData.get("channel") as string;
    const waTemplate = formData.get("templateName") as string || formData.get("template_name") as string;
    const emailTemplate = formData.get("emailTemplateName") as string || formData.get("email_template_name") as string;
    const smsTemplate = formData.get("smsTemplateName") as string || formData.get("sms_template_name") as string;

    const delayValue = parseInt((formData.get("delayValue") || formData.get("delay_value") || "0").toString());
    const delayUnit = (formData.get("delayUnit") || formData.get("delay_unit") || "Minutes").toString();
    const delayType = (formData.get("delayType") || formData.get("delay_type") || "After").toString();
    const scheduledTime = (formData.get("scheduledTime") || formData.get("scheduled_time") || "").toString() || null;

    const copiedFrom = formData.get("copied_from_tenant");
    const copiedAt = formData.get("copied_at");

    await prisma.automation_rule.create({
      data: {
        tenant_id: id,
        event_type: eventType,
        channel: channel || null,
        template_name: waTemplate || null,
        email_template_name: emailTemplate || null,
        sms_template_name: smsTemplate || null,
        delay_value: delayValue,
        delay_unit: delayUnit,
        delay_type: delayType,
        scheduled_time: scheduledTime,
        is_active: true,
        copied_from_tenant: copiedFrom ? Number(copiedFrom) : null,
        copied_at: copiedAt ? new Date(copiedAt as string) : null,
      } as any,
    });

    revalidatePath(`/admin/clients/${id}/automation`);
    return { error: null };
  } catch (error: any) {
    console.error("Save Automation Error:", error);
    return { error: "Failed to save rule." };
  }
}

// ============================================================================
// 7. DELETE AUTOMATION
// ============================================================================
export async function deleteAutomationAction(ruleId: number | string, tenantId: number | string) {
  await requireWriteAccess();
  const rId = Number(ruleId);
  const tId = Number(tenantId);
  if (isNaN(rId) || isNaN(tId)) return { success: false, error: "Invalid ID" };

  try {
    await prisma.automation_log.deleteMany({ where: { rule_id: rId } });
    await prisma.automation_rule.delete({ where: { id: rId } });

    revalidatePath(`/admin/clients/${tId}/automation`);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: "Failed to delete logic." };
  }
}

// ============================================================================
// CANONICAL EVENT LIST — single source of truth, mirrors mapEventTypeToAction
// Add new events HERE and they auto-appear in DB + frontend on next page load
// ============================================================================
const CANONICAL_EVENTS = [
  { event_label: "Birthday", event_key: "birthday_client" },
  { event_label: "Anniversary", event_key: "anniversary_clients" },
  { event_label: "Service reminder", event_key: "service_reminders" },
  { event_label: "Missed appointment", event_key: "missed_appointments" },
  { event_label: "Package expiry", event_key: "package_expiry" },
  { event_label: "Membership expiry", event_key: "membership_expiry" },
  { event_label: "Renewal", event_key: "renewal_reminder" },
  { event_label: "Renewal reminder", event_key: "renewal_reminder" },
  { event_label: "Gym renewal reminder", event_key: "renewal_reminder" },
  { event_label: "Renewal final", event_key: "renewal_final" },
  { event_label: "Pending payment", event_key: "pending_payment_reminder" },
  // { event_label: "Day end report", event_key: "day_end_report" },
  { event_label: "Appointment Confirmation 1", event_key: "appointment_confirmation_1" },
  { event_label: "Appointment reminder", event_key: "appointment_reminder" },
  { event_label: "Vaccination reminder", event_key: "vaccination_reminder" },
  { event_label: "Provider reminder", event_key: "provider_reminder" },
  { event_label: "Day End Report", event_key: "dayend_report" },
  { event_label: "Client List", event_key: "client_list" },
  { event_label: "Enquiry", event_key: "enquiry" }

];

// ============================================================================
// EVENTS THAT REQUIRE CLIENT-SIDE (PHP) CRON JOBS
// ----------------------------------------------------------------------------
// These events depend on pre-computed state that must be calculated by a
// scheduled task on the CLIENT'S CRM SERVER (e.g. marking appointments as
// "missed" after their scheduled time, generating day-end aggregates, etc).
// If the client's developer hasn't set up the matching PHP cron, our system
// will fetch and return ZERO results — silently, with no error.
// ============================================================================
const CONCURRENT_CRON_REQUIRED_EVENTS = new Set([
  "Missed appointment",
  "Day end report",
  "Renewal reminder",
  "Gym renewal reminder",
  "Renewal final",
  "Renewal",
  "Service reminder",
  "Pending payment",
  "Pending payment reminder",
  "Appointment reminder",
  "Appointment Confirmation 1",
  "Appointment Confirmation 1 ",  // trailing-space variant
  "Vaccination reminder",
  "Vaccination Reminder",
  "Provider reminder",
  "Provider Reminder",
  "Expiry reminderxx",
  "Day end report",
  "dayend_report",
  "Client List",
  "client_list",
  "Enquiry",
  "enquiry"
]);

// Server action: returns the list of events that need concurrent cron
export async function getConcurrentCronEvents(): Promise<string[]> {
  return Array.from(CONCURRENT_CRON_REQUIRED_EVENTS);
}

// ============================================================================
// 8. GET MASTER EVENTS (auto-seeds missing canonical events on every call)
// ============================================================================
export async function getMasterEventsAction() {
  try {
    // Step 1: fetch all currently active labels from DB
    const existing = await prisma.master_events.findMany({
      where: { is_active: true },
      select: { event_label: true },
    });

    const existingLabels = new Set(existing.map((e: any) => e.event_label));

    // Step 2: find canonical events not yet in DB
    const missing = CANONICAL_EVENTS.filter(e => !existingLabels.has(e.event_label));

    // Step 3: insert missing ones automatically — no manual SQL ever needed
    if (missing.length > 0) {
      await prisma.master_events.createMany({
        data: missing.map(e => ({
          event_label: e.event_label,
          event_key: e.event_key,
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        })),
        skipDuplicates: true,
      });
      console.log(
        `✅ Auto-seeded ${missing.length} missing master event(s): `,
        missing.map(e => e.event_label).join(", ")
      );
    }

    // Step 4: return full list, deduplicated by label to prevent UI duplicates
    const allEvents = await prisma.master_events.findMany({
      where: { is_active: true },
      orderBy: { event_label: "asc" },
    });

    const uniqueEvents: any[] = [];
    const seen = new Set<string>();

    for (const evt of allEvents) {
      const lowerLabel = evt.event_label.toLowerCase();
      if (!seen.has(lowerLabel)) {
        seen.add(lowerLabel);
        uniqueEvents.push(evt);
      }
    }

    return uniqueEvents;

  } catch (error) {
    console.error("Get Master Events Error:", error);
    return [];
  }
}

// ============================================================================
// 9. GET CLIENT INDUSTRY
// ============================================================================
export async function getClientIndustry(clientId: number | string) {
  const id = Number(clientId);
  if (isNaN(id)) return { success: false, error: "Invalid ID" };

  try {
    const branch = await prisma.client_branches.findFirst({
      where: { client_id: id },
      select: { business_type: true }
    });
    return { success: true, industry: branch?.business_type || "General" };
  } catch (error) {
    return { success: false, error: "Failed to fetch industry." };
  }
}
export async function importIndustryAutomations(
  clientId: number | string,
  industry: string,
  channels: string[]
) {
  await requireWriteAccess();
  const id = Number(clientId);
  if (isNaN(id)) return { success: false, error: "Invalid ID" };

  try {
    // Fetch ALL rules for this industry (WhatsApp + all selected channels)
    // We always fetch WhatsApp too so we can remap if needed
    const fetchChannels = [...new Set([...channels, "WhatsApp"])];

    const masterClientMap: Record<string, number> = {
      "Gym": 14,
      "Salon": 11,
      "Aesthetic Clinic": 10,
      "Pet Clinic": 12,
      "Car Detailing": 13
    };

    const masterClientId = masterClientMap[industry];

    if (!masterClientId) {
      return { success: false, error: `No master client configured for industry: ${industry}` };
    }

    const standardRules = await prisma.automation_rule.findMany({
      where: {
        tenant_id: masterClientId,
        channel: { in: fetchChannels }
      }
    });

    // Build a map: event_type → { channel → rule }
    // This eliminates all duplicate/collision issues
    const ruleMap = new Map<string, Map<string, any>>();

    for (const rule of standardRules) {
      const eventType = rule.event_type as string;
      const channel = rule.channel as string;
      if (!ruleMap.has(eventType)) {
        ruleMap.set(eventType, new Map());
      }
      ruleMap.get(eventType)!.set(channel, rule);
    }

    // Now build finalRules cleanly — one rule per (event_type, targetChannel)
    const finalRules: any[] = [];

    for (const targetChannel of channels) {
      for (const [eventType, channelMap] of ruleMap) {
        if (targetChannel === "Unofficial WA") {
          // Prefer a dedicated Unofficial WA rule; fall back to remapping WhatsApp
          const unofficialRule = channelMap.get("Unofficial WA");
          const waRule = channelMap.get("WhatsApp");

          if (unofficialRule) {
            finalRules.push(unofficialRule);
          } else if (waRule) {
            // Remap WhatsApp → Unofficial WA
            finalRules.push({ ...waRule, channel: "Unofficial WA" });
          }
        } else {
          // For WhatsApp, Email, SMS — just take the direct rule if it exists
          const rule = channelMap.get(targetChannel);
          if (rule) finalRules.push(rule);
        }
      }
    }

    if (finalRules.length === 0) {
      return { success: false, error: `No standard rules found for industry: ${industry}` };
    }

    // Fetch existing rules to avoid duplicates
    const existingRules = await prisma.automation_rule.findMany({
      where: { tenant_id: id },
      select: { event_type: true, channel: true }
    });
    const existingSet = new Set(existingRules.map(er => `${er.event_type}__${er.channel}`));

    let imported = 0;
    let skippedDuplicates = 0;
    let skippedTemplates: string[] = [];

    for (const rule of finalRules) {
      const key = `${rule.event_type}__${rule.channel}`;

      if (existingSet.has(key)) {
        skippedDuplicates++;
        continue;
      }

      // Auto-map template if found
      if (rule.channel === "WhatsApp" || rule.channel === "Unofficial WA") {
        const matchingTmpl = await prisma.whatsapp_template.findFirst({
          where: { tenant_id: id, name: rule.template_name || "" }
        });
        if (matchingTmpl) {
          if (matchingTmpl.is_mapped === 0 || !matchingTmpl.mappings || JSON.stringify(matchingTmpl.mappings) === "{}") {
            await prisma.whatsapp_template.update({
              where: { id: matchingTmpl.id },
              data: { mappings: (rule as any).mappings, is_mapped: 1 }
            });
          }
        }
        // For Unofficial WA, missing template is fine (system templates or user adds later)
        // For Official WA, also importing regardless — user sees blank and picks manually
      } else if (rule.channel === "Email") {
        const matchingTmpl = await prisma.email_template.findFirst({
          where: { tenant_id: id, name: rule.template_name || "" }
        });
        if (matchingTmpl?.is_mapped === 0) {
          await prisma.email_template.update({
            where: { id: matchingTmpl.id },
            data: { mappings: JSON.stringify((rule as any).mappings), is_mapped: 1 }
          });
        }
      } else if (rule.channel === "SMS") {
        const matchingTmpl = await prisma.sms_template.findFirst({
          where: { tenant_id: id, name: rule.template_name || "" }
        });
        if (matchingTmpl?.is_mapped === 0) {
          await prisma.sms_template.update({
            where: { id: matchingTmpl.id },
            data: { mappings: JSON.stringify((rule as any).mappings), is_mapped: 1 }
          });
        }
      }

      await prisma.automation_rule.create({
        data: {
          tenant_id: id,
          event_type: rule.event_type,
          channel: rule.channel,
          template_name: (rule.channel === "WhatsApp" || rule.channel === "Unofficial WA") ? rule.template_name : null,
          email_template_name: rule.channel === "Email" ? rule.template_name : null,
          sms_template_name: rule.channel === "SMS" ? rule.template_name : null,
          delay_value: rule.delay_value,
          delay_unit: rule.delay_unit,
          delay_type: rule.delay_type,
          is_active: rule.is_active,
          ...(rule.scheduled_time ? { scheduled_time: rule.scheduled_time } : {}),
          copied_from_tenant: masterClientId,    // ← add
          copied_at: new Date(),
        }
      });

      existingSet.add(key); // prevent within-batch duplicates
      imported++;
    }

    revalidatePath(`/admin/clients/${id}/automation`);

    return {
      success: true,
      imported,
      skippedDuplicates,
      skippedTemplates,
      message: `Imported ${imported} rules. Skipped ${skippedDuplicates} duplicates.`
    };
  } catch (error: any) {
    console.error("Import Error:", error);
    return { success: false, error: "Failed to import industry rules." };
  }
}

// ============================================================================
// 11. TRIGGER SPECIAL EVENTS MANUALLY
// ============================================================================
export async function triggerSpecialEventManualAction(clientId: number | string, eventTypes: string[]) {
  await requireWriteAccess();
  const id = Number(clientId);
  if (isNaN(id)) return { success: false, error: "Invalid Client ID" };

  try {
    const branches = await prisma.client_branches.findMany({
      where: { client_id: id }
    });

    if (branches.length === 0) return { success: false, error: `No branches found for Client ${id}` };

    let totalQueued = 0;
    let logs: string[] = [];

    for (const branch of branches) {
      if (!branch.token || !branch.website_url || !branch.branch_id) {
        logs.push(`⚠️ Skipping branch ${branch.branch_id}: Missing token, website_url, or branch_id.`);
        continue;
      }

      const rules = await prisma.automation_rule.findMany({
        where: {
          tenant_id: id,
          event_type: { in: eventTypes },
          is_active: true
        }
      });

      if (rules.length === 0) {
        logs.push(`⚠️ No active rules found for selected events for Client ${id}`);
        continue;
      }

      const cleanBaseUrl = branch.website_url.replace(/\/$/, "");
      const apiUrl = `${cleanBaseUrl}/automation/special_events.php`;

      for (const rule of rules) {
        // Time Math
        let timeOffsetMs = 0;
        const value = Math.abs(rule.delay_value);

        if (rule.delay_type === "After") {
          if (rule.delay_unit === "Days") timeOffsetMs = -value * 24 * 60 * 60 * 1000;
          else if (rule.delay_unit === "Hours") timeOffsetMs = -value * 60 * 60 * 1000;
          else if (rule.delay_unit === "Minutes") timeOffsetMs = -value * 60 * 1000;
        } else {
          if (rule.delay_unit === "Days") timeOffsetMs = value * 24 * 60 * 60 * 1000;
          else if (rule.delay_unit === "Hours") timeOffsetMs = value * 60 * 60 * 1000;
          else if (rule.delay_unit === "Minutes") timeOffsetMs = value * 60 * 1000;
        }

        const targetDate = new Date(Date.now() + timeOffsetMs);
        const dateString = targetDate.toISOString().split('T')[0];
        const timeString = `${targetDate.getHours().toString().padStart(2, '0')}:00`;

        // Map event type to action
        let action = '';
        if (rule.event_type === 'Birthday' || rule.event_type === 'birthday_client') action = 'birthday_clients';
        else if (rule.event_type === 'Anniversary' || rule.event_type === 'anniversary_clients') action = 'anniversary_clients';
        else if (rule.event_type === 'Service reminder') action = 'service_reminders';
        else if (rule.event_type === 'Missed appointment') action = 'missed_appointments';
        else if (rule.event_type === 'Package expiry') action = 'package_expiry';
        else if (rule.event_type === 'Membership expiry') action = 'membership_expiry';
        else if (rule.event_type === 'Expiry reminderxx') action = 'expiry_reminderxx';
        // else if (rule.event_type === 'Day end report') action = 'day_end_report';
        else if (rule.event_type === 'Appointment Confirmation 1' || rule.event_type === 'Appointment Confirmation 1 ') action = 'appointment_confirmation_1';
        else if (rule.event_type === 'Gym renewal reminder' || rule.event_type === 'Renewal' || rule.event_type === 'Renewal reminder') action = 'renewal_reminder';
        else if (rule.event_type === 'Renewal final') action = 'renewal_final';
        else if (rule.event_type === 'Pending payment') action = 'pending_payment';
        else if (rule.event_type === 'Vaccination reminder' || rule.event_type === 'Vaccination Reminder') action = 'vaccination_reminder';
        else if (rule.event_type === 'Provider reminder' || rule.event_type === 'Provider Reminder') action = 'provider_reminder';
        else if (rule.event_type === 'Day End Report' || rule.event_type === 'Day End Report') action = 'dayend_report';
        else if (rule.event_type === 'Client List' || rule.event_type === 'client_list') action = 'client_list';
        else if (rule.event_type === 'Enquiry' || rule.event_type === 'enquiry') action = 'enquiry';

        if (!action) continue;

        const formData = new URLSearchParams();
        formData.append('action', action);
        formData.append('branch_id', branch.branch_id.toString());
        formData.append('token', branch.token);
        formData.append('date', dateString);
        formData.append('time', timeString);

        const response = await fetch(apiUrl, {
          method: 'POST',
          body: formData,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        const responseText = await response.text();
        let result;
        try {
          result = JSON.parse(responseText);
        } catch (e) {
          logs.push(`⚠️ API Error for ${action}: Non-JSON response.`);
          continue;
        }

        if (result.status === 'success' && result.data && result.data.length > 0) {
          for (const eventData of result.data) {
            let mappedEventType = '';
            if (action === 'birthday_clients') mappedEventType = 'Birthday';
            else if (action === 'anniversary_clients') mappedEventType = 'Anniversary';
            else if (action === 'service_reminders') mappedEventType = 'Service reminder';
            else if (action === 'missed_appointments') mappedEventType = 'Missed appointment';
            else if (action === 'package_expiry') mappedEventType = 'Package expiry';
            else if (action === 'membership_expiry') mappedEventType = 'Membership expiry';
            else if (action === 'expiry_reminderxx') mappedEventType = 'Expiry reminderxx';
            else if (action === 'day_end_report') mappedEventType = 'Day end report';
            else if (action === 'appointment_confirmation_1') mappedEventType = 'Appointment Confirmation 1';
            else if (action === 'renewal_reminder') mappedEventType = eventData.event_type || 'Gym renewal reminder';
            else if (action === 'renewal_final') mappedEventType = 'Renewal final';
            else if (action === 'pending_payment') mappedEventType = 'Pending payment';
            else if (action === 'vaccination_reminder') mappedEventType = 'Vaccination Reminder';
            else if (action === 'provider_reminder') mappedEventType = 'Provider Reminder';
            else if (action === 'dayend_report') mappedEventType = 'Day End Report';
            else if (action === 'client_list') mappedEventType = 'Client List';
            else if (action === 'enquiry') mappedEventType = 'Enquiry';

            if (!mappedEventType) continue;

            const startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);

            // 🟢 FIXED DEDUP — record-level, not phone-level
            const rawRecord = eventData.data || eventData;
            const recordId = rawRecord.id || rawRecord.bill_id || rawRecord.member_id || rawRecord.appointment_id || "";
            const phone = rawRecord.phone || "";
            const personName = rawRecord.name || rawRecord.client_name || "";

            const identity = recordId ? `id:${recordId}` : (phone || personName ? `pn:${phone}|${personName}` : "");
            const dedupKey = identity ? `manual|${identity}` : "";

            if (dedupKey) {
              const existingEvent = await prisma.events.findFirst({
                where: {
                  client_id: id,
                  event_type: mappedEventType,
                  created_at: { gte: startOfDay },
                  data: { contains: `"dedup_key":"${dedupKey}"` }
                }
              });
              if (existingEvent) continue;
            }


            const newEvent = await prisma.events.create({
              data: {
                client_id: id,
                branch_id: parseInt(branch.branch_id.toString() || "0"),
                event_type: mappedEventType,
                data: JSON.stringify({
                  ...(eventData.data || eventData),
                  trigger_type: "manual",
                  dedup_key: dedupKey
                }),

                payload: JSON.stringify({
                  action,
                  branch_id: branch.branch_id.toString(),
                  token: branch.token,
                  date: dateString,
                  time: timeString
                }),
                business_type: eventData.business_type || "Unknown",
                business_name: eventData.business_name || "Unknown",
                crm_link: eventData.crm_link || branch.website_url,
                status: "Pending",
                created_at: new Date(),
                updated_at: new Date(),
              }
            });

            await eventQueue.add("process-event", { eventId: newEvent.event_id }, { delay: 0 });
            totalQueued++;
          }
        }
      }
    }

    return { success: true, message: `Successfully queued ${totalQueued} new events.`, logs };

  } catch (error: any) {
    console.error("Manual special event trigger error:", error);
    return { success: false, error: error.message };
  }
}

// 🟢 Manual trigger for a single specific Automation Rule
// Sweeps every hourly window from 01:00 up to (current_hour + 1) and reports
// granular results so users can self-diagnose problems.
export async function triggerSingleRuleCronAction(clientId: string, ruleId: string) {
  await requireWriteAccess();
  try {
    const rule = await prisma.automation_rule.findUnique({
      where: { id: parseInt(ruleId) }
    });
    if (!rule) {
      return { success: false, error: "Automation rule not found. It may have been deleted." };
    }

    const branch = await prisma.client_branches.findFirst({
      where: { client_id: parseInt(clientId) }
    });
    if (!branch) {
      return { success: false, error: "No branch configured for this client. Contact support to set one up." };
    }
    if (!branch.website_url) {
      return { success: false, error: "This branch has no CRM website URL configured. Add it in Client Settings before syncing." };
    }
    if (!branch.token) {
      return { success: false, error: "This branch has no CRM token configured. Reconnect the CRM from Client Settings." };
    }

    // 1. Resolve Action Name
    const eType = rule.event_type;
    const eKey = eType.trim().toLowerCase();   // 🟢

    let action = '';
    if (eKey === 'birthday' || eKey === 'birthday_client') action = 'birthday_clients';
    else if (eKey === 'anniversary' || eKey === 'anniversary_clients') action = 'anniversary_clients';
    else if (eKey === 'service reminder') action = 'service_reminders';
    else if (eKey === 'missed appointment') action = 'missed_appointments';
    else if (eKey === 'package expiry') action = 'package_expiry';
    else if (eKey === 'membership expiry') action = 'membership_expiry';
    else if (eKey === 'expiry reminderxx') action = 'expiry_reminderxx';
    else if (eKey === 'day end report' || eKey === 'dayend_report' || eKey === 'day end report') action = 'dayend_report';  // 🟢 both casings → dayend_report
    else if (eKey === 'appointment confirmation 1') action = 'appointment_confirmation_1';
    else if (eKey === 'gym renewal reminder' || eKey === 'renewal' || eKey === 'renewal reminder') action = 'renewal_reminder';
    else if (eKey === 'renewal final') action = 'renewal_final';
    else if (eKey === 'pending payment' || eKey === 'pending payment reminder' || eKey === 'pending_payment_reminder') action = 'pending_payment_reminder';
    else if (eKey === 'vaccination reminder') action = 'vaccination_reminder';
    else if (eKey === 'provider reminder') action = 'provider_reminder';
    else if (eKey === 'client list') action = 'client_list';
    else if (eKey === 'enquiry') action = 'enquiry';


    if (!action) {
      return {
        success: false,
        error: `Event type "${eType}" isn't connected to any CRM action. This rule can't be synced — contact support to add it to the dispatch table.`
      };
    }

    const now = new Date();
    const dateString = now.toISOString().split('T')[0];
    const currentHour = now.getHours();
    const lastHourToQuery = Math.min(currentHour + 1, 23);

    const cleanBaseUrl = branch.website_url.replace(/\/$/, "");
    const apiUrl = `${cleanBaseUrl}/automation/special_events.php`;

    let totalDiscovered = 0;
    let addedCount = 0;
    let alreadySentCount = 0;
    let dbFailures = 0;
    const failedHours: string[] = [];      // hours that returned bad responses
    const crmErrors = new Set<string>();    // unique error messages from PHP
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    // 2. Sweep every hour bucket
    for (let h = 1; h <= lastHourToQuery; h++) {
      const timeString = `${h.toString().padStart(2, '0')}:00`;

      const formData = new URLSearchParams();
      formData.append('action', action);
      formData.append('branch_id', branch.branch_id?.toString() || "0");
      formData.append('token', branch.token);
      formData.append('date', dateString);
      formData.append('time', timeString);

      let response: Response;
      try {
        response = await fetch(apiUrl, {
          method: 'POST',
          body: formData,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(15_000)  // 15s timeout per call
        });
      } catch (err: any) {
        // Network failure, DNS, timeout, etc.
        failedHours.push(timeString);
        if (err.name === 'TimeoutError' || err.name === 'AbortError') {
          crmErrors.add(`timeout after 15s`);
        } else {
          crmErrors.add(err.message || 'connection failed');
        }
        continue;
      }

      // HTTP-level errors (500, 404, etc.)
      if (!response.ok) {
        failedHours.push(timeString);
        crmErrors.add(`HTTP ${response.status} ${response.statusText}`);
        continue;
      }

      const responseText = await response.text();
      let result: any;
      try {
        result = JSON.parse(responseText);
      } catch {
        failedHours.push(timeString);
        // Show first 100 chars of the bad response so support can debug
        const preview = responseText.substring(0, 100).replace(/\s+/g, ' ').trim();
        crmErrors.add(`non-JSON response: "${preview}..."`);
        continue;
      }

      // PHP explicitly reported an error
      if (result.status && result.status !== 'success') {
        failedHours.push(timeString);
        crmErrors.add(`CRM error: ${result.message || result.error || 'unknown'}`);
        continue;
      }

      if (!Array.isArray(result.data) || result.data.length === 0) {
        continue;  // genuinely no events in this hour — not an error
      }

      totalDiscovered += result.data.length;

      for (const eventData of result.data) {
        // 🟢 FIXED DEDUP — record-level, not phone-level.
        // Same phone (owner copies!) no longer collapses distinct records.
        const rawRecord = eventData.data || eventData;
        const recordId = rawRecord.id || rawRecord.bill_id || rawRecord.member_id || rawRecord.appointment_id || "";
        const phone = rawRecord.phone || "";
        const personName = rawRecord.name || rawRecord.client_name || "";

        const identity = recordId ? `id:${recordId}` : (phone || personName ? `pn:${phone}|${personName}` : "");
        const dedupKey = identity ? `r${rule.id}|${identity}` : "";

        if (dedupKey) {
          const existing = await prisma.events.findFirst({
            where: {
              client_id: branch.client_id,
              event_type: rule.event_type,
              created_at: { gte: startOfDay },
              data: { contains: `"dedup_key":"${dedupKey}"` }
            }
          });
          if (existing) {
            alreadySentCount++;
            continue;
          }
        }

        try {
          const newEvent = await prisma.events.create({
            data: {
              client_id: branch.client_id,
              branch_id: parseInt(branch.branch_id?.toString() || "0"),
              event_type: rule.event_type,
              data: JSON.stringify({
                ...(eventData.data || eventData),
                trigger_type: "manual_sync",
                rule_id: rule.id,
                dedup_key: dedupKey
              }),

              business_type: eventData.business_type || branch.business_type || "Unknown",
              business_name: eventData.business_name || "Unknown",
              crm_link: eventData.crm_link || branch.website_url,
              status: "Pending",
            }
          });

          await eventQueue.add("process-event", { eventId: newEvent.event_id });
          addedCount++;
        } catch (dbErr: any) {
          dbFailures++;
          console.error(`Sync: failed to queue event for ${phone}:`, dbErr.message);
        }
      }
    }

    // 3. Build a structured response that explains EXACTLY what happened
    const totalHours = lastHourToQuery;

    // CASE A: every hour failed — CRM is broken
    if (failedHours.length === totalHours) {
      const errSummary = Array.from(crmErrors).join('; ');
      const fullError = `Couldn't reach your CRM. Tried ${totalHours} times, all failed. Reason: ${errSummary}.`;
      await prisma.automation_log.create({
        data: {
          tenant_id: branch.client_id,
          rule_id: rule.id,
          event_id: null,
          external_id: `manual_sync_${Date.now()}`,
          status: `[SYNC] Failed (Manual Sync): ${fullError}`,
        } as any,
      }).catch(e => console.warn("Failed to log sync error:", e.message));
      return { success: false, error: `${fullError} Check that ${cleanBaseUrl} is online.` };
    }

    // CASE B: nothing found, but the CRM did respond — genuinely no events
    if (totalDiscovered === 0 && failedHours.length === 0) {
      return {
        success: false,
        error: `No "${eType}" events found in today's data (checked ${totalHours} hourly windows from 01:00 to ${lastHourToQuery.toString().padStart(2, '0')}:00). If you expected results, verify the data exists in your CRM.`
      };
    }

    // CASE C: success, with optional warnings
    const parts: string[] = [];
    parts.push(`Found ${totalDiscovered} ${eType} record${totalDiscovered === 1 ? '' : 's'} today.`);

    if (addedCount > 0) {
      parts.push(`Queued ${addedCount} new message${addedCount === 1 ? '' : 's'}.`);
    }
    if (alreadySentCount > 0) {
      parts.push(`${alreadySentCount} already sent earlier.`);
    }
    if (dbFailures > 0) {
      parts.push(`⚠ ${dbFailures} failed to queue (database issue).`);
    }
    if (failedHours.length > 0) {
      const errSummary = Array.from(crmErrors).join('; ');
      parts.push(`⚠ ${failedHours.length}/${totalHours} hourly checks failed (${errSummary}).`);
    }

    return {
      success: addedCount > 0 || alreadySentCount > 0,
      message: parts.join(' '),
    };

  } catch (e: any) {
    return {
      success: false,
      error: `Unexpected error: ${e.message}. If this keeps happening, contact support with this exact message.`
    };
  }
}

// ============================================================================
//  getTestPreviewAction — FIXED (v2)
//
//  TWO fixes vs the original:
//
//  FIX 1 — TEMPLATE LOOKUP (the real cause of the package_expiry ✗):
//    The rule's template_name is often "renewal_final", but the client's
//    actual mapped copy is stored as "u_renewal_final" (the u_ prefix used for
//    Unofficial WA copies). The old code, not finding "renewal_final" for the
//    tenant, fell straight back to the SYSTEM template — whose mapping still
//    says package_expiry. So you saw package_expiry no matter what you fixed.
//    Now: if the exact name misses, we try the "u_" prefixed client copy AND
//    the de-prefixed name BEFORE any system fallback.
//
//  FIX 2 — DICTIONARY WALK:
//    Resolves each {{n}} via industry_variables (master_key + aliases vs
//    payload), exactly like the live worker. Makes package_expiry →
//    package_end_date → end_date work even without per-template remapping.
//
//  Resolution order for each {{n}}:
//    a) direct payload key
//    b) case-insensitive payload key
//    b½) DICTIONARY WALK (master_key + all aliases vs payload)
//    c) old hardcoded resolveVariable() fallback
// ============================================================================
export async function getTestPreviewAction(ruleId: number | string) {
  const rId = Number(ruleId);
  if (isNaN(rId)) return { success: false, error: "Invalid Rule ID" };

  try {
    const rule = await prisma.automation_rule.findUnique({
      where: { id: rId },
      include: { tenant: true },
    });
    if (!rule || !rule.tenant) return { success: false, error: "Rule not found" };

    const channel =
      (rule as any).channel ||
      (rule.email_template_name ? "Email" : "WhatsApp");
    const templateName =
      rule.template_name ||
      (rule as any).email_template_name ||
      (rule as any).sms_template_name ||
      "";

    // ── 1. Find last event matching this rule's event type ────────────────
    const normalizeET = (s: string) =>
      s.toLowerCase().replace(/[^a-z0-9]/g, "");

    const ruleNorm = normalizeET(rule.event_type);

    const recentEvents = await prisma.events.findMany({
      where: { client_id: rule.tenant.id },
      orderBy: { created_at: "desc" },
      take: 200,
    });

    const lastEvent =
      recentEvents.find((e) => normalizeET(e.event_type) === ruleNorm) || null;

    // ── 2. Parse the real event payload ───────────────────────────────────
    let eventPayload: Record<string, any> = {};
    if (lastEvent?.data) {
      try {
        eventPayload =
          typeof lastEvent.data === "string"
            ? JSON.parse(lastEvent.data)
            : (lastEvent.data as any);
      } catch { }
    }

    // ── 3. Build enriched payload (event data + tenant context) ───────────
    const tenantName =
      (rule.tenant as any).business_name ||
      (rule.tenant as any).name ||
      "";

    const payload: Record<string, any> = {
      business_name: tenantName,
      bussiness_name: tenantName,
      system_name: tenantName,

      client_name: eventPayload.client_name || eventPayload.name || "",
      name: eventPayload.name || eventPayload.client_name || "",
      paid_amount: eventPayload.paid_amount || eventPayload.paid || "",
      bill_amount: eventPayload.bill_amount || eventPayload.amount || eventPayload.paid || "",
      pending_amount: String(eventPayload.pending_amount ?? eventPayload.pending ?? ""),
      pending: String(eventPayload.pending ?? ""),

      ...eventPayload,
    };

    payload.business_name = payload.business_name || lastEvent?.business_name || tenantName;
    const bizPhone = await getBusinessPhone(rule.tenant.id);
    if (bizPhone) payload.business_phone = bizPhone;

    // ── 3b. Load the INDUSTRY DICTIONARY (same data the worker uses) ───────
    let dictionary: { master_key: string; aliases: string[] }[] = [];
    try {
      const indRes = await getClientIndustry(rule.tenant.id);
      const industry = (indRes as any)?.industry || "";
      if (industry) {
        const dictRows = await prisma.industry_variables.findMany({
          where: { industry, is_active: true },
        });
        dictionary = dictRows.map((r: any) => {
          let aliases: string[] = [];
          try {
            const a = typeof r.aliases === "string" ? JSON.parse(r.aliases) : r.aliases;
            aliases = Array.isArray(a) ? a : [];
          } catch { aliases = []; }
          return { master_key: r.master_key, aliases };
        });
      }
    } catch (e) {
      console.warn("Preview: dictionary load failed, continuing without it.", e);
    }

    // Walk the dictionary for ONE mapped key.
    const resolveViaDictionary = (mappedKey: string): string => {
      const mk = mappedKey.toLowerCase();
      const row = dictionary.find(
        (d) =>
          d.master_key.toLowerCase() === mk ||
          d.aliases.some((a) => a.toLowerCase() === mk)
      );
      if (!row) return "";

      const candidates = [row.master_key, ...row.aliases];
      for (const cand of candidates) {
        if (payload[cand] !== undefined && String(payload[cand]).trim() !== "") {
          return String(payload[cand]);
        }
        const lc = cand.toLowerCase();
        const hit = Object.keys(payload).find((k) => k.toLowerCase() === lc);
        if (hit && String(payload[hit]).trim() !== "") {
          return String(payload[hit]);
        }
      }
      return "";
    };

    // ── 4. Fetch template + stored variable mappings ──────────────────────
    let mappings: Record<string, string> = {};
    let templateBody = "";

    if (channel === "WhatsApp" || channel === "Unofficial WA") {
      // FIX 1: try the exact name, then the u_ prefixed client copy, then the
      // de-prefixed name — ALL on the tenant's own templates — before we ever
      // fall back to the shared system_template (which has package_expiry).
      const tid = rule.tenant.id;
      const nameVariants = [
        templateName,
        templateName.startsWith("u_") ? templateName.slice(2) : "u_" + templateName,
      ];

      let tmpl: any = null;
      for (const nm of nameVariants) {
        if (!nm) continue;
        tmpl = await prisma.whatsapp_template.findFirst({
          where: { tenant_id: tid, name: nm },
        });
        if (tmpl) break;
      }

      // Only if NO client-owned copy exists at all, fall back to system default.
      if (!tmpl && channel === "Unofficial WA") {
        tmpl = (await prisma.system_template.findFirst({
          where: { name: templateName },
        })) as any;
      }

      if (tmpl) {
        mappings =
          typeof tmpl.mappings === "string"
            ? JSON.parse(tmpl.mappings || "{}")
            : ((tmpl.mappings as any) || {});
        const components =
          typeof tmpl.components === "string"
            ? JSON.parse(tmpl.components || "[]")
            : ((tmpl.components as any[]) || []);
        const bodyComp = components.find(
          (c: any) => c.type === "BODY" || c.type === "body"
        );
        templateBody = bodyComp?.text || "";
      }
    } else if (channel === "SMS") {
      const tmpl = await prisma.sms_template.findFirst({
        where: { tenant_id: rule.tenant.id, name: templateName },
      });
      if (tmpl) {
        mappings =
          typeof tmpl.mappings === "string"
            ? JSON.parse(tmpl.mappings || "{}")
            : ((tmpl.mappings as any) || {});
        templateBody = tmpl.content || "";
      }
    } else if (channel === "Email") {
      const tmpl = await prisma.email_template.findFirst({
        where: { tenant_id: rule.tenant.id, name: templateName },
      });
      if (tmpl) {
        mappings =
          typeof tmpl.mappings === "string"
            ? JSON.parse(tmpl.mappings || "{}")
            : ((tmpl.mappings as any) || {});
        templateBody = "(Email compiled server-side via Brevo)";
      }
    }

    // ── 5. Resolve each variable ──────────────────────────────────────────
    const variables = Object.entries(mappings).map(([index, mappedKey]) => {
      let resolvedValue = "";
      let source = "missing";

      // a) Direct exact key
      if (
        payload[mappedKey] !== undefined &&
        payload[mappedKey] !== null &&
        String(payload[mappedKey]).trim() !== ""
      ) {
        resolvedValue = String(payload[mappedKey]);
        source = "payload";
      }

      // b) Case-insensitive key scan
      if (!resolvedValue) {
        const lk = mappedKey.toLowerCase();
        const found = Object.keys(payload).find((k) => k.toLowerCase() === lk);
        if (
          found &&
          payload[found] !== undefined &&
          String(payload[found]).trim() !== ""
        ) {
          resolvedValue = String(payload[found]);
          source = "alias";
        }
      }

      // b½) DICTIONARY WALK — master_key + aliases vs payload (matches worker)
      if (!resolvedValue) {
        const dv = resolveViaDictionary(mappedKey);
        if (dv) {
          resolvedValue = dv;
          source = "alias";
        }
      }

      // c) resolveVariable fallback (system keys like client.name, invoice.link)
      if (!resolvedValue) {
        const rv = resolveVariable(mappedKey, payload, lastEvent || {});
        if (rv && rv !== " " && rv !== "N/A" && rv !== "null" && rv !== "undefined") {
          resolvedValue = rv;
          source = "resolver";
        }
      }

      const isEmpty =
        !resolvedValue || resolvedValue.trim() === "" || resolvedValue === " ";

      return {
        index,
        mappedKey,
        resolvedValue: isEmpty ? "" : resolvedValue,
        isEmpty,
        source,
      };
    });

    // ── 6. Compile final message string ───────────────────────────────────
    let compiledMessage = templateBody;
    variables.forEach((v) => {
      const display = v.isEmpty
        ? `[⚠ MISSING: ${v.mappedKey}]`
        : v.resolvedValue;
      compiledMessage = compiledMessage.replace(
        new RegExp(`\\{\\{${v.index}\\}\\}`, "g"),
        display
      );
      compiledMessage = compiledMessage.replace(
        new RegExp(`\\{#${v.index}#\\}`, "g"),
        display
      );
    });

    return {
      success: true,
      variables,
      compiledMessage,
      templateName,
      channel,
      eventType: rule.event_type,
      lastEventFound: !!lastEvent,
      lastEventDate: lastEvent?.created_at || null,
      missingCount: variables.filter((v) => v.isEmpty).length,
      payloadKeys: Object.entries(eventPayload).map(([k, v]) => ({
        key: k,
        value: String(v ?? ""),
      })),
    };
  } catch (error: any) {
    console.error("getTestPreviewAction error:", error);
    return { success: false, error: error.message };
  }
}
export async function getClientNamesByIds(ids: number[]) {
  if (!Array.isArray(ids) || ids.length === 0) {
    return { success: true, names: {} };
  }
  try {
    const rows = await prisma.client.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true }
    });
    const names: Record<number, string> = {};
    rows.forEach(r => { names[r.id] = r.name || `Client #${r.id}`; });
    return { success: true, names };
  } catch (e: any) {
    return { success: false, error: e.message, names: {} };
  }
}

// ============================================================================
// GET EVENT COVERAGE — for /admin/event-coverage page
// Returns one row per client that has a rule for the given event type,
// with industry, rule details, and event activity in the last 7 days.
// ============================================================================
export async function getEventCoverageForType(eventType: string) {
  if (!eventType) {
    return { success: false, error: "Event type is required.", clients: [] };
  }

  try {
    // 1. All rules with this event type (across all clients)
    const rules = await prisma.automation_rule.findMany({
      where: { event_type: eventType },
      include: {
        tenant: true
      },
      orderBy: { tenant_id: "asc" }
    });

    if (rules.length === 0) {
      return { success: true, clients: [] };
    }

    const clientIds = Array.from(new Set(rules.map(r => r.tenant_id)));

    // 2. Industry for each client (from client_branches)
    const branches = await prisma.client_branches.findMany({
      where: { client_id: { in: clientIds } },
      select: { client_id: true, business_type: true }
    });
    const industryByClient: Record<number, string> = {};
    branches.forEach(b => {
      if (!industryByClient[b.client_id] && b.business_type) {
        industryByClient[b.client_id] = b.business_type;
      }
    });

    // 3. Event activity in last 7 days — single group-by query
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const stats = await prisma.events.groupBy({
      by: ["client_id"],
      where: {
        event_type: eventType,
        created_at: { gte: sevenDaysAgo },
        client_id: { in: clientIds }
      },
      _count: { _all: true },
      _max: { created_at: true }
    });
    const statsByClient: Record<number, { count: number; last: Date | null }> = {};
    stats.forEach(s => {
      statsByClient[s.client_id] = {
        count: s._count._all,
        last: s._max.created_at
      };
    });

    // 4. Group rules by client (one client can have multiple — different channels)
    const rulesByClient: Record<number, any[]> = {};
    rules.forEach(r => {
      if (!rulesByClient[r.tenant_id]) rulesByClient[r.tenant_id] = [];
      rulesByClient[r.tenant_id].push({
        id: r.id,
        channel: (r as any).channel || (r.email_template_name ? "Email" : r.template_name ? "WhatsApp" : "—"),
        template_name: r.template_name || r.email_template_name || (r as any).sms_template_name || "",
        is_active: r.is_active,
        delay_value: r.delay_value,
        delay_unit: r.delay_unit,
        delay_type: r.delay_type
      });
    });

    // 5. Build per-client rows
    const clients = clientIds.map(cid => {
      const tenant = rules.find(r => r.tenant_id === cid)?.tenant;
      const tenantRules = rulesByClient[cid] || [];
      const s = statsByClient[cid] || { count: 0, last: null };
      const anyActive = tenantRules.some(r => r.is_active);

      return {
        client_id: cid,
        client_name: (tenant as any)?.name || (tenant as any)?.business_name || `Client #${cid}`,
        industry: industryByClient[cid] || "Unknown",
        rules: tenantRules,
        anyActive,
        eventsLast7d: s.count,
        lastEventAt: s.last
      };
    });

    // Sort: silent first (most urgent), then healthy, then inactive
    clients.sort((a, b) => {
      const score = (c: any) => {
        if (c.anyActive && c.eventsLast7d === 0) return 0; // silent
        if (c.anyActive && c.eventsLast7d > 0) return 1;   // healthy
        return 2;                                          // inactive
      };
      return score(a) - score(b);
    });

    return { success: true, clients };
  } catch (e: any) {
    console.error("getEventCoverageForType error:", e);
    return { success: false, error: e.message, clients: [] };
  }
}


