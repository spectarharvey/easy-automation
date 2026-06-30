// app/api/admin/overview/route.ts
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// ──────────────────────────────────────────────────────────────────────────
// ADMIN OVERVIEW API
// One sectioned endpoint that reports platform-wide operational health.
//
// AUTH:   header  x-api-key: <ADMIN_OVERVIEW_API_KEY env value>
// USAGE:  GET /api/admin/overview                      → everything
//         GET /api/admin/overview?section=errors       → one section
//         GET /api/admin/overview?date=2026-06-11       → scope date-based sections
//         GET /api/admin/overview?section=sent_today&date=2026-06-10
//
// SECTIONS: summary | new_clients | missing_connection | sent_today |
//           errors | unofficial_status | (default = all)
// ──────────────────────────────────────────────────────────────────────────

export const dynamic = "force-dynamic";

// ── helpers ───────────────────────────────────────────────────────────────
function channelOf(status: string): string {
    const s = (status || "").toUpperCase();
    if (s.startsWith("[O-WA]")) return "Official WA";
    if (s.startsWith("[U-WA]")) return "Unofficial WA";
    if (s.startsWith("[SMS]")) return "SMS";
    if (s.startsWith("[EMAIL]")) return "Email";
    if (s.startsWith("[SYNC]")) return "Sync/CRM";
    return "Other";
}

function isError(status: string): boolean {
    const t = (status || "").replace(/^\[.*?\]\s*/, "").toLowerCase();
    return t.startsWith("fail") || t.startsWith("error") || t.includes("failed");
}

function cleanStatus(status: string): string {
    return (status || "").replace(/^\[.*?\]\s*/, "").trim();
}

function extractPhone(dataStr: any): string {
    if (!dataStr) return "";
    try {
        const d = typeof dataStr === "string" ? JSON.parse(dataStr) : dataStr;
        return String(d.phone || d.phone_number || d.number || d.cont || d.mobile || "");
    } catch {
        return "";
    }
}

// Resolve a date scope. Defaults to "today" in server time.
function resolveDateRange(dateParam: string | null) {
    const base = dateParam ? new Date(dateParam + "T00:00:00") : new Date();
    if (isNaN(base.getTime())) {
        const now = new Date();
        return dayBounds(now);
    }
    return dayBounds(base);
}
function dayBounds(d: Date) {
    const start = new Date(d); start.setHours(0, 0, 0, 0);
    const end = new Date(d); end.setHours(23, 59, 59, 999);
    return { start, end, label: start.toISOString().slice(0, 10) };
}

// ── SECTION BUILDERS ──────────────────────────────────────────────────────

async function buildNewClients(range: { start: Date; end: Date }) {
    // All clients, plus a date-scoped subset of ones joined in the range.
    const all = await prisma.client.findMany({
        orderBy: { doj: "desc" },
        include: { branches: true },
    });

    const inRange = all.filter(
        (c) => c.doj >= range.start && c.doj <= range.end
    );

    // group every client by join-date (YYYY-MM-DD) for a full date-wise list
    const byDate: Record<string, number> = {};
    for (const c of all) {
        const key = new Date(c.doj).toISOString().slice(0, 10);
        byDate[key] = (byDate[key] || 0) + 1;
    }

    return {
        total_clients: all.length,
        added_in_selected_date: inRange.length,
        added_in_selected_date_list: inRange.map((c) => ({
            id: c.id,
            name: c.name,
            email: c.email,
            phone: c.cont,
            business_type: c.business_type,
            joined_at: c.doj,
            branches: c.branches.length,
        })),
        new_clients_by_date: Object.entries(byDate)
            .sort((a, b) => (a[0] < b[0] ? 1 : -1))
            .map(([date, count]) => ({ date, count })),
    };
}

