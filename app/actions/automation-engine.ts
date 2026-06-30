//automation-engine
"use server";


import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { dispatchWhatsApp } from "./whatsapp-actions";
import { getTemplateVariableCounts, compileWhatsAppMessage } from "@/lib/whatsapp-utils";
import { testKaleyraSmsAction } from "./sms-actions";

// Helper to add delays between messages to avoid rate limits
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ============================================================================
// 0. DICTIONARY (industry_variables) — cached, shared with worker logic
//    This is what lets the manual Send Test + cron processor resolve aliases
//    (package_expiry → package_end_date → end_date, pending → pending_amount,
//    etc.) EXACTLY like the live worker and the Test preview.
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
    console.error("automation-engine: dictionary load failed", e);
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
function resolveViaDictionary(mapKey: string, payload: any, dictionary: any[]): string | null {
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

// Find a tenant's WhatsApp template by name, tolerant of the u_ prefix split,
// falling back to the shared system_template only as a last resort.
async function findWhatsAppTemplate(tenantId: number, templateName: string) {
  const nameVariants = Array.from(new Set([
    templateName,
    templateName?.startsWith("u_") ? templateName.slice(2) : "u_" + templateName,
  ].filter(Boolean)));

  for (const nm of nameVariants) {
    const t = await prisma.whatsapp_template.findFirst({ where: { tenant_id: tenantId, name: nm } });
    if (t) return t as any;
  }

  const sys = await prisma.system_template.findFirst({ where: { name: templateName } });
  if (sys) {
    return { ...sys, tenant_id: tenantId, status: "APPROVED", language: (sys as any).language || "en", is_mapped: 1 } as any;
  }
  return null;
}

// ============================================================================
// 1. EVENT NAME NORMALIZER
// ============================================================================
function normalizeEventName(apiEvent: string): string {
  const mapping: Record<string, string> = {
    "new_bill": "New bill",
    "new_bt_bill": "New Blood Test bill",
    "new_academy_bill": "New academy bill",
    "payment_pending": "Pending payment",
    "pending_payment_received": "Pending payment received",
    "feedback_request": "Feedback after 2 mins of new bill generation",
    "new_appointment": "New appointment",
    "appointment_booked": "New appointment",
    "appointment_reschedule": "Appointment re-schedule",
    "appointment_cancelled": "Appointment cancel",
    "appointment_cancel": "Appointment cancel",
    "appointment_reminder": "Appointment reminder before 30 mins of appointment",
    "missed_appointment": "Missed appointment",
    "birthday": "Birthday",
    "anniversary": "Anniversary",
    "new_enquiry": "New Enquiry / Walkin",
    "service_reminder": "Service reminder",
    "package_service_used": "Package service used",
    "package_expiry": "Package expiry",
    "membership_buy": "Membership buy",
    "new_membership": "Membership buy",
    "membership_expiry": "Membership expiry",
    "wallet_recharge": "Wallet credit",
    "wallet_used": "Wallet debit",
    "earned_points": "Reward points granted / earned",
    "redeem_points": "Reward points redeemed",
    "new_jobcard": "New jobcard",
    "updated_jobcard_status": "Jobcard status updated",
    "share_jobcard_estimate": "Share jobcard estimate",
    "new_consultation": "New consultation",
    "consultation_cancelled": "Consultation cancelled",
    "new_dayboarding": "New dayboarding",
    "emr_report": "EMR Report",
    "new_pos_bill": "New POS bill",
    "new_gym_bill": "New Gym bill",
    "renew_gym_bill": "Renew Gym bill",
    "upgrade_gym_bill": "Upgrade Gym bill",
    "new_pt_bill": "New PT bill",
    "renew_pt_bill": "Renew PT bill",
    "upgrade_pt_bill": "Upgrade PT bill",
    "new_gc_bill": "New GC bill",
    "renew_gc_bill": "Renew GC bill",
    "upgrade_gc_bill": "Upgrade GC bill",
    "customer_dietplan": "Customer Diet Plan",
    "customer_workout": "Customer Workout",
    "customer_measurement": "Customer Measurement",
    "new_sports_bill": "New Sports bill",
    "pause_sports_bill": "Pause Sports bill",
    "gc_install_paid": "GC Install Paid",
    "renewal": "Renewal",
    "gym_renewal_reminder": "Gym renewal reminder",
    "pt_renewal": "Personal Training Membership",
    "gc_renewal": "Group Class Membership",
    "invoice_consent": "Invoice Consent",
    "send_consent": "Invoice Consent",
    "expiry_reminderxx": "Expiry reminderxx",
    "booking_otp": "Booking OTP",
    "day_end_report": "Day end report",
    "appointment_confirmation_1": "Appointment Confirmation 1 ",
    "upcoming_renewal": "Upcoming Renewal",
    "appointment_advance": "Appointment Advance",
    "day_report1": "Day end report",
    "renewal_final": "Renewal final",
    "pending_payment": "Pending payment",
    "admin_renewal_notification": "Admin renewal notification",
    "admin_notification_for_new_member": "Admin notification for new member",
  };

  return mapping[apiEvent.toLowerCase()] || apiEvent;
}

// ============================================================================
// 2. SHARED VARIABLE RESOLVER (FIXED: NO MORE N/A OR DB KEYS)
//    Now accepts an optional `dictionary` (industry_variables rows). When the
//    hardcoded branches don't produce a value, it walks the dictionary
//    (master_key + aliases vs payload) before blanking — matching the worker.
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

function resolveVariable(mapKey: string, payload: any, eventData: any = {}, dictionary?: any[]): string {
  let val: any = " ";

  if (mapKey === "client.name" || mapKey === "client_name" || mapKey === "name") val = payload.client_name || payload.name || "Customer";
  else if (mapKey === "client.phone" || mapKey === "phone" || mapKey === "client_phone") val = payload.client_phone || payload.phone || " ";
  else if (mapKey === "system.name" || mapKey === "business_name") val = payload.bussiness_name || payload.business_name || eventData.business_name || " ";
  else if (mapKey === "appointment.date" || mapKey === "appdate" || mapKey === "appointment_date") val = payload.appointment_date || payload.consultation_date || payload.enquiry_date || payload.date || " ";
  else if (mapKey === "enquiry" || mapKey === "enquiry_details") val = payload.enquiry || " ";
  else if (mapKey === "service_name" || mapKey === "appointment.service" || mapKey === "service.name") val = payload.service_name || " ";
  else if (mapKey === "appointment.id" || mapKey === "appointment_id") val = payload.appointment_id || " ";
  else if (mapKey === "reminder.date" || mapKey === "reminder_date" || mapKey === "followup_date") val = payload.reminder_date || payload.followup_date || " ";
  else if (mapKey === "appointment.time" || mapKey === "appointment_time") val = payload.appointment_time || " ";
  else if (mapKey === "appointment.datetime") {
    if (payload.appointment_date && payload.appointment_time) val = `${payload.appointment_date} at ${payload.appointment_time}`;
    else val = payload.appointment_date || " ";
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
  else if (mapKey === "system.phone" || mapKey === "business_phone") val = payload.business_phone || " ";
  else if (mapKey === "system.location" || mapKey === "business_location") val = payload.business_location || " ";
  else if (mapKey === "emr.date" || mapKey === "date") val = payload.date || " ";
  else if (mapKey === "emr.link") val = payload.link || payload.report || " ";
  else if (mapKey === "advance.amount" || mapKey === "advance_payment") val = Array.isArray(payload.advance_payment) ? payload.advance_payment[0] : (payload.advance_payment || "0");
  else if (mapKey === "balance.amount" || mapKey === "balance") val = payload.balance !== undefined ? payload.balance : "0";
  else if (mapKey === "price" || mapKey === "amount" || mapKey === "package.price") val = payload.price || payload.amount || "0";

  // 🟢 NEW VARIABLES ADDED HERE
  else if (mapKey === "payment_method" || mapKey === "payment.method" || mapKey === "payment_mode") val = payload.payment_mode || payload.payment_method || " ";
  else if (mapKey === "invoice_number" || mapKey === "invoice.number" || mapKey === "invoice_no") val = payload.invoice_no || payload.invoice_number || " ";
  else if (mapKey === "staff_name" || mapKey === "staff.name" || mapKey === "employee_name") val = payload.employee_name || payload.staff_name || payload.trainer_name || " ";
  else if (mapKey === "emr_link1" || mapKey === "emr.link1") val = payload.emr_link1 || " ";
  else if (mapKey === "emr_link2" || mapKey === "emr.link2") val = payload.emr_link2 || " ";
  else if (mapKey === "emr_link3" || mapKey === "emr.link3") val = payload.emr_link3 || " ";
  // STRICT EXACT FALLBACK
  else if (payload[mapKey] !== undefined && payload[mapKey] !== "") val = payload[mapKey];

  // 🟢 DICTIONARY WALK — when the hardcoded branches left this blank, resolve
  // via industry_variables (master_key + aliases). This is what makes
  // package_expiry → end_date, etc. fill on the manual + cron paths too.
  if ((val === "" || val === null || val === undefined || val === " ") && dictionary && dictionary.length) {
    const dv = resolveViaDictionary(mapKey, payload, dictionary);
    if (dv) val = dv;
  }

  // FINAL SANITIZATION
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
function buildCompileData(payload: any, eventData: any, dbMappings: Record<string, string>, dictionary?: any[]) {
  const compileData: Record<string, string> = {};
  Object.keys(dbMappings).forEach(key => {
    compileData[dbMappings[key]] = resolveVariable(dbMappings[key], payload, eventData, dictionary);
  });
  return compileData;
}

// ============================================================================
// 3. MANUAL TEST TRIGGER (Multi-Channel)
// ============================================================================
export async function triggerAutomationManual(ruleId: number | string, customEmail?: string, customPhone?: string) {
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

    const recentEvent = await prisma.events.findFirst({
      where: { client_id: rule.tenant.id },
      orderBy: { created_at: 'desc' }
    });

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
            params: brevoParams
          };

          const response = await fetch("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: { "Accept": "application/json", "Content-Type": "application/json", "api-key": rule.tenant.brevo_api_key },
            body: JSON.stringify(emailPayload)
          });
          const result = await response.json();

          if (response.ok && result.messageId) logs.push("Email Sent Successfully!");
          else logs.push(`Brevo Error: ${result.message || JSON.stringify(result)}`);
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
        if (res.success) logs.push("SMS Sent Successfully!");
        else logs.push(`SMS Error: ${res.error}`);
      } else logs.push("SMS Template not found.");
    }
    // --- WHATSAPP (Official or Unofficial) ---
    else if ((channel === "WhatsApp" || channel === "Unofficial WA") && rule.template_name) {
      // 🟢 FIX: tolerant lookup (exact → u_ prefix → strip u_ → system fallback)
      const waTemplateData = await findWhatsAppTemplate(rule.tenant.id, rule.template_name as string);

      if (!waTemplateData) logs.push("WhatsApp Template not found.");
      else {
        const mappings = (typeof waTemplateData.mappings === 'string' ? JSON.parse(waTemplateData.mappings) : waTemplateData.mappings) || {} as Record<string, string>;
        const componentsJson = typeof waTemplateData.components === 'string' ? JSON.parse(waTemplateData.components) : waTemplateData.components;

        const counts = getTemplateVariableCounts(componentsJson as any[]);
        const bodyParams = [];

        for (let k = 1; k <= counts.total; k++) {
          const mappedKey = mappings[String(k)];
          const val = mappedKey ? resolveVariable(mappedKey, payload, recentEvent || {}, dictionary) : "-";
          bodyParams.push({ type: "text", text: String(val) });
        }
        while (bodyParams.length < counts.bodyVars) bodyParams.push({ type: "text", text: "-" });

        const compiledComponents = bodyParams.length > 0 ? [{ type: "body", parameters: bodyParams }] : [];

        // Compile text for unofficial route
        const bodyComp = (componentsJson as any[]).find((c: any) => c.type === "BODY");
        const rawBodyTemplate = bodyComp?.text || "";
        const mappedDataForCompile = buildCompileData(payload, recentEvent || {}, mappings, dictionary);
        const compiledTextString = compileWhatsAppMessage(rawBodyTemplate, mappings, { ...payload, ...mappedDataForCompile });

        const officialPayload = {
          name: waTemplateData.name,
          language: { code: waTemplateData.language || "en_US" },
          components: compiledComponents
        };

        if (channel === "Unofficial WA" || rule.tenant.wa_unofficial_status === 'CONNECTED') {
          if (rule.tenant.wa_unofficial_status !== 'CONNECTED') logs.push("Unofficial WA requested but device is UNLINKED.");
          else {
            const result = await dispatchWhatsApp(rule.tenant, formattedPhone, compiledTextString, officialPayload);
            if (result.success) logs.push("Unofficial WhatsApp Sent Successfully!");
            else logs.push(`Unofficial WA Error: ${'error' in result ? result.error : 'Unknown error'}`);
          }
        } else {
          const result = await dispatchWhatsApp(rule.tenant, formattedPhone, compiledTextString, officialPayload);
          if (result.success) logs.push("Official WhatsApp Sent Successfully!");
          else logs.push(`Official WA Error: ${'error' in result ? result.error : 'Unknown error'}`);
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

      const normalizedEventName = normalizeEventName(event.event_type);
      const activeRulesForEvent = tenant.automation_rules.filter((r: any) =>
        r.event_type.toLowerCase() === normalizedEventName.toLowerCase()
      );

      if (activeRulesForEvent.length === 0) {
        console.log(`⏭️ Skipped: No active rule for '${normalizedEventName}' (Event ID: ${event.event_id})`);
        await prisma.events.update({ where: { event_id: event.event_id }, data: { status: "Skipped: No Rule" } });
        continue;
      }

      // Loop through EVERY rule matching this event (so it can send an Email AND a WhatsApp simultaneously if configured)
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
          // 🟢 FIX: tolerant lookup (exact → u_ prefix → strip u_ → system fallback)
          const waTemplateData = await findWhatsAppTemplate(id, rule.template_name as string);

          if (waTemplateData && waTemplateData.components) {
            const componentsJson = typeof waTemplateData.components === 'string' ? JSON.parse(waTemplateData.components) : waTemplateData.components;
            const counts = getTemplateVariableCounts(componentsJson as any[]);
            const mappings = (typeof waTemplateData.mappings === 'string' ? JSON.parse(waTemplateData.mappings) : waTemplateData.mappings) || {} as Record<string, string>;
            const headerParams = [];
            const bodyParams = [];

            // 🟢 FIXED: Correctly split header and body variable params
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
            while (bodyParams.length < counts.bodyVars) bodyParams.push({ type: "text", text: "-" });

            const components: any[] = [];
            if (headerParams.length > 0) components.push({ type: "header", parameters: headerParams });
            if (bodyParams.length > 0) components.push({ type: "body", parameters: bodyParams });

            let rawPhone = String(phoneNumber || "");
            let formattedPhone = rawPhone.replace(/\D/g, '');
            if (formattedPhone.length === 10) formattedPhone = `91${formattedPhone}`;
            else if (formattedPhone.length === 11 && formattedPhone.startsWith("0")) formattedPhone = `91${formattedPhone.substring(1)}`;

            const bodyComp = (componentsJson as any[]).find((c: any) => c.type === "BODY");
            const rawBodyTemplate = bodyComp?.text || "";
            const mappedDataForCompile = buildCompileData(payload, event, mappings, dictionary);
            const compiledTextString = compileWhatsAppMessage(rawBodyTemplate, mappings, { ...payload, ...mappedDataForCompile });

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
                result = await dispatchWhatsApp(tenant, formattedPhone, compiledTextString, officialPayload);
                if (result.success) statusLogs.push("Unofficial WA Sent");
                else statusLogs.push("Unofficial WA Failed");
              }
            } else {
              result = await dispatchWhatsApp(tenant, formattedPhone, compiledTextString, officialPayload);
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

export async function saveAutomationAction(tenantId: number | string, formData: FormData) {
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
        is_active: true,
      } as any,
    });

    revalidatePath(`/admin/clients/${id}/automation`);
    return { error: null };
  } catch (error: any) {
    console.error("Save Automation Error:", error);
    return { error: "Failed to save rule." };
  }
}

export async function deleteAutomationAction(ruleId: number | string, tenantId: number | string) {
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