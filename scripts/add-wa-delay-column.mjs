import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
try {
  const cols = await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE 'wa_unofficial_delay_seconds'`);
  if (cols.length === 0) {
    await p.$executeRawUnsafe(`ALTER TABLE tenant ADD COLUMN wa_unofficial_delay_seconds INT NOT NULL DEFAULT 120`);
    console.log("✅ Added tenant.wa_unofficial_delay_seconds (default 120)");
  } else console.log("ℹ️  Column already exists");
  console.log("now:", JSON.stringify((await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE 'wa_unofficial_delay_seconds'`))[0]));
} catch (e) { console.error("❌", e.message); process.exit(1); }
finally { await p.$disconnect(); }
