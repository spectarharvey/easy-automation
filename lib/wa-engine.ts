import { prisma } from "@/lib/prisma";
import { wapptwoSend } from "@/lib/wa-wapptwo";

// Two interchangeable unofficial-WhatsApp engines speaking the SAME HTTP API:
//   baileys   → Node engine  (easy-whatsapp-engine/server.js)  port 3001
//   whatsmeow → Go engine     (whatsmeow-engine/main.go)        port 3002
// baileys/whatsmeow are LOCAL engines (same HTTP contract). wapptwo is a REMOTE
// hosted API with a different shape — handled via lib/wa-wapptwo.ts, not a URL.
export type WaProvider = "baileys" | "whatsmeow" | "wapptwo";

export const WA_ENGINES: Record<"baileys" | "whatsmeow", string> = {
  baileys: process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001",
  whatsmeow: process.env.WHATSMEOW_ENGINE_URL || "http://127.0.0.1:3002",
};

// Read a tenant's chosen provider. Uses raw SQL so it tolerates the column not
// existing yet (returns 'baileys'); also defaults null/unknown to 'baileys'.
export async function getWaProvider(tenantId: number | string): Promise<WaProvider> {
  const id = Number(tenantId);
  if (!id) return "baileys";
  try {
    const rows = await prisma.$queryRawUnsafe<{ wa_unofficial_provider: string | null }[]>(
      `SELECT wa_unofficial_provider FROM tenant WHERE id = ? LIMIT 1`,
      id
    );
    const p = rows?.[0]?.wa_unofficial_provider;
    if (p === "whatsmeow") return "whatsmeow";
    if (p === "wapptwo") return "wapptwo";
    return "baileys";
  } catch {
    return "baileys"; // column not present yet → safe default
  }
}

export async function setWaProvider(tenantId: number | string, provider: WaProvider): Promise<void> {
  const id = Number(tenantId);
  if (!id) return;
  const p: WaProvider =
    provider === "whatsmeow" ? "whatsmeow" : provider === "wapptwo" ? "wapptwo" : "baileys";
  await prisma.$executeRawUnsafe(`UPDATE tenant SET wa_unofficial_provider = ? WHERE id = ?`, p, id);
}

// Resolve the LOCAL engine base URL for a tenant (baileys/whatsmeow only).
// wapptwo has no local engine — callers must branch on getWaProvider() first.
export async function getWaEngineUrl(tenantId: number | string): Promise<string> {
  const p = await getWaProvider(tenantId);
  return WA_ENGINES[p === "whatsmeow" ? "whatsmeow" : "baileys"];
}

// Unified unofficial send across all 3 providers. Returns a uniform result so
// every caller (worker, actions) handles success/failure the same way.
export async function sendUnofficial(
  tenantId: number | string,
  to: string,
  message: string
): Promise<{ ok: boolean; status: number; wamid?: string; error?: string; pending?: boolean; code?: number; timelocked?: boolean }> {
  const provider = await getWaProvider(tenantId);
  if (provider === "wapptwo") {
    const r = await wapptwoSend(tenantId, to, message);
    return { ok: r.ok, status: r.status, wamid: r.result?.wamid, error: r.result?.error };
  }
  const url = WA_ENGINES[provider === "whatsmeow" ? "whatsmeow" : "baileys"];
  try {
    const res = await fetch(`${url}/api/whatsapp/send`, {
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
