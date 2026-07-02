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
//         GET /api/admin/overview?wellzone_id=WZ123     → only that Wellzone client
//
// SECTIONS: summary | new_clients | missing_connection | sent_today |
//           errors | unofficial_status | client_report | (default = all)
//
// WELLZONE: every client/tenant record carries a `wellzone_id` field (from
// tenant.wellzone_id; client.id === tenant.id). Pass ?wellzone_id=<id> to scope
// the ENTIRE response to the client(s) mapped to that Wellzone ID.
//
// CLIENT REPORT: ?section=client_report (or any ?wellzone_id= request) returns a
// full per-client snapshot keyed by wellzone_id — channel toggles (O-WA/U-WA/
// SMS/Email), O-WA config + webhook + last sent/error, U-WA connection + number,
// CRM token + link, and fired/sent/failed + last message + last error + by-date.
// It is NOT in the default "everything" response (too large for ~1400 clients);
// request it explicitly or pass ?wellzone_id=.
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

// Wellzone ID lives on tenant.wellzone_id (added via raw SQL, so it's NOT on the
// Prisma model — must be read with raw SQL). Returns { [tenantId]: wellzoneId }.
// client.id === tenant.id, so the same map keys both clients and tenants.
type WellzoneMap = Record<number, string>;
async function getWellzoneMap(): Promise<WellzoneMap> {
    try {
        const rows = await prisma.$queryRawUnsafe<{ id: number; wellzone_id: string | null }[]>(
            `SELECT id, wellzone_id FROM tenant WHERE wellzone_id IS NOT NULL AND wellzone_id <> ''`
        );
        const map: WellzoneMap = {};
        for (const r of rows) if (r.wellzone_id) map[Number(r.id)] = r.wellzone_id;
        return map;
    } catch {
        return {};
    }
}
const wzId = (wz: WellzoneMap, id: number | string | null | undefined): string | null =>
    id == null ? null : (wz[Number(id)] ?? null);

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

async function buildNewClients(range: { start: Date; end: Date }, wz: WellzoneMap, filterIds: Set<number> | null) {
    // All clients, plus a date-scoped subset of ones joined in the range.
    const raw = await prisma.client.findMany({
        orderBy: { doj: "desc" },
        include: { branches: true },
    });
    const all = filterIds ? raw.filter((c) => filterIds.has(c.id)) : raw;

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
            wellzone_id: wzId(wz, c.id),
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

async function buildMissingConnection(wz: WellzoneMap, filterIds: Set<number> | null) {
    // A client is "not connected" when it has no client_branches row,
    // because the CRM handshake token lives on client_branches.token.
    const raw = await prisma.client.findMany({
        include: { branches: { select: { id: true, token: true, website_url: true } } },
    });
    const clients = filterIds ? raw.filter((c) => filterIds.has(c.id)) : raw;

    const noBranch = clients.filter((c) => c.branches.length === 0);
    const noToken = clients.filter(
        (c) => c.branches.length > 0 && c.branches.every((b) => !b.token)
    );

    return {
        no_connection_count: noBranch.length,
        no_token_count: noToken.length,
        clients_without_connection: noBranch.map((c) => ({
            id: c.id, wellzone_id: wzId(wz, c.id), name: c.name, email: c.email, phone: c.cont,
            business_type: c.business_type, joined_at: c.doj,
            reason: "No branch connected — CRM handshake never completed.",
        })),
        clients_without_token: noToken.map((c) => ({
            id: c.id, wellzone_id: wzId(wz, c.id), name: c.name, email: c.email,
            branches: c.branches.length,
            reason: "Branch exists but token is empty.",
        })),
    };
}

async function buildSentToday(range: { start: Date; end: Date; label: string }, wz: WellzoneMap, filterIds: Set<number> | null) {
    const tenantFilter = filterIds ? { tenant_id: { in: [...filterIds] } } : {};
    // Automation/single sends (automation_log) + bulk sends (campaign_log).
    const autoLogs = await prisma.automation_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end }, ...tenantFilter },
        orderBy: { created_at: "desc" },
        include: {
            rule: { select: { event_type: true, template_name: true, email_template_name: true, sms_template_name: true } },
            event: { select: { data: true, business_name: true, client_id: true } },
        } as any,
    });

    const campaignLogs = await prisma.campaign_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end }, ...tenantFilter },
        orderBy: { created_at: "desc" },
    });

    // Per-client tally
    const perClient: Record<string, any> = {};
    const bump = (key: string, tenantId: number, name: string, channel: string, ok: boolean) => {
        if (!perClient[key]) perClient[key] = { tenant_id: tenantId, wellzone_id: wzId(wz, tenantId), client: name, total: 0, sent: 0, failed: 0, by_channel: {} as Record<string, number> };
        const c = perClient[key];
        c.total++; ok ? c.sent++ : c.failed++;
        c.by_channel[channel] = (c.by_channel[channel] || 0) + 1;
    };

    const detailed = autoLogs.map((l: any) => {
        const ch = channelOf(l.status);
        const ok = !isError(l.status);
        const biz = l.event?.business_name || `Tenant #${l.tenant_id}`;
        bump(String(l.tenant_id), l.tenant_id, biz, ch, ok);
        return {
            id: l.id,
            time: l.created_at,
            tenant_id: l.tenant_id,
            wellzone_id: wzId(wz, l.tenant_id),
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
        bump(`camp-${l.tenant_id}`, l.tenant_id, l.group_name || `Tenant #${l.tenant_id}`, "Campaign", ok);
        return {
            id: `camp-${l.id}`,
            time: l.created_at,
            tenant_id: l.tenant_id,
            wellzone_id: wzId(wz, l.tenant_id),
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

async function buildErrors(range: { start: Date; end: Date; label: string }, wz: WellzoneMap, filterIds: Set<number> | null) {
    const tenantFilter = filterIds ? { tenant_id: { in: [...filterIds] } } : {};
    const logs = await prisma.automation_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end }, ...tenantFilter },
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
            wellzone_id: wzId(wz, l.tenant_id),
            business_name: l.event?.business_name || null,
            channel: channelOf(l.status),
            event_type: l.rule?.event_type || "Unknown",
            template: l.rule?.template_name || null,
            phone: extractPhone(l.event?.data),
            error: cleanStatus(l.status),
        })),
    };
}

async function buildUnofficialStatus(wz: WellzoneMap, filterIds: Set<number> | null) {
    // U-WA status lives on tenant.wa_unofficial_status.
    // NOTE: clients are matched to tenants by id here. For tenants where
    // client.id === tenant.id this is exact; if your data diverges, swap this
    // join for your real client→tenant link.
    const raw = await prisma.tenant.findMany({
        select: { id: true, business_name: true, wa_unofficial_status: true, wa_unofficial_number: true },
    });
    const tenants = filterIds ? raw.filter((t) => filterIds.has(t.id)) : raw;

    const buckets: Record<string, any[]> = { CONNECTED: [], QR_READY: [], INITIALIZING: [], UNLINKED: [], ERROR: [], OTHER: [] };
    for (const t of tenants) {
        const s = (t.wa_unofficial_status || "UNLINKED").toUpperCase();
        const target = buckets[s] ? s : "OTHER";
        buckets[target].push({
            tenant_id: t.id,
            wellzone_id: wzId(wz, t.id),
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

// Full per-client operational report, keyed by Wellzone ID. One object per
// client with: channel toggles on/off, O-WA config + webhook + last sent/error,
// U-WA connection status + number, CRM token + link, and message stats for the
// selected date (fired vs sent vs failed, last message, last error, by-date).
async function buildClientReport(range: { start: Date; end: Date; label: string }, wz: WellzoneMap, filterIds: Set<number> | null) {
    const tenantFilter = filterIds ? { tenant_id: { in: [...filterIds] } } : {};

    // Tenant-side signals (U-WA status, Meta/O-WA config, delivery-status webhook flag).
    // meta_token is TEXT — don't ship it; just report whether it's set.
    const tRows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT id, wa_unofficial_status, wa_unofficial_number, phone_number_id, waba_id,
                supports_message_status,
                (meta_token IS NOT NULL AND meta_token <> '') AS has_meta_token
         FROM tenant`
    );
    const tById: Record<number, any> = {};
    for (const t of tRows) tById[Number(t.id)] = t;
    const truthy = (v: any) => v === true || v === "1" || Number(v) === 1;

    // Clients with channel toggles, last O-WA send/error, and their CRM branches (token + link).
    const clientsRaw = await prisma.client.findMany({
        include: { branches: { select: { token: true, website_url: true } } },
    });
    const clients = filterIds ? clientsRaw.filter((c) => filterIds.has(c.id)) : clientsRaw;

    // Messages in the selected date range (automation + campaign), newest first.
    const autoLogs = await prisma.automation_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end }, ...tenantFilter },
        orderBy: { created_at: "desc" },
        include: { rule: { select: { event_type: true, template_name: true, email_template_name: true, sms_template_name: true } } } as any,
    });
    const campLogs = await prisma.campaign_log.findMany({
        where: { created_at: { gte: range.start, lte: range.end }, ...tenantFilter },
        orderBy: { created_at: "desc" },
    });

    // Unify both log sources into per-tenant stats.
    const agg: Record<number, any> = {};
    const touch = (tid: number) => {
        if (!agg[tid]) agg[tid] = { fired: 0, sent: 0, failed: 0, byDate: {} as Record<string, any>, last_message: null as any, last_error: null as any };
        return agg[tid];
    };
    const record = (tid: number, time: Date, channel: string, template: string | null, status: string, ok: boolean) => {
        const a = touch(tid);
        a.fired++; ok ? a.sent++ : a.failed++;
        const dk = new Date(time).toISOString().slice(0, 10);
        if (!a.byDate[dk]) a.byDate[dk] = { date: dk, fired: 0, sent: 0, failed: 0 };
        a.byDate[dk].fired++; ok ? a.byDate[dk].sent++ : a.byDate[dk].failed++;
        // logs are desc, so the first one we see per tenant is the most recent
        if (!a.last_message) a.last_message = { time, channel, template, status, ok };
        if (!a.last_error && !ok) a.last_error = { time, channel, error: status };
    };
    for (const l of autoLogs as any[]) {
        record(l.tenant_id, l.created_at, channelOf(l.status),
            l.rule?.template_name || l.rule?.email_template_name || l.rule?.sms_template_name || null,
            cleanStatus(l.status), !isError(l.status));
    }
    for (const l of campLogs) {
        record(l.tenant_id, l.created_at, "Campaign", l.template_name, cleanStatus(l.status), !isError(l.status));
    }

    const report = clients.map((c) => {
        const t = tById[c.id] || {};
        const a = agg[c.id];
        const branch = c.branches[0];
        const uwaStatus = (t.wa_unofficial_status || "UNLINKED").toString().toUpperCase();
        return {
            client_id: c.id,
            tenant_id: c.id,
            wellzone_id: wzId(wz, c.id),
            name: c.name,
            business_type: c.business_type,
            active: !!c.active,
            // which channels are toggled ON for this client
            channels_enabled: {
                official_wa: !!c.whatsapp_active,
                unofficial_wa: !!c.unofficial_wa_active,
                sms: !!c.sms_active,
                email: !!c.email_active,
            },
            official_wa: {
                enabled: !!c.whatsapp_active,
                platform: c.official_platform || null,          // META / AOC
                connected: truthy(t.has_meta_token) && !!t.phone_number_id, // Meta creds configured
                webhook_status_enabled: truthy(t.supports_message_status),  // delivery-status callbacks on
                phone_number_id: t.phone_number_id || null,
                last_sent_at: c.last_official_sent_at,
                last_error: c.last_official_error || null,
                last_error_at: c.last_official_error_at,
            },
            unofficial_wa: {
                enabled: !!c.unofficial_wa_active,
                status: t.wa_unofficial_status || "UNLINKED",
                connected: uwaStatus === "CONNECTED",
                number: t.wa_unofficial_number || null,
            },
            crm: {
                token_generated: c.branches.some((b) => !!b.token),
                branches: c.branches.length,
                link: branch?.website_url || null,
                link_present: !!branch?.website_url,   // note: presence only, not a live reachability check
            },
            messages: {
                date_scope: range.label,
                fired: a?.fired || 0,      // total attempts logged
                sent: a?.sent || 0,        // succeeded
                failed: a?.failed || 0,
                last_message: a?.last_message || null,
                last_error: a?.last_error || null,
                by_date: a ? Object.values(a.byDate).sort((x: any, y: any) => (x.date < y.date ? 1 : -1)) : [],
            },
        };
    });

    // Clients with a Wellzone ID first, then busiest first.
    report.sort((x, y) => {
        if (!!x.wellzone_id !== !!y.wellzone_id) return x.wellzone_id ? -1 : 1;
        return (y.messages.fired || 0) - (x.messages.fired || 0);
    });

    return {
        date_scope: range.label,
        total_clients: report.length,
        with_wellzone_id: report.filter((r) => r.wellzone_id).length,
        clients: report,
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

        // Wellzone map + optional ?wellzone_id= filter. Every record is tagged
        // with its wellzone_id; if a filter is passed, scope the whole response
        // to the client(s) mapped to that Wellzone ID.
        const wz = await getWellzoneMap();
        const wzFilterParam = searchParams.get("wellzone_id");
        const filterIds: Set<number> | null = wzFilterParam
            ? new Set(
                Object.entries(wz)
                    .filter(([, v]) => v === wzFilterParam)
                    .map(([id]) => Number(id))
            )
            : null;

        const out: any = {
            success: true,
            generated_at: new Date().toISOString(),
            date_scope: range.label,
            wellzone_id_filter: wzFilterParam || null,
            wellzone_matched_tenants: filterIds ? [...filterIds] : null,
        };

        const want = (s: string) => !section || section === s;

        if (want("new_clients")) out.new_clients = await buildNewClients(range, wz, filterIds);
        if (want("missing_connection")) out.missing_connection = await buildMissingConnection(wz, filterIds);
        if (want("sent_today")) out.sent_today = await buildSentToday(range, wz, filterIds);
        if (want("errors")) out.errors = await buildErrors(range, wz, filterIds);
        if (want("unofficial_status")) out.unofficial_status = await buildUnofficialStatus(wz, filterIds);

        // Full per-client report — excluded from the default "everything" response
        // (heavy for ~1400 clients). Built when explicitly asked, or whenever a
        // wellzone_id filter is present (then it's scoped to that client).
        if (section === "client_report" || wzFilterParam) {
            out.client_report = await buildClientReport(range, wz, filterIds);
        }

        // lightweight summary always included
        if (want("summary") || !section) {
            out.summary = {
                date_scope: range.label,
                wellzone_id_filter: wzFilterParam || null,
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