import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
try {
  const ex = await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE 'wellzone_id'`);
  if (ex.length === 0) { await p.$executeRawUnsafe(`ALTER TABLE tenant ADD COLUMN wellzone_id VARCHAR(191) NULL`); console.log("✅ added tenant.wellzone_id"); }
  else console.log("ℹ️ wellzone_id exists");
} catch(e){ console.error("❌", e.message); process.exit(1);} finally { await p.$disconnect(); }
