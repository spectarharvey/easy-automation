import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
const cols = [
  ["wa_wapptwo_instance_id", "VARCHAR(191) NULL"],
  ["wa_wapptwo_token", "VARCHAR(191) NULL"],
];
try {
  for (const [name, type] of cols) {
    const ex = await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE '${name}'`);
    if (ex.length === 0) {
      await p.$executeRawUnsafe(`ALTER TABLE tenant ADD COLUMN ${name} ${type}`);
      console.log(`✅ added ${name}`);
    } else console.log(`ℹ️  ${name} exists`);
  }
} catch (e) { console.error("❌", e.message); process.exit(1); }
finally { await p.$disconnect(); }
