// Adds tenant.wa_unofficial_provider (VARCHAR, default 'baileys') if missing.
// Safe + idempotent: additive, nullable, no data rewrite. Existing clients keep
// using Baileys (the default) — zero behavior change until you switch one.
import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
try {
  const cols = await p.$queryRawUnsafe(
    `SHOW COLUMNS FROM tenant LIKE 'wa_unofficial_provider'`
  );
  if (cols.length === 0) {
    await p.$executeRawUnsafe(
      `ALTER TABLE tenant ADD COLUMN wa_unofficial_provider VARCHAR(191) NULL DEFAULT 'baileys'`
    );
    console.log("✅ Added column tenant.wa_unofficial_provider (default 'baileys')");
  } else {
    console.log("ℹ️  Column already exists:", JSON.stringify(cols[0]));
  }
  const after = await p.$queryRawUnsafe(
    `SHOW COLUMNS FROM tenant LIKE 'wa_unofficial_provider'`
  );
  console.log("Now:", JSON.stringify(after[0]));
} catch (e) {
  console.error("❌ Migration failed:", e.message);
  process.exit(1);
} finally {
  await p.$disconnect();
}
