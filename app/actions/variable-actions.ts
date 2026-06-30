"use server";

// 🟢 Use the shared prisma instance (matches your other actions like client.ts).
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

// ============================================================================
// NOTE ON TABLE NAME
// ----------------------------------------------------------------------------
// This file targets the table `industry_variables` (single `industry` string
// per row, no "All"). If you named it differently, find-replace
// `prisma.industry_variables` with your table name.
// ============================================================================

// ─────────────────────────────────────────────────────────────────────────
// Shared helpers
// ─────────────────────────────────────────────────────────────────────────

// Keys that are CRM plumbing, not real message variables — skip them.
const SKIP_KEYS = new Set([
  "token", "branch_id", "action", "id", "event_id",
  "template_name", "template", "compiled_message",
]);

// The category that marks a row as a still-raw, freshly-discovered key.
const RAW_CATEGORY = "Auto-Discovered";

// "customer_name" -> "Customer Name"
const toLabel = (k: string) =>
  k.replace(/[_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();

// Normalize a key for duplicate detection: lowercase + strip separators.
// "Customer_Name" / "customerName" / "customer-name" -> "customername"
const norm = (s: string) => s.toLowerCase().replace(/[_\-.\s]/g, "");

// Safely parse the aliases JSON string into a string[].
const safeArr = (raw: any): string[] => {
  try {
    const a = JSON.parse(raw || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

// Heuristic shared by the board and the dropdown:
// a row is a curated MASTER if its category is no longer the raw default,
// OR it already owns one or more aliases. Otherwise it's a raw unassigned key.
const rowIsMaster = (v: any): boolean => {
  const aliases = safeArr(v.aliases);
  return (v.category && v.category !== RAW_CATEGORY) || aliases.length > 0;
};

// ============================================================================
// 1. DISCOVERY — scan events.data, collect unique keys per business_type,
//    upsert into industry_variables (one row per key+industry).
//    Re-runnable: upsert means it adds only NEW keys and never overwrites
//    your curated masters/aliases.
// ============================================================================
export async function discoverVariablesFromEvents() {
  try {
    const byIndustry: Record<string, Set<string>> = {};

    const BATCH = 2000;
    let cursor: number | undefined = undefined;
    let scanned = 0;

    while (true) {
      const queryArgs: any = {
        take: BATCH,
        orderBy: { event_id: "asc" },
        select: { event_id: true, business_type: true, data: true },
      };
      if (cursor) {
        queryArgs.skip = 1;
        queryArgs.cursor = { event_id: cursor };
      }

      const rows = await prisma.events.findMany(queryArgs);
      if (rows.length === 0) break;

      for (const row of rows) {
        const industry = (row.business_type || "").trim();
        if (!industry) continue;

        let obj: any;
        try {
          obj = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
        } catch {
          continue;
        }
        if (!obj || typeof obj !== "object") continue;

        if (!byIndustry[industry]) byIndustry[industry] = new Set();
        for (const key of Object.keys(obj)) {
          const k = key.trim();
          if (!k || SKIP_KEYS.has(k)) continue;
          byIndustry[industry].add(k);
        }
      }

      scanned += rows.length;
      cursor = rows[rows.length - 1].event_id;
      if (rows.length < BATCH) break;
    }

    let created = 0;
    // 🟢 Build a per-industry set of keys that are ALREADY claimed — either as a
    // master_key OR as an alias of some master. Discovery must NOT re-create these
    // as raw rows (that caused duplicates like client_name showing twice, and
    // "deleted" keys reappearing). We only create genuinely-new keys.
    const existingRows = await prisma.industry_variables.findMany({
      select: { master_key: true, industry: true, aliases: true },
    });
    const claimed: Record<string, Set<string>> = {}; // industry -> set of claimed keys
    for (const r of existingRows) {
      if (!claimed[r.industry]) claimed[r.industry] = new Set();
      claimed[r.industry].add(r.master_key);
      for (const a of safeArr(r.aliases)) claimed[r.industry].add(a);
    }

    let skippedExisting = 0;
    let skippedClaimed = 0;
    for (const [industry, keys] of Object.entries(byIndustry)) {
      const claimedHere = claimed[industry] || new Set<string>();
      for (const key of keys) {
        // skip if this key is already a master_key or an alias in this industry
        if (claimedHere.has(key)) { skippedClaimed++; continue; }
        try {
          await prisma.industry_variables.upsert({
            where: { master_key_industry: { master_key: key, industry } },
            update: {}, // never overwrite curated rows
            create: {
              master_key: key,
              label: toLabel(key),
              category: RAW_CATEGORY,
              industry,
              aliases: "[]",
              is_active: true,
            },
          });
          created++;
        } catch {
          skippedExisting++;
        }
      }
    }

    const uniqueKeysPerIndustry = Object.fromEntries(
      Object.entries(byIndustry).map(([ind, set]) => [ind, set.size])
    );

    revalidatePath("/admin/dictionary");
    return { success: true, scanned, created, skippedExisting, skippedClaimed, uniqueKeysPerIndustry };
  } catch (e: any) {
    console.error("discoverVariablesFromEvents error:", e);
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 2. FILTER — industry-scoped variables for the client mapping dropdowns.
//    🟢 ONLY MASTERS are returned. Raw, unassigned discovered keys stay
//    hidden until the admin allocates them to a master on the board.
// ============================================================================
export async function getSystemVariables(businessType?: string) {
  try {
    const rows = await prisma.industry_variables.findMany({
      where: {
        is_active: true,
        ...(businessType ? { industry: businessType } : {}),
      },
      orderBy: [{ category: "asc" }, { label: "asc" }],
    });

    // keep only curated masters (see rowIsMaster above)
    const masters = rows.filter(rowIsMaster);

    const groups: Record<string, any> = {};
    for (const v of masters) {
      const groupName = v.category || "General";
      if (!groups[groupName]) groups[groupName] = { label: groupName, options: [] };
      groups[groupName].options.push({
        value: v.master_key,
        // 🟢 keep the industry tag on every option, e.g. "Business Name (Gym)"
        label: `${v.label} (${v.industry})`,
      });
    }

    return { success: true, variables: Object.values(groups) };
  } catch (e: any) {
    console.error("getSystemVariables error:", e);
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 3. ADMIN CRUD (kept for completeness / API use; the flat-list UI was removed)
// ============================================================================
export async function getAllSystemVariablesRaw() {
  try {
    const variables = await prisma.industry_variables.findMany({
      orderBy: [{ industry: "asc" }, { category: "asc" }, { label: "asc" }],
    });
    return { success: true, variables };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function upsertSystemVariable(data: any) {
  try {
    const { id, master_key, label, category, aliases, industry, default_val, is_active } = data;

    if (!master_key || !label) {
      return { success: false, error: "Master key and label are required." };
    }
    if (!industry) {
      return { success: false, error: "Industry is required (Gym, Salon, Pet Clinic, Aesthetic Clinic, or Car Detailing)." };
    }

    const payload = {
      master_key,
      label,
      category: category || RAW_CATEGORY,
      industry,
      aliases: typeof aliases === "string" ? aliases : JSON.stringify(aliases ?? []),
      default_val: default_val || null,
      is_active: is_active ?? true,
    };

    if (id) {
      await prisma.industry_variables.update({ where: { id }, data: payload });
    } else {
      await prisma.industry_variables.create({ data: payload });
    }

    revalidatePath("/admin/dictionary");
    return { success: true };
  } catch (error: any) {
    console.error("Error upserting industry variable:", error);
    if (String(error.message).includes("Unique constraint")) {
      return { success: false, error: "A variable with this key already exists for that industry." };
    }
    return { success: false, error: error.message };
  }
}

export async function deleteSystemVariable(id: number) {
  try {
    await prisma.industry_variables.delete({ where: { id } });
    revalidatePath("/admin/dictionary");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 4. MERGE — find likely-duplicate variables and fold them into one master.
//    HUMAN-IN-THE-LOOP: this only SUGGESTS. Nothing merges until the admin
//    confirms via mergeVariables().
// ============================================================================

/**
 * Returns candidate duplicate groups, scoped within each industry
 * (we never merge across industries — Gym/customer_name and
 * Salon/customer_name are legitimately different rows).
 *
 * Two confidence levels:
 *   - "high": identical after normalization (formatting only, e.g.
 *             customer_name vs customerName) → safe to merge.
 *   - "low" : one key is a prefix-stem of another (e.g. amount vs
 *             amount_paid) → REVIEW carefully, may be different fields.
 */
export async function suggestVariableMerges(industry?: string) {
  try {
    const rows = await prisma.industry_variables.findMany({
      where: {
        is_active: true,
        ...(industry ? { industry } : {}),
      },
      orderBy: [{ industry: "asc" }, { master_key: "asc" }],
    });

    // bucket rows by industry
    const byIndustry: Record<string, any[]> = {};
    for (const v of rows) (byIndustry[v.industry] ??= []).push(v);

    const suggestions: any[] = [];

    for (const [ind, list] of Object.entries(byIndustry)) {
      // ---- HIGH confidence: identical after normalization ----
      const exact: Record<string, any[]> = {};
      for (const v of list) (exact[norm(v.master_key)] ??= []).push(v);

      const highGroupedIds = new Set<number>();
      for (const group of Object.values(exact)) {
        if (group.length > 1) {
          group.forEach((g) => highGroupedIds.add(g.id));
          suggestions.push({
            id: `high-${ind}-${norm(group[0].master_key)}`,
            industry: ind,
            confidence: "high",
            reason: "Same key, different formatting",
            members: group,                  // admin picks which is master
          });
        }
      }

      // ---- LOW confidence: prefix-stem relation (amount → amount_paid) ----
      // Only consider rows not already in a high-confidence group.
      const remaining = list.filter((v) => !highGroupedIds.has(v.id));
      const used = new Set<number>();
      for (let i = 0; i < remaining.length; i++) {
        const a = remaining[i];
        if (used.has(a.id)) continue;
        const na = norm(a.master_key);
        const cluster = [a];
        for (let j = i + 1; j < remaining.length; j++) {
          const b = remaining[j];
          if (used.has(b.id)) continue;
          const nb = norm(b.master_key);
          // one is a prefix of the other, with a meaningful stem length
          const isPrefix =
            (nb.startsWith(na) || na.startsWith(nb)) &&
            Math.min(na.length, nb.length) >= 4;
          if (isPrefix) cluster.push(b);
        }
        if (cluster.length > 1) {
          cluster.forEach((c) => used.add(c.id));
          suggestions.push({
            id: `low-${ind}-${na}`,
            industry: ind,
            confidence: "low",
            reason: "Similar names — verify they mean the same thing",
            members: cluster,
          });
        }
      }
    }

    return { success: true, suggestions };
  } catch (e: any) {
    console.error("suggestVariableMerges error:", e);
    return { success: false, error: e.message };
  }
}

/**
 * Merge duplicates into one master:
 *   - folds each duplicate's master_key (and its own aliases) into the
 *     master's aliases array
 *   - deletes the duplicate rows
 * Safety: all rows must share the master's industry; masterId can't be in
 * duplicateIds.
 */
export async function mergeVariables(masterId: number, duplicateIds: number[]) {
  try {
    if (!masterId || !Array.isArray(duplicateIds) || duplicateIds.length === 0) {
      return { success: false, error: "Pick a master and at least one duplicate." };
    }
    if (duplicateIds.includes(masterId)) {
      return { success: false, error: "Master cannot also be a duplicate." };
    }

    const master = await prisma.industry_variables.findUnique({ where: { id: masterId } });
    if (!master) return { success: false, error: "Master variable not found." };

    const dupes = await prisma.industry_variables.findMany({
      where: { id: { in: duplicateIds } },
    });

    // never merge across industries
    const crossIndustry = dupes.find((d) => d.industry !== master.industry);
    if (crossIndustry) {
      return { success: false, error: "All variables in a merge must be the same industry." };
    }

    // build merged alias set
    const merged = new Set<string>(safeArr(master.aliases));
    for (const d of dupes) {
      merged.add(d.master_key);
      for (const a of safeArr(d.aliases)) merged.add(a);
    }
    // don't list the master's own key as its alias
    merged.delete(master.master_key);

    await prisma.industry_variables.update({
      where: { id: masterId },
      data: { aliases: JSON.stringify([...merged]) },
    });

    await prisma.industry_variables.deleteMany({
      where: { id: { in: duplicateIds } },
    });

    revalidatePath("/admin/dictionary");
    return {
      success: true,
      mergedCount: dupes.length,
      master: master.master_key,
      aliases: [...merged],
    };
  } catch (e: any) {
    console.error("mergeVariables error:", e);
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 5. SEED SYSTEM VARIABLES (business_name + business_phone for all industries)
//    These are created as ready-made MASTERS (category "Business Info" +
//    aliases), so they appear in the client mapping dropdowns immediately.
//    Safe to run multiple times — upsert, never duplicates.
// ============================================================================
export async function seedSystemVariables() {
  try {
    const INDUSTRIES = ["Gym", "Salon", "Pet Clinic", "Aesthetic Clinic", "Car Detailing"];

    const SYSTEM_VARS = [
      {
        master_key: "business_name",
        label: "Business Name",
        category: "Business Info",
        aliases: JSON.stringify(["business_name", "bussiness_name", "system.name"]),
      },
      {
        master_key: "business_phone",
        label: "Business Phone",
        category: "Business Info",
        aliases: JSON.stringify(["business_phone", "system.phone", "contact_no"]),
      },
    ];

    let created = 0;
    let skipped = 0;

    for (const industry of INDUSTRIES) {
      for (const v of SYSTEM_VARS) {
        try {
          await prisma.industry_variables.upsert({
            where: { master_key_industry: { master_key: v.master_key, industry } },
            update: {
              // ensure they stay masters even if a raw row existed before
              category: v.category,
              aliases: v.aliases,
            },
            create: {
              master_key: v.master_key,
              label: v.label,
              category: v.category,
              industry,
              aliases: v.aliases,
              is_active: true,
            },
          });
          created++;
        } catch {
          skipped++;
        }
      }
    }

    revalidatePath("/admin/dictionary");
    return { success: true, created, skipped };
  } catch (e: any) {
    console.error("seedSystemVariables error:", e);
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 6. MASTER MAPPING BOARD ACTIONS
// ----------------------------------------------------------------------------
// MODEL (no schema change):
//   - master  = a curated row (category != "Auto-Discovered" OR has aliases)
//   - raw      = a freshly-discovered row (category "Auto-Discovered", no aliases)
// "Assigning" folds a raw key (and its own aliases) into a master's aliases,
// then deletes the raw row. "Unassigning" pulls an alias back out as a raw row.
// ============================================================================

// ----------------------------------------------------------------------------
// 6a. BOARD DATA — split one industry's variables into masters + unassigned
// ----------------------------------------------------------------------------
export async function getMappingBoard(industry: string) {
  try {
    if (!industry) return { success: false, error: "Industry is required." };

    const rows = await prisma.industry_variables.findMany({
      where: { industry, is_active: true },
      orderBy: [{ label: "asc" }],
    });

    const masters: any[] = [];
    const unassigned: any[] = [];

    for (const v of rows) {
      const shaped = {
        id: v.id,
        master_key: v.master_key,
        label: v.label,
        category: v.category,
        industry: v.industry,
        aliases: safeArr(v.aliases),
        default_val: v.default_val,
      };
      if (rowIsMaster(v)) masters.push(shaped);
      else unassigned.push(shaped);
    }

    return { success: true, industry, masters, unassigned };
  } catch (e: any) {
    console.error("getMappingBoard error:", e);
    return { success: false, error: e.message };
  }
}

// ----------------------------------------------------------------------------
// 6b. CREATE MASTER — make a new curated master variable for an industry.
//     Optionally seed it FROM a raw key (drag-to-empty-zone → new master).
// ----------------------------------------------------------------------------
export async function createMasterVariable(data: {
  industry: string;
  master_key: string;
  label?: string;
  category?: string;
  fromRawId?: number; // if dragged from a raw chip, delete that raw row
}) {
  try {
    const { industry, master_key, fromRawId } = data;
    if (!industry || !master_key) {
      return { success: false, error: "Industry and master key are required." };
    }

    const label = data.label || toLabel(master_key);
    const category =
      data.category && data.category !== RAW_CATEGORY ? data.category : "General";

    // If created from a raw chip, fold that raw key in as the first alias and
    // remove the raw row so it disappears from the right list.
    let aliases: string[] = [];
    if (fromRawId) {
      const raw = await prisma.industry_variables.findUnique({ where: { id: fromRawId } });
      if (raw && raw.industry === industry && raw.master_key !== master_key) {
        aliases = Array.from(new Set([raw.master_key, ...safeArr(raw.aliases)]));
        await prisma.industry_variables.delete({ where: { id: fromRawId } }).catch(() => null);
      }
    }

    const created = await prisma.industry_variables.upsert({
      where: { master_key_industry: { master_key, industry } },
      update: { category, aliases: JSON.stringify(aliases) }, // promote existing row to master
      create: {
        master_key,
        label,
        category,
        industry,
        aliases: JSON.stringify(aliases),
        is_active: true,
      },
    });

    revalidatePath("/admin/dictionary");
    return { success: true, master: created };
  } catch (e: any) {
    console.error("createMasterVariable error:", e);
    if (String(e.message).includes("Unique constraint")) {
      return { success: false, error: "A variable with that key already exists for this industry." };
    }
    return { success: false, error: e.message };
  }
}

// ----------------------------------------------------------------------------
// 6c. RENAME / RELABEL a master
// ----------------------------------------------------------------------------
export async function updateMasterVariable(id: number, data: { label?: string; category?: string }) {
  try {
    await prisma.industry_variables.update({
      where: { id },
      data: {
        ...(data.label ? { label: data.label } : {}),
        ...(data.category ? { category: data.category } : {}),
      },
    });
    revalidatePath("/admin/dictionary");
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

// ----------------------------------------------------------------------------
// 6d. ASSIGN — fold a raw key into a master's aliases (the core drag-drop op).
//     Deletes the raw row so it leaves the unassigned list.
// ----------------------------------------------------------------------------
export async function assignAliasToMaster(masterId: number, rawId: number) {
  try {
    if (masterId === rawId) return { success: false, error: "Cannot assign a master to itself." };

    const [master, raw] = await Promise.all([
      prisma.industry_variables.findUnique({ where: { id: masterId } }),
      prisma.industry_variables.findUnique({ where: { id: rawId } }),
    ]);

    if (!master) return { success: false, error: "Master not found." };
    if (!raw) return { success: false, error: "Dragged variable not found." };
    if (master.industry !== raw.industry) {
      return { success: false, error: "Cannot mix industries in one master." };
    }

    // Merge raw's key + its own aliases into master's aliases (dedup, drop master's own key)
    const merged = new Set<string>(safeArr(master.aliases));
    merged.add(raw.master_key);
    for (const a of safeArr(raw.aliases)) merged.add(a);
    merged.delete(master.master_key);

    await prisma.industry_variables.update({
      where: { id: masterId },
      data: { aliases: JSON.stringify([...merged]) },
    });

    // Remove the raw row so it leaves the right-hand list
    await prisma.industry_variables.delete({ where: { id: rawId } }).catch(() => null);

    revalidatePath("/admin/dictionary");
    return { success: true, aliases: [...merged] };
  } catch (e: any) {
    console.error("assignAliasToMaster error:", e);
    return { success: false, error: e.message };
  }
}

// ----------------------------------------------------------------------------
// 6e. UNASSIGN — pull an alias out of a master and restore it as a raw row.
// ----------------------------------------------------------------------------
export async function unassignAlias(masterId: number, alias: string) {
  try {
    const master = await prisma.industry_variables.findUnique({ where: { id: masterId } });
    if (!master) return { success: false, error: "Master not found." };

    const remaining = safeArr(master.aliases).filter((a) => a !== alias);

    await prisma.industry_variables.update({
      where: { id: masterId },
      data: { aliases: JSON.stringify(remaining) },
    });

    // Recreate the alias as a standalone raw row (so it returns to the right list).
    // upsert avoids a crash if a row with that key+industry somehow already exists.
    await prisma.industry_variables.upsert({
      where: { master_key_industry: { master_key: alias, industry: master.industry } },
      update: {},
      create: {
        master_key: alias,
        label: toLabel(alias),
        category: RAW_CATEGORY,
        industry: master.industry,
        aliases: "[]",
        is_active: true,
      },
    });

    revalidatePath("/admin/dictionary");
    return { success: true, aliases: remaining };
  } catch (e: any) {
    console.error("unassignAlias error:", e);
    return { success: false, error: e.message };
  }
}

// ----------------------------------------------------------------------------
// 6f. DEMOTE/DELETE a master (turn it back into a raw key, or remove entirely)
// ----------------------------------------------------------------------------
export async function deleteMasterVariable(id: number, restoreAliasesAsRaw = true) {
  try {
    const master = await prisma.industry_variables.findUnique({ where: { id } });
    if (!master) return { success: false, error: "Master not found." };

    if (restoreAliasesAsRaw) {
      for (const alias of safeArr(master.aliases)) {
        await prisma.industry_variables.upsert({
          where: { master_key_industry: { master_key: alias, industry: master.industry } },
          update: {},
          create: {
            master_key: alias,
            label: toLabel(alias),
            category: RAW_CATEGORY,
            industry: master.industry,
            aliases: "[]",
            is_active: true,
          },
        }).catch(() => null);
      }
    }

    await prisma.industry_variables.delete({ where: { id } });
    revalidatePath("/admin/dictionary");
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 16. DEMOTE — turn a master back into a plain raw/unassigned key WITHOUT
//     deleting anything from the database. The master row is KEPT but reset to
//     a raw key (category -> Auto-Discovered, aliases -> []), and each of its
//     former aliases is split back out into its own raw row. Nothing is lost:
//     after demoting, the ex-master and all its ex-aliases live on the
//     unassigned side, ready to be re-grouped.
// ============================================================================
export async function demoteMasterToRaw(id: number) {
  try {
    const master = await prisma.industry_variables.findUnique({ where: { id } });
    if (!master) return { success: false, error: "Master not found." };

    // 1. Split each alias back out into its own raw row (upsert = no dupes).
    for (const alias of safeArr(master.aliases)) {
      // don't recreate a row for the master's own key (handled below)
      if (alias === master.master_key) continue;
      await prisma.industry_variables.upsert({
        where: { master_key_industry: { master_key: alias, industry: master.industry } },
        update: {},
        create: {
          master_key: alias,
          label: toLabel(alias),
          category: RAW_CATEGORY,
          industry: master.industry,
          aliases: "[]",
          is_active: true,
        },
      }).catch(() => null);
    }

    // 2. Reset the master row itself to a plain raw key (KEEP the row).
    await prisma.industry_variables.update({
      where: { id },
      data: {
        category: RAW_CATEGORY,
        aliases: "[]",
        // label stays as-is; it's harmless and keeps a readable name
      },
    });

    revalidatePath("/admin/dictionary");
    return { success: true };
  } catch (e: any) {
    console.error("demoteMasterToRaw error:", e);
    return { success: false, error: e.message };
  }
}

// ============================================================================
// 15. CLEANUP — remove raw/unassigned rows whose key is ALREADY claimed
//     (a master_key or an alias) by a master in the SAME industry.
//     This clears the pre-fix duplicates (e.g. client_name showing both as an
//     alias under "Client Name" AND as a standalone raw row on the right).
//     Safe & idempotent: it only deletes RAW rows (rowIsMaster === false) whose
//     key is owned by some OTHER master in that industry. Masters are untouched.
// ============================================================================
export async function cleanupClaimedRawKeys() {
  try {
    const all = await prisma.industry_variables.findMany();

    // Build per-industry set of claimed keys from MASTERS only.
    const claimed: Record<string, Set<string>> = {};
    for (const row of all) {
      if (!rowIsMaster(row)) continue; // only masters claim keys
      if (!claimed[row.industry]) claimed[row.industry] = new Set();
      claimed[row.industry].add(row.master_key);
      for (const a of safeArr(row.aliases)) claimed[row.industry].add(a);
    }

    // Delete any RAW row whose own master_key is claimed by a master in its industry.
    const toDelete = all.filter(
      (row) =>
        !rowIsMaster(row) &&
        claimed[row.industry]?.has(row.master_key)
    );

    let removed = 0;
    for (const row of toDelete) {
      await prisma.industry_variables.delete({ where: { id: row.id } }).then(() => { removed++; }).catch(() => null);
    }

    revalidatePath("/admin/dictionary");
    return { success: true, removed, scanned: all.length };
  } catch (e: any) {
    console.error("cleanupClaimedRawKeys error:", e);
    return { success: false, error: e.message };
  }
}