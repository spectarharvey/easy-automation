"use server";

import { PrismaClient } from "@prisma/client";
import { requireWriteAccess } from "@/lib/auth-guard";
const prisma = new PrismaClient();

// ============================================================================
// 1. TEST EMAIL ACTION (Phase 1)
// ============================================================================
export async function testBrevoEmailAction(apiKey: string, senderEmail: string, senderName: string, toEmail: string) {
  await requireWriteAccess();
  try {
    const payload = {
      sender: { name: senderName || "Test Automation", email: senderEmail },
      to: [{ email: toEmail, name: "Test User" }],
      subject: "✅ Brevo API Connection Successful!",
      htmlContent: `
        <div style="font-family: sans-serif; text-align: center; padding: 40px;">
            <h2 style="color: #22c55e;">Connection Successful</h2>
            <p>Your Easy Automation software is now successfully connected to Brevo!</p>
            <p>You can now send automated emails to your customers.</p>
        </div>
      `
    };

    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "api-key": apiKey
      },
      body: JSON.stringify(payload)
    });

    const result = await response.json();

    if (result.messageId) {
      return { success: true, messageId: result.messageId };
    } else {
      return { success: false, error: result.message || "Unknown Brevo error" };
    }
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 2. FETCH & SYNC BREVO TEMPLATES (Phase 2)
// ============================================================================
export async function syncBrevoTemplates(tenantId: string | number, apiKey: string) {
  await requireWriteAccess();
  try {
    const id = Number(tenantId);

    const response = await fetch("https://api.brevo.com/v3/smtp/templates?limit=50", {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "api-key": apiKey
      }
    });

    const data = await response.json();

    if (!response.ok) {
      return { success: false, error: data.message || "Failed to fetch from Brevo" };
    }

    const templates = data.templates || [];

    for (const tmpl of templates) {
      // Find all {{ params.var1 }} inside the Brevo HTML
      const matches = tmpl.htmlContent?.match(/params\.([a-zA-Z0-9_]+)/g) || [];
      const uniqueVars = [...new Set(matches.map((m: string) => m.replace("params.", "")))];

      // 🟢 GET THE AUTOMATED MAPPINGS FOR THIS TEMPLATE
      const defaultMappings = getDefaultEmailMappings(tmpl.name);

      // Check if the default mappings fully cover all the variables found
      const isMapped = (Object.keys(defaultMappings).length === uniqueVars.length && uniqueVars.length > 0) ? 1 : (uniqueVars.length === 0 ? 1 : 0);

      const existing = await prisma.email_template.findFirst({
        where: { tenant_id: id, template_id: Number(tmpl.id) }
      });

      if (existing) {
        // Only update mappings if it's currently unmapped or empty
        const shouldUpdateMap = !existing.mappings || existing.mappings === "{}" || existing.mappings === "[]" || existing.mappings === "null" || existing.is_mapped === 0;
        await prisma.email_template.update({
          where: { id: existing.id },
          data: {
            name: tmpl.name,
            subject: tmpl.subject,
            html_content: tmpl.htmlContent,
            is_active: tmpl.isActive ? 1 : 0, // Or use `tmpl.isActive ? 1 : 0` if your DB uses ints
            variables: JSON.stringify(uniqueVars),
            mappings: shouldUpdateMap ? JSON.stringify(defaultMappings) : existing.mappings,
            is_mapped: shouldUpdateMap ? isMapped : existing.is_mapped
          } as any
        });
      } else {
        await prisma.email_template.create({
          data: {
            tenant_id: id,
            template_id: Number(tmpl.id),
            name: tmpl.name,
            subject: tmpl.subject,
            html_content: tmpl.htmlContent,
            is_active: tmpl.isActive ? 1 : 0, // Or use `tmpl.isActive ? 1 : 0` if your DB uses ints
            variables: JSON.stringify(uniqueVars),
            mappings: JSON.stringify(defaultMappings),
            is_mapped: isMapped
          } as any
        });
      }
    }

    return { success: true, count: templates.length };

  } catch (error: any) {
    console.error("Error syncing Brevo templates:", error);
    return { success: false, error: error.message };
  }
}


// ============================================================================
// 3. GET STORED EMAIL TEMPLATES (For the UI)
// ============================================================================
export async function getClientStoredEmailTemplates(clientId: string | number) {
  const tenantId = typeof clientId === "string" ? parseInt(clientId) : clientId;
  try {
    const templates = await prisma.email_template.findMany({
      where: { tenant_id: tenantId },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, templates };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 4. UPDATE EMAIL TEMPLATE MAPPINGS 
// ============================================================================
export async function updateEmailTemplateMapping(templateId: number, mappings: Record<string, string>, isMappedStatus: number) {
  await requireWriteAccess();
  try {
    await prisma.email_template.update({
      where: { id: templateId },
      data: {
        mappings: JSON.stringify(mappings),
        is_mapped: isMappedStatus,
      },
    });
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// GET RECOMMENDED EMAIL TEMPLATES FROM DB
// ============================================================================
export async function getRecommendedEmailTemplates() {
  try {
    const templates = await prisma.recommended_email_template.findMany({
      orderBy: { id: 'asc' }
    });
    return { success: true, templates };
  } catch (error: any) {
    console.error("Error fetching recommended email templates:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// CREATE TEMPLATE IN BREVO API
// ============================================================================
export async function createBrevoTemplateAction(tenantId: string | number, templateDef: any) {
  await requireWriteAccess();
  try {
    const id = Number(tenantId);

    // 1. Get client's Brevo API Key and Sender info
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant || !tenant.brevo_api_key) {
      return { success: false, error: "Brevo API key is missing. Please save it first." };
    }
    if (!tenant.brevo_sender_email) {
      return { success: false, error: "Sender Email is missing. Please save it in the configuration first." };
    }

    // 2. Build the Brevo API Payload
    const payload = {
      name: templateDef.name,
      templateName: templateDef.name,
      subject: templateDef.subject,
      htmlContent: templateDef.html_content,
      sender: {
        name: tenant.brevo_sender_name || "Notification",
        email: tenant.brevo_sender_email
      },
      isActive: true
    };

    // 3. Send to Brevo API
    const response = await fetch("https://api.brevo.com/v3/smtp/templates", {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "api-key": tenant.brevo_api_key
      },
      body: JSON.stringify(payload)
    });

    const result = await response.json();

    if (!response.ok) {
      return { success: false, error: result.message || "Failed to create template in Brevo." };
    }

    return { success: true, templateId: result.id };
  } catch (error: any) {
    console.error("Error creating Brevo template:", error);
    return { success: false, error: error.message };
  }
}

// 🟢 HELPER: Automatically generates mappings for Email (var1, var2)
function getDefaultEmailMappings(templateName: string): any {
  const mappings: Record<string, any> = {
    "appointment_cancellation": { "1": "client.name", "2": "business_name", "3": "appointment.date", "4": "appointment.time" },
    "appointment_confirmation": { "1": "client.name", "2": "business_name", "3": "appointment.service", "4": "appointment.date", "5": "appointment.time" },
    "appointment_rescheduled": { "1": "client.name", "2": "appointment.datetime", "3": "service_name", "4": "appointment.id" },
    "missed_appointment": { "1": "client.name", "2": "business_name", "3": "appointment.datetime", "4": "business_phone" },
    "billing__feedback": { "1": "client.name", "2": "business_name", "3": "bill.amount", "4": "invoice.link", "5": "feedback.link" },
    "new_enquiry": { "1": "client.name", "2": "business_name", "3": "enquiry" },
    "feedback": { "1": "business_name" },
    "birthday__anniversary": { "1": "client.name", "2": "business_name" },
    "payment_received": { "1": "paid_amount", "2": "service_name" },
    "payment_reminder": { "1": "bill.amount", "2": "appointment.date", "3": "appointment.id" },
    "wallet_recharge": { "1": "client.name", "2": "business_name", "3": "wallet.amount", "4": "wallet.balance" },
    "wallet_redeem": { "1": "client.name", "2": "business_name", "3": "wallet.amount", "4": "points.remaining" },
    "reward_points_earned": { "1": "client.name", "2": "business_name", "3": "points.earned", "4": "points.total" },
    "reward_points_redeemed": { "1": "client.name", "2": "business_name", "3": "points.used", "4": "points.remaining" },
    "otp": { "1": "otp" },
    "body_measurement": { "1": "client.name", "2": "emr.link" },
    "diet_plan": { "1": "client.name", "2": "emr.link" },
    "workout_plan": { "1": "client.name", "2": "emr.link" },
    "emr_report": { "1": "client.name", "2": "service_name", "3": "emr.link" },
    "membership_activated": { "1": "client.name", "2": "business_name", "3": "membership.name", "4": "membership.expiry_date" },
    "membership_expiry": { "1": "client.name", "2": "business_name", "3": "membership.expiry_date" },
    "membership_freeze": { "1": "client.name", "2": "freeze.start", "3": "freeze.end" },
    "day_boarding_booking": { "1": "client.name", "2": "business_name", "3": "appointment.id", "4": "appointment.date", "5": "dayboarding.dropoff", "6": "dayboarding.pickup" },
    "kennel_booking": { "1": "client.name", "2": "business_name", "3": "appointment.id", "4": "dayboarding.pickup", "5": "dayboarding.dropoff" },
    "pet_service_reminder": { "1": "client.name", "2": "business_name", "3": "service_name", "4": "pet.name", "5": "appointment.date" },
    "emr_reminder": { "1": "client.name", "2": "business_name", "3": "appointment.id", "4": "appointment.date" },
    "new_job_card": { "1": "client.name", "2": "jobcard.id", "3": "jobcard.link" },
    "jobcard_status_updated": { "1": "client.name", "2": "jobcard.id", "3": "jobcard.link" },
    "eprescription": { "1": "client.name", "2": "business_name", "3": "appointment.id", "4": "emr.link" },
    "package_activated": { "1": "client.name", "2": "business_name", "3": "package.name", "4": "package.expiry" },
    "package_expiry": { "1": "client.name", "2": "business_name", "3": "package.expiry" },
    "service_reminder": { "1": "client.name", "2": "service_name", "3": "appointment.datetime" },
    "simple_invoice": { "1": "invoice.link" },
    "consultation_date_confirmation": { "1": "client.name", "2": "consultation_date" }
  };

  const waMap = mappings[templateName] || {};
  const emailMap: Record<string, string> = {};

  // Translates { "1": "client.name" } to { "var1": "client.name" }
  Object.keys(waMap).forEach(key => {
    emailMap[`var${key}`] = waMap[key];
  });

  return emailMap;
}