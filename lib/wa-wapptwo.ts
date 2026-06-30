import { prisma } from "@/lib/prisma";

// ── wapptwo: a hosted WhatsApp API (3rd unofficial provider) ─────────────────
// Different shape from baileys/whatsmeow: per-instance auth (instance_id +
// access_token), GET-based status/QR, JSON send. Each tenant supplies its own
// instance_id + access_token (provisioned on the wapptwo server).
//
//   GET  /instance      -> { data: { connected, state, ... } }
//   GET  /get_qrcode    -> { base64: "data:image/png;base64,..." }
//   POST /send_message  -> body { number, message }  (query: instance_id, access_token)
//   GET  /logout
export const WAPPTWO_BASE_URL = process.env.WAPPTWO_BASE_URL || "https://wapptwo.shivsofts.com";

export type WaStatus = "UNLINKED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "ERROR";

export async function getWapptwoCreds(
  tenantId: number | string
): Promise<{ instanceId: string | null; token: string | null }> {
  try {
    const rows = await prisma.$queryRawUnsafe<
      { wa_wapptwo_instance_id: string | null; wa_wapptwo_token: string | null }[]
    >(`SELECT wa_wapptwo_instance_id, wa_wapptwo_token FROM tenant WHERE id = ? LIMIT 1`, Number(tenantId));
    return {
      instanceId: rows?.[0]?.wa_wapptwo_instance_id || null,
      token: rows?.[0]?.wa_wapptwo_token || null,
    };
  } catch {
    return { instanceId: null, token: null };
  }
}

export async function setWapptwoCreds(tenantId: number | string, instanceId: string, token: string) {
  await prisma.$executeRawUnsafe(
    `UPDATE tenant SET wa_wapptwo_instance_id = ?, wa_wapptwo_token = ? WHERE id = ?`,
    instanceId.trim() || null,
    token.trim() || null,
    Number(tenantId)
  );
}

function qs(instanceId: string, token: string) {
  return `instance_id=${encodeURIComponent(instanceId)}&access_token=${encodeURIComponent(token)}`;
}

// QR cache so polling doesn't rotate the code every 2-3s (WhatsApp QRs are valid
// ~20s — we refresh on that cadence so the displayed code is scannable & stable).
const qrCache = new Map<string, { qr: string; ts: number }>();
const QR_TTL_MS = 20_000;

async function fetchQr(instanceId: string, token: string): Promise<string | null> {
  const cached = qrCache.get(instanceId);
  if (cached && Date.now() - cached.ts < QR_TTL_MS) return cached.qr;
  try {
    const res = await fetch(`${WAPPTWO_BASE_URL}/get_qrcode?${qs(instanceId, token)}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    const qr: string | undefined = data?.base64 || data?.qrcode || data?.qr;
    if (qr) {
      qrCache.set(instanceId, { qr, ts: Date.now() });
      return qr;
    }
  } catch { /* ignore */ }
  return null;
}

// Map wapptwo /instance + /get_qrcode into our common { status, qr, number }.
export async function wapptwoStatus(
  tenantId: number | string
): Promise<{ status: WaStatus; qr: string | null; number?: string }> {
  const { instanceId, token } = await getWapptwoCreds(tenantId);
  if (!instanceId || !token) return { status: "UNLINKED", qr: null };

  try {
    const res = await fetch(`${WAPPTWO_BASE_URL}/instance?${qs(instanceId, token)}`, { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    const d = body?.data || {};

    if (d.connected === true || d.state === "connected" || d.state === "open") {
      qrCache.delete(instanceId);
      const number = String(d.number || d.user || d.phone || d.wid || d.me || "").replace(/\D/g, "");
      return { status: "CONNECTED", qr: null, number };
    }

    // Not connected → offer a QR to scan.
    const qr = await fetchQr(instanceId, token);
    return qr ? { status: "QR_READY", qr } : { status: "UNLINKED", qr: null };
  } catch {
    return { status: "ERROR", qr: null };
  }
}

// "Start" = make sure the instance is initialized (GET /instance does that).
export async function wapptwoStart(tenantId: number | string) {
  const { instanceId, token } = await getWapptwoCreds(tenantId);
  if (!instanceId || !token) {
    return { success: false, error: "Set the wapptwo Instance ID and Access Token first." };
  }
  try {
    await fetch(`${WAPPTWO_BASE_URL}/instance?${qs(instanceId, token)}`, { cache: "no-store" });
    return { success: true, message: "Initialization started." };
  } catch (e: any) {
    return { success: false, error: e?.message || "Failed to reach wapptwo." };
  }
}

export async function wapptwoLogout(tenantId: number | string) {
  const { instanceId, token } = await getWapptwoCreds(tenantId);
  if (!instanceId || !token) return { success: true };
  try {
    qrCache.delete(instanceId);
    await fetch(`${WAPPTWO_BASE_URL}/logout?${qs(instanceId, token)}`, { cache: "no-store" });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message };
  }
}

// Send a text message. Returns the shape the worker/actions expect.
export async function wapptwoSend(
  tenantId: number | string,
  to: string,
  message: string
): Promise<{ ok: boolean; status: number; result: any }> {
  const { instanceId, token } = await getWapptwoCreds(tenantId);
  if (!instanceId || !token) {
    return { ok: false, status: 400, result: { error: "wapptwo not configured (missing Instance ID / Token)." } };
  }
  const number = String(to).replace(/\D/g, "");
  try {
    const res = await fetch(`${WAPPTWO_BASE_URL}/send_message?${qs(instanceId, token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number, message }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && (data?.status === "success" || data?.success === true)) {
      return {
        ok: true,
        status: res.status,
        result: { success: true, wamid: data?.message_id || data?.id || data?.key?.id || `wapptwo_${Date.now()}` },
      };
    }
    return {
      ok: false,
      status: res.status,
      result: { error: data?.message || data?.error || `wapptwo error (${data?.code || res.status})` },
    };
  } catch (e: any) {
    return { ok: false, status: 0, result: { error: e?.message || "wapptwo unreachable" } };
  }
}
