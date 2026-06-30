// Adds tenant.wa_timelock_until (DATETIME NULL) if missing — stores when a
// number's reach-out timelock expires (set by the engine via webhook). Additive, safe.
import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
try {
  const cols = await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE 'wa_timelock_until'`);
  if (cols.length === 0) {
    await p.$executeRawUnsafe(`ALTER TABLE tenant ADD COLUMN wa_timelock_until DATETIME NULL`);
    console.log("✅ Added tenant.wa_timelock_until");
  } else console.log("ℹ️  Column already exists");
  console.log("now:", JSON.stringify((await p.$queryRawUnsafe(`SHOW COLUMNS FROM tenant LIKE 'wa_timelock_until'`))[0]));
} catch (e) { console.error("❌", e.message); process.exit(1); }
finally { await p.$disconnect(); }
