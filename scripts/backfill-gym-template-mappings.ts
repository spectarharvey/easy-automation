/**
 * ===========================================================================
 *  backfill-gym-template-mappings.ts
 *
 *  Copies the variable MAPPINGS from the Gym MASTER client (id 14) onto every
 *  Gym client's WhatsApp templates that have the SAME template name.
 *
 *  WHY: client 14 holds the "golden" / correct mappings (e.g.
 *  u_renewal_final → {1:name, 2:package_end_date, 3:business_name, 4:business_phone}).
 *  Other gym clients' own template rows still carry the old/system defaults
 *  (e.g. package_expiry). This script propagates client 14's mappings to all
 *  of them so every gym client resolves variables correctly at the DATA level.
 *
 *  MATCHING: tolerant of the "u_" prefix split — u_renewal_final on client 14
 *  matches renewal_final (or u_renewal_final) on other clients, because we
 *  normalise by stripping a single leading "u_" on both sides.
 *
 *  SAFETY:
 *   - DRY RUN by default. Prints every change it WOULD make, writes nothing.
 *   - Run with  --apply  to actually write.
 *   - Idempotent: re-running skips templates whose mappings already match.
 *   - Only UPDATES existing rows; never creates new templates.
 *   - Never touches system_template (that default is shared across industries).
 *   - Skips the master client (14) itself.
 *
 *  USAGE:
 *     npx tsx scripts/backfill-gym-template-mappings.ts            # dry run
 *     npx tsx scripts/backfill-gym-template-mappings.ts --apply    # write
 *     npx tsx scripts/backfill-gym-template-mappings.ts --apply --strict
 *         (--strict also skips rows whose {{n}} variable COUNT differs from the
 *          master's, instead of just warning)
 * ===========================================================================
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// ── CONFIG ─────────────────────────────────────────────────────────────────
const GYM_MASTER_CLIENT_ID = 14;     // source of the golden mappings
const GYM_INDUSTRY = "Gym";          // client_branches.business_type value
const APPLY = process.argv.includes("--apply");   // write only when set
const STRICT = process.argv.includes("--strict"); // skip on var-count mismatch (RECOMMENDED ON)

// 🟢 ALLOWLIST — set to null to remap EVERY template that matches client 14.
// (Was previously scoped to renewal/pending only. User wants the full sync:
//  every gym client's template gets client 14's mapping for the same name.)
const ALLOWLIST: Set<string> | null = null;
// ─────────────────────────────────────────────────────────────────────────────

// Strip a single leading "u_" so u_renewal_final ≡ renewal_final
function normalizeName(name: string): string {
    if (!name) return "";
    return name.startsWith("u_") ? name.slice(2) : name;
}

// Parse a mappings value (object OR JSON string OR null) into a plain object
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

async function main() {
    console.log(`\n=== Gym template mapping backfill ===`);
    console.log(`Mode: ${APPLY ? "🟢 APPLY (writing changes)" : "🧪 DRY RUN (no writes)"}${STRICT ? " | STRICT var-count" : ""}`);
    console.log(`Master client: ${GYM_MASTER_CLIENT_ID} | Industry: "${GYM_INDUSTRY}"`);
    console.log(`Scope: ${ALLOWLIST ? "ALLOWLIST → " + Array.from(ALLOWLIST).join(", ") : "⚠️ ALL TEMPLATES (no allowlist)"}\n`);

    // ── 1. Build the GOLDEN map from client 14's mapped templates ─────────────
    const masterTemplates = await prisma.whatsapp_template.findMany({
        where: { tenant_id: GYM_MASTER_CLIENT_ID },
    });

    // golden: normalizedName -> { rawMappings (write as-is), parsed, sourceName, totalVars }
    const golden = new Map<string, { rawMappings: any; parsed: Record<string, string>; sourceName: string; totalVars: number }>();

    for (const t of masterTemplates) {
        const parsed = parseMappings(t.mappings);
        if (keyCount(parsed) === 0) continue; // only mapped templates are a valid source

        const key = normalizeName(t.name);
        const existing = golden.get(key);

        if (!existing) {
            golden.set(key, { rawMappings: t.mappings, parsed, sourceName: t.name, totalVars: t.total_variables ?? 0 });
        } else {
            // Collision (e.g. both renewal_final and u_renewal_final on client 14):
            // prefer the row with MORE mapped slots (richer mapping wins).
            if (keyCount(parsed) > keyCount(existing.parsed)) {
                golden.set(key, { rawMappings: t.mappings, parsed, sourceName: t.name, totalVars: t.total_variables ?? 0 });
            }
        }
    }

    if (golden.size === 0) {
        console.error(`❌ Client ${GYM_MASTER_CLIENT_ID} has no mapped WhatsApp templates. Nothing to copy. Aborting.`);
        return;
    }

    console.log(`📚 Golden mappings loaded from client ${GYM_MASTER_CLIENT_ID}: ${golden.size} template(s)`);
    for (const [key, g] of golden) {
        console.log(`   • "${g.sourceName}"  (key: ${key})  →  ${JSON.stringify(g.parsed)}`);
    }
    console.log("");

    // ── 2. Find all GYM clients (excluding the master) ────────────────────────
    const gymBranches = await prisma.client_branches.findMany({
        where: { business_type: GYM_INDUSTRY },
        select: { client_id: true },
    });
    const gymClientIds = Array.from(new Set(gymBranches.map((b) => b.client_id)))
        .filter((id): id is number => !!id && id !== GYM_MASTER_CLIENT_ID);

    console.log(`🏋️  Gym clients found (excluding master): ${gymClientIds.length}\n`);
    if (gymClientIds.length === 0) {
        console.warn(`⚠️ No gym clients found with business_type = "${GYM_INDUSTRY}". Check the industry string. Aborting.`);
        return;
    }

    // ── 3. Walk every gym client's templates and apply the golden mappings ────
    let updated = 0;
    let skippedNoMatch = 0;
    let skippedAlreadyOk = 0;
    let varCountMismatch = 0;
    let clientsTouched = 0;

    for (const cid of gymClientIds) {
        const tmpls = await prisma.whatsapp_template.findMany({ where: { tenant_id: cid } });
        let clientChanged = false;

        for (const t of tmpls) {
            const key = normalizeName(t.name);

            // 🟢 ALLOWLIST gate — skip any template not in the safe set
            if (ALLOWLIST && !ALLOWLIST.has(key)) { skippedNoMatch++; continue; }

            const g = golden.get(key);
            if (!g) { skippedNoMatch++; continue; } // client 14 doesn't have this template

            const current = parseMappings(t.mappings);

            // Already identical → skip (idempotent)
            if (JSON.stringify(current) === JSON.stringify(g.parsed)) {
                skippedAlreadyOk++;
                continue;
            }

            // Variable-count sanity check
            const varsMatch = (t.total_variables ?? 0) === g.totalVars;
            if (!varsMatch) {
                varCountMismatch++;
                console.log(`   ⚠️  client ${cid} "${t.name}" var-count ${t.total_variables ?? 0} ≠ master ${g.totalVars} (from "${g.sourceName}")`);
                if (STRICT) {
                    continue; // in strict mode, don't risk a structural mismatch
                }
            }

            console.log(`   ${APPLY ? "✏️ " : "👁️ "} client ${cid} | "${t.name}" (id ${t.id})`);
            console.log(`        from: ${JSON.stringify(current)}`);
            console.log(`        to:   ${JSON.stringify(g.parsed)}   [source: "${g.sourceName}"]`);

            if (APPLY) {
                await prisma.whatsapp_template.update({
                    where: { id: t.id },
                    // write the master's raw value so the column format matches exactly
                    data: { mappings: g.rawMappings as any, is_mapped: 1 },
                });
            }
            updated++;
            clientChanged = true;
        }

        if (clientChanged) clientsTouched++;
    }

    // ── 4. Summary ────────────────────────────────────────────────────────────
    console.log(`\n=== Summary ===`);
    console.log(`Templates ${APPLY ? "updated" : "that WOULD be updated"}: ${updated}`);
    console.log(`Clients affected:                 ${clientsTouched}`);
    console.log(`Skipped (already correct):        ${skippedAlreadyOk}`);
    console.log(`Skipped (no matching master tmpl):${skippedNoMatch}`);
    console.log(`Var-count mismatches ${STRICT ? "(skipped)" : "(applied with warning)"}: ${varCountMismatch}`);
    if (!APPLY) {
        console.log(`\n🧪 This was a DRY RUN — nothing was written.`);
        console.log(`   Re-run with --apply to commit these changes.`);
    } else {
        console.log(`\n✅ Done. Changes written to the database.`);
    }
}

main()
    .catch((e) => {
        console.error("❌ Backfill error:", e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });