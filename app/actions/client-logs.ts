"use server";

import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";

// 🟢 Pull the recipient number out of the linked events.data JSON
function extractPhone(dataStr: any): string {
  if (!dataStr) return "";
  try {
    const d = typeof dataStr === "string" ? JSON.parse(dataStr) : dataStr;
    return String(d.phone || d.phone_number || d.number || d.cont || d.mobile || "");
  } catch {
    return "";
  }
}

// ============================================================================
// Get logs scoped to the current logged-in client (read-only, client portal)
// Reads tenantId from cookie — clients can only see their own data.
// ============================================================================
export async function getClientLogsForCurrentTenant(filters?: {
  channel?: "ALL" | "OFFICIAL" | "UNOFFICIAL" | "SMS" | "EMAIL";
  fromDate?: string;   // YYYY-MM-DD
  toDate?: string;     // YYYY-MM-DD
  search?: string;
  limit?: number;
}) {
  try {
    const cookieStore = await cookies();
    const tenantIdCookie = cookieStore.get("tenantId")?.value;
    if (!tenantIdCookie) {
      return { success: false, error: "Not authenticated.", logs: [] };
    }
    const tenantId = parseInt(tenantIdCookie);
    if (isNaN(tenantId)) {
      return { success: false, error: "Invalid session.", logs: [] };
    }

    const where: any = { tenant_id: tenantId };

    // Date range
    if (filters?.fromDate || filters?.toDate) {
      where.created_at = {};
      if (filters.fromDate) where.created_at.gte = new Date(filters.fromDate + "T00:00:00");
      if (filters.toDate) where.created_at.lte = new Date(filters.toDate + "T23:59:59");
    }

    // Channel prefix filter
    if (filters?.channel && filters.channel !== "ALL") {
      const prefixMap: Record<string, string> = {
        OFFICIAL: "[O-WA]",
        UNOFFICIAL: "[U-WA]",
        SMS: "[SMS]",
        EMAIL: "[EMAIL]",
      };
      const prefix = prefixMap[filters.channel];
      if (prefix) where.status = { startsWith: prefix };
    }

    const logs = await prisma.automation_log.findMany({
      where,
      orderBy: { created_at: "desc" },
      take: filters?.limit || 200,
      include: {
        rule: { select: { event_type: true, template_name: true, email_template_name: true } },
        event: { select: { event_id: true, data: true, business_name: true } },
      } as any,
    });

    // Optional text search across event type, template name, status, business, phone
    let filtered = logs;
    if (filters?.search) {
      const q = filters.search.toLowerCase();
      filtered = logs.filter((l: any) => {
        const event = l.rule?.event_type || "";
        const tmpl = l.rule?.template_name || l.rule?.email_template_name || "";
        const status = l.status || "";
        const business = l.event?.business_name || "";
        const phone = extractPhone(l.event?.data);
        return (
          event.toLowerCase().includes(q) ||
          tmpl.toLowerCase().includes(q) ||
          status.toLowerCase().includes(q) ||
          business.toLowerCase().includes(q) ||
          phone.includes(q)
        );
      });
    }

    // Flatten for the client component
    const safe = filtered.map((l: any) => ({
      id: l.id,
      created_at: l.created_at,
      status: l.status,
      event_type: l.rule?.event_type || "Unknown",
      template_name: l.rule?.template_name || l.rule?.email_template_name || "—",
      external_id: l.external_id,
      business_name: l.event?.business_name || "",
      phone: extractPhone(l.event?.data),   // 🟢 recipient number from events.data
    }));

    return { success: true, logs: safe };
  } catch (e: any) {
    console.error("getClientLogsForCurrentTenant:", e);
    return { success: false, error: e.message || "Failed to load logs.", logs: [] };
  }
}