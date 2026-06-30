import { Queue } from "bullmq";
import IORedis from "ioredis";

const connection = new IORedis(process.env.REDIS_URL || "redis://127.0.0.1:6379", {
  maxRetriesPerRequest: null,
});

// 🔹 FIX: Add 'as any' to satisfy TypeScript
export const eventQueue = new Queue("whatsapp-events", {
  connection: connection as any
});

// Paced unofficial-WhatsApp send queue. Messages are enqueued with a per-tenant
// delay (Redis cursor) so each client's U-WA messages go out spaced apart
// (default 120s) instead of all at once. Processed by the uwa-send worker.
export const uwaSendQueue = new Queue("uwa-send", {
  connection: connection as any
});