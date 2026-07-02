"use server";

import { requireWriteAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
// ============================================================================
// 1. GET ALL CLIENTS (With Activity Stats & Unofficial WA Status)
// ============================================================================
export async function getAllClients() {
  try {
    const rawClients = await prisma.client.findMany({
      orderBy: { id: "desc" },
      include: {
        branches: { select: { id: true, website_url: true, token: true } }
      }
    });

    const clientIds = rawClients.map(c => c.id);

    const [allTenants, usersCounts, automationCounts, officialLogs, unofficialLogs] = await Promise.all([
      prisma.tenant.findMany({
        where: { id: { in: clientIds } },
        select: { id: true, use_aoc: true, meta_token: true, aoc_api_key: true, wa_unofficial_status: true }
      }).catch(() => []),
      prisma.user.groupBy({
        by: ['tenant_id'],
        where: { tenant_id: { in: clientIds } },
        _count: { id: true }
      }).catch(() => []),
      prisma.automation_rule.groupBy({
        by: ['tenant_id'],
        where: { tenant_id: { in: clientIds }, is_active: true },
        _count: { id: true }
      }).catch(() => []),
      prisma.automation_log.groupBy({
        by: ['tenant_id'],
        where: {
          tenant_id: { in: clientIds },
          status: { contains: "[O-WA]" },
          OR: [{ status: { contains: "Sent" } }, { status: { contains: "Delivered" } }, { status: { contains: "sent" } }]
        },
        _max: { created_at: true }
      }).catch(() => []),
      prisma.automation_log.groupBy({
        by: ['tenant_id'],
        where: {
          tenant_id: { in: clientIds },
          status: { contains: "[U-WA]" },
          OR: [{ status: { contains: "Sent" } }, { status: { contains: "Delivered" } }, { status: { contains: "sent" } }]
        },
        _max: { created_at: true }
      }).catch(() => [])
    ]);

    // Lookup maps
    const tenantMap = new Map(allTenants.map(t => [t.id, t]));
    const usersCountMap = new Map(usersCounts.map(u => [u.tenant_id, u._count.id]));
    const automationCountMap = new Map(automationCounts.map(a => [a.tenant_id, a._count.id]));
    const officialLogMap = new Map(officialLogs.map(l => [l.tenant_id, l._max.created_at]));
    const unofficialLogMap = new Map(unofficialLogs.map(l => [l.tenant_id, l._max.created_at]));

    const clientsWithActivity = rawClients.map((client: any) => {
      const tenantData = tenantMap.get(client.id) || null;
      const usersCount = usersCountMap.get(client.id) || 0;
      const automationCount = automationCountMap.get(client.id) || 0;

      const isAocActive = tenantData?.use_aoc === 1;
      const hasOfficialCreds = !!tenantData?.meta_token || !!tenantData?.aoc_api_key;

      // A channel can only be connected once the client has at least one branch
      // with a generated token.
      const canConnectChannels = (client.branches || []).some((b: any) => !!b.token);

      const officialSentAt = client.last_official_sent_at || officialLogMap.get(client.id) || null;
      const unofficialSentAt = unofficialLogMap.get(client.id) || null;

      return {
        ...client,
        branchesCount: client.branches?.length || 0,
        canConnectChannels,
        usersCount: usersCount,
        use_aoc: isAocActive,
        hasOfficialCreds: hasOfficialCreds,
        tenant: { wa_unofficial_status: tenantData?.wa_unofficial_status || 'UNLINKED' },
        automationCount: automationCount,

        // Map timestamps correctly for the frontend
        lastOfficialSentAt: officialSentAt,
        last_official_sent_at: officialSentAt,
        lastUnofficialSentAt: unofficialSentAt,
        lastMessageDeliveredAt: officialSentAt || unofficialSentAt,

        // Map errors directly from our real-time worker tracking
        lastError: client.last_official_error || null,
        last_official_error: client.last_official_error || null,

        errorDetails: client.last_official_error_at ? {
          timestamp: client.last_official_error_at
        } : null,

        official_platform: client.official_platform || (isAocActive ? "AOC" : "META DIRECT")
      };
    });

    return { success: true, clients: clientsWithActivity };
  } catch (error: any) {
    console.error("GetAllClients Error:", error);
    return { success: false, error: "Failed to fetch clients." };
  }
}

// ============================================================================
// 1b. FLAKY UNOFFICIAL WHATSAPP CLIENTS (reconnected > N times in last X hours)
//     Surfaces clients whose UNOFFICIAL session reported CONNECTED more than
//     `minConnections` times within the window — i.e. it keeps dropping &
//     reconnecting. Data comes from `wa_connection_event` (written by the engine
//     webhook on each CONNECTED), so it reflects activity from now going forward.
// ============================================================================
export async function getRepeatedUwaConnections(hours = 48, minConnections = 2) {
  try {
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const grouped = await prisma.wa_connection_event.groupBy({
      by: ["tenant_id"],
      where: { channel: "unofficial", created_at: { gte: since } },
      _count: { id: true },
      _max: { created_at: true },
      _min: { created_at: true },
    });

    const flaky = grouped.filter((g) => (g._count.id ?? 0) >= minConnections);
    if (flaky.length === 0) return { success: true, clients: [], windowHours: hours };

    const tenantIds = flaky.map((g) => g.tenant_id);

    const [clientRows, tenantRows] = await Promise.all([
      prisma.client.findMany({
        where: { id: { in: tenantIds } },
        select: { id: true, name: true, email: true, cont: true, business_type: true },
      }).catch(() => []),
      prisma.tenant.findMany({
        where: { id: { in: tenantIds } },
        select: { id: true, wa_unofficial_status: true, wa_unofficial_number: true },
      }).catch(() => []),
    ]);

    const clientMap = new Map(clientRows.map((c) => [c.id, c]));
    const tenantMap = new Map(tenantRows.map((t) => [t.id, t]));

    const clients = flaky
      .map((g) => {
        const c = clientMap.get(g.tenant_id);
        const t = tenantMap.get(g.tenant_id);
        return {
          id: g.tenant_id,
          name: c?.name || null,
          email: c?.email || null,
          phone: c?.cont || t?.wa_unofficial_number || null,
          business_type: c?.business_type || null,
          number: t?.wa_unofficial_number || null,
          currentStatus: t?.wa_unofficial_status || "UNKNOWN",
          connectionCount: g._count.id ?? 0,
          firstConnectedAt: g._min.created_at,
          lastConnectedAt: g._max.created_at,
        };
      })
      .sort(
        (a, b) =>
          b.connectionCount - a.connectionCount ||
          (b.lastConnectedAt ? new Date(b.lastConnectedAt).getTime() : 0) -
            (a.lastConnectedAt ? new Date(a.lastConnectedAt).getTime() : 0)
      );

    return { success: true, clients, windowHours: hours };
  } catch (error: any) {
    console.error("getRepeatedUwaConnections Error:", error);
    return { success: false, error: "Failed to fetch reconnect data." };
  }
}

// ============================================================================
// 2. SAVE CLIENT CONFIG (UPDATED WITH KALEYRA SMS SUPPORT)
// ============================================================================
export async function saveClientConfig(clientId: string | number, formData: FormData) {
  await requireWriteAccess();
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;

  try {
    const tenantUpdateData: any = {};

    // --- WhatsApp Fields (Meta) ---
    if (formData.has("business_name")) tenantUpdateData.business_name = formData.get("business_name") as string;
    if (formData.has("whatsapp_business_id")) tenantUpdateData.waba_id = formData.get("whatsapp_business_id") as string;
    if (formData.has("whatsapp_phone_id")) tenantUpdateData.phone_number_id = formData.get("whatsapp_phone_id") as string;
    if (formData.has("whatsapp_token")) tenantUpdateData.meta_token = formData.get("whatsapp_token") as string;
    if (formData.has("app_id")) tenantUpdateData.app_id = formData.get("app_id") as string;
    if (formData.has("app_secret")) tenantUpdateData.app_secret = formData.get("app_secret") as string;

    // --- AOC Portal Fields ---
    if (formData.has("use_aoc")) {
      tenantUpdateData.use_aoc = parseInt(formData.get("use_aoc") as string, 10) || 0;
    }
    if (formData.has("aoc_api_key")) tenantUpdateData.aoc_api_key = formData.get("aoc_api_key") as string;
    if (formData.has("aoc_phone_number")) tenantUpdateData.aoc_phone_number = formData.get("aoc_phone_number") as string;

    // --- Brevo Email Fields ---
    if (formData.has("brevo_api_key")) tenantUpdateData.brevo_api_key = formData.get("brevo_api_key") as string;
    if (formData.has("brevo_sender_email")) tenantUpdateData.brevo_sender_email = formData.get("brevo_sender_email") as string;
    if (formData.has("brevo_sender_name")) tenantUpdateData.brevo_sender_name = formData.get("brevo_sender_name") as string;

    // 🟢 NEW: Kaleyra SMS Fields 
    if (formData.has("kaleyra_sid")) tenantUpdateData.kaleyra_sid = formData.get("kaleyra_sid") as string;
    if (formData.has("kaleyra_api_key")) tenantUpdateData.kaleyra_api_key = formData.get("kaleyra_api_key") as string;
    if (formData.has("kaleyra_sender_id")) tenantUpdateData.kaleyra_sender_id = formData.get("kaleyra_sender_id") as string;

    // Parses boolean properly (since we use formData.set in the frontend to pass 1 or 0)
    if (formData.has("use_global_sms")) {
      tenantUpdateData.use_global_sms = formData.get("use_global_sms") === "1" || formData.get("use_global_sms") === "true";
    }

    await prisma.tenant.upsert({
      where: { id: id },
      update: tenantUpdateData,
      create: {
        id: id,
        business_name: formData.get("business_name") as string || `Client_${id}`,

        // Meta Create Data
        waba_id: formData.get("whatsapp_business_id") as string || null,
        phone_number_id: formData.get("whatsapp_phone_id") as string || null,
        meta_token: formData.get("whatsapp_token") as string || null,
        app_id: formData.get("app_id") as string || null,
        app_secret: formData.get("app_secret") as string || null,

        // AOC Create Data
        use_aoc: formData.has("use_aoc") ? parseInt(formData.get("use_aoc") as string, 10) : 0,
        aoc_api_key: formData.get("aoc_api_key") as string || null,
        aoc_phone_number: formData.get("aoc_phone_number") as string || null,

        // Brevo Create Data
        brevo_api_key: formData.get("brevo_api_key") as string || null,
        brevo_sender_email: formData.get("brevo_sender_email") as string || null,
        brevo_sender_name: formData.get("brevo_sender_name") as string || null,

        // 🟢 Kaleyra Create Data
        kaleyra_sid: formData.get("kaleyra_sid") as string || null,
        kaleyra_api_key: formData.get("kaleyra_api_key") as string || null,
        kaleyra_sender_id: formData.get("kaleyra_sender_id") as string || null,
        use_global_sms: formData.has("use_global_sms") ? (formData.get("use_global_sms") === "1" || formData.get("use_global_sms") === "true") : true,

        // Defaults
        db_host: "local",
        db_user: "local",
        db_password: "local",
        db_name: "local",
      }
    });

    // 🟢 NEW: If the Branch Info tab submitted an industry (business_type), mirror it
    // onto the parent client row so client.business_type stays populated.
    if (formData.has("business_type")) {
      const bt = (formData.get("business_type") as string)?.trim();
      if (bt) {
        await prisma.client.update({
          where: { id: id },
          data: { business_type: bt }
        }).catch(() => null);
      }
    }

    revalidatePath(`/admin/clients/${id}/settings`);

    return { success: true, message: "Configuration saved." };

  } catch (error: any) {
    console.error("Save Config Error:", error);
    return { success: false, error: "Database error during save." };
  }
}

// ============================================================================
// 3. GET CLIENT CONFIG (Fetches Tenant info + Array of ALL Branches)
// ============================================================================
export async function getClientConfig(clientId: string | number) {
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;
  if (isNaN(id)) return { success: false, error: "Invalid ID" };

  try {
    const [tenantConfig, branches, clientData] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: id } }),
      prisma.client_branches.findMany({ where: { client_id: id }, orderBy: { id: "desc" } }),
      prisma.client.findUnique({ where: { id: id } })
    ]);

    return {
      success: true,
      config: {
        ...tenantConfig,
        name: clientData?.name || tenantConfig?.business_name,
        // 🟢 NEW: expose client.business_type so the settings page can read the
        // industry directly from the client record (not just from branches/tenant).
        business_type: clientData?.business_type || (tenantConfig as any)?.business_type || null
      },
      branches: branches
    };
  } catch (error) {
    console.error("Get Config Error:", error);
    return { success: false, error: "Could not retrieve settings." };
  }
}

// ============================================================================
// 4. CREATE CLIENT
// ============================================================================
export async function createClient(formData: FormData) {
  await requireWriteAccess();
  try {
    const name = formData.get("name") as string;
    const email = formData.get("email") as string;
    const phone = formData.get("phone") as string;
    const business_type = formData.get("business_type")?.toString().trim() || "";


    if (!name || !email || !phone) {
      return { success: false, error: "Name, Email, and Phone are required." };
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return { success: false, error: "A user with this email already exists." };

    const defaultPassword = "EasyK2026!";
    // Passwords are now stored in plain text as requested

    await prisma.$transaction(async (tx) => {
      const newClient = await tx.client.create({
        data: {
          name,
          email,
          cont: phone,
          business_type: business_type || null, // 🟢 ADD: store the industry on the client row
          active: 1,
          branch_id: 1,
          doj: new Date()
        },
      });

      await tx.tenant.create({
        data: {
          id: newClient.id,
          business_name: name,
          db_host: "local",
          db_user: "local",
          db_password: "local",
          db_name: "local",
        }
      });

      await tx.user.create({
        data: {
          name,
          email,
          password: defaultPassword,
          phone: phone,
          role: "CUSTOMER",
          tenant_id: newClient.id
        },
      });
    });

    revalidatePath("/admin/clients");
    return {
      success: true,
      message: `Client created! Default password: ${defaultPassword}`
    };
  } catch (error: any) {
    console.error("Create Client Error:", error);
    return { success: false, error: "Creation failed: " + error.message };
  }
}

// ============================================================================
// 5. ADD A NEW BRANCH
// ============================================================================
export async function addClientBranch(clientId: string | number, formData: FormData) {
  await requireWriteAccess();
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;

  const website_url = formData.get("website_url")?.toString().trim() || "";
  const branch_id = formData.get("branch_id")?.toString().trim() || "";
  const business_type = formData.get("business_type")?.toString().trim() || "Salon";

  if (!website_url || !branch_id) {
    return { success: false, error: "URL and Branch ID are required." };
  }

  try {
    // 🟢 NEW VALIDATION: Only block if BOTH the URL and the Branch ID are already in use anywhere in the database
    const globalDuplicate = await prisma.client_branches.findFirst({
      where: {
        website_url: website_url,
        branch_id: branch_id
      }
    });

    if (globalDuplicate) {
      // If it belongs to the current user
      if (globalDuplicate.client_id === id) {
        return { success: false, error: `You have already connected Branch ID '${branch_id}' for this URL.` };
      }
      // If it belongs to a different user
      return { success: false, error: `Branch ID '${branch_id}' on this URL is already connected to another client account.` };
    }

    const newBranch = await prisma.client_branches.create({
      data: {
        client_id: id,
        website_url,
        branch_id,
        business_type,
        token: crypto.randomUUID(),
        // Per-branch identity overrides (optional)
        business_name: formData.get("branch_business_name")?.toString().trim() || null,
        business_phone: formData.get("branch_business_phone")?.toString().trim() || null,
      }
    });

    // 🟢 ADD: keep the parent client.business_type in sync with the branch's industry
    if (business_type) {
      await prisma.client.update({
        where: { id: id },
        data: { business_type: business_type }
      }).catch(() => null);
    }

    revalidatePath(`/admin/clients/${id}/settings`);
    return { success: true, branch: newBranch };
  } catch (error: any) {
    console.error("Add branch error:", error);
    return { success: false, error: "Database error while adding branch." };
  }
}

// ============================================================================
// 6. DELETE A CONNECTED BRANCH
// ============================================================================
export async function deleteClientBranch(branchId: number) {
  await requireWriteAccess();
  try {
    await prisma.client_branches.delete({ where: { id: branchId } });
    return { success: true };
  } catch (error) {
    return { success: false, error: "Failed to delete branch." };
  }
}

// ============================================================================
// TOGGLE COMMUNICATION CHANNELS
// ============================================================================
export async function toggleClientChannel(
  clientId: number,
  channel: 'whatsapp' | 'unofficial_wa' | 'email' | 'sms',
  isActive: boolean
) {
  await requireWriteAccess();
  try {
    // Restriction: a channel can only be ENABLED once the client has at least
    // one branch with a generated token. No branch/token => no channel.
    if (isActive) {
      const branchWithToken = await prisma.client_branches.findFirst({
        where: { client_id: clientId, NOT: { token: "" } },
        select: { id: true },
      });
      if (!branchWithToken) {
        return {
          success: false,
          error: "Add a branch and generate its token before connecting any channel.",
        };
      }
    }

    const data: any = {};
    if (channel === 'whatsapp') data.whatsapp_active = isActive;
    if (channel === 'unofficial_wa') data.unofficial_wa_active = isActive;
    if (channel === 'email') data.email_active = isActive;
    if (channel === 'sms') data.sms_active = isActive;

    await prisma.client.update({
      where: { id: clientId },
      data: data
    });

    revalidatePath("/admin/clients");
    return { success: true };
  } catch (error: any) {
    console.error("Toggle Error:", error);
    return { success: false, error: "Failed to update channel status." };
  }
}

// ============================================================================
// FETCH SPECIAL EVENTS FROM CRM API 
// ============================================================================
export async function fetchClientSpecialEvents(clientId: string | number, actionType: string = "client_list", dateFilter: string = "") {
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;
  if (isNaN(id)) return { success: false, error: "Invalid ID" };

  try {
    const branches = await prisma.client_branches.findMany({
      where: { client_id: id }
    });

    if (branches.length === 0) {
      return { success: false, error: "No connected branches found for this client." };
    }

    let allEvents: any[] = [];

    for (const branch of branches) {
      if (!branch.website_url || !branch.branch_id || !branch.token) continue;

      const baseUrl = branch.website_url.replace(/\/$/, "");
      const apiUrl = `${baseUrl}/automation/special_events.php`;

      const postData = new URLSearchParams();
      postData.append("action", actionType);
      postData.append("branch_id", branch.branch_id.toString());
      postData.append("token", branch.token);

      if (actionType === "enquiry" && dateFilter) {
        postData.append("date", dateFilter);
      }

      try {
        const response = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: postData.toString(),
          cache: "no-store",
        });

        const text = await response.text();

        // 🟢 FIX: Handle cases where the PHP response might have a leading character (like '1')
        // We find the first occurrence of '{' and parse from there to make it robust.
        const jsonStart = text.indexOf('{');
        if (jsonStart === -1) {
          console.error(`No JSON found in response from branch ${branch.branch_id}`);
          continue;
        }

        const cleanJson = text.substring(jsonStart);
        const result = JSON.parse(cleanJson);

        if (result.status === "success" && Array.isArray(result.data)) {
          const enrichedData = result.data.map((item: any) => ({
            ...item,
            source_url: branch.website_url,
            source_branch_id: branch.branch_id
          }));
          allEvents = [...allEvents, ...enrichedData];
        }
      } catch (err) {
        console.error(`Failed to fetch from branch ${branch.branch_id}:`, err);
      }
    }

    return { success: true, data: allEvents };

  } catch (error: any) {
    console.error("Fetch Special Events Error:", error);
    return { success: false, error: "Failed to communicate with the client's CRM." };
  }
}

// ============================================================================
// UPDATE CLIENT INFO
// ============================================================================
export async function updateClientInfo(clientId: number, data: { name: string; email: string; phone: string; business_type?: string }) {
  await requireWriteAccess();
  try {
    await prisma.client.update({
      where: { id: clientId },
      data: {
        name: data.name,
        email: data.email,
        cont: data.phone,
        // 🟢 ADD: write the industry onto the client row too (only when provided)
        ...(data.business_type ? { business_type: data.business_type } : {}),
      }
    });

    if (data.business_type) {
      await prisma.tenant.updateMany({
        where: { id: clientId },
        data: { business_type: data.business_type }
      });
      await prisma.client_branches.updateMany({
        where: { client_id: clientId },
        data: { business_type: data.business_type }
      });
    }

    // 🟢 Keep the login account (user table) in sync. Login authenticates by
    // user.email, and the user row links to this client via tenant_id == client.id.
    // Without this, editing the client email leaves the user row on the OLD email,
    // so the client can only log in with their previous email.
    await prisma.user.updateMany({
      where: { tenant_id: clientId },
      data: {
        name: data.name,
        email: data.email,
        phone: data.phone,
      }
    });

    revalidatePath("/admin/clients");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// SAVE WA CREDENTIALS TO NEW ACTIVATION LOG TABLE
// ============================================================================
export async function saveWaCredentialsFromModal(clientId: number, phoneId: string, token: string) {
  await requireWriteAccess();
  try {
    await prisma.wa_activation_log.create({
      data: {
        client_id: clientId,
        phone_number_id: phoneId,
        meta_token: token
      }
    });
    return { success: true };
  } catch (error: any) {
    console.error("Save WA Activation Log Error:", error);
    return { success: false, error: "Failed to save credentials to the activation log." };
  }
}

// Fetches client_id → business_type mapping.
// 🟢 UPDATED: prefer client.business_type, fall back to first branch's business_type.
export async function getClientBusinessTypes(): Promise<Record<number, string>> {
  try {
    const map: Record<number, string> = {};

    // 1) Primary source: the client row itself (now kept in sync on create/edit/add-branch)
    const clients = await prisma.client.findMany({
      select: { id: true, business_type: true },
      where: { business_type: { not: null } },
    });
    for (const c of clients) {
      if (c.id && c.business_type) {
        map[c.id] = c.business_type;
      }
    }

    // 2) Fallback: fill in any client missing a type from their first branch
    const branches = await prisma.client_branches.findMany({
      select: { client_id: true, business_type: true },
      where: { business_type: { not: null } },
      distinct: ['client_id'], // one type per client (first branch)
    });
    for (const b of branches) {
      if (b.client_id && b.business_type && !map[b.client_id]) {
        map[b.client_id] = b.business_type;
      }
    }

    return map;
  } catch {
    return {};
  }
}

// ============================================================================
// UPDATE BRANCH-LEVEL IDENTITY OVERRIDES
// ============================================================================
export async function updateBranchInfo(
  branchId: number,
  data: { business_name?: string | null; business_phone?: string | null }
) {
  await requireWriteAccess();
  try {
    await prisma.client_branches.update({
      where: { id: Number(branchId) },
      data: {
        business_name: data.business_name?.trim() || null,
        business_phone: data.business_phone?.trim() || null,
      }
    });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message || "Failed to update branch." };
  }
}

// ============================================================================
// Fetch ALL contacts (client_list + enquiry merged + deduplicated by phone)
// Used by the campaigns page when user picks "All" mode.
// ============================================================================
export async function fetchAllClientContacts(clientId: string | number) {
  const id = typeof clientId === "string" ? parseInt(clientId) : clientId;
  if (isNaN(id)) return { success: false, error: "Invalid ID", data: [] };

  try {
    const [clientList, enquiryList] = await Promise.all([
      fetchClientSpecialEvents(id, "client_list", ""),
      fetchClientSpecialEvents(id, "enquiry", "")
    ]);

    const combined: any[] = [];
    if (clientList.success && clientList.data) combined.push(...clientList.data);
    if (enquiryList.success && enquiryList.data) combined.push(...enquiryList.data);

    // Dedupe by phone — first occurrence wins
    const seen = new Set<string>();
    const deduped: any[] = [];
    for (const c of combined) {
      const phone = (c.data?.phone || c.data?.cont || "").toString().replace(/\D/g, "");
      if (!phone) continue;            // skip records with no phone
      if (seen.has(phone)) continue;
      seen.add(phone);
      deduped.push(c);
    }

    return { success: true, data: deduped };
  } catch (e: any) {
    return { success: false, error: e.message || "Failed to fetch contacts.", data: [] };
  }
}

// ============================================================================
// WELLZONE ID — inline-editable per-client id stored on the tenant row.
// Raw SQL so it works without regenerating the Prisma client.
// ============================================================================
export async function getWellzoneIds(): Promise<Record<number, string>> {
  try {
    const rows = await prisma.$queryRawUnsafe<{ id: number; wellzone_id: string | null }[]>(
      `SELECT id, wellzone_id FROM tenant WHERE wellzone_id IS NOT NULL AND wellzone_id <> ''`
    );
    const map: Record<number, string> = {};
    for (const r of rows) if (r.wellzone_id) map[Number(r.id)] = r.wellzone_id;
    return map;
  } catch {
    return {};
  }
}

export async function setWellzoneId(clientId: number | string, value: string) {
  await requireWriteAccess();
  try {
    await prisma.$executeRawUnsafe(
      `UPDATE tenant SET wellzone_id = ? WHERE id = ?`,
      value.trim() || null,
      Number(clientId)
    );
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}