"use server"

import { prisma } from "@/lib/prisma";
import { getWaEngineUrl, sendUnofficial, getUnofficialRouting, validateStackpost, getStackpostInstance, getStackpostQrCode, type WaProvider } from "@/lib/wa-engine";

// Unofficial WhatsApp runs on a single engine now (Baileys). These are kept as
// no-op/constant shims so existing UI callers keep working.
export async function getUnofficialProvider(_tenantId: number | string): Promise<WaProvider> {
  return "baileys";
}

export async function setUnofficialProvider(_tenantId: number | string, _provider: WaProvider) {
  return { success: true, provider: "baileys" as WaProvider };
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

    // 1. Send via the unofficial engine (Baileys)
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
    const routing = await getUnofficialRouting(tenantId);

    // Stackpost: return the DB status (kept in sync by getStackpostStatus polling).
    // Don't hit the gateway here — keep this poll cheap.
    if (routing.provider === "stackpost") {
      const hasCreds = !!(routing.instanceId && routing.accessToken);
      const rows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT wa_unofficial_status AS s FROM tenant WHERE id = ? LIMIT 1`, Number(tenantId)
      );
      const s = rows?.[0]?.s || (hasCreds ? "QR_READY" : "UNLINKED");
      return { status: s, qr: null, provider: "stackpost" };
    }

    const engineUrl = await getWaEngineUrl(tenantId);
    const response = await fetch(`${engineUrl}/api/whatsapp/status/${tenantId}`, {
      method: "GET",
      // Important: Tell Next.js not to cache this, so we get real-time QR updates!
      cache: 'no-store'
    });

    if (!response.ok) return { status: 'UNLINKED', qr: null, provider: "baileys" };

    const data = await response.json();
    return { ...data, provider: "baileys" };
  } catch (error) {
    return { status: 'UNLINKED', qr: null };
  }
}

export async function disconnectWhatsAppEngine(tenantId: number | string) {
  try {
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

// ============================================================================
// 5. STACKPOST (wapptwo gateway) PROVIDER — QR-less: the client enters an
//    Instance ID + Access Token instead of scanning a QR. Once saved (and
//    verified against the gateway), the tenant is CONNECTED and all unofficial
//    sends route through Stackpost automatically (see lib/wa-engine sendUnofficial).
// ============================================================================
export async function getStackpostInfo(tenantId: number | string) {
  try {
    const routing = await getUnofficialRouting(tenantId);
    return {
      success: true,
      provider: routing.provider,
      instanceId: routing.instanceId || "",
      accessToken: routing.accessToken || "",
      connected: routing.provider === "stackpost" && !!(routing.instanceId && routing.accessToken),
    };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function saveStackpostCreds(tenantId: number | string, instanceId: string, accessToken: string) {
  try {
    const id = Number(tenantId);
    const iid = String(instanceId || "").trim();
    const tok = String(accessToken || "").trim();
    if (!iid || !tok) return { success: false, error: "Instance ID and Access Token are both required." };

    // Verify credentials against the gateway (/instance) before committing.
    const inst = await getStackpostInstance(iid, tok);
    if (inst.authFailed) return { success: false, error: "Invalid Instance ID / Access Token." };
    if (!inst.ok && inst.error) return { success: false, error: inst.error };

    const status = inst.connected ? "CONNECTED" : "QR_READY";
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wa_unofficial_provider = 'stackpost', wa_wapptwo_instance_id = ?, wa_wapptwo_token = ?,
         wa_unofficial_status = ?, wa_unofficial_number = ? WHERE id = ?`,
      iid, tok, status, iid, id
    );
    return {
      success: true,
      connected: inst.connected,
      message: inst.connected
        ? "Connected via Stackpost. Messages will send through this instance."
        : "Saved. This instance isn't logged in yet — scan the QR to log in.",
    };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// Live status + QR for a stackpost tenant. Reconciles the DB status to the real
// gateway state each poll, and hands back a fresh QR when the instance is logged out.
export async function getStackpostStatus(tenantId: number | string) {
  try {
    const routing = await getUnofficialRouting(tenantId);
    if (routing.provider !== "stackpost" || !routing.instanceId || !routing.accessToken) {
      return { success: true, provider: routing.provider, hasCreds: false, connected: false, qr: null };
    }
    const inst = await getStackpostInstance(routing.instanceId, routing.accessToken);
    if (inst.connected) {
      await prisma.$executeRawUnsafe(
        `UPDATE tenant SET wa_unofficial_status = 'CONNECTED' WHERE id = ? AND wa_unofficial_status <> 'CONNECTED'`,
        Number(tenantId)
      );
      return { success: true, provider: "stackpost", hasCreds: true, connected: true, qr: null, instanceId: routing.instanceId, profile: inst.profile };
    }
    // Logged out / pending — reflect that and return a fresh QR to (re)login.
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wa_unofficial_status = 'QR_READY' WHERE id = ? AND wa_unofficial_status = 'CONNECTED'`,
      Number(tenantId)
    );
    const qrRes = await getStackpostQrCode(routing.instanceId, routing.accessToken);
    return { success: true, provider: "stackpost", hasCreds: true, connected: false, qr: qrRes.qr || null, instanceId: routing.instanceId, state: inst.state };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function disconnectStackpost(tenantId: number | string) {
  try {
    const id = Number(tenantId);
    // KEEP wa_wapptwo_instance_id + token so the client can reconnect in one click
    // without re-typing — only switch the active provider off stackpost.
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wa_unofficial_provider = 'baileys',
         wa_unofficial_status = 'UNLINKED', wa_unofficial_number = NULL WHERE id = ?`,
      id
    );
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