async function buildMissingConnection() {
    // A client is "not connected" when it has no client_branches row,
    // because the CRM handshake token lives on client_branches.token.
    const clients = await prisma.client.findMany({
        include: { branches: { select: { id: true, token: true, website_url: true } } },
    });

    const noBranch = clients.filter((c) => c.branches.length === 0);
    const noToken = clients.filter(
        (c) => c.branches.length > 0 && c.branches.every((b) => !b.token)
    );

    return {
        no_connection_count: noBranch.length,
        no_token_count: noToken.length,
        clients_without_connection: noBranch.map((c) => ({
            id: c.id, name: c.name, email: c.email, phone: c.cont,
            business_type: c.business_type, joined_at: c.doj,
            reason: "No branch connected — CRM handshake never completed.",
        })),
        clients_without_token: noToken.map((c) => ({
            id: c.id, name: c.name, email: c.email,
            branches: c.branches.length,
            reason: "Branch exists but token is empty.",
        })),
    };
}

async function buildSentToday(range: { start: Date; end: Date; label: string }) {
    // Automation/single sends (automation_log) + bulk sends (campaign_log).
    const autoLogs = await prisma.automation_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end } },
        orderBy: { created_at: "desc" },
        include: {
            rule: { select: { event_type: true, template_name: true, email_template_name: true, sms_template_name: true } },
            event: { select: { data: true, business_name: true, client_id: true } },
        } as any,
    });

    const campaignLogs = await prisma.campaign_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end } },
        orderBy: { created_at: "desc" },
    });

    // Per-client tally
    const perClient: Record<string, any> = {};
    const bump = (key: string, name: string, channel: string, ok: boolean) => {
        if (!perClient[key]) perClient[key] = { client: name, total: 0, sent: 0, failed: 0, by_channel: {} as Record<string, number> };
        const c = perClient[key];
        c.total++; ok ? c.sent++ : c.failed++;
        c.by_channel[channel] = (c.by_channel[channel] || 0) + 1;
    };

    const detailed = autoLogs.map((l: any) => {
        const ch = channelOf(l.status);
        const ok = !isError(l.status);
        const biz = l.event?.business_name || `Tenant #${l.tenant_id}`;
        bump(String(l.tenant_id), biz, ch, ok);
        return {
            id: l.id,
            time: l.created_at,
            tenant_id: l.tenant_id,
            business_name: l.event?.business_name || null,
            channel: ch,
            event_type: l.rule?.event_type || "Unknown",
            template: l.rule?.template_name || l.rule?.email_template_name || l.rule?.sms_template_name || null,
            phone: extractPhone(l.event?.data),
            status: cleanStatus(l.status),
            ok,
            source: "automation",
        };
    });

    const campaignDetailed = campaignLogs.map((l) => {
        const ok = !isError(l.status);
        bump(`camp-${l.tenant_id}`, l.group_name || `Tenant #${l.tenant_id}`, "Campaign", ok);
        return {
            id: `camp-${l.id}`,
            time: l.created_at,
            tenant_id: l.tenant_id,
            business_name: l.group_name,
            channel: "Campaign",
            event_type: "Bulk Campaign",
            template: l.template_name,
            phone: l.recipient_phone,
            recipient_name: l.recipient_name,
            status: cleanStatus(l.status),
            ok,
            source: "campaign",
        };
    });

    const all = [...detailed, ...campaignDetailed];
    return {
        date: range.label,
        total_messages: all.length,
        total_sent: all.filter((m) => m.ok).length,
        total_failed: all.filter((m) => !m.ok).length,
        per_client: Object.values(perClient),
        messages: all,
    };
}

