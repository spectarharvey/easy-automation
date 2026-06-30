"use server";

import { prisma } from "@/lib/prisma";
import { requireWriteAccess } from "@/lib/auth-guard";

// ============================================================================
// 🟢 SMART HELPER TO MAP SMS CSV VARIABLES AUTOMATICALLY ON IMPORT
// ============================================================================
function getDefaultSmsMappings(csvName: string): any {
  const name = csvName.toLowerCase();
  
  if (name.includes("otp")) return { "1": "otp" };
  if (name.includes("birthday") || name.includes("anniversary")) return { "1": "client.name", "2": "business_name" };
  if (name.includes("wallet recharge")) return { "1": "wallet.amount", "2": "business_name", "3": "wallet.balance" };
  if (name.includes("wallet redeem")) return { "1": "wallet.amount", "2": "business_name", "3": "wallet.balance" };
  if (name.includes("reward points")) return { "1": "client.name", "2": "business_name", "3": "points.total" };
  if (name.includes("billing") || name.includes("bill")) return { "1": "client.name", "2": "bill.amount", "3": "invoice.link" };
  if (name.includes("pending payment")) return { "1": "client.name", "2": "payment.due", "3": "business_name" };
  if (name.includes("job card status") || name.includes("job card complete")) return { "1": "jobcard.id", "2": "business_name", "3": "jobcard.link" };
  if (name.includes("job card") || name.includes("job card")) return { "1": "client.name", "2": "vehicle.number", "3": "jobcard.link" };
  if (name.includes("cancellation")) return { "1": "appointment.datetime", "2": "business_name" };
  if (name.includes("reschedule")) return { "1": "appointment.datetime", "2": "business_name" };
  if (name.includes("appointment confirmation") || name.includes("clinic")) return { "1": "client.name", "2": "appointment.datetime", "3": "business_name" };
  if (name.includes("service reminder") || name.includes("vaccination")) return { "1": "client.name", "2": "business_name", "3": "appointment.date" };
  if (name.includes("inquiry")) return { "1": "client.name", "2": "business_phone" };
  if (name.includes("membership active")) return { "1": "client.name", "2": "business_name", "3": "invoice.link" };
  if (name.includes("renewal") || name.includes("pkg expire")) return { "1": "client.name", "2": "package.expiry", "3": "business_phone", "4": "business_name" };
  if (name.includes("pkg redeem")) return { "1": "package.name", "2": "package.service", "3": "package.left", "4": "business_name" };
  if (name.includes("salon closed")) return { "1": "business_name" };
  
  // Default fallback if it doesn't match the smart filters above
  return { "1": "client.name", "2": "business_name" };
}

// ============================================================================
// 1. ADD MANUAL SMS TEMPLATE
// ============================================================================
export async function addManualSmsTemplateAction(clientId: string | number, templateData: any) {
  await requireWriteAccess();
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;
  if (isNaN(id)) return { success: false, error: "Invalid Client ID" };

  try {
    // Prevent duplicate DLT IDs for the same client
    const existing = await prisma.sms_template.findFirst({
        where: { tenant_id: id, dlt_id: templateData.dlt_id }
    });

    if (existing) {
        return { success: false, error: "A template with this DLT ID already exists." };
    }

    await prisma.sms_template.create({
      data: {
        tenant_id: id,
        template_id: templateData.dlt_id, // Kaleyra uses the DLT ID as the sending template_id
        name: templateData.name,
        content: templateData.content,
        status: "APPROVED", // Automatically approved since it came from DLT
        dlt_id: templateData.dlt_id,
        mappings: "{}", 
        is_mapped: 0     
      }
    });

    return { success: true };
  } catch (error: any) {
    console.error("SMS Template Save Error:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 2. DELETE SMS TEMPLATE
// ============================================================================
export async function deleteSmsTemplateAction(templateId: number) {
  await requireWriteAccess();
    try {
        await prisma.sms_template.delete({ where: { id: templateId } });
        return { success: true };
    } catch (error: any) {
        return { success: false, error: "Failed to delete template." };
    }
}

// ============================================================================
// 3. GET STORED SMS TEMPLATES FOR THE FRONTEND UI
// ============================================================================
export async function getClientStoredSmsTemplates(clientId: string | number) {
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;
  if (isNaN(id)) return { success: false, error: "Invalid Client ID" };

  try {
    const templates = await prisma.sms_template.findMany({
      where: { tenant_id: id },
      orderBy: { id: 'desc' }
    });

    return { success: true, templates };
  } catch (error: any) {
    console.error("Fetch SMS Templates Error:", error);
    return { success: false, error: "Database error fetching SMS templates." };
  }
}

// ============================================================================
// 4. UPDATE VARIABLE MAPPINGS
// ============================================================================
export async function updateSmsTemplateMapping(templateId: number, mappings: Record<string, string>, isMappedStatus: number) {
  await requireWriteAccess();
  try {
    await prisma.sms_template.update({
      where: { id: templateId },
      data: {
        mappings: JSON.stringify(mappings), 
        is_mapped: isMappedStatus           
      }
    });
    
    return { success: true };
  } catch (error: any) {
    console.error("Update SMS Mapping Error:", error);
    return { success: false, error: "Failed to save mapping to database." };
  }
}

// ============================================================================
// 5. MASTER TEMPLATE FUNCTIONS (WITH AUTO-MAPPING ON IMPORT)
// ============================================================================
export async function getMasterSmsTemplates() {
  try {
    const templates = await prisma.master_sms_template.findMany({
      orderBy: { created_at: 'desc' }
    });
    return { success: true, templates };
  } catch (error: any) {  
    return { success: false, error: error.message };
  }
}

export async function importMasterSmsTemplateAction(clientId: string, masterTemplate: any, dltId: string) {
  await requireWriteAccess();
  try {
    // 🟢 Generate default mappings based on the template name
    const generatedMappings = getDefaultSmsMappings(masterTemplate.name || "");
    const mappedVarsCount = Object.keys(generatedMappings).length;
    
    // Count how many variables the template actually requires ({#var#})
    const requiredVarsCount = (masterTemplate.content.match(/{#[a-zA-Z0-9_]+#}/g) || []).length;
    
    // If it has all the mappings it needs, mark it as fully mapped!
    const isMapped = mappedVarsCount >= requiredVarsCount ? 1 : 0;

    const newTemplate = await prisma.sms_template.create({
      data: {
        tenant_id: parseInt(clientId),
        template_id: `IMPORTED_${masterTemplate.id}`, 
        dlt_id: dltId,
        name: masterTemplate.name,
        content: masterTemplate.content,
        status: "APPROVED", 
        mappings: JSON.stringify(generatedMappings), // 🟢 Inject smart mappings
        is_mapped: masterTemplate.mappings ? 1 : 0,
      }
    });
    return { success: true, template: newTemplate };
  } catch (error: any) {
    console.error("Import SMS Template Error:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 6. TEST SMS ACTION (SENDING MESSAGE)
// ============================================================================
export async function testKaleyraSmsAction(clientId: string, phone: string, message: string, dltId?: string) {
  await requireWriteAccess();
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: parseInt(clientId) } });
    if (!tenant) return { success: false, error: "Tenant not found." };

    let kaleyraSid = tenant.kaleyra_sid;
    let kaleyraApiKey = tenant.kaleyra_api_key;
    const senderId = tenant.kaleyra_sender_id;

    if (tenant.use_global_sms) {
      const sysSid = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_SID" }});
      const sysKey = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_API_KEY" }});
      kaleyraSid = sysSid?.key_value || kaleyraSid;
      kaleyraApiKey = sysKey?.key_value || kaleyraApiKey;
    }

    if (!kaleyraSid || !kaleyraApiKey || !senderId) {
      return { success: false, error: "Missing Kaleyra credentials or Sender ID." };
    }

    const smsParams = new URLSearchParams();
    smsParams.append('to', phone);
    smsParams.append('sender', senderId);
    smsParams.append('body', message); 
    smsParams.append('type', 'TXN'); 
    if (dltId) smsParams.append('template_id', dltId);

    const response = await fetch(`https://api.in.kaleyra.io/v1/${kaleyraSid}/messages`, {
      method: 'POST',
      headers: {
        'api-key': kaleyraApiKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: smsParams.toString()
    });

    const result = await response.json();
    if (response.ok && result.data && result.data[0]?.message_id) {
      return { success: true, messageId: result.data[0].message_id };
    } else {
      return { success: false, error: JSON.stringify(result) };
    }
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 7. CREATE KALEYRA TEMPLATE (BYPASS BROKEN API -> SAVE LOCALLY)
// ============================================================================
export async function createKaleyraTemplateAction(clientId: string, templateData: {
  title: string;
  message: string;
  type: string;       
  template_id: string; // 19-digit DLT Template ID
  entity_id: string;   // 19-digit Principal Entity ID
}) {
  await requireWriteAccess();
  try {
    // ── 1. Validate required DLT fields for India ────────────────────────────
    if (!templateData.template_id || templateData.template_id.trim().length !== 19) {
      return { success: false, error: "DLT Template ID must be exactly 19 digits." };
    }
    if (!templateData.entity_id || templateData.entity_id.trim().length !== 19) {
      return { success: false, error: "Principal Entity ID must be exactly 19 digits." };
    }
    if (!templateData.title?.trim()) {
      return { success: false, error: "Template title is required." };
    }
    if (!templateData.message?.trim()) {
      return { success: false, error: "Template message content is required." };
    }

    // ── 2. Bypass Kaleyra API completely and save directly to local DB ────────
    const localRes = await addManualSmsTemplateAction(clientId, {
      name:      templateData.title.trim(),
      dlt_id:    templateData.template_id.trim(),
      content:   templateData.message.trim(),
      category:  templateData.type,
    });

    if (!localRes.success) {
      return { success: false, error: `Failed to save locally: ${localRes.error}` };
    }

    console.log("✅ Template saved directly to Easy Automation DB.");
    return { success: true, data: { status: "Saved locally" } };

  } catch (error: any) {
    console.error("💥 Unexpected error in createKaleyraTemplateAction:", error);
    return { success: false, error: `Unexpected error: ${error.message}` };
  }
}

// ============================================================================
// 8. SYNC ALL TEMPLATES FROM KALEYRA
// ============================================================================
export async function syncKaleyraTemplatesAction(clientId: string) {
  await requireWriteAccess();
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: parseInt(clientId) } });
    if (!tenant) return { success: false, error: "Tenant not found." };

    let kaleyraSid = tenant.kaleyra_sid;
    let kaleyraApiKey = tenant.kaleyra_api_key;

    if (tenant.use_global_sms) {
      const sysSid = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_SID" } });
      const sysKey = await prisma.system_settings.findUnique({ where: { key_name: "GLOBAL_KALEYRA_API_KEY" } });
      kaleyraSid = sysSid?.key_value || kaleyraSid;
      kaleyraApiKey = sysKey?.key_value || kaleyraApiKey;
    }

    if (!kaleyraSid || !kaleyraApiKey) {
      return { success: false, error: "Missing Kaleyra credentials. Cannot sync." };
    }

    const mapStatus = (status: any): string => {
      if (!status) return "PENDING";
      const label = (status.label || "").toLowerCase();
      if (label === "approved") return "APPROVED";
      if (label === "rejected" || label === "deleted") return "REJECTED";
      return "PENDING";
    };

    let offset = 0;
    const limit = 100; 
    let totalSynced = 0;
    let totalSkipped = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await fetch(
        `https://api.in.kaleyra.io/v1/${kaleyraSid}/messages/template?limit=${limit}&offset=${offset}`,
        {
          method: 'GET',
          headers: { 'api-key': kaleyraApiKey }
        }
      );

      const rawText = await response.text();
      let result;
      try {
        result = JSON.parse(rawText);
      } catch (e) {
        return { success: false, error: `Kaleyra API Error (Not JSON): ${rawText.substring(0, 150)}...` };
      }

      if (!response.ok || !result.data) {
        return { success: false, error: result.message || JSON.stringify(result) };
      }

      const templates = result.data;
      const total = result.total || 0;

      for (const t of templates) {
        if (!t.template_id) {
          totalSkipped++;
          continue;
        }

        const content = t.content ?? t.message ?? t.description ?? t.body ?? "";
        const status = mapStatus(t.status);

        const exists = await prisma.sms_template.findFirst({
          where: {
            tenant_id: parseInt(clientId),
            template_id: t.template_id
          }
        });

        if (!exists) {
          if (!content) {
            totalSkipped++;
            continue;
          }
          await prisma.sms_template.create({
            data: {
              tenant_id: parseInt(clientId),
              name: t.title || t.name || "Synced Template",
              template_id: t.template_id,
              dlt_id: t.template_id,
              content: content,
              status: status
            }
          });
        } else {
          await prisma.sms_template.update({
            where: { id: exists.id },
            data: {
              ...(content ? { content } : {}),
              status: status
            }
          });
        }

        totalSynced++;
      }
      
      offset += limit;
      hasMore = offset < total;
    }

    return { success: true, count: totalSynced, skipped: totalSkipped };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}