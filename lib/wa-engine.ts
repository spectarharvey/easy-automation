import { prisma } from "@/lib/prisma";

// Unofficial WhatsApp can run on one of two providers, selected per-tenant via
// tenant.wa_unofficial_provider:
//   baileys   → local QR engine (easy-whatsapp-engine/server.js)
//   stackpost → hosted HTTP gateway (wapptwo.shivsofts.com) using instance_id + token
export type WaProvider = "baileys" | "stackpost";

export const BAILEYS_ENGINE_URL = process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001";
export const STACKPOST_BASE = (process.env.STACKPOST_BASE || "https://wapptwo.shivsofts.com").replace(/\/+$/, "");
export const STACKPOST_URL = process.env.STACKPOST_URL || `${STACKPOST_BASE}/send_message`;

export type SendResult = {
  ok: boolean; status: number; wamid?: string; error?: string;
  pending?: boolean; code?: string | number; timelocked?: boolean;
};

// Per-tenant routing: which provider + (for stackpost) its credentials.
export async function getUnofficialRouting(
  tenantId: number | string
): Promise<{ provider: WaProvider; instanceId?: string; accessToken?: string }> {
  try {
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT wa_unofficial_provider AS provider, wa_wapptwo_instance_id AS instanceId, wa_wapptwo_token AS accessToken
       FROM tenant WHERE id = ? LIMIT 1`,
      Number(tenantId)
    );
    const r = rows?.[0];
    const provider: WaProvider = r?.provider === "stackpost" ? "stackpost" : "baileys";
    return { provider, instanceId: r?.instanceId || undefined, accessToken: r?.accessToken || undefined };
  } catch {
    return { provider: "baileys" };
  }
}

export async function getWaProvider(tenantId?: number | string): Promise<WaProvider> {
  if (tenantId == null) return "baileys";
  return (await getUnofficialRouting(tenantId)).provider;
}

// No-op kept so old callers/UI don't break.
export async function setWaProvider(_tenantId: number | string, _provider: WaProvider): Promise<void> {
  return;
}

export async function getWaEngineUrl(_tenantId?: number | string): Promise<string> {
  return BAILEYS_ENGINE_URL;
}

// ── STACKPOST (wapptwo) HTTP gateway ─────────────────────────────────────────
// Contract (probed): POST /send_message?instance_id=..&access_token=..  with JSON
// body { number, type:"text", message }  ->  { status:"success"|"error", code, message }.
export async function sendViaStackpost(
  instanceId: string, accessToken: string, to: string, message: string
): Promise<SendResult> {
  try {
    const number = String(to).replace(/\D/g, "");
    const url = `${STACKPOST_URL}?instance_id=${encodeURIComponent(instanceId)}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number, type: "text", message }),
    });
    const data: any = await res.json().catch(() => ({}));
    const ok = res.ok && (data?.status === "success" || data?.status === true || data?.success === true);
    return {
      ok,
      status: res.status,
      wamid: data?.message_id || data?.id || data?.data?.id || undefined,
      code: data?.code,
      error: ok ? undefined : (data?.message || data?.error || `Stackpost error (HTTP ${res.status})`),
      // Session still warming up on the gateway side — treat as retryable/pending.
      pending: data?.code === "SESSION_INITIALIZING",
    };
  } catch (e: any) {
    return { ok: false, status: 0, error: e?.message || "Stackpost unreachable" };
  }
}

// Validate a stackpost instance/token pair without sending a real message. A bad
// pair returns INVALID_ACCESS_TOKEN; anything else (success or SESSION_INITIALIZING)
// means the credentials themselves are accepted.
export async function validateStackpost(
  instanceId: string, accessToken: string
): Promise<{ valid: boolean; reason?: string; sessionReady?: boolean }> {
  try {
    const url = `${STACKPOST_URL}?instance_id=${encodeURIComponent(instanceId)}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number: "0", type: "text", message: "credential check" }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (data?.code === "INVALID_ACCESS_TOKEN") return { valid: false, reason: "Invalid Instance ID or Access Token." };
    return { valid: true, sessionReady: data?.status === "success" || data?.code === undefined };
  } catch (e: any) {
    return { valid: false, reason: e?.message || "Could not reach Stackpost gateway." };
  }
}

// Instance login status (GET /instance). data.connected === true => logged in.
// A bad token returns code INVALID_ACCESS_TOKEN.
export async function getStackpostInstance(
  instanceId: string, accessToken: string
): Promise<{ ok: boolean; connected: boolean; authFailed: boolean; state?: string; profile?: any; error?: string }> {
  try {
    const url = `${STACKPOST_BASE}/instance?instance_id=${encodeURIComponent(instanceId)}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, { cache: "no-store" });
    const data: any = await res.json().catch(() => ({}));
    const authFailed = data?.code === "INVALID_ACCESS_TOKEN";
    const d = data?.data || {};
    const connected = d?.connected === true || ["connected", "open", "authenticated"].includes(d?.state);
    return {
      ok: data?.status === "success",
      connected, authFailed, state: d?.state, profile: d,
      error: authFailed ? data?.message : (data?.status === "success" ? undefined : (data?.message || `HTTP ${res.status}`)),
    };
  } catch (e: any) {
    return { ok: false, connected: false, authFailed: false, error: e?.message || "Stackpost unreachable" };
  }
}

// Fresh QR for (re)login (GET /get_qrcode) — returns a data:image/png;base64 URL.
export async function getStackpostQrCode(
  instanceId: string, accessToken: string
): Promise<{ ok: boolean; qr?: string; error?: string }> {
  try {
    const url = `${STACKPOST_BASE}/get_qrcode?instance_id=${encodeURIComponent(instanceId)}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, { cache: "no-store" });
    const data: any = await res.json().catch(() => ({}));
    const qr = data?.base64 || data?.qrcode || data?.qr || data?.data?.base64 || null;
    return { ok: !!qr, qr: qr || undefined, error: qr ? undefined : (data?.message || `QR unavailable (HTTP ${res.status})`) };
  } catch (e: any) {
    return { ok: false, error: e?.message || "Stackpost unreachable" };
  }
}

// ── Unified unofficial send — routes by the tenant's provider ────────────────
export async function sendUnofficial(
  tenantId: number | string,
  to: string,
  message: string
): Promise<SendResult> {
  const routing = await getUnofficialRouting(tenantId);

  if (routing.provider === "stackpost") {
    if (!routing.instanceId || !routing.accessToken) {
      return { ok: false, status: 0, error: "Stackpost selected but Instance ID / Access Token not set." };
    }
    return sendViaStackpost(routing.instanceId, routing.accessToken, to, message);
  }

  // default: Baileys local engine
  try {
    const res = await fetch(`${BAILEYS_ENGINE_URL}/api/whatsapp/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: String(tenantId), to, message }),
    });
    const data: any = await res.json().catch(() => ({}));
    return {
      ok: res.ok && !!data.success,
      status: res.status,
      wamid: data.wamid,
      error: data.error,
      pending: data.pending,
      code: data.code,
      timelocked: data.timelocked,
    };
  } catch (e: any) {
    return { ok: false, status: 0, error: e?.message || "engine unreachable" };
  }
}
