"use server"

import { prisma } from "@/lib/prisma";
import { getWaEngineUrl, setWaProvider, getWaProvider, sendUnofficial, type WaProvider } from "@/lib/wa-engine";
import { getWapptwoCreds, setWapptwoCreds, wapptwoStart, wapptwoStatus, wapptwoLogout } from "@/lib/wa-wapptwo";

// Let the UI read/set which engine (baileys | whatsmeow | wapptwo) a client uses.
export async function getUnofficialProvider(tenantId: number | string): Promise<WaProvider> {
  return getWaProvider(tenantId);
}

export async function setUnofficialProvider(tenantId: number | string, provider: WaProvider) {
  try {
    await setWaProvider(tenantId, provider);
    return { success: true, provider };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// wapptwo per-client credentials (instance_id + access_token).
export async function getUnofficialWapptwoCreds(tenantId: number | string) {
  return getWapptwoCreds(tenantId);
}

export async function setUnofficialWapptwoCreds(tenantId: number | string, instanceId: string, token: string) {
  try {
    await setWapptwoCreds(tenantId, instanceId, token);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// Per-client U-WA send pacing (seconds between messages). Default 120.
export async function getUnofficialDelay(tenantId: number | string): Promise<number> {
  try {
    const rows = await prisma.$queryRawUnsafe<{ wa_unofficial_delay_seconds: number }[]>(
      `SELECT wa_unofficial_delay_seconds FROM tenant WHERE id = ? LIMIT 1`,
      Number(tenantId)
    );
    const v = Number(rows?.[0]?.wa_unofficial_delay_seconds);
    return Number.isFinite(v) && v >= 0 ? v : 120;
  } catch {
    return 120;
  }
}

export async function setUnofficialDelay(tenantId: number | string, seconds: number) {
  try {
    const s = Math.max(0, Math.min(3600, Math.round(Number(seconds) || 0))); // clamp 0s–1h
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wa_unofficial_delay_seconds = ? WHERE id = ?`,
      s, Number(tenantId)
    );
    return { success: true, seconds: s };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// Read the reach-out timelock (463) status for a number, if any.
export async function getUnofficialTimelock(tenantId: number | string): Promise<{ locked: boolean; until: string | null }> {
  try {
    const rows = await prisma.$queryRawUnsafe<{ wa_timelock_until: Date | null }[]>(
      `SELECT wa_timelock_until FROM tenant WHERE id = ? LIMIT 1`,
      Number(tenantId)
    );
    const until = rows?.[0]?.wa_timelock_until ?? null;
    const locked = until ? new Date(until).getTime() > Date.now() : false;
    return { locked, until: until ? new Date(until).toISOString() : null };
  } catch {
    return { locked: false, until: null };
  }
}

// ============================================================================
// 1. GET ALL CHATS FOR THE SIDEBAR
// ============================================================================
export async function getUnofficialChats(tenantId: number) {
  try {
    const chats = await prisma.wa_chat.findMany({
      where: { tenant_id: Number(tenantId) },
      include: { 
        // Grab the single most recent message to show as a preview in the sidebar
        messages: { 
          take: 1, 
          orderBy: { created_at: 'desc' } 
        } 
      },
      orderBy: { updated_at: 'desc' } // Most recently active chats at the top
    });

    return { success: true, chats };
  } catch (error: any) {
    console.error("Failed to fetch chats:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 2. GET ALL MESSAGES FOR A SPECIFIC CHAT
// ============================================================================
export async function getUnofficialMessages(chatId: number) {
  try {
    // 1. Fetch the messages
    const messages = await prisma.wa_message.findMany({
      where: { chat_id: Number(chatId) },
      orderBy: { created_at: 'asc' } // Oldest first, newest at the bottom
    });

    // 2. Clear the "unread" count since the user just opened this chat
    await prisma.wa_chat.update({
      where: { id: Number(chatId) },
      data: { unread: 0 }
    });

    return { success: true, messages };
  } catch (error: any) {
    console.error("Failed to fetch messages:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 3. SEND A NEW MESSAGE
// ============================================================================
export async function sendUnofficialMessage(tenantId: number, chatId: number, phone: string, text: string) {
  try {
    if (!tenantId || !phone || !text) {
      throw new Error("Missing required fields to send message.");
    }

    // 1. Send via the tenant's chosen provider (baileys / whatsmeow / wapptwo)
    const send = await sendUnofficial(tenantId, phone, text);
    if (!send.ok) {
      throw new Error(send.error || "Failed to send message via engine.");
    }

    // 2. If it actually sent successfully, save it to the database!
    const savedMessage = await prisma.wa_message.create({
      data: {
        chat_id: Number(chatId),
        text: text,
        sender: "me",
        status: "sent"
      }
    });

    // 3. Update the chat's "updated_at" timestamp so it bumps to the top of the sidebar
    await prisma.wa_chat.update({
        where: { id: Number(chatId) },
        data: { updated_at: new Date() }
    });

    return { success: true, message: savedMessage };
  } catch (error: any) {
    console.error("Failed to send message:", error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 4. ENGINE MANAGEMENT (START, STATUS, DISCONNECT)
// ============================================================================

export async function startWhatsAppEngine(tenantId: number | string) {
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

export async function getWhatsAppEngineStatus(tenantId: number | string) {
  try {
    if ((await getWaProvider(tenantId)) === "wapptwo") return await wapptwoStatus(tenantId);
    const engineUrl = await getWaEngineUrl(tenantId);
    const response = await fetch(`${engineUrl}/api/whatsapp/status/${tenantId}`, {
      method: "GET",
      // Important: Tell Next.js not to cache this, so we get real-time QR updates!
      cache: 'no-store'
    });
    
    if (!response.ok) return { status: 'UNLINKED', qr: null };
    
    return await response.json();
  } catch (error) {
    return { status: 'UNLINKED', qr: null };
  }
}

export async function disconnectWhatsAppEngine(tenantId: number | string) {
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