async function buildErrors(range: { start: Date; end: Date; label: string }) {
    const logs = await prisma.automation_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end } },
        orderBy: { created_at: "desc" },
        include: {
            rule: { select: { event_type: true, template_name: true } },
            event: { select: { data: true, business_name: true } },
        } as any,
    });

    const errs = logs.filter((l: any) => isError(l.status));

    // group by channel and by error text
    const byChannel: Record<string, number> = {};
    const byMessage: Record<string, number> = {};
    for (const l of errs as any[]) {
        const ch = channelOf(l.status);
        byChannel[ch] = (byChannel[ch] || 0) + 1;
        const msg = cleanStatus(l.status);
        byMessage[msg] = (byMessage[msg] || 0) + 1;
    }

    return {
        date: range.label,
        total_errors: errs.length,
        by_channel: byChannel,
        top_errors: Object.entries(byMessage)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 15)
            .map(([message, count]) => ({ message, count })),
        errors: (errs as any[]).map((l) => ({
            id: l.id,
            time: l.created_at,
            tenant_id: l.tenant_id,
            business_name: l.event?.business_name || null,
            channel: channelOf(l.status),
            event_type: l.rule?.event_type || "Unknown",
            template: l.rule?.template_name || null,
            phone: extractPhone(l.event?.data),
            error: cleanStatus(l.status),
        })),
    };
}

async function buildUnofficialStatus() {
    // U-WA status lives on tenant.wa_unofficial_status.
    // NOTE: clients are matched to tenants by id here. For tenants where
    // client.id === tenant.id this is exact; if your data diverges, swap this
    // join for your real client→tenant link.
    const tenants = await prisma.tenant.findMany({
        select: { id: true, business_name: true, wa_unofficial_status: true, wa_unofficial_number: true },
    });

    const buckets: Record<string, any[]> = { CONNECTED: [], QR_READY: [], INITIALIZING: [], UNLINKED: [], ERROR: [], OTHER: [] };
    for (const t of tenants) {
        const s = (t.wa_unofficial_status || "UNLINKED").toUpperCase();
        const target = buckets[s] ? s : "OTHER";
        buckets[target].push({
            tenant_id: t.id,
            business_name: t.business_name,
            number: t.wa_unofficial_number || null,
            status: t.wa_unofficial_status || "UNLINKED",
        });
    }

    return {
        connected_count: buckets.CONNECTED.length,
        disconnected_count: buckets.UNLINKED.length + buckets.ERROR.length,
        pending_count: buckets.QR_READY.length + buckets.INITIALIZING.length,
        connected: buckets.CONNECTED,
        disconnected: [...buckets.UNLINKED, ...buckets.ERROR],
        pending: [...buckets.QR_READY, ...buckets.INITIALIZING],
        other: buckets.OTHER,
    };
}

// ── ROUTE HANDLER ─────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
    // auth
    const key = req.headers.get("x-api-key");
    if (!process.env.ADMIN_OVERVIEW_API_KEY || key !== process.env.ADMIN_OVERVIEW_API_KEY) {
        return NextResponse.json({ success: false, error: "Unauthorized." }, { status: 401 });
    }

    try {
        const { searchParams } = new URL(req.url);
        const section = searchParams.get("section");
        const range = resolveDateRange(searchParams.get("date"));

        const out: any = {
            success: true,
            generated_at: new Date().toISOString(),
            date_scope: range.label,
        };

        const want = (s: string) => !section || section === s;

        if (want("new_clients")) out.new_clients = await buildNewClients(range);
        if (want("missing_connection")) out.missing_connection = await buildMissingConnection();
        if (want("sent_today")) out.sent_today = await buildSentToday(range);
        if (want("errors")) out.errors = await buildErrors(range);
        if (want("unofficial_status")) out.unofficial_status = await buildUnofficialStatus();

        // lightweight summary always included
        if (want("summary") || !section) {
            out.summary = {
                date_scope: range.label,
                new_clients_today: out.new_clients?.added_in_selected_date,
                clients_without_connection: out.missing_connection?.no_connection_count,
                messages_sent_today: out.sent_today?.total_sent,
                messages_failed_today: out.sent_today?.total_failed,
                errors_today: out.errors?.total_errors,
                uwa_connected: out.unofficial_status?.connected_count,
                uwa_disconnected: out.unofficial_status?.disconnected_count,
            };
        }

        return NextResponse.json(out);
    } catch (e: any) {
        console.error("admin/overview error:", e);
        return NextResponse.json({ success: false, error: e.message || "Internal error" }, { status: 500 });
    }
}