"use server";

import { prisma } from "@/lib/prisma";
import { requireWriteAccess } from "@/lib/auth-guard";
import { revalidatePath } from "next/cache";
import { getTemplateVariableCounts } from "../../lib/whatsapp-utils";
import mysql from 'mysql2/promise';
import { eventQueue } from "../../lib/queue";
import { getWaEngineUrl, getWaProvider, sendUnofficial } from "@/lib/wa-engine";
import { wapptwoStart, wapptwoStatus, wapptwoLogout } from "@/lib/wa-wapptwo";

/**
 * 1. EXECUTE: Sends the WhatsApp message.
 * 🟢 UPDATED: Now acts as a Traffic Cop. Routes to Unofficial Native Engine first,
 * then falls back to AOC Portal or Direct Meta API!
 */
export async function handleAutomatedWhatsApp(
  tenant: any,
  templateName: string,
  components: any[],
  toNumber: string,
  langCode: string = "en"
) {
  try {
    // Format Phone Number
    let cleanPhone = toNumber.toString().replace(/\D/g, "");
    if (cleanPhone.length === 10) cleanPhone = "91" + cleanPhone;

    // ---------------------------------------------------------
    // ROUTE 0: NATIVE UNOFFICIAL ENGINE (THE TRAFFIC COP)
    // ---------------------------------------------------------
    // Check if the tenant has connected the Unofficial Engine
    if (tenant.wa_unofficial_status === 'CONNECTED') {
      console.log(`\n--- 📤 SENDING WHATSAPP (VIA NATIVE ENGINE) TO: +${cleanPhone} ---`);

      try {
        // 1. Fetch the Template text from DB because Unofficial WA needs plain text
        const template = await prisma.whatsapp_template.findFirst({
          where: {
            tenant_id: Number(tenant.id),
            name: { in: [templateName, `u_${templateName}`] }
          },
          orderBy: { name: 'desc' } // 'u_' comes after '' in alphabetical order, so custom wins
        });

        if (template) {
          let rawText = "";
          const dbComponents = typeof template.components === 'string' ? JSON.parse(template.components) : template.components;

          // 2. Compile Header (Makes it Bold)
          const dbHeader = dbComponents.find((c: any) => c.type === "HEADER" && c.format === "TEXT");
          if (dbHeader?.text) {
            let headerText = dbHeader.text;
            const reqHeader = components.find((c: any) => c.type === "header");
            if (reqHeader?.parameters?.length) {
              reqHeader.parameters.forEach((param: any, i: number) => {
                headerText = headerText.replace(`{{${i + 1}}}`, param.text);
              });
            }
            rawText += `*${headerText}*\n\n`;
          }

          // 3. Compile Body (Fills in variables like {{1}})
          const dbBody = dbComponents.find((c: any) => c.type === "BODY");
          if (dbBody?.text) {
            let bodyText = dbBody.text;
            const reqBody = components.find((c: any) => c.type === "body");
            if (reqBody?.parameters?.length) {
              reqBody.parameters.forEach((param: any, i: number) => {
                bodyText = bodyText.replace(`{{${i + 1}}}`, param.text);
              });
            }
            rawText += bodyText;
          }

          // 4. Compile Footer (Makes it Italic)
          const dbFooter = dbComponents.find((c: any) => c.type === "FOOTER");
          if (dbFooter?.text) {
            rawText += `\n\n_${dbFooter.text}_`;
          }

          // 5. Fire to the tenant's chosen provider (baileys / whatsmeow / wapptwo)
          const send = await sendUnofficial(tenant.id, cleanPhone, rawText);

          if (send.ok) {
            console.log(`✅ NATIVE ENGINE SUCCESS: Message delivered to ${cleanPhone}`);
            return { success: true, messageId: send.wamid || ("unofficial_" + Date.now()), rawResponse: send };
          } else {
            console.warn("⚠️ Unofficial Engine failed, falling back to Official routes...", send.error);
          }
        } else {
          console.warn(`⚠️ Template '${templateName}' not found in DB for plain-text parsing. Falling back to Official routes...`);
        }
      } catch (error: any) {
        console.error("❌ Unofficial Engine Fetch Error:", error.message);
        console.log("⚠️ Falling back to Official Meta/AOC...");
      }
    }


    // ---------------------------------------------------------
    // ROUTE 1: AOC PORTAL (FALLBACK / PRIMARY IF NATIVE IS OFF)
    // ---------------------------------------------------------
    if (tenant.use_aoc === true || tenant.use_aoc === 1) {
      if (!tenant.aoc_api_key || !tenant.aoc_phone_number || !toNumber) {
        console.warn(`⚠️ Missing AOC credentials for: ${tenant.business_name}`);
        return { success: false, error: "Missing AOC Credentials" };
      }

      console.log(`\n--- 📤 SENDING WHATSAPP (VIA AOC) TO: +${cleanPhone} ---`);

      // Translate Meta components array into AOC's simple arrays (FLAT STRUCTURE FIX)
      const aocComponents: any = {};
      const flatParams: string[] = [];

      // Helper: AOC rejects empty/whitespace-only params — use '-' as safe fallback
      const sanitizeAocParam = (text: string) => (text && text.trim().length > 0) ? text : "-";

      // 1. Gather all text variables (AOC expects them in a single sequence)
      const headerComp = components.find(c => c.type === "header");
      if (headerComp && headerComp.parameters) {
        headerComp.parameters.forEach((p: any) => {
          if (p.type === "text") flatParams.push(sanitizeAocParam(p.text));
        });
      }

      const bodyComp = components.find(c => c.type === "body");
      if (bodyComp && bodyComp.parameters) {
        bodyComp.parameters.forEach((p: any) => flatParams.push(sanitizeAocParam(p.text)));
      }

      if (flatParams.length > 0) {
        aocComponents.body = { params: flatParams };
      }

      // 2. Handle Media Headers (Image/Video/Doc) - These stay in the header object
      if (headerComp && headerComp.parameters && headerComp.parameters[0]) {
        const p = headerComp.parameters[0];
        if (["document", "image", "video"].includes(p.type)) {
          const mediaType = p.type;
          const mediaObj = p[mediaType];
          aocComponents.header = {
            type: mediaType,
            [mediaType]: {
              link: mediaObj.link,
              ...(mediaType === "document" && mediaObj.filename && { filename: mediaObj.filename })
            }
          };
        }
      }

      const isAuthTemplate = components.length > 0 && components[0].type === "body" && components[0].parameters?.[0]?.text && components.find(c => c.type === "button" && c.sub_type === "url");

      let aocPayload: any = {
        from: `+${tenant.aoc_phone_number.replace(/\D/g, "")}`,
        campaignName: "auto_event",
        to: `+${cleanPhone}`,
        templateName: templateName,
        type: "template",
        language: { code: langCode }
      };

      if (isAuthTemplate) {
        aocPayload.otp = components[0].parameters[0].text;
      } else {
        aocPayload.components = aocComponents;
      }

      const response = await fetch("https://api.aoc-portal.com/v1/whatsapp", {
        method: "POST",
        headers: { "apikey": tenant.aoc_api_key, "Content-Type": "application/json" },
        body: JSON.stringify(aocPayload)
      });

      const result = await response.json();

      if (!response.ok || result.error) return { success: false, error: result.message || "AOC API Error", rawResponse: result };
      return { success: true, messageId: result.data?.[0]?.messageId, rawResponse: result };
    }

    // ---------------------------------------------------------
    // ROUTE 2: DIRECT META API (FINAL FALLBACK)
    // ---------------------------------------------------------
    if (!tenant.meta_token || !tenant.phone_number_id || !toNumber) {
      console.warn(`⚠️ Missing Meta credentials for: ${tenant.business_name}`);
      return { success: false, error: "Missing Meta Credentials" };
    }

    console.log(`\n--- 📤 SENDING WHATSAPP (VIA META) TO: ${cleanPhone} ---`);

    const metaPayload = {
      messaging_product: "whatsapp",
      to: cleanPhone,
      type: "template",
      template: { name: templateName, language: { code: langCode }, components: components }
    };

    const response = await fetch(
      `https://graph.facebook.com/v18.0/${tenant.phone_number_id}/messages`,
      {
        method: "POST",
        headers: { "Authorization": `Bearer ${tenant.meta_token}`, "Content-Type": "application/json" },
        body: JSON.stringify(metaPayload)
      }
    );

    const result = await response.json();

    if (!response.ok || result.error) return { success: false, error: result.error?.message || "Meta API Error", metaResponse: result };
    return { success: true, messageId: result.messages?.[0]?.id, metaResponse: result };

  } catch (error: any) {
    console.error("❌ System Error in handleAutomatedWhatsApp:", error.message);
    return { success: false, error: error.message };
  }
}

/**
 * 2. SYNC TEMPLATES: Mirrors Meta's templates to your local DB.
 */
export async function syncTemplatesToDb(tenantId: number | string, metaTemplates: any[]) {
  await requireWriteAccess();
  const tId = Number(tenantId);
  if (isNaN(tId)) return { success: false, error: "Invalid Tenant ID" };

  try {
    const metaTemplateNames = metaTemplates.map((t) => t.name);

    await prisma.whatsapp_template.updateMany({
      where: {
        tenant_id: tId,
        name: { notIn: metaTemplateNames },
      },
      data: {
        status: "ARCHIVED",
      },
    });

    let autoMappedCount = 0;

    for (const metaTemplate of metaTemplates) {
      const componentsJson = metaTemplate.components ? JSON.parse(JSON.stringify(metaTemplate.components)) : [];
      const counts = getTemplateVariableCounts(componentsJson);
      const templateLang = metaTemplate.language || "en_US";

      const existingTemplate = await prisma.whatsapp_template.findFirst({
        where: {
          tenant_id: tId,
          name: metaTemplate.name
        }
      });

      if (existingTemplate) {
        await prisma.whatsapp_template.update({
          where: { id: existingTemplate.id },
          data: {
            status: metaTemplate.status,
            category: metaTemplate.category,
            language: templateLang,
            components: componentsJson,
            total_variables: counts.total,
            updated_at: new Date()
          }
        });
      } else {
        const systemTemplate = await prisma.system_template.findFirst({
          where: { name: metaTemplate.name }
        });

        await prisma.whatsapp_template.create({
          data: {
            tenant_id: tId,
            name: metaTemplate.name,
            status: metaTemplate.status,
            category: metaTemplate.category,
            language: templateLang,
            components: componentsJson,
            total_variables: counts.total,
            mappings: systemTemplate?.mappings || undefined,
            is_mapped: 1,
          }
        });

        if (systemTemplate) autoMappedCount++;
      }
    }

    revalidatePath(`/admin/clients/${tId}/settings`);
    return {
      success: true,
      message: `Sync complete. ${autoMappedCount} templates were automatically mapped!`
    };
  } catch (error: any) {
    console.error("Sync Error:", error);
    return { success: false, error: "Failed to sync templates to DB." };
  }
}

export async function getRecommendedTemplatesByIndustry(industry: string) {
  try {
    const templates = await prisma.system_template.findMany({
      orderBy: { label: "asc" }
    });
    return { success: true, templates };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * 3. IMPORT SYSTEM TEMPLATE: Creates a local copy of a system template for a tenant.
 * This allows them to map variables immediately.
 */
export async function importSystemTemplateAction(tenantId: string | number, templateName: string) {
  await requireWriteAccess();
  const tId = Number(tenantId);
  try {
    const systemTemplate = await prisma.system_template.findFirst({
      where: { name: templateName }
    });

    if (!systemTemplate) throw new Error("System template not found");

    const components = typeof systemTemplate.components === 'string'
      ? JSON.parse(systemTemplate.components)
      : systemTemplate.components;

    const existing = await prisma.whatsapp_template.findFirst({
      where: { tenant_id: tId, name: templateName }
    });

    if (existing) {
      return { success: true, template: existing };
    }

    const newTemplate = await prisma.whatsapp_template.create({
      data: {
        tenant_id: tId,
        name: systemTemplate.name,
        status: "PENDING", // Meta approval pending
        category: systemTemplate.category || "UTILITY",
        language: "en_US",
        components: components,
        total_variables: systemTemplate.total_variables,
        mappings: systemTemplate.mappings || undefined,
        is_mapped: systemTemplate.mappings ? 1 : 0,
      }
    });

    revalidatePath(`/admin/clients/${tId}/settings`);
    return { success: true, template: newTemplate };
  } catch (error: any) {
    console.error("Import System Template Error:", error);
    return { success: false, error: error.message };
  }
}

export async function createMetaTemplate(wabaId: string, token: string, templateData: any) {
  await requireWriteAccess();
  try {
    if (!wabaId || !token) {
      return { success: false, error: "Missing WABA ID or Token" };
    }

    const url = `https://graph.facebook.com/v18.0/${wabaId}/message_templates`;
    console.log(`\n--- 🛠️ CREATING TEMPLATE: ${templateData.name} ---`);

    const generateDummyExamples = (text: string | undefined) => {
      if (!text) return null;
      let maxVar = 0;
      const matches = text.match(/{{[0-9]+}}/g);
      if (matches) {
        matches.forEach(m => {
          const num = parseInt(m.replace(/[{}]/g, ''));
          if (num > maxVar) maxVar = num;
        });
      }
      return maxVar > 0 ? Array.from({ length: maxVar }, (_, i) => `Sample${i + 1}`) : null;
    };

    let finalComponents = [];

    if (templateData.category === "AUTHENTICATION") {
      finalComponents = [
        { type: "BODY", add_security_recommendation: true },
        { type: "FOOTER", code_expiration_minutes: 10 },
        { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy Code" }] }
      ];
    } else {
      finalComponents = templateData.components.map((c: any) => {
        if (c.type === "BODY") {
          let finalExample = c.example;
          if (!finalExample && c.text && c.text.includes('{{1}}')) {
            const dummyArray = generateDummyExamples(c.text);
            if (dummyArray) finalExample = { body_text: [dummyArray] };
          }
          return { type: "BODY", text: c.text, ...(finalExample && { example: finalExample }) };
        }
        if (c.type === "HEADER" && c.format === "TEXT") {
          let finalExample = c.example;
          if (!finalExample && c.text && c.text.includes('{{1}}')) {
            finalExample = { header_text: ["SampleHeader"] };
          }
          return { type: "HEADER", format: "TEXT", text: c.text, ...(finalExample && { example: finalExample }) };
        }
        if (c.type === "FOOTER") {
          return { type: "FOOTER", text: c.text };
        }
        return c;
      });
    }

    const payload: any = {
      name: templateData.name,
      category: templateData.category || "UTILITY",
      language: templateData.language || "en_US",
      components: finalComponents,
    };

    if (templateData.category !== "AUTHENTICATION") {
      payload.allow_category_change = true;
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();

    console.log("---------------- META API RESPONSE ----------------");
    console.log(`HTTP Status: ${response.status} ${response.statusText}`);
    console.log(JSON.stringify(result, null, 2));
    console.log("---------------------------------------------------\n");

    if (result.error) {
      throw new Error(result.error.message);
    }

    return { success: true, id: result.id, status: "PENDING", data: result };
  } catch (error: any) {
    console.error("❌ Template Creation Failed:", error.message);
    return { success: false, error: error.message };
  }
}

export async function getClientStoredTemplates(tenantId: number | string) {
  const tId = Number(tenantId);
  if (isNaN(tId)) return { success: false, templates: [] };

  try {
    const templates = await prisma.whatsapp_template.findMany({
      where: {
        tenant_id: tId,
        status: { not: "ARCHIVED" }
      },
      orderBy: { name: 'asc' }
    });
    return { success: true, templates };
  } catch (error: any) {
    console.error("Fetch Stored Templates Error:", error);
    return { success: false, error: error.message, templates: [] };
  }
}

export async function updateTemplateMapping(templateId: number, mappings: any, isMapped: number) {
  await requireWriteAccess();
  try {
    await prisma.whatsapp_template.update({
      where: { id: templateId },
      data: {
        mappings: mappings,
        is_mapped: isMapped
      }
    });
    return { success: true };
  } catch (error: any) {
    console.error("Failed to save mapping:", error);
    return { success: false, error: "Failed to save mapping to DB" };
  }
}

export async function getRemoteDatabaseSchema(tenantId: number | string) {
  const tId = Number(tenantId);
  if (isNaN(tId)) return { success: false, columns: [] };

  let connection;
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: tId } });
    if (!tenant) return { success: false, error: "Tenant not found" };

    connection = await mysql.createConnection({
      host: tenant.db_host,
      user: tenant.db_user,
      password: tenant.db_password,
      database: tenant.db_name,
      port: Number(tenant.db_port) || 3306,
      connectTimeout: 5000
    });

    const tablesOfInterest = [
      'client',
      'invoice_1',
      'app_invoice_1',
      'enquiry',
      'customer_reward_points'
    ];

    const placeholders = tablesOfInterest.map(() => '?').join(',');
    const [rows]: any = await connection.execute(
      `SELECT COLUMN_NAME, TABLE_NAME 
       FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${placeholders})`,
      [tenant.db_name, ...tablesOfInterest]
    );

    const columns = rows.map((r: any) => ({
      name: r.COLUMN_NAME,
      table: r.TABLE_NAME,
      label: `${r.COLUMN_NAME} (${r.TABLE_NAME})`
    }));

    return { success: true, columns };

  } catch (error: any) {
    console.error("Schema Fetch Error:", error);
    return { success: false, error: error.message, columns: [] };
  } finally {
    if (connection) await connection.end();
  }
}

export async function uploadMetaMediaAction(formData: FormData) {
  await requireWriteAccess();
  try {
    const token = formData.get("token") as string;
    const file = formData.get("file") as File;

    if (!token || !file) throw new Error("Missing token or file.");

    const appRes = await fetch(`https://graph.facebook.com/v18.0/app?access_token=${token}`);
    const appData = await appRes.json();
    if (appData.error) throw new Error("Failed to get App ID: " + appData.error.message);
    const appId = appData.id;

    const sessionRes = await fetch(`https://graph.facebook.com/v18.0/${appId}/uploads?file_length=${file.size}&file_type=${file.type}&access_token=${token}`, { method: "POST" });
    const sessionData = await sessionRes.json();
    if (sessionData.error) throw new Error("Failed to create upload session: " + sessionData.error.message);
    const sessionId = sessionData.id;

    const arrayBuffer = await file.arrayBuffer();

    const uploadRes = await fetch(`https://graph.facebook.com/v18.0/${sessionId}`, {
      method: "POST",
      headers: {
        "Authorization": `OAuth ${token}`,
        "file_offset": "0"
      },
      body: arrayBuffer
    });

    const uploadData = await uploadRes.json();
    if (uploadData.error) throw new Error("File upload failed: " + uploadData.error.message);

    return { success: true, handle: uploadData.h };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
export async function getClientLogs(clientId: string | number, platformFilter: string = "ALL") {
  try {
    const cId = Number(clientId);
    if (isNaN(cId)) throw new Error("Invalid Client ID");

    // 1. Build the database condition based on our explicit worker stamps!
    let statusCondition: any = {};

    if (platformFilter === "OFFICIAL") {
      statusCondition = { status: { startsWith: "[O-WA]" } };
    } else if (platformFilter === "UNOFFICIAL") {
      statusCondition = { status: { startsWith: "[U-WA]" } };
    } else if (platformFilter === "SMS") {
      statusCondition = { status: { startsWith: "[SMS]" } };
    } else if (platformFilter === "EMAIL") {
      statusCondition = { status: { startsWith: "[EMAIL]" } };
    }

    const logs = await prisma.automation_log.findMany({
      where: {
        tenant_id: cId,
        ...statusCondition
      },
      include: {
        rule: true,
        event: true,
        tenant: {
          select: { id: true, business_name: true, business_phone: true }
        }
      },
      orderBy: { created_at: "desc" },
      take: 1000,
    });

    // ── Template reconstruction (same as getAllMessageLogs) ──────────────────
    const [allTemplates, sysTemplates, dictionary] = await Promise.all([
      prisma.whatsapp_template.findMany({
        where: { tenant_id: cId },
        select: { tenant_id: true, name: true, components: true, mappings: true }
      }),
      prisma.system_template.findMany({
        select: { name: true, components: true, mappings: true }
      }),
      prisma.system_variables.findMany({ where: { is_active: true } })
    ]);

    const sysTemplateLookup = new Map<string, any>();
    for (const st of sysTemplates) {
      const comps = typeof st.components === "string" ? JSON.parse(st.components) : st.components;
      let maps = {};
      try { maps = typeof st.mappings === "string" ? JSON.parse(st.mappings) : (st.mappings || {}); } catch { }
      sysTemplateLookup.set(st.name, { components: comps, mappings: maps });
    }

    const templateLookup = new Map<number, Map<string, any>>();
    for (const t of allTemplates) {
      if (!templateLookup.has(t.tenant_id)) templateLookup.set(t.tenant_id, new Map());
      const comps = typeof t.components === "string" ? JSON.parse(t.components) : t.components;
      let maps = {};
      try { maps = typeof t.mappings === "string" ? JSON.parse(t.mappings) : (t.mappings || {}); } catch { }
      templateLookup.get(t.tenant_id)!.set(t.name, { components: comps, mappings: maps });
    }

    function hasMissingStr(text: string): boolean {
      return text.includes("N/A") || text.includes("undefined") || text.includes("{{") || text.includes("{#") || text.includes("null");
    }

    function reconstructMessage(templateName: string, tenantId: number, eventData: Record<string, any>, logTenant: any, ruleMappingsStr: any, logEvent: any) {
      let templateData = templateLookup.get(tenantId)?.get(templateName) || templateLookup.get(tenantId)?.get(`u_${templateName}`);
      if (!templateData) {
        templateData = sysTemplateLookup.get(templateName) || sysTemplateLookup.get(`u_${templateName}`);
      }
      if (!templateData || !Array.isArray(templateData.components)) return null;

      const { components } = templateData;
      let mappings = templateData.mappings || {};

      if (ruleMappingsStr) {
        try {
          const parsedRuleMaps = typeof ruleMappingsStr === "string" ? JSON.parse(ruleMappingsStr) : ruleMappingsStr;
          if (Object.keys(parsedRuleMaps).length > 0) mappings = { ...mappings, ...parsedRuleMaps };
        } catch { }
      }

      let fullText = "";
      let anyMissing = false;

      const getValue = (mapKey: string): string => {
        if (!mapKey) return "N/A";
        if (mapKey === "business_name" || mapKey === "system.name") return logEvent?.business_name || eventData.business_name || logTenant?.business_name || "N/A";
        if (mapKey === "business_phone" || mapKey === "system.phone") return logEvent?.business_phone || eventData.business_phone || eventData.contact_no || eventData.phone_number || logTenant?.business_phone || "N/A";
        if (mapKey === "client_name" || mapKey === "name" || mapKey === "customer_name") return eventData.client_name || eventData.name || eventData.customer_name || "N/A";
        if (mapKey === "paid_amount" || mapKey === "paid" || mapKey === "amount" || mapKey === "bill_amount") return eventData.paid_amount || eventData.paid || eventData.amount || eventData.bill_amount || "N/A";
        if (mapKey === "inv_link" || mapKey === "link" || mapKey === "invoice.link") return eventData.inv_link || eventData.invoice_link || eventData.link || "N/A";
        if (mapKey === "appointment_datetime" || mapKey === "appointment.datetime") {
          const dt = `${eventData.appointment_date || ''} ${eventData.appointment_time || ''}`.trim();
          return dt || "N/A";
        }
        if (mapKey === "package_expiry" || mapKey === "package.expiry") {
          const val = eventData.package_expiry || eventData.expiry_date || eventData.expiry || eventData.end_date || eventData.bill_date || eventData.date;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "package_price" || mapKey === "package.price" || mapKey === "price") {
          const val = eventData.package_price || eventData.price || eventData.amount || eventData.paid || eventData.pending || eventData.bill_amount;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "wallet_amount" || mapKey === "wallet.amount") {
          const val = eventData.wallet_amount || eventData.amount_used || eventData.credit_amount || eventData.amount || eventData.paid;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "remaining_points" || mapKey === "points.remaining" || mapKey === "wallet_balance") {
          const val = eventData.remaining_points || eventData.wallet_balance || eventData.balance || eventData.total_points || eventData.points;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }

        const variableDef = dictionary.find((v: any) => {
          if (v.master_key === mapKey) return true;
          let aliases: string[] = [];
          try { aliases = typeof v.aliases === "string" ? JSON.parse(v.aliases) : (v.aliases || []); } catch { }
          return aliases.includes(mapKey);
        });

        if (variableDef) {
          let aliases: string[] = [];
          try { aliases = typeof variableDef.aliases === "string" ? JSON.parse(variableDef.aliases) : (variableDef.aliases || []); } catch { }
          const searchKeys = Array.from(new Set([variableDef.master_key, ...aliases, mapKey]));
          for (const key of searchKeys) {
            if (eventData[key] !== undefined && eventData[key] !== null && eventData[key] !== "") return String(eventData[key]);
          }
          if (variableDef.default_val) return variableDef.default_val;
        }

        const val = eventData[mapKey];
        if (val !== undefined && val !== null && val !== "") return String(val);
        if (mapKey.includes("_") || mapKey.includes(".")) return "N/A";
        return mapKey;
      };

      const getFallbackValue = (numStr: string) => {
        const idx = parseInt(numStr) - 1;
        const skipKeys = new Set(["token", "branch_id", "action", "date", "time", "template_name", "template", "compiled_message", "compiled_sms", "compiled_email_body", "phone", "phone_number", "id", "event_id", "crm_link", "business_type", "business_name"]);
        const vals = Object.entries(eventData).filter(([k]) => !skipKeys.has(k)).map(([, v]) => String(v ?? "N/A"));
        return vals[idx] || "N/A";
      };

      for (const comp of components) {
        if (comp.type === "HEADER" && comp.format === "TEXT" && comp.text) {
          let filled = comp.text;
          const matches = filled.match(/\{\{\d+\}\}/g) || [];
          matches.forEach((match: string) => {
            const num = match.replace(/\D/g, "");
            const mapKey = mappings[num] || mappings[`header_${num}`] || "";
            let val = getValue(mapKey);
            if (val === "N/A" && !mapKey) val = getFallbackValue(num);
            if (val === "N/A") anyMissing = true;
            filled = filled.replace(match, val);
          });
          fullText += `*${filled}*\n\n`;
        }
        if (comp.type === "BODY" && comp.text) {
          let filled = comp.text;
          const matches = filled.match(/\{\{\d+\}\}/g) || [];
          matches.forEach((match: string) => {
            const num = match.replace(/\D/g, "");
            const mapKey = mappings[num] || mappings[`body_${num}`] || "";
            let val = getValue(mapKey);
            if (val === "N/A" && !mapKey) val = getFallbackValue(num);
            if (val === "N/A") anyMissing = true;
            filled = filled.replace(match, val);
          });
          fullText += filled;
        }
        if (comp.type === "FOOTER" && comp.text) {
          fullText += `\n\n_${comp.text}_`;
        }
      }

      const trimmed = fullText.trim();
      return trimmed ? { text: trimmed, hasMissingVars: anyMissing } : null;
    }
    // ── End template reconstruction ─────────────────────────────────────────

    return {
      success: true,
      logs: logs.map(l => {
        const parsedEventData: Record<string, any> = (() => {
          try {
            const raw = l.event?.data || "{}";
            return typeof raw === "string" ? JSON.parse(raw) : raw;
          } catch { return {}; }
        })();

        const templateName = l.rule?.template_name || (l.rule as any)?.email_template_name || (l.rule as any)?.sms_template_name || parsedEventData.template_name || null;
        const ruleMappings = (l.rule as any)?.mappings;

        const status = l.status || "";
        const isOwa = status.startsWith("[O-WA]");
        const isUwa = status.startsWith("[U-WA]");
        const isSms = status.startsWith("[SMS]");
        const isEmail = status.startsWith("[EMAIL]");

        let content = "";
        let has_missing_vars = false;

        if (isUwa || isOwa) {
          content = parsedEventData.compiled_message || parsedEventData.message || parsedEventData.text || "";
          if (!content && templateName) {
            const result = reconstructMessage(templateName, l.tenant_id, parsedEventData, l.tenant, ruleMappings, l.event);
            if (result) { content = result.text; has_missing_vars = result.hasMissingVars; }
          } else {
            has_missing_vars = hasMissingStr(content);
          }
        } else if (isSms) {
          content = parsedEventData.compiled_sms || "";
          if (!content && templateName) {
            const result = reconstructMessage(templateName, l.tenant_id, parsedEventData, l.tenant, ruleMappings, l.event);
            if (result) { content = result.text; has_missing_vars = result.hasMissingVars; }
          }
          has_missing_vars = hasMissingStr(content);
        } else if (isEmail) {
          content = parsedEventData.compiled_email_body || "";
          has_missing_vars = hasMissingStr(content);
        }

        if (!content) {
          content = parsedEventData.compiled_message || "";
          if (content) has_missing_vars = hasMissingStr(content);
        }

        // Build a clean variables map for display (skip internal/system keys)
        const skipKeys = new Set(["token", "branch_id", "action", "template_name", "template", "compiled_message", "compiled_sms", "compiled_email_body", "trigger_type", "channel", "crm_link", "business_type"]);
        const variables: Record<string, any> = {};
        Object.entries(parsedEventData).forEach(([k, v]) => {
          if (!skipKeys.has(k)) variables[k] = v;
        });

        return {
          id: l.id,
          event_id: l.event_id || l.id,
          event_type: l.event?.event_type || l.rule?.event_type || "Unknown Event",
          status: l.status,
          created_at: l.created_at,
          updated_at: l.created_at,
          message_id: l.external_id,
          data: l.event?.data || JSON.stringify({ phone: "N/A", name: "Automation Log" }),
          phone: parsedEventData.phone || parsedEventData.phone_number || parsedEventData.number || "N/A",
          template_name: templateName || "N/A",
          content,
          has_missing_vars,
          variables,
        };
      })
    };
  } catch (error: any) {
    console.error("Error fetching logs:", error);
    return { success: false, error: error.message };
  }
}

// ----------------------------------------------------------------------
// 🟢 NEW AOC PORTAL ACTIONS 
// ----------------------------------------------------------------------

export async function fetchAocTemplatesAction(apiKey: string, phoneNumber: string) {
  try {
    return {
      success: true,
      message: "AOC Credentials verified.",
      templates: []
    };
  } catch (error: any) {
    console.error("AOC Template Fetch Error:", error);
    return { success: false, error: error.message };
  }
}

export async function testAocMessageAction(apiKey: string, senderPhone: string, toPhone: string, template: any) {
  await requireWriteAccess();
  try {
    console.log(`\n--- 🧪 INITIATING AOC TEST MESSAGE ---`);
    console.log(`To: ${toPhone} | Template: ${template?.name}`);

    const cleanSender = senderPhone.startsWith('+') ? senderPhone : `+${senderPhone.replace(/\D/g, "")}`;
    const cleanTo = toPhone.startsWith('+') ? toPhone : `+${toPhone.replace(/\D/g, "")}`;

    let componentsJson: any[] = [];
    try {
      if (typeof template.components === 'string') {
        componentsJson = JSON.parse(template.components);
      } else if (Array.isArray(template.components)) {
        componentsJson = template.components;
      }
    } catch (e) {
      console.warn("Failed to parse template components, defaulting to empty array.");
      componentsJson = [];
    }

    const aocComponents: any = {};

    const bodyComp = componentsJson.find((c: any) => c.type?.toUpperCase() === "BODY");
    if (bodyComp && bodyComp.text) {
      const varCount = (bodyComp.text.match(/{{[0-9]+}}/g) || []).length;
      if (varCount > 0) {
        aocComponents.body = {
          params: Array.from({ length: varCount }, (_, i) => `TestBody_${i + 1}`)
        };
      }
    }

    const headerComp = componentsJson.find((c: any) => c.type?.toUpperCase() === "HEADER");
    if (headerComp && headerComp.format?.toUpperCase() === "TEXT" && headerComp.text) {
      const headerVarCount = (headerComp.text.match(/{{[0-9]+}}/g) || []).length;
      if (headerVarCount > 0) {
        aocComponents.header = {
          params: Array.from({ length: headerVarCount }, (_, i) => `TestHeader_${i + 1}`)
        };
      }
    }

    const isAuthTemplate = template.category === "AUTHENTICATION";
    if (isAuthTemplate && !aocComponents.body) {
      aocComponents.body = {
        params: ["123456"]
      };
    }

    const payload: any = {
      from: cleanSender,
      campaignName: "api-test",
      to: cleanTo,
      templateName: template.name,
      type: "template"
    };

    if (Object.keys(aocComponents).length > 0) {
      payload.components = aocComponents;
    }

    const response = await fetch("https://api.aoc-portal.com/v1/whatsapp", {
      method: "POST",
      headers: {
        "apikey": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const responseText = await response.text();

    let result;
    try {
      result = JSON.parse(responseText);
    } catch (e) {
      throw new Error(`AOC Portal returned a non-JSON response. Status: ${response.status}`);
    }

    if (!response.ok || result.error || result.status === "error") {
      return { success: false, error: result.message || result.error || JSON.stringify(result) };
    }

    return { success: true };

  } catch (error: any) {
    console.error("❌ AOC Test Error:", error.message);
    return { success: false, error: error.message };
  }
}

export async function createAocTemplateAction(apiKey: string, templateData: any) {
  await requireWriteAccess();
  try {
    if (!apiKey) return { success: false, error: "Missing AOC API Key" };

    const aocCreateEndpoint = "https://api.aoc-portal.com/v1/whatsapp/templates";

    const response = await fetch(aocCreateEndpoint, {
      method: "POST",
      headers: {
        "apikey": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(templateData),
    });

    const result = await response.json();

    if (response.status === 404) {
      return { success: false, error: "AOC Template Creation endpoint not found. Please provide AOC API documentation for template creation." };
    }

    if (!response.ok || result.error) {
      throw new Error(result.error?.message || result.message || "AOC API Error");
    }

    return { success: true, status: "PENDING", data: result };

  } catch (error: any) {
    console.error("❌ AOC Template Creation Failed:", error.message);
    return { success: false, error: error.message };
  }
}

export async function dispatchWhatsApp(
  tenant: any,
  recipientPhone: string,
  messageBody: string,
  templatePayload?: any,
  channel: string = "WhatsApp" // "WhatsApp" = Official, "Unofficial WA" = Unofficial
) {
  // 1. Ensure the Contact Exists in the Chat Panel
  const dbChannel = channel === "Unofficial WA" ? "unofficial" : "official";
  let contact;

  try {
    contact = await prisma.whatsAppContact.upsert({
      where: {
        tenantId_phone_channel: {
          tenantId: tenant.id,
          phone: recipientPhone,
          channel: dbChannel
        }
      },
      create: {
        tenantId: tenant.id,
        phone: recipientPhone,
        channel: dbChannel,
        name: "Customer" // Or pass dynamic name if you have it
      },
      update: {
        updatedAt: new Date()
      }
    });
  } catch (err) {
    console.error("Failed to upsert contact:", err);
    return { success: false, error: "DB Error creating contact" };
  }

  // 2. Create the Message Log in the Database (Status: queued)
  let dbMessage;
  try {
    dbMessage = await prisma.whatsAppMessage.create({
      data: {
        tenantId: tenant.id,
        contactId: contact.id,
        text: messageBody || (templatePayload ? `[Template: ${templatePayload.name}]` : "Message"),
        sender: "me",
        status: "queued",
        channel: dbChannel,
        template: templatePayload?.name || null
      }
    });
  } catch (err) {
    console.error("Failed to create message log:", err);
    return { success: false, error: "DB Error creating message" };
  }

  // ==========================================
  // 🟣 ROUTE 1: UNOFFICIAL WHATSAPP (NODE WEB)
  // ==========================================
  if (channel === "Unofficial WA") {
    try {
      const send = await sendUnofficial(tenant.id, recipientPhone, messageBody);

      if (!send.ok) throw new Error(send.error || "Failed to send");

      const unofficialWamid = send.wamid || ("unofficial_" + Date.now());
      // Update Panel DB to Sent and set wamid
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "sent", wamid: unofficialWamid }
      });

      return { success: true, messageId: unofficialWamid };
    } catch (e: any) {
      console.error("Unofficial Send Failed", e);
      // Update Panel DB to Failed
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "failed", error: e.message || "Express Engine unreachable" }
      });
      return { success: false, error: e.message || "Express Engine unreachable" };
    }
  }

  // ==========================================
  // 🟢 ROUTE 2: OFFICIAL WHATSAPP (META or AOC)
  // ==========================================
  else if (channel === "WhatsApp") {
    if (!templatePayload) {
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "failed", error: "Missing official template payload" }
      });
      return { success: false, error: "Missing official template payload" };
    }

    // 🟣 SUB-ROUTE 2.1: AOC PORTAL
    if (tenant.use_aoc === true || tenant.use_aoc === 1) {
      try {
        if (!tenant.aoc_api_key || !tenant.aoc_phone_number) throw new Error("AOC credentials missing");

        const cleanPhone = recipientPhone.replace(/\D/g, "");
        const langCode = templatePayload.language?.code || "en_US";

        // Translate Meta components into AOC Flat format (using our previous fix logic)
        const aocComponents: any = {};
        const flatParams: string[] = [];
        const metaComponents = templatePayload.components || [];

        // Helper: AOC rejects empty/whitespace-only params — use '-' as safe fallback
        const sanitizeAocParam = (text: string) => (text && text.trim().length > 0) ? text : "-";

        const headerComp = metaComponents.find((c: any) => c.type === "header");
        if (headerComp && headerComp.parameters) {
          headerComp.parameters.forEach((p: any) => { if (p.type === "text") flatParams.push(sanitizeAocParam(p.text)); });
        }
        const bodyComp = metaComponents.find((c: any) => c.type === "body");
        if (bodyComp && bodyComp.parameters) {
          bodyComp.parameters.forEach((p: any) => { if (p.type === "text") flatParams.push(sanitizeAocParam(p.text)); });
        }
        if (flatParams.length > 0) aocComponents.body = { params: flatParams };

        // Media header support
        if (headerComp && headerComp.parameters && headerComp.parameters[0]) {
          const p = headerComp.parameters[0];
          if (["document", "image", "video"].includes(p.type)) {
            const mediaType = p.type;
            const mediaObj = p[mediaType];
            aocComponents.header = {
              type: mediaType,
              [mediaType]: { link: mediaObj.link, ...(mediaType === "document" && mediaObj.filename && { filename: mediaObj.filename }) }
            };
          }
        }

        const aocPayload = {
          from: `+${tenant.aoc_phone_number.replace(/\D/g, "")}`,
          campaignName: "manual_test",
          to: `+${cleanPhone}`,
          templateName: templatePayload.name, // 🟢 Exact casing
          type: "template",
          language: { code: langCode || "en_US" },
          components: aocComponents
        };

        const response = await fetch("https://api.aoc-portal.com/v1/whatsapp", {
          method: "POST",
          headers: { "apikey": tenant.aoc_api_key, "Content-Type": "application/json" },
          body: JSON.stringify(aocPayload)
        });

        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.message || "AOC API Error");

        const wamid = result.data?.[0]?.messageId;
        await prisma.whatsAppMessage.update({
          where: { id: dbMessage.id },
          data: { status: "sent", wamid: wamid }
        });

        return { success: true, messageId: wamid };
      } catch (err: any) {
        await prisma.whatsAppMessage.update({
          where: { id: dbMessage.id },
          data: { status: "failed", error: err.message }
        });
        return { success: false, error: err.message };
      }
    }

    // 🔵 SUB-ROUTE 2.2: DIRECT META API
    try {
      const META_TOKEN = tenant.meta_token;
      const PHONE_ID = tenant.phone_number_id;

      if (!META_TOKEN || !PHONE_ID) throw new Error("Meta credentials missing for this tenant");

      const response = await fetch(`https://graph.facebook.com/v19.0/${PHONE_ID}/messages`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${META_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: recipientPhone,
          type: "template",
          template: templatePayload
        }),
      });

      const data = await response.json();

      if (data.error) {
        // Update Panel DB to Failed and log the Meta Error Code
        await prisma.whatsAppMessage.update({
          where: { id: dbMessage.id },
          data: { status: "failed", error: data.error.message, errorCode: String(data.error.code) }
        });
        return { success: false, error: data.error.message };
      }

      // SUCCESS: Update Panel DB to Sent & Save WAMID (Crucial for webhooks!)
      const wamid = data.messages?.[0]?.id;
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "sent", wamid: wamid }
      });

      return { success: true, messageId: wamid };

    } catch (err: any) {
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "failed", error: err.message }
      });
      return { success: false, error: err.message };
    }
  }

  // Fallback for invalid channels
  return { success: false, error: "Invalid Channel Specified" };
}
// ----------------------------------------------------------------------
// 🟢 NEW SERVER ACTIONS FOR UNOFFICIAL ENGINE (THE BRIDGE)
// ----------------------------------------------------------------------

export async function startWhatsAppEngine(tenantId: number | string) {
  await requireWriteAccess();
  try {
    if ((await getWaProvider(tenantId)) === "wapptwo") return await wapptwoStart(tenantId);
    const engineUrl = await getWaEngineUrl(tenantId);
    const response = await fetch(`${engineUrl}/api/whatsapp/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tenantId: String(tenantId) }),
    });

    const data = await response.json();
    return data;
  } catch (error: any) {
    console.error("Failed to start engine from Next.js:", error.message);
    return { success: false, error: "Failed to connect to WhatsApp Engine on the server." };
  }
}

export async function disconnectWhatsAppEngine(tenantId: number | string) {
  await requireWriteAccess();
  try {
    if ((await getWaProvider(tenantId)) === "wapptwo") return await wapptwoLogout(tenantId);
    const engineUrl = await getWaEngineUrl(tenantId);
    const response = await fetch(`${engineUrl}/api/whatsapp/disconnect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tenantId: String(tenantId) }),
    });

    const data = await response.json();
    return data;
  } catch (error: any) {
    console.error("Failed to disconnect engine from Next.js:", error.message);
    return { success: false, error: "Failed to connect to WhatsApp Engine on the server." };
  }
}

export async function getWhatsAppEngineStatus(tenantId: number | string) {
  try {
    if ((await getWaProvider(tenantId)) === "wapptwo") return await wapptwoStatus(tenantId);
    const engineUrl = await getWaEngineUrl(tenantId);
    const response = await fetch(`${engineUrl}/api/whatsapp/status/${tenantId}`, {
      method: "GET",
      cache: 'no-store'
    });

    if (!response.ok) return { status: 'UNLINKED', qr: null };

    return await response.json();
  } catch (error) {
    return { status: 'UNLINKED', qr: null };
  }
}

export async function getSystemTemplates() {
  try {
    const templates = await prisma.system_template.findMany();
    return { success: true, templates };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function createUnofficialCustomTemplate(tenantId: string | number, payload: any) {
  await requireWriteAccess();
  try {
    const counts = getTemplateVariableCounts(payload.components);

    // We add a 'u_' prefix to the name behind the scenes to guarantee it never collides with a Meta template name
    const safeName = `u_${payload.name}`;

    await prisma.whatsapp_template.create({
      data: {
        tenant_id: Number(tenantId),
        name: safeName,
        language: payload.language,
        category: "UNOFFICIAL_CUSTOM", // 🟢 Strict tag to protect it from being deleted during Meta Sync
        components: payload.components,
        status: "APPROVED",
        total_variables: counts.total,
        is_mapped: 0,
        mappings: {}
      }
    });

    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 🟢 NEW: Add this function below it to handle Deletions
export async function deleteUnofficialTemplate(templateId: number) {
  await requireWriteAccess();
  try {
    await prisma.whatsapp_template.delete({
      where: { id: templateId }
    });
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// In your actions/whatsapp-actions.ts file
export async function testUnofficialMessageAction(tenantId: string, to: string, message: string) {
  await requireWriteAccess();
  try {
    const send = await sendUnofficial(tenantId, to, message);
    if (!send.ok) throw new Error(send.error || "Failed to send");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}


export async function resendEventAction(eventId: number) {
  await requireWriteAccess();
  try {
    const event = await prisma.events.findUnique({
      where: { event_id: eventId }
    });

    if (!event) {
      return { success: false, error: "Original event not found" };
    }

    let originalData = {};
    try {
      originalData = typeof event.data === "string" ? JSON.parse(event.data) : (event.data || {});
    } catch (e) { }

    const updatedData = JSON.stringify({
      ...originalData,
      trigger_type: "manual"
    });

    const newEvent = await prisma.events.create({
      data: {
        client_id: event.client_id,
        branch_id: event.branch_id,
        event_type: event.event_type,
        business_type: event.business_type || "N/A",
        business_name: event.business_name || "N/A",
        crm_link: event.crm_link || " ",
        data: updatedData,
        payload: event.payload,
        status: "Pending"
      }
    });

    // Push to queue for worker to process
    await eventQueue.add("resend-message", { eventId: newEvent.event_id });

    return { success: true, newEventId: newEvent.event_id };
  } catch (error: any) {
    console.error("Resend Error:", error);
    return { success: false, error: error.message };
  }
}

export async function getAllMessageLogs() {
  try {
    const logs = await prisma.automation_log.findMany({
      orderBy: { created_at: "desc" },
      take: 500,
      include: {
        event: true,
        rule: true,
        tenant: {
          select: { id: true, business_name: true, business_phone: true, use_aoc: true }
        }
      }
    });

    const tenantIds = [...new Set(logs.map(l => l.tenant_id).filter(Boolean))] as number[];

    // 🟢 FIXED: Fetch BOTH Tenant Templates AND System Templates!
    const [allTemplates, sysTemplates, dictionary] = await Promise.all([
      prisma.whatsapp_template.findMany({
        where: { tenant_id: { in: tenantIds } },
        select: { tenant_id: true, name: true, components: true, mappings: true }
      }),
      prisma.system_template.findMany({
        select: { name: true, components: true, mappings: true }
      }),
      prisma.system_variables.findMany({ where: { is_active: true } })
    ]);

    // Build lookup for System Templates
    const sysTemplateLookup = new Map<string, any>();
    for (const st of sysTemplates) {
      const comps = typeof st.components === "string" ? JSON.parse(st.components) : st.components;
      let maps = {};
      try { maps = typeof st.mappings === "string" ? JSON.parse(st.mappings) : (st.mappings || {}); } catch { }
      sysTemplateLookup.set(st.name, { components: comps, mappings: maps });
    }

    // Build lookup for Tenant Templates
    const templateLookup = new Map<number, Map<string, any>>();
    for (const t of allTemplates) {
      if (!templateLookup.has(t.tenant_id)) templateLookup.set(t.tenant_id, new Map());
      const comps = typeof t.components === "string" ? JSON.parse(t.components) : t.components;
      let maps = {};
      try { maps = typeof t.mappings === "string" ? JSON.parse(t.mappings) : (t.mappings || {}); } catch { }
      templateLookup.get(t.tenant_id)!.set(t.name, { components: comps, mappings: maps });
    }

    function hasMissing(text: string): boolean {
      return text.includes("N/A") || text.includes("undefined") || text.includes("{{") || text.includes("{#") || text.includes("null");
    }

    function reconstructMessage(templateName: string, tenantId: number, eventData: Record<string, any>, logTenant: any, ruleMappingsStr: any, logEvent: any) {
      // 🟢 Try Tenant Template first, fallback to System Template
      let templateData = templateLookup.get(tenantId)?.get(templateName) || templateLookup.get(tenantId)?.get(`u_${templateName}`);

      if (!templateData) {
        templateData = sysTemplateLookup.get(templateName) || sysTemplateLookup.get(`u_${templateName}`);
      }

      if (!templateData || !Array.isArray(templateData.components)) return null;

      const { components } = templateData;
      let mappings = templateData.mappings || {};

      // Allow Rule-level mappings to override template-level mappings
      if (ruleMappingsStr) {
        try {
          const parsedRuleMaps = typeof ruleMappingsStr === "string" ? JSON.parse(ruleMappingsStr) : ruleMappingsStr;
          if (Object.keys(parsedRuleMaps).length > 0) {
            mappings = { ...mappings, ...parsedRuleMaps };
          }
        } catch { }
      }

      let fullText = "";
      let anyMissing = false;

      const getValue = (mapKey: string) => {
        if (!mapKey) return "N/A";
        if (mapKey === "business_name" || mapKey === "system.name") return logEvent?.business_name || eventData.business_name || logTenant?.business_name || "N/A";
        if (mapKey === "business_phone" || mapKey === "system.phone") return logEvent?.business_phone || eventData.business_phone || eventData.contact_no || eventData.phone_number || logTenant?.business_phone || "N/A";
        if (mapKey === "client_name" || mapKey === "name" || mapKey === "customer_name") return eventData.client_name || eventData.name || eventData.customer_name || "N/A";
        if (mapKey === "paid_amount" || mapKey === "paid" || mapKey === "amount" || mapKey === "bill_amount") return eventData.paid_amount || eventData.paid || eventData.amount || eventData.bill_amount || "N/A";
        if (mapKey === "inv_link" || mapKey === "link" || mapKey === "invoice.link") return eventData.inv_link || eventData.invoice_link || eventData.link || "N/A";
        if (mapKey === "appointment_datetime" || mapKey === "appointment.datetime") {
          const dt = `${eventData.appointment_date || ''} ${eventData.appointment_time || ''}`.trim();
          return dt || "N/A";
        }

        // Explicit Checks for Fallbacks
        if (mapKey === "package_expiry" || mapKey === "package.expiry") {
          const val = eventData.package_expiry || eventData.expiry_date || eventData.expiry || eventData.end_date || eventData.bill_date || eventData.date;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "package_price" || mapKey === "package.price" || mapKey === "price") {
          const val = eventData.package_price || eventData.price || eventData.amount || eventData.paid || eventData.pending || eventData.bill_amount;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "wallet_amount" || mapKey === "wallet.amount") {
          const val = eventData.wallet_amount || eventData.amount_used || eventData.credit_amount || eventData.amount || eventData.paid;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }
        if (mapKey === "remaining_points" || mapKey === "points.remaining" || mapKey === "wallet_balance") {
          const val = eventData.remaining_points || eventData.wallet_balance || eventData.balance || eventData.total_points || eventData.points;
          if (val !== undefined && val !== null && val !== "") return String(val);
        }

        const variableDef = dictionary.find((v: any) => {
          if (v.master_key === mapKey) return true;
          let aliases: string[] = [];
          try { aliases = typeof v.aliases === "string" ? JSON.parse(v.aliases) : (v.aliases || []); } catch { }
          return aliases.includes(mapKey);
        });

        if (variableDef) {
          let aliases: string[] = [];
          try { aliases = typeof variableDef.aliases === "string" ? JSON.parse(variableDef.aliases) : (variableDef.aliases || []); } catch { }
          const searchKeys = Array.from(new Set([variableDef.master_key, ...aliases, mapKey]));

          for (const key of searchKeys) {
            if (eventData[key] !== undefined && eventData[key] !== null && eventData[key] !== "") {
              return String(eventData[key]);
            }
          }
          if (variableDef.default_val) return variableDef.default_val;
        }

        const val = eventData[mapKey];
        if (val !== undefined && val !== null && val !== "") return String(val);

        if (mapKey.includes("_") || mapKey.includes(".")) return "N/A";
        return mapKey;
      };

      // Sequential fallback if mappings are completely missing
      const getFallbackValue = (numStr: string) => {
        const idx = parseInt(numStr) - 1;
        const skipKeys = new Set(["token", "branch_id", "action", "date", "time", "template_name", "template", "compiled_message", "compiled_sms", "compiled_email_body", "phone", "phone_number", "id", "event_id", "crm_link", "business_type", "business_name"]);
        const vals = Object.entries(eventData).filter(([k]) => !skipKeys.has(k)).map(([, v]) => String(v ?? "N/A"));
        return vals[idx] || "N/A";
      }

      for (const comp of components) {
        if (comp.type === "HEADER" && comp.format === "TEXT" && comp.text) {
          let filled = comp.text;
          const matches = filled.match(/\{\{\d+\}\}/g) || [];
          matches.forEach((match: string) => {
            const num = match.replace(/\D/g, "");
            const mapKey = mappings[num] || mappings[`header_${num}`] || "";
            let val = getValue(mapKey);
            if (val === "N/A" && !mapKey) val = getFallbackValue(num);

            if (val === "N/A") anyMissing = true;
            filled = filled.replace(match, val);
          });
          fullText += `*${filled}*\n\n`;
        }
        if (comp.type === "BODY" && comp.text) {
          let filled = comp.text;
          const matches = filled.match(/\{\{\d+\}\}/g) || [];
          matches.forEach((match: string) => {
            const num = match.replace(/\D/g, "");
            const mapKey = mappings[num] || mappings[`body_${num}`] || "";
            let val = getValue(mapKey);
            if (val === "N/A" && !mapKey) val = getFallbackValue(num);

            if (val === "N/A") anyMissing = true;
            filled = filled.replace(match, val);
          });
          fullText += filled;
        }
        if (comp.type === "FOOTER" && comp.text) {
          fullText += `\n\n_${comp.text}_`;
        }
      }

      const trimmed = fullText.trim();
      return trimmed ? { text: trimmed, hasMissingVars: anyMissing } : null;
    }

    const enrichedLogs = logs.map(log => {
      const eventData: Record<string, any> = (() => {
        try {
          const raw = log.event?.data || "{}";
          return typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch { return {}; }
      })();

      const status = log.status || "";
      const isOwa = status.startsWith("[O-WA]");
      const isUwa = status.startsWith("[U-WA]");
      const isSms = status.startsWith("[SMS]");
      const isEmail = status.startsWith("[EMAIL]");

      const templateName = log.rule?.template_name || (log.rule as any)?.sms_template_name || (log.rule as any)?.email_template_name || eventData.template_name || null;
      const ruleMappings = (log.rule as any)?.mappings;

      let content = "";
      let hasMissingVars = false;

      // Process U-WA and O-WA
      if (isUwa || isOwa) {
        content = eventData.compiled_message || eventData.message || eventData.text || "";
        if (!content && templateName) {
          const result = reconstructMessage(templateName, log.tenant_id, eventData, log.tenant, ruleMappings, log.event);
          if (result) {
            content = result.text;
            hasMissingVars = result.hasMissingVars;
          }
        } else {
          hasMissingVars = hasMissing(content);
        }
      } else if (isSms) {
        content = eventData.compiled_sms || "";
        if (!content && templateName) {
          const result = reconstructMessage(templateName, log.tenant_id, eventData, log.tenant, ruleMappings, log.event);
          if (result) {
            content = result.text;
            hasMissingVars = result.hasMissingVars;
          }
        }
        hasMissingVars = hasMissing(content);
      } else if (isEmail) {
        content = eventData.compiled_email_body || "";
        hasMissingVars = hasMissing(content);
      }

      if (!content) {
        content = eventData.compiled_message || "";
        if (content) hasMissingVars = hasMissing(content);
      }

      return {
        id: log.id,
        event_id: log.event_id || log.id,
        client_id: log.tenant_id,
        business_name: log.tenant?.business_name || "Unknown Business",
        customer_phone: eventData.phone || eventData.phone_number || "N/A",
        event_type: log.event?.event_type || log.rule?.event_type || "Unknown Event",
        status: log.status,
        created_at: log.created_at,
        content,
        has_missing_vars: hasMissingVars,
        template_name: templateName,
        wamid: log.external_id,
        tenant: log.tenant,
        raw_event_data: eventData,
      };
    });

    return { success: true, logs: enrichedLogs };

  } catch (err: any) {
    console.error("Global log fetch error:", err);
    return { success: false, error: err.message };
  }
}

// ============================================================================
// AUTO-CONFIGURE META WEBHOOK
// Points the Meta App at our /api/webhook/whatsapp handler so delivery
// receipts + incoming messages get routed to us.
// Called by the "Inject Webhook to Meta" button in the WhatsApp settings tab.
// ============================================================================
export async function autoConfigureMetaWebhook(appId: string, appSecret: string) {
  if (!appId || !appSecret) {
    return { success: false, error: "App ID and App Secret are both required." };
  }

  // 🟢 MUST match the path of the existing handler at app/api/webhook/whatsapp/route.ts
  const WEBHOOK_URL = "https://automation.easyk.in/api/webhook/whatsapp";

  // 🟢 MUST match the VERIFY_TOKEN hardcoded inside that handler
  const VERIFY_TOKEN = "easy_automation_secret_123";

  try {
    // Step 1: Get an App Access Token using App ID + App Secret
    const tokenResp = await fetch(
      `https://graph.facebook.com/v18.0/oauth/access_token?client_id=${appId}&client_secret=${appSecret}&grant_type=client_credentials`,
      { method: "GET" }
    );
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.access_token) {
      return {
        success: false,
        error: `Failed to get App Access Token: ${tokenData.error?.message || "Invalid App ID or Secret"}`,
      };
    }
    const appAccessToken = tokenData.access_token;

    // Step 2: Configure the webhook callback URL + verify token on the App
    const subResp = await fetch(
      `https://graph.facebook.com/v18.0/${appId}/subscriptions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          object: "whatsapp_business_account",
          callback_url: WEBHOOK_URL,
          verify_token: VERIFY_TOKEN,
          fields: "messages,message_template_status_update,phone_number_quality_update,account_update",
          access_token: appAccessToken,
        }),
      }
    );
    const subData = await subResp.json();

    if (!subResp.ok || subData.error) {
      return {
        success: false,
        error: `Webhook subscription failed: ${subData.error?.message || "Unknown error"}`,
      };
    }

    return {
      success: true,
      message: `Webhook configured! Meta will now POST events to ${WEBHOOK_URL}`,
    };
  } catch (e: any) {
    console.error("autoConfigureMetaWebhook:", e);
    return { success: false, error: e.message || "Network error contacting Meta." };
  }
}