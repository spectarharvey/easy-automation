"use server";

import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { dispatchWhatsApp } from "./whatsapp-actions";
import { testKaleyraSmsAction } from "./sms-actions";
import { getTemplateVariableCounts, compileWhatsAppMessage } from "@/lib/whatsapp-utils";

// Delay helper for rate limiting
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ============================================================================
// Get current tenant from cookie (helper)
// ============================================================================
async function getCurrentTenantOrThrow(): Promise<number> {
  const cookieStore = await cookies();
  const c = cookieStore.get("tenantId")?.value;
  if (!c) throw new Error("Not authenticated.");
  const id = parseInt(c);
  if (isNaN(id)) throw new Error("Invalid session.");
  return id;
}

// ============================================================================
// LAUNCH CAMPAIGN — multi-channel
// ============================================================================
export async function launchCampaignAction(params: {
  tenantId: string;
  groupName: string;
  channel: "WhatsApp" | "Unofficial WA" | "SMS" | "Email";
  templateName: string;
  scheduleType: "now" | "scheduled";
  scheduleDate?: string;
  scheduleTime?: string;
  members: any[];   // array of contact objects { name, phone, email, ... }
}) {
  try {
    const tenantId = Number(params.tenantId);
    if (!tenantId) return { success: false, error: "Invalid tenant." };

    if (!params.members || params.members.length === 0) {
      return { success: false, error: "No recipients to send to." };
    }

    if (!params.templateName) {
      return { success: false, error: "Pick a template before launching." };
    }

    // SCHEDULED: just save to campaign_log with status "SCHEDULED" — a cron picks them up
    if (params.scheduleType === "scheduled") {
      if (!params.scheduleDate || !params.scheduleTime) {
        return { success: false, error: "Missing scheduled date or time." };
      }
      const scheduledAt = new Date(`${params.scheduleDate}T${params.scheduleTime}:00`);
      if (scheduledAt.getTime() <= Date.now()) {
        return { success: false, error: "Scheduled time must be in the future." };
      }

      await prisma.campaign_log.createMany({
        data: params.members.map(m => ({
          tenant_id: tenantId,
          group_name: params.groupName,
          template_name: params.templateName,
          recipient_name: m.name || "Unknown",
          recipient_phone: String(m.phone || m.cont || ""),
          status: `SCHEDULED [${params.channel}]: ${scheduledAt.toISOString()}`,
        }))
      });

      return {
        success: true,
        scheduled: true,
        sentCount: 0,
        scheduledCount: params.members.length,
        message: `Scheduled ${params.members.length} messages for ${scheduledAt.toLocaleString()}`
      };
    }

    // IMMEDIATE: dispatch right now, channel-by-channel
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) return { success: false, error: "Tenant not found." };

    const clientRecord = await prisma.client.findUnique({ where: { id: tenantId } });

    let sentCount = 0;
    let failCount = 0;
    const logRows: any[] = [];

    // ─── EMAIL ───
    if (params.channel === "Email") {
      const tmpl = await prisma.email_template.findFirst({
        where: { tenant_id: tenantId, name: params.templateName }
      });
      if (!tmpl) return { success: false, error: `Email template '${params.templateName}' not found.` };
      if (!tenant.brevo_api_key) return { success: false, error: "Brevo API key is not configured." };

      const mappings = JSON.parse(tmpl.mappings || "{}");

      for (const m of params.members) {
        const email = m.email;
        if (!email || !email.includes("@")) {
          logRows.push({
            tenant_id: tenantId,
            group_name: params.groupName,
            template_name: params.templateName,
            recipient_name: m.name || "Unknown",
            recipient_phone: String(m.phone || ""),
            status: "FAILED [EMAIL]: Invalid or missing email address",
          });
          failCount++;
          continue;
        }

        const brevoParams: Record<string, any> = {};
        Object.keys(mappings).forEach(key => {
          const sourceKey = mappings[key];
          brevoParams[key] = m[sourceKey] || m[sourceKey?.toLowerCase()] || "";
        });

        try {
          const response = await fetch("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: {
              "Accept": "application/json",
              "Content-Type": "application/json",
              "api-key": tenant.brevo_api_key,
            },
            body: JSON.stringify({
              templateId: Number(tmpl.template_id),
              to: [{ email, name: m.name || "Customer" }],
              params: brevoParams,
              sender: {
                email: tenant.brevo_sender_email || "noreply@example.com",
                name: tenant.brevo_sender_name || tenant.business_name || "Your Business"
              }
            })
          });
          const result = await response.json();
          if (response.ok && result.messageId) {
            sentCount++;
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: email, status: "[EMAIL] Sent",
            });
          } else {
            failCount++;
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: email,
              status: `FAILED [EMAIL]: ${result.message || "Unknown Brevo error"}`,
            });
          }
        } catch (err: any) {
          failCount++;
          logRows.push({
            tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
            recipient_name: m.name || "Unknown", recipient_phone: email,
            status: `FAILED [EMAIL]: ${err.message}`,
          });
        }
        await sleep(200); // gentle pace for Brevo
      }
    }

    // ─── SMS ───
    else if (params.channel === "SMS") {
      const tmpl = await prisma.sms_template.findFirst({
        where: { tenant_id: tenantId, name: params.templateName }
      });
      if (!tmpl) return { success: false, error: `SMS template '${params.templateName}' not found.` };

      const mappings = JSON.parse(tmpl.mappings || "{}");

      for (const m of params.members) {
        const rawPhone = String(m.phone || m.cont || "");
        const cleaned = rawPhone.replace(/\D/g, "");
        let formattedPhone = cleaned;
        if (cleaned.length === 10) formattedPhone = `91${cleaned}`;
        else if (cleaned.length === 11 && cleaned.startsWith("0")) formattedPhone = `91${cleaned.substring(1)}`;

        if (!formattedPhone || formattedPhone.length < 11) {
          logRows.push({
            tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
            recipient_name: m.name || "Unknown", recipient_phone: rawPhone,
            status: "FAILED [SMS]: Invalid phone number",
          });
          failCount++;
          continue;
        }

        // Compile content: replace {#var#} with mapped value
        let compiledContent = tmpl.content;
        const matches = compiledContent.match(/{#[a-zA-Z0-9_]+#}/g) || [];
        matches.forEach((match: string, i: number) => {
          const mappedKey = mappings[String(i + 1)];
          const value = mappedKey ? (m[mappedKey] || "") : "";
          compiledContent = compiledContent.replace(match, String(value));
        });

        try {
          const res = await testKaleyraSmsAction(
            String(tenantId), formattedPhone, compiledContent, tmpl.dlt_id || undefined
          );
          if (res.success) {
            sentCount++;
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: formattedPhone, status: "[SMS] Sent",
            });
          } else {
            failCount++;
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: formattedPhone,
              status: `FAILED [SMS]: ${res.error}`,
            });
          }
        } catch (err: any) {
          failCount++;
          logRows.push({
            tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
            recipient_name: m.name || "Unknown", recipient_phone: formattedPhone,
            status: `FAILED [SMS]: ${err.message}`,
          });
        }
        await sleep(200);
      }
    }

    // ─── WHATSAPP (Official or Unofficial) ───
    else if (params.channel === "WhatsApp" || params.channel === "Unofficial WA") {
      // Find template (tolerant of u_ prefix)
      const variants = [
        params.templateName,
        params.templateName.startsWith("u_") ? params.templateName.slice(2) : `u_${params.templateName}`,
      ];
      let waTmpl: any = null;
      for (const nm of variants) {
        waTmpl = await prisma.whatsapp_template.findFirst({
          where: { tenant_id: tenantId, name: nm }
        });
        if (waTmpl) break;
      }
      // System fallback ONLY for Unofficial
      if (!waTmpl && params.channel === "Unofficial WA") {
        const sys: any = await prisma.system_template.findFirst({ where: { name: params.templateName } });
        if (sys) waTmpl = { ...sys, tenant_id: tenantId, status: "APPROVED" };
      }
      if (!waTmpl) {
        return { success: false, error: `WhatsApp template '${params.templateName}' not found.` };
      }

      const componentsJson = typeof waTmpl.components === "string"
        ? JSON.parse(waTmpl.components)
        : waTmpl.components || [];
      const mappings = (typeof waTmpl.mappings === "string"
        ? JSON.parse(waTmpl.mappings || "{}")
        : waTmpl.mappings) || {};
      const counts = getTemplateVariableCounts(componentsJson);

      if (params.channel === "Unofficial WA" && tenant.wa_unofficial_status !== "CONNECTED") {
        return { success: false, error: "Unofficial WhatsApp is not linked. Scan the QR in Settings first." };
      }

      for (const m of params.members) {
        const rawPhone = String(m.phone || m.cont || "");
        const cleaned = rawPhone.replace(/\D/g, "");
        let formattedPhone = cleaned;
        if (cleaned.length === 10) formattedPhone = `91${cleaned}`;
        else if (cleaned.length === 11 && cleaned.startsWith("0")) formattedPhone = `91${cleaned.substring(1)}`;

        if (!formattedPhone || formattedPhone.length < 11) {
          logRows.push({
            tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
            recipient_name: m.name || "Unknown", recipient_phone: rawPhone,
            status: `FAILED [${params.channel === "WhatsApp" ? "O-WA" : "U-WA"}]: Invalid phone number`,
          });
          failCount++;
          continue;
        }

        // Resolve each variable from member's CRM data
        const resolveOne = (key: string) => {
          if (!key) return "";
          if (m[key] !== undefined && m[key] !== null && String(m[key]).trim() !== "") return String(m[key]);
          const found = Object.keys(m).find(k => k.toLowerCase() === key.toLowerCase());
          if (found) return String(m[found] || "");
          return "";
        };

        const headerParams: any[] = [];
        const bodyParams: any[] = [];
        for (let k = 1; k <= counts.headerVars; k++) {
          headerParams.push({ type: "text", text: resolveOne(mappings[String(k)]) || "-" });
        }
        for (let k = counts.headerVars + 1; k <= counts.total; k++) {
          bodyParams.push({ type: "text", text: resolveOne(mappings[String(k)]) || "-" });
        }

        const compiledComponents: any[] = [];
        if (headerParams.length) compiledComponents.push({ type: "header", parameters: headerParams });
        if (bodyParams.length) compiledComponents.push({ type: "body", parameters: bodyParams });

        // Build the plain-text version (for Unofficial WA)
        const bodyComp = componentsJson.find((c: any) => c.type === "BODY");
        const rawBody = bodyComp?.text || "";
        const compileData: Record<string, string> = {};
        Object.keys(mappings).forEach(k => {
          compileData[mappings[k]] = resolveOne(mappings[k]);
        });
        const compiledText = compileWhatsAppMessage(rawBody, mappings, { ...m, ...compileData });

        const officialPayload = {
          name: waTmpl.name,
          language: { code: waTmpl.language || "en_US" },
          components: compiledComponents,
        };

        try {
          const result = await dispatchWhatsApp(
            tenant, formattedPhone, compiledText, officialPayload, params.channel
          );
          if (result.success) {
            sentCount++;
            // 🟢 Capture the wamid so the webhook can update delivery status later
            const wamid = (result as any).messageId || (result as any).wamid || (result as any).id || null;
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: formattedPhone,
              status: `[${params.channel === "WhatsApp" ? "O-WA" : "U-WA"}] Sent`,
              external_id: wamid,
            });
          } else {
            failCount++;
            const err = "error" in result ? result.error : "Unknown error";
            logRows.push({
              tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
              recipient_name: m.name || "Unknown", recipient_phone: formattedPhone,
              status: `FAILED [${params.channel === "WhatsApp" ? "O-WA" : "U-WA"}]: ${err}`,
            });
          }
        } catch (err: any) {
          failCount++;
          logRows.push({
            tenant_id: tenantId, group_name: params.groupName, template_name: params.templateName,
            recipient_name: m.name || "Unknown", recipient_phone: formattedPhone,
            status: `FAILED [${params.channel === "WhatsApp" ? "O-WA" : "U-WA"}]: ${err.message}`,
          });
        }
        await sleep(params.channel === "Unofficial WA" ? 1500 : 400);
        // Unofficial WA needs slower pacing to avoid ban
      }
    }

    else {
      return { success: false, error: `Unknown channel: ${params.channel}` };
    }

    // Persist all log rows
    if (logRows.length > 0) {
      await prisma.campaign_log.createMany({ data: logRows });
    }

    return {
      success: true,
      sentCount,
      failCount,
      message: `Sent ${sentCount}, failed ${failCount}.`
    };

  } catch (e: any) {
    console.error("launchCampaignAction:", e);
    return { success: false, error: e.message || "Failed to launch campaign." };
  }
}

// ============================================================================
// GET CAMPAIGN LOGS (existing functionality — preserved)
// ============================================================================
export async function getCampaignLogsAction(tenantId: string) {
  try {
    const id = Number(tenantId);
    if (!id) return { success: false, error: "Invalid tenant.", logs: [] };

    const logs = await prisma.campaign_log.findMany({
      where: { tenant_id: id },
      orderBy: { created_at: "desc" },
      take: 1000,
    });

    return { success: true, logs };
  } catch (e: any) {
    return { success: false, error: e.message, logs: [] };
  }
}