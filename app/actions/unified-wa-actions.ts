"use server";

import { prisma } from "@/lib/prisma";
import { requireWriteAccess } from "@/lib/auth-guard";

const META_API_BASE = "https://graph.facebook.com/v19.0";
const ENGINE_BASE_URL = "http://127.0.0.1:3001/api/whatsapp"; // URL for your Node.js WhatsApp Web Engine

// ═════════════════════════════════════════════════════════════════════════════
// 1. GET CHATS
// ═════════════════════════════════════════════════════════════════════════════
export async function getUnifiedChats(tenantId: number, channel: "official" | "unofficial") {
  try {
    const chats = await prisma.whatsAppContact.findMany({
      where: { tenantId, channel },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          // Sidebar preview needs only the text/type — NOT the (often huge,
          // base64) mediaData column. Excluding it avoids loading megabytes of
          // media just to render a one-line preview.
          select: {
            id: true, text: true, sender: true, status: true, channel: true,
            createdAt: true, mediaType: true, mediaName: true, mediaMime: true,
          },
        }
      },
      orderBy: { updatedAt: 'desc' },
    });
    return { success: true, chats };
  } catch (error: any) {
    console.error("Database Error in getUnifiedChats:", error.message);
    return { success: false, error: "Failed to load chats" };
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. GET MESSAGES (includes media fields)
// ═════════════════════════════════════════════════════════════════════════════
export async function getUnifiedMessages(contactId: number) {
  try {
    const messages = await prisma.whatsAppMessage.findMany({
      where: { contactId },
      orderBy: { createdAt: 'asc' },
    });

    await prisma.whatsAppContact.update({
      where: { id: contactId },
      data: { unread: 0 }
    });

    return { success: true, messages };
  } catch (error: any) {
    console.error("Database Error in getUnifiedMessages:", error.message);
    return { success: false, error: "Failed to load messages" };
  }
}
// ═════════════════════════════════════════════════════════════════════════════
// 3. GET LOGS — automation + campaign sends (matches /dashboard/logs source)
// ═════════════════════════════════════════════════════════════════════════════
export async function getUnifiedLogs(tenantId: number) {
  try {
    const rows = await prisma.automation_log.findMany({
      where: { tenant_id: tenantId },
      include: { rule: true, event: true },   // adjust to your actual relations
      orderBy: { created_at: "desc" },
      take: 100,
    });

    const logs = rows.map((r: any) => {
      // status string looks like "SENT", or "[U-WA] Failed (Manual Test): ..."
      const raw = String(r.status || "");
      const isFailed = /fail/i.test(raw);
      const channel =
        /\[O-WA\]|official/i.test(raw) ? "official" : "unofficial";

      return {
        id: r.id,
        timestamp: (r.created_at ?? new Date()).toISOString(),
        event: isFailed ? "failed" : "sent",
        channel,
        phone: r.event?.data ? safePhone(r.event.data) : "",
        message_preview: raw.slice(0, 60) + (raw.length > 60 ? "..." : ""),
        wamid: r.external_id || null,
        error: isFailed ? raw : null,
        error_code: null,
        template: r.rule?.template_name || null,
        direction: "outbound",   // 🟢 automation/campaign sends are always outbound
      };
    });

    return { success: true, logs };
  } catch (error: any) {
    console.error("Database Error in getUnifiedLogs:", error.message);
    return { success: false, error: "Failed to load logs" };
  }
}

function safePhone(data: any): string {
  try {
    const d = typeof data === "string" ? JSON.parse(data) : data;
    return String(d.phone || d.cont || "");
  } catch { return ""; }
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. SEND MESSAGE
// ═════════════════════════════════════════════════════════════════════════════
export async function sendUnifiedMessage(
  tenantId: number,
  contactId: number,
  phone: string,
  text: string,
  channel: "official" | "unofficial",
  fileData?: { name: string, type: string, size: number, data: string }
) {
  await requireWriteAccess();
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

    const dbText = fileData ? (text ? `${text}` : `[${fileData.type.startsWith('image/') ? 'image' : fileData.type.startsWith('video/') ? 'video' : 'document'}]`) : text;

    // Save as "queued" first for optimistic UI
    const dbMessage = await prisma.whatsAppMessage.create({
      data: {
        tenantId,
        contactId,
        text: dbText,
        sender: "me",
        status: "queued",
        channel,
        // Store media info immediately so it renders in the UI
        ...(fileData ? {
          mediaType: fileData.type.startsWith('image/') ? 'image' : fileData.type.startsWith('video/') ? 'video' : 'document',
          mediaData: fileData.data,
          mediaName: fileData.name,
          mediaMime: fileData.type,
        } : {})
      }
    });

    // ── OFFICIAL API ──────────────────────────────────────────────────────────
    if (channel === "official") {
      if (!tenant?.meta_token || !tenant?.phone_number_id) {
        return updateToFailed(dbMessage.id, "Client has no Official Meta Credentials linked.");
      }

      let payload: any = {
        messaging_product: "whatsapp",
        to: phone,
      };

      if (fileData) {
        try {
          const base64Data = fileData.data.split(',')[1];
          const buffer = Buffer.from(base64Data, 'base64');
          const blob = new Blob([buffer], { type: fileData.type });

          const uploadForm = new FormData();
          uploadForm.append("file", blob as any, fileData.name);
          uploadForm.append("type", fileData.type);
          uploadForm.append("messaging_product", "whatsapp");

          const uploadRes = await fetch(`${META_API_BASE}/${tenant.phone_number_id}/media`, {
            method: "POST",
            headers: { "Authorization": `Bearer ${tenant.meta_token}` },
            body: uploadForm
          });

          const uploadData = await uploadRes.json();
          if (uploadData.error) {
            return updateToFailed(dbMessage.id, uploadData.error.message || "Media Upload Failed", uploadData.error.code?.toString());
          }

          const mediaId = uploadData.id;
          const mediaType = fileData.type.startsWith("image/") ? "image" : fileData.type.startsWith("video/") ? "video" : "document";

          payload.type = mediaType;
          payload[mediaType] = { id: mediaId, ...(text ? { caption: text } : {}), ...(mediaType === "document" ? { filename: fileData.name } : {}) };
        } catch (mediaErr: any) {
          return updateToFailed(dbMessage.id, "Media processing failed: " + mediaErr.message);
        }
      } else {
        payload.type = "text";
        payload.text = { body: text };
      }

      const response = await fetch(`${META_API_BASE}/${tenant.phone_number_id}/messages`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${tenant.meta_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const metaData = await response.json();
      if (metaData.error) {
        return updateToFailed(dbMessage.id, metaData.error.message, metaData.error.code?.toString());
      }

      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: { status: "sent", wamid: metaData.messages[0].id }
      });

      await prisma.whatsAppContact.update({
        where: { id: contactId },
        data: { updatedAt: new Date() }
      });

      return { success: true };

      // ── UNOFFICIAL WEB ENGINE ─────────────────────────────────────────────────
    } else {
      const payload: any = {
        tenantId,
        to: phone,
        message: text || "",
      };

      // Pass media in the exact format the engine expects
      if (fileData) {
        payload.media = {
          data: fileData.data,        // full base64 data URI e.g. "data:image/jpeg;base64,..."
          mimetype: fileData.type,
          filename: fileData.name,
        };
      }

      let engineRes;
      try {
        const response = await fetch(`${ENGINE_BASE_URL}/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        engineRes = await response.json();
      } catch (fetchErr: any) {
        return updateToFailed(dbMessage.id, "Cannot reach WhatsApp Engine. Is it running?");
      }

      if (!engineRes.success) {
        return updateToFailed(dbMessage.id, engineRes.error || "Engine Error");
      }

      // Save the wamid returned by the engine so message_ack can update status later
      await prisma.whatsAppMessage.update({
        where: { id: dbMessage.id },
        data: {
          status: "sent",
          wamid: engineRes.wamid || null   // e.g. "true_919876543210@c.us_ABCDEF123"
        }
      });

      await prisma.whatsAppContact.update({
        where: { id: contactId },
        data: { updatedAt: new Date() }
      });

      return { success: true };
    }

  } catch (error: any) {
    console.error("sendUnifiedMessage error:", error.message);
    return { success: false, error: error.message };
  }
}

// ─── Helper: mark a message as failed ────────────────────────────────────────
async function updateToFailed(id: number, error: string, errorCode?: string) {
  await prisma.whatsAppMessage.update({
    where: { id },
    data: { status: "failed", error, errorCode }
  });
  return { success: false, error };
}


// ═════════════════════════════════════════════════════════════════════════════
// 5. UNOFFICIAL ENGINE CONTROLS (Missing Functions Added)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Commands the backend Node.js server to initialize a WhatsApp Web session
 */
export async function startWhatsAppEngine(tenantId: string | number) {
  await requireWriteAccess();
  try {
    const response = await fetch(`${ENGINE_BASE_URL}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: tenantId.toString() })
    });

    if (!response.ok) {
      throw new Error(`Engine responded with status: ${response.status}`);
    }

    return await response.json();
  } catch (error: any) {
    console.error("Error starting WhatsApp Engine:", error.message);
    return { success: false, error: "Failed to connect to engine. Ensure your Node server is running." };
  }
}

/**
 * Polls the backend Node.js server to get the current connection status & QR code
 */
export async function getWhatsAppEngineStatus(tenantId: string | number) {
  try {
    const response = await fetch(`${ENGINE_BASE_URL}/status?tenantId=${tenantId}`, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      // Important: Ensure Next.js doesn't aggressively cache polling requests
      cache: 'no-store'
    });

    if (!response.ok) {
      return { status: "ERROR", error: "Engine returned an error state." };
    }

    return await response.json();
    // Expected return format: { status: "QR_READY", qr: "base64_string...", number: "919876543210" }
  } catch (error: any) {
    // Fail silently to prevent console spam during standard polling intervals
    return { status: "ERROR", error: "Engine unreachable" };
  }
}

/**
 * Commands the backend Node.js server to disconnect/logout the WhatsApp Web session
 */
export async function disconnectWhatsAppEngine(tenantId: string | number) {
  await requireWriteAccess();
  try {
    const response = await fetch(`${ENGINE_BASE_URL}/disconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: tenantId.toString() })
    });

    if (!response.ok) {
      throw new Error(`Engine responded with status: ${response.status}`);
    }

    return await response.json();
  } catch (error: any) {
    console.error("Error disconnecting WhatsApp Engine:", error.message);
    return { success: false, error: "Failed to disconnect engine." };
  }
}