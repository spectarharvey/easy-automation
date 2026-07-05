// ============================================================================
// app/api/widget/status/route.ts   (v2 — branch_id + software URL auth)
// Identify the client by TWO factors: ?branch=<branch_id> & ?url=<page or base URL>
// The URL must prefix-match the branch's registered website_url.
// QR is returned ONLY when the request's Origin matches the registered domain.
// ============================================================================
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUnofficialRouting, getStackpostInstance, getStackpostQrCode } from "@/lib/wa-engine";

const ENGINE_URL = process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001";

const CACHE_TTL = 60 * 1000;
const cache = new Map<string, { at: number; body: any }>();

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};

// Resolve (branch_id + page url) → branch, shared by GET and POST.
async function resolveBranch(branchId: string, rawUrl: string) {
  const pageNorm = norm(rawUrl);
  const pageHost = hostOf(rawUrl);
  const candidates = await prisma.client_branches.findMany({
    where: { branch_id: String(branchId), website_url: { contains: pageHost } },
    select: { client_id: true, business_name: true, website_url: true },
  });
  return candidates.find((b) => {
    const base = norm(b.website_url || "");
    return base.length > 0 && (pageNorm === base || pageNorm.startsWith(base + "/"));
  }) || null;
}

// normalize a URL for comparison: lowercase, strip scheme, www., query/fragment,
// trailing slashes. (Query/fragment are stripped so /dash.php?tab=x still matches
// the registered base URL and never fragments the cache.)
function norm(u: string): string {
  return String(u || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("?")[0]
    .split("#")[0]
    .replace(/\/+$/, "");
}

// hostname part only (for the QR origin check)
function hostOf(u: string): string {
  const n = norm(u);
  return n.split("/")[0] || "";
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req: NextRequest) {
  const branchId = req.nextUrl.searchParams.get("branch") || "";
  const rawUrl = req.nextUrl.searchParams.get("url") || "";
  const wantQr = req.nextUrl.searchParams.get("qr") === "1";
  const wantLogs = req.nextUrl.searchParams.get("logs") === "1";

  if (!branchId || !rawUrl) {
    return NextResponse.json({ ok: false }, { headers: CORS_HEADERS });
  }

  const pageNorm = norm(rawUrl);          // e.g. app2023.13designstreet.com/getfitnfine_gym/dashboard.php
  const pageHost = hostOf(rawUrl);        // e.g. app2023.13designstreet.com

  try {
    // ── Resolve (branch_id + url) → branch FIRST. branch_id alone is NOT unique
    //    (dozens of clients share the same host + branch_id "1"), so the full-URL
    //    prefix match is the real key. The status cache is then bucketed by the
    //    RESOLVED client_id — never by host — otherwise clients sharing a host
    //    would read each other's status/QR for up to CACHE_TTL.
    const candidates = await prisma.client_branches.findMany({
      where: {
        branch_id: String(branchId),
        website_url: { contains: pageHost },   // narrow by host in SQL
      },
      select: { client_id: true, business_name: true, website_url: true },
    });

    // strict check in JS: the page URL must START WITH the registered base URL
    const branch = candidates.find((b) => {
      const base = norm(b.website_url || "");
      return base.length > 0 && (pageNorm === base || pageNorm.startsWith(base + "/"));
    });

    if (!branch || !branch.client_id) {
      return NextResponse.json({ ok: false }, { headers: CORS_HEADERS });
    }

    // ── Serve cached status, keyed by the RESOLVED client (QR always bypasses) ──
    const cacheKey = `client:${branch.client_id}`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL && !wantQr && !wantLogs) {
      return NextResponse.json(hit.body, { headers: CORS_HEADERS });
    }

    const [clientRecord, tenant] = await Promise.all([
      prisma.client.findUnique({ where: { id: branch.client_id } }),
      prisma.tenant.findUnique({ where: { id: branch.client_id } }),
    ]);

    if (!clientRecord || !tenant) {
      return NextResponse.json({ ok: false }, { headers: CORS_HEADERS });
    }

    // ── Today's sent count ──
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    // 🟢 MULTI-BRANCH: count only THIS branch's messages (via the linked
    // event's branch_id). Falls back to tenant-wide if the relation
    // filter isn't available in the schema.
    const sentStatuses = [
      { status: { startsWith: "[O-WA] Sent" } },
      { status: { startsWith: "[U-WA] Sent" } },
      { status: { startsWith: "[SMS] Sent" } },
    ];

    let sentToday = 0;
    try {
      sentToday = await prisma.automation_log.count({
        where: {
          tenant_id: branch.client_id,
          created_at: { gte: todayStart },
          OR: sentStatuses,
          event: { branch_id: parseInt(branchId) || 0 },
        } as any,
      });
    } catch {
      sentToday = await prisma.automation_log.count({
        where: {
          tenant_id: branch.client_id,
          created_at: { gte: todayStart },
          OR: sentStatuses,
        },
      });
    }

    // ── Live U-WA status (+ QR only with a matching browser Origin) ──
    let uwaStatus = tenant.wa_unofficial_status || "UNLINKED";
    let qr: string | null = null;
    let provider = "baileys";
    let spInstance = "";   // saved stackpost creds — only returned to a matching Origin
    let spToken = "";

    // QR GATE: branch_id + URL are public knowledge, so the QR (and the reconnect
    // action) are only released when the request comes from a browser actually on
    // the registered CRM domain.
    const originHeader = req.headers.get("origin") || req.headers.get("referer") || "";
    const originAllowed = hostOf(originHeader) === hostOf(branch.website_url || "");

    if (clientRecord.unofficial_wa_active) {
      const routing: any = await getUnofficialRouting(branch.client_id).catch(() => ({ provider: "baileys" }));
      provider = routing.provider;
      // Saved stackpost keys stay in the DB even after a "disconnect" (which just
      // flips the active provider). Surface them so the widget can prefill either way.
      spInstance = routing.instanceId || "";
      spToken = routing.accessToken || "";

      if (routing.provider === "stackpost" && routing.instanceId && routing.accessToken) {
        // Stackpost: live login state from the gateway; QR when logged out.
        try {
          const inst = await getStackpostInstance(routing.instanceId, routing.accessToken);
          uwaStatus = inst.connected ? "CONNECTED" : "QR_READY";
          if (wantQr && originAllowed && !inst.connected) {
            const qrRes = await getStackpostQrCode(routing.instanceId, routing.accessToken);
            qr = qrRes.qr || null;
          }
        } catch { /* gateway hiccup — keep DB snapshot */ }
      } else {
        // Baileys: local engine.
        try {
          const engRes = await fetch(
            `${ENGINE_URL}/api/whatsapp/status/${branch.client_id}`,
            { cache: "no-store", signal: AbortSignal.timeout(4000) }
          );
          if (engRes.ok) {
            const eng = await engRes.json();
            if (eng.status) uwaStatus = eng.status;
            if (wantQr && originAllowed && eng.qr && uwaStatus !== "CONNECTED") qr = eng.qr;
          }
        } catch { /* engine unreachable — fall back to the DB snapshot */ }
      }
    }

    // ── "View logs" — today's counts split by channel + recent entries.
    //    Origin-gated (client data), never cached. ──
    let logsBlock: any = {};
    if (wantLogs && originAllowed) {
      const [oToday, uToday, sToday, recent] = await Promise.all([
        prisma.automation_log.count({ where: { tenant_id: branch.client_id, created_at: { gte: todayStart }, status: { startsWith: "[O-WA] Sent" } } }).catch(() => 0),
        prisma.automation_log.count({ where: { tenant_id: branch.client_id, created_at: { gte: todayStart }, status: { startsWith: "[U-WA] Sent" } } }).catch(() => 0),
        prisma.automation_log.count({ where: { tenant_id: branch.client_id, created_at: { gte: todayStart }, status: { startsWith: "[SMS] Sent" } } }).catch(() => 0),
        prisma.automation_log.findMany({ where: { tenant_id: branch.client_id }, orderBy: { created_at: "desc" }, take: 20, select: { status: true, created_at: true } }).catch(() => [] as any[]),
      ]);
      logsBlock = {
        today: { official: oToday, unofficial: uToday, sms: sToday, total: oToday + uToday + sToday },
        logs: (recent as any[]).map((r) => {
          const s = String(r.status || "");
          const channel = s.startsWith("[O-WA]") ? "Official" : s.startsWith("[U-WA]") ? "Unofficial" : s.startsWith("[SMS]") ? "SMS" : "Other";
          const clean = s.replace(/^\[[^\]]+\]\s*/, "").slice(0, 70) || "—";
          const time = new Date(r.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
          return { channel, status: clean, time };
        }),
      };
    }

    const body = {
      ok: true,
      business_name: branch.business_name || tenant.business_name || "",
      website_url: branch.website_url || "",
      provider,
      uwa_active: !!clientRecord.unofficial_wa_active,
      uwa_status: uwaStatus,
      owa_active: !!clientRecord.whatsapp_active,
      owa_error: clientRecord.last_official_error || null,
      sent_today: sentToday,
      // Prefill the reconnect form — only on the modal's (qr=1) request AND only
      // from the registered CRM domain, so creds never appear in the banner poll.
      ...(wantQr && originAllowed && spInstance ? { stackpost_instance: spInstance, stackpost_token: spToken } : {}),
      ...(qr ? { qr } : {}),
      ...logsBlock,
    };

    if (!wantQr && !wantLogs) cache.set(cacheKey, { at: Date.now(), body });

    return NextResponse.json(body, { headers: CORS_HEADERS });
  } catch (e: any) {
    console.error("widget/status error:", e.message);
    return NextResponse.json({ ok: false }, { headers: CORS_HEADERS });
  }
}

// ── POST: save Stackpost credentials from the widget so the client can reconnect
//    from their own CRM. Same host-level origin gate as the QR. ────────────────
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({} as any));
    const branchId = String(body.branch || "");
    const rawUrl = String(body.url || "");
    const instanceId = String(body.instance_id || "").trim();
    const accessToken = String(body.access_token || "").trim();
    if (!branchId || !rawUrl || !instanceId || !accessToken) {
      return NextResponse.json({ ok: false, error: "Missing fields." }, { headers: CORS_HEADERS });
    }

    const branch = await resolveBranch(branchId, rawUrl);
    if (!branch?.client_id) {
      return NextResponse.json({ ok: false, error: "Unknown branch/URL." }, { headers: CORS_HEADERS });
    }

    // Origin gate — only accept a save from a browser on the registered domain.
    const originHeader = req.headers.get("origin") || req.headers.get("referer") || "";
    if (hostOf(originHeader) !== hostOf(branch.website_url || "")) {
      return NextResponse.json({ ok: false, error: "This action must be done from your CRM page." }, { headers: CORS_HEADERS });
    }

    // Verify the credentials against the gateway before saving.
    const inst = await getStackpostInstance(instanceId, accessToken);
    if (inst.authFailed) return NextResponse.json({ ok: false, error: "Invalid Instance ID / Access Token." }, { headers: CORS_HEADERS });
    if (!inst.ok && inst.error) return NextResponse.json({ ok: false, error: inst.error }, { headers: CORS_HEADERS });

    const status = inst.connected ? "CONNECTED" : "QR_READY";
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wa_unofficial_provider = 'stackpost', wa_wapptwo_instance_id = ?, wa_wapptwo_token = ?,
         wa_unofficial_status = ?, wa_unofficial_number = ? WHERE id = ?`,
      instanceId, accessToken, status, instanceId, branch.client_id
    );
    cache.delete(`client:${branch.client_id}`);

    return NextResponse.json({ ok: true, connected: inst.connected }, { headers: CORS_HEADERS });
  } catch (e: any) {
    console.error("widget/stackpost save error:", e.message);
    return NextResponse.json({ ok: false, error: "Server error." }, { headers: CORS_HEADERS });
  }
}
