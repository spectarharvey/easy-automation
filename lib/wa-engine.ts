import { prisma } from "@/lib/prisma";

// Unofficial WhatsApp now runs on a SINGLE engine: Baileys (Node).
//   baileys → easy-whatsapp-engine/server.js  (port 3001)
// (whatsmeow and wapptwo were removed — Baileys is the only provider.)
export type WaProvider = "baileys";

export const BAILEYS_ENGINE_URL = process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001";

// Kept for backward-compatibility with existing callers. Always "baileys" now.
export async function getWaProvider(_tenantId?: number | string): Promise<WaProvider> {
  return "baileys";
}

// No-op kept so old callers/UI don't break. Only "baileys" is valid.
export async function setWaProvider(_tenantId: number | string, _provider: WaProvider): Promise<void> {
  return;
}

// The Baileys engine base URL (single engine now).
export async function getWaEngineUrl(_tenantId?: number | string): Promise<string> {
  return BAILEYS_ENGINE_URL;
}

// Unified unofficial send. Returns a uniform result so every caller (worker,
// actions) handles success/failure the same way.
export async function sendUnofficial(
  tenantId: number | string,
  to: string,
  message: string
): Promise<{ ok: boolean; status: number; wamid?: string; error?: string; pending?: boolean; code?: number; timelocked?: boolean }> {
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
