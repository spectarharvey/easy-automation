/**
 * ===========================================================================
 *  backfill-template-mappings.ts   (generalized, all industries)
 *  Copies a MASTER client's template mappings onto every same-industry client.
 *  Usage:
 *    npx tsx scripts/backfill-template-mappings.ts --industry "Pet Clinic" --master 18 --strict
 *    npx tsx scripts/backfill-template-mappings.ts --industry "Salon" --master 261 --strict
 *  Add --apply to write. DRY RUN by default.
 * ===========================================================================
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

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
const STRICT = process.argv.includes("--strict");
const ONLY_RAW = getFlag("only");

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

async function main() {
    if (!INDUSTRY || isNaN(MASTER_CLIENT_ID)) {
        console.error(
            `❌ Missing required flags.\n` +
            `   Usage: npx tsx scripts/backfill-template-mappings.ts --industry "Pet Clinic" --master 18 --strict`
        );
        return;
    }

    console.log(`\n=== Template mapping backfill (generalized) ===`);
    console.log(`Mode: ${APPLY ? "🟢 APPLY (writing changes)" : "🧪 DRY RUN (no writes)"}${STRICT ? " | STRICT var-count" : ""}`);
    console.log(`Industry: "${INDUSTRY}" | Master client: ${MASTER_CLIENT_ID}`);
    console.log(`Scope: ${ALLOWLIST ? "ALLOWLIST → " + Array.from(ALLOWLIST).join(", ") : "⚠️ ALL TEMPLATES (no allowlist)"}\n`);

    const masterTemplates = await prisma.whatsapp_template.findMany({
        where: { tenant_id: MASTER_CLIENT_ID },
    });

    const golden = new Map<string, { rawMappings: any; parsed: Record<string, string>; sourceName: string; totalVars: number }>();

    for (const t of masterTemplates) {
        const parsed = parseMappings(t.mappings);
        if (keyCount(parsed) === 0) continue;

        const key = normalizeName(t.name);
        const existing = golden.get(key);

        if (!existing) {
            golden.set(key, { rawMappings: t.mappings, parsed, sourceName: t.name, totalVars: t.total_variables ?? 0 });
        } else {
            if (keyCount(parsed) > keyCount(existing.parsed)) {
                golden.set(key, { rawMappings: t.mappings, parsed, sourceName: t.name, totalVars: t.total_variables ?? 0 });
            }
        }
    }

    if (golden.size === 0) {
        console.error(`❌ Master client ${MASTER_CLIENT_ID} has no mapped WhatsApp templates. Aborting.`);
        return;
    }

    console.log(`📚 Golden mappings loaded from client ${MASTER_CLIENT_ID}: ${golden.size} template(s)`);
    for (const [key, g] of golden) {
        console.log(`   • "${g.sourceName}"  (key: ${key})  →  ${JSON.stringify(g.parsed)}`);
    }
    console.log("");

    const branches = await prisma.client_branches.findMany({
        where: { business_type: INDUSTRY },
        select: { client_id: true },
    });
    const clientIds = Array.from(new Set(branches.map((b) => b.client_id)))
        .filter((id): id is number => !!id && id !== MASTER_CLIENT_ID);

    console.log(`🏷️  "${INDUSTRY}" clients found (excluding master): ${clientIds.length}\n`);
    if (clientIds.length === 0) {
        console.warn(`⚠️ No clients found with business_type = "${INDUSTRY}". Check the EXACT string. Aborting.`);
        return;
    }

    let updated = 0;
    let skippedNoMatch = 0;
    let skippedAlreadyOk = 0;
    let varCountMismatch = 0;
    let clientsTouched = 0;

    for (const cid of clientIds) {
        const tmpls = await prisma.whatsapp_template.findMany({ where: { tenant_id: cid } });
        let clientChanged = false;

        for (const t of tmpls) {
            const key = normalizeName(t.name);

            if (ALLOWLIST && !ALLOWLIST.has(key)) { skippedNoMatch++; continue; }

            const g = golden.get(key);
            if (!g) { skippedNoMatch++; continue; }

            const current = parseMappings(t.mappings);

            if (JSON.stringify(current) === JSON.stringify(g.parsed)) {
                skippedAlreadyOk++;
                continue;
            }

            const varsMatch = (t.total_variables ?? 0) === g.totalVars;
            if (!varsMatch) {
                varCountMismatch++;
                console.log(`   ⚠️  client ${cid} "${t.name}" var-count ${t.total_variables ?? 0} ≠ master ${g.totalVars} (from "${g.sourceName}")`);
                if (STRICT) {
                    continue;
                }
            }

            console.log(`   ${APPLY ? "✏️ " : "👁️ "} client ${cid} | "${t.name}" (id ${t.id})`);
            console.log(`        from: ${JSON.stringify(current)}`);
            console.log(`        to:   ${JSON.stringify(g.parsed)}   [source: "${g.sourceName}"]`);

            if (APPLY) {
                await prisma.whatsapp_template.update({
                    where: { id: t.id },
                    data: { mappings: g.rawMappings as any, is_mapped: 1 },
                });
            }
            updated++;
            clientChanged = true;
        }

        if (clientChanged) clientsTouched++;
    }

    console.log(`\n=== Summary (${INDUSTRY}) ===`);
    console.log(`Templates ${APPLY ? "updated" : "that WOULD be updated"}: ${updated}`);
    console.log(`Clients affected:                 ${clientsTouched}`);
    console.log(`Skipped (already correct):        ${skippedAlreadyOk}`);
    console.log(`Skipped (no match / not allowed): ${skippedNoMatch}`);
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
