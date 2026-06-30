// app/api/admin/owa-no-webhook/route.ts
//
// Returns clients whose Official WhatsApp is WORKING but whose webhook is NOT set.
// No frontend change required — hit this URL in the browser:
//
//   /api/admin/owa-no-webhook              -> JSON  { count, clients: [{id, name, phone}] }
//   /api/admin/owa-no-webhook?format=csv   -> CSV   (id,name,phone)
//   /api/admin/owa-no-webhook?format=ids   -> plain comma-separated ids
//
// NOTE ON IMPORT PATHS: this file assumes your actions live at app/actions/*.
// Adjust the two relative imports below if your folder depth differs, or swap
// to your path alias (e.g. "@/app/actions/client").

import { NextResponse } from "next/server";
import { getAllClients } from "../../../actions/client";
import { getAllMessageLogs } from "../../../actions/whatsapp-actions";

export const dynamic = "force-dynamic";

// ── "Webhook is set" detection ────────────────────────────────────────────────
// Priority 1: an explicit DB flag, if one exists on your schema.
// Priority 2 (fallback): any delivered/read status proves the webhook fired,
//            because only the webhook produces those callbacks.
function webhookIsSet(client: any, hasDeliveredOrRead: boolean): boolean {
    if (
        client?.webhook_injected === true ||
        client?.webhook_subscribed === true ||
        client?.tenant?.webhook_injected === true ||
        client?.tenant?.webhook_subscribed === true ||
        client?.tenant?.webhook_status === "INJECTED" ||
        client?.tenant?.webhook_status === "ACTIVE"
    ) {
        return true;
    }
    return hasDeliveredOrRead;
}

export async function GET(req: Request) {
    const [clientsRes, logsRes] = await Promise.all([
        getAllClients(),
        getAllMessageLogs(),
    ]);

    if (!clientsRes?.success) {
        return NextResponse.json(
            { error: clientsRes?.error || "Failed to fetch clients" },
            { status: 500 }
        );
    }

    const clients: any[] = clientsRes.clients || [];
    const logs: any[] = (logsRes?.success && logsRes.logs) || [];

    // Per-client Official-WA evidence from logs.
    const owa: Record<number, { hasSend: boolean; hasDeliveredOrRead: boolean }> = {};
    for (const log of logs) {
        const status: string = log?.status || "";
        if (!status.startsWith("[O-WA]")) continue;
        const s = status.toLowerCase();
        const cid = log.client_id;
        if (!owa[cid]) owa[cid] = { hasSend: false, hasDeliveredOrRead: false };
        if (s.includes("sent") || s.includes("delivered") || s.includes("read") || s.includes("success")) {
            owa[cid].hasSend = true;
        }
        if (s.includes("delivered") || s.includes("read")) {
            owa[cid].hasDeliveredOrRead = true;
        }
    }

    const matches = clients
        .filter((c) => {
            // Official WA must be genuinely working.
            if (!c.whatsapp_active) return false;
            if (!c.hasOfficialCreds) return false;

            // Webhook injection is a Meta-direct concept — AOC routes elsewhere.
            // Remove this line if you want AOC clients included too.
            if (c.use_aoc === true) return false;

            const stat = owa[c.id];
            if (!stat || !stat.hasSend) return false; // never actually sent → can't confirm "working"

            // Keep only the ones whose webhook is NOT set.
            return !webhookIsSet(c, stat.hasDeliveredOrRead);
        })
        .map((c) => ({
            id: c.id,
            name: c.name ?? "Unnamed",
            phone: c.phone ?? c.cont ?? "",
        }))
        .sort((a, b) => a.id - b.id);

    const format = new URL(req.url).searchParams.get("format");

    if (format === "ids") {
        return new NextResponse(matches.map((m) => m.id).join(","), {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
    }

    if (format === "csv") {
        const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
        const csv =
            "id,name,phone\n" +
            matches.map((m) => `${m.id},${esc(m.name)},${esc(m.phone)}`).join("\n");
        return new NextResponse(csv, {
            headers: {
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": 'attachment; filename="owa-no-webhook.csv"',
            },
        });
    }

    return NextResponse.json({ count: matches.length, clients: matches });
}