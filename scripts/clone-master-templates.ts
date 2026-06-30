/**
 * clone-master-templates.ts   (v2 — aligned with backfill-template-mappings.ts)
 * ─────────────────────────────────────────────────────────────────────────────
 * Inserts clones of a MASTER client's whatsapp_template rows into every
 * same-industry client that DOESN'T already have those template names.
 *
 * After running this followed by backfill-template-mappings.ts, every tenant
 * in the industry has its own per-client row for every "golden" template,
 * with mappings identical to master.
 *
 * Filtering logic mirrors backfill-template-mappings.ts EXACTLY:
 *   • Tenants come from `client_branches.business_type` (NOT client.business_type)
 *   • Only master templates with non-empty `mappings` are considered "golden"
 *     — this excludes static marketing/sales templates (eads_*, ecs_*, etc.
 *     that have no variable mappings).
 *   • Master template names are normalized via the `u_` prefix strip — so
 *     `u_package_redeem` and `package_redeem` collide on the same key. The
 *     one with MORE mapping keys wins (matches backfill's "prefer richer mapping").
 *   • Optionally restrict to a comma-separated allowlist via --only.
 *
 * Safety:
 *   • Dry-run by default. Use --apply to write.
 *   • Never updates existing rows. Only inserts new ones.
 *   • Skips master itself.
 *   • Each tenant's clones run in a transaction. Mid-tenant failures roll back.
 *
 * Usage:
 *   Dry-run:  npx tsx scripts/clone-master-templates.ts --industry "Salon" --master 11
 *   Apply:    npx tsx scripts/clone-master-templates.ts --industry "Salon" --master 11 --apply
 *   Allowlist: add --only "appointment_cancellation,birthday__anniversary"
 *   Verbose:  add --verbose to print every clone (default: first 10)
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// ─── CLI parsing (matches backfill-template-mappings.ts style) ──────────────
function getFlag(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    if (i === -1) return undefined;
    const v = process.argv[i + 1];
    if (!v || v.startsWith("--")) return undefined;
    return v;
}

const INDUSTRY = getFlag("industry");
const MASTER_RAW = getFlag("master");
const MASTER_CLIENT_ID = MASTER_RAW ? Number(MASTER_RAW) : NaN;
const APPLY = process.argv.includes("--apply");
const VERBOSE = process.argv.includes("--verbose");
const ONLY_RAW = getFlag("only");

// ─── Helpers (copied verbatim from backfill-template-mappings.ts) ───────────
function normalizeName(name: string): string {
    if (!name) return "";
    return name.startsWith("u_") ? name.slice(2) : name;
}

const ALLOWLIST: Set<string> | null = ONLY_RAW
    ? new Set(ONLY_RAW.split(",").map((s) => normalizeName(s.trim())).filter(Boolean))
    : null;

function parseMappings(raw: any): Record<string, string> {
    if (!raw) return {};
    if (typeof raw === "object") return raw as Record<string, string>;
    if (typeof raw === "string") {
        try { return JSON.parse(raw) || {}; } catch { return {}; }
    }
    return {};
}

function keyCount(obj: Record<string, string>): number {
    return Object.keys(obj || {}).length;
}

// ─── Main ───────────────────────────────────────────────────────────────────
async function main() {
    if (!INDUSTRY || isNaN(MASTER_CLIENT_ID)) {
        console.error(
            `❌ Missing required flags.\n` +
            `   Usage: npx tsx scripts/clone-master-templates.ts --industry "Salon" --master 11 [--apply]`
        );
        process.exit(1);
    }

    console.log(`\n=== Clone master templates into industry clients ===`);
    console.log(`Mode: ${APPLY ? "🟢 APPLY (writing rows)" : "🧪 DRY RUN (no writes)"}`);
    console.log(`Industry: "${INDUSTRY}" | Master client: ${MASTER_CLIENT_ID}`);
    console.log(`Scope: ${ALLOWLIST ? "ALLOWLIST → " + Array.from(ALLOWLIST).join(", ") : "GOLDEN (mapped templates only)"}\n`);

    // ── 1. Load master rows, then build the SAME `golden` map the backfill does ──
    const masterTemplates = await prisma.whatsapp_template.findMany({
        where: { tenant_id: MASTER_CLIENT_ID },
    });

    // golden[normalizedKey] = { fullRow, sourceName }
    // We store the full original row so we can clone all its fields (components,
    // category, etc.), not just the mappings. Matches the backfill's logic:
    //   - Skip templates with empty mappings (excludes static marketing blurbs)
    //   - On u_ collision (e.g. u_package_redeem vs package_redeem), prefer
    //     the one with more mapping keys
    const golden = new Map<string, { row: typeof masterTemplates[number]; parsed: Record<string, string> }>();

    for (const t of masterTemplates) {
        const parsed = parseMappings(t.mappings);
        if (keyCount(parsed) === 0) continue; // ← THIS filters 96 → ~36

        const key = normalizeName(t.name);
        const existing = golden.get(key);

        if (!existing) {
            golden.set(key, { row: t, parsed });
        } else if (keyCount(parsed) > keyCount(existing.parsed)) {
            golden.set(key, { row: t, parsed });
        }
    }

    if (golden.size === 0) {
        console.error(`❌ Master client ${MASTER_CLIENT_ID} has no mapped templates. Aborting.`);
        process.exit(1);
    }

    console.log(`📚 Golden templates from client ${MASTER_CLIENT_ID}: ${golden.size}`);
    if (VERBOSE) {
        for (const [key, g] of golden) {
            console.log(`   • "${g.row.name}" (key: ${key}) → ${JSON.stringify(g.parsed)}`);
        }
        console.log("");
    }

    // ── 2. Resolve tenant IDs from client_branches (same as backfill) ──
    const branches = await prisma.client_branches.findMany({
        where: { business_type: INDUSTRY },
        select: { client_id: true },
    });
    const clientIds = Array.from(new Set(branches.map((b) => b.client_id)))
        .filter((id): id is number => !!id && id !== MASTER_CLIENT_ID);

    console.log(`🏷️  "${INDUSTRY}" clients found (excluding master): ${clientIds.length}\n`);
    if (clientIds.length === 0) {
        console.warn(`⚠️ No clients found. Check business_type spelling. Aborting.`);
        process.exit(0);
    }

    // ── 3. Plan: for each tenant, figure out which golden templates are missing ──
    let totalToClone = 0;
    let totalSkippedExisting = 0;
    let tenantsAffected = 0;
    const examples: { tenantId: number; templateName: string }[] = [];
    const perTenantPlan: { tenantId: number; missing: { goldenKey: string; row: typeof masterTemplates[number] }[] }[] = [];

    for (const cid of clientIds) {
        const tmpls = await prisma.whatsapp_template.findMany({
            where: { tenant_id: cid },
            select: { name: true },
        });
        // Tenant names normalized so u_foo and foo are treated as the same template
        const tenantNormalizedNames = new Set(tmpls.map(t => normalizeName(t.name)));

        const missing: { goldenKey: string; row: typeof masterTemplates[number] }[] = [];

        for (const [key, g] of golden) {
            if (ALLOWLIST && !ALLOWLIST.has(key)) continue;
            if (tenantNormalizedNames.has(key)) {
                totalSkippedExisting++;
                continue;
            }
            missing.push({ goldenKey: key, row: g.row });
        }

        if (missing.length === 0) continue;

        tenantsAffected++;
        totalToClone += missing.length;
        perTenantPlan.push({ tenantId: cid, missing });

        for (const m of missing) {
            if (examples.length < 10 || VERBOSE) {
                examples.push({ tenantId: cid, templateName: m.row.name });
            }
        }
    }

    // ── 4. Print plan ──
    console.log("=== Plan ===");
    console.log(`Rows that WOULD be inserted:    ${totalToClone}`);
    console.log(`Tenants affected:               ${tenantsAffected} / ${clientIds.length}`);
    console.log(`Rows skipped (already present): ${totalSkippedExisting}\n`);

    if (examples.length > 0) {
        const label = VERBOSE ? `(all ${examples.length})` : `(first ${Math.min(10, examples.length)})`;
        console.log(`Sample of clones ${label}:`);
        for (const e of examples.slice(0, VERBOSE ? examples.length : 10)) {
            console.log(`   → client ${e.tenantId} ← ${e.templateName}`);
        }
        if (!VERBOSE && totalToClone > 10) {
            console.log(`   … and ${totalToClone - 10} more. Use --verbose to see all.`);
        }
        console.log();
    }

    if (totalToClone === 0) {
        console.log("✅ Nothing to clone — every target tenant already has every golden template.");
        await prisma.$disconnect();
        return;
    }

    // ── 5. Apply or stop ──
    if (!APPLY) {
        console.log("🧪 This was a DRY RUN — nothing was written.");
        console.log("   Re-run with --apply to commit these inserts.\n");
        await prisma.$disconnect();
        return;
    }

    console.log("🟢 APPLYING — writing rows to database...\n");

    let writtenCount = 0;
    let failedTenants = 0;

    for (const plan of perTenantPlan) {
        try {
            await prisma.$transaction(async (tx) => {
                for (const m of plan.missing) {
                    const src = m.row;
                    await tx.whatsapp_template.create({
                        data: {
                            tenant_id: plan.tenantId,
                            name: src.name,                   // keep master's literal name (incl. u_ prefix if any)
                            status: src.status,                // typically "APPROVED"
                            category: src.category,
                            language: src.language,
                            components: src.components as any,
                            total_variables: src.total_variables,
                            is_mapped: src.is_mapped,
                            mappings: src.mappings as any,
                            copied_from_id: src.id,
                            copied_from_tenant: MASTER_CLIENT_ID,
                            copied_at: new Date(),
                        },
                    });
                    writtenCount++;
                }
            });
            console.log(`   ✅ client ${plan.tenantId} — cloned ${plan.missing.length} template(s)`);
        } catch (err: any) {
            failedTenants++;
            console.error(`   ❌ client ${plan.tenantId} — FAILED: ${err.message}`);
        }
    }

    console.log(`\n=== Summary ===`);
    console.log(`Rows inserted:     ${writtenCount} / ${totalToClone}`);
    console.log(`Tenants succeeded: ${tenantsAffected - failedTenants} / ${tenantsAffected}`);
    if (failedTenants > 0) {
        console.log(`Tenants failed:    ${failedTenants}`);
    }
    console.log(`\n✅ Done. Changes written to the database.`);

    await prisma.$disconnect();
}

main().catch(async (err) => {
    console.error("\n💥 Script crashed:", err);
    await prisma.$disconnect();
    process.exit(1);
});