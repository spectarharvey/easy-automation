import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// 1. SECURITY VERIFICATION: Meta tests this URL when a client pastes it in
export async function GET(req: NextRequest) {
  const searchParams = req.nextUrl.searchParams;
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const VERIFY_TOKEN = "easy_automation_secret_123";

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook Verified by Meta!");
    return new NextResponse(challenge, { status: 200 });
  } else {
    return new NextResponse("Forbidden", { status: 403 });
  }
}
// 2. RECEIVE EVENTS: Meta pings this POST route for status updates & incoming messages
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    if (body.object === "whatsapp_business_account") {
      for (const entry of body.entry) {
        for (const change of entry.changes) {

          // ── STATUS UPDATES (delivered, read, failed) ──
          if (change.value?.statuses) {
            for (const statusObj of change.value.statuses) {
              const messageId = statusObj.id;       // this is the wamid
              const status = statusObj.status;      // "sent" | "delivered" | "read" | "failed"

              console.log(`📩 Webhook: Message ${messageId} → ${status.toUpperCase()}`);

              // UPDATE 1: automation_log table — wamid is stored in external_id
              // We append a status marker without losing the channel prefix.
              const existingLogs = await prisma.automation_log.findMany({
                where: { external_id: messageId }
              });

              for (const log of existingLogs) {
                // Preserve channel prefix like "[O-WA] Sent" → "[O-WA] Delivered"
                const prefixMatch = log.status?.match(/^(\[.*?\])\s*/);
                const prefix = prefixMatch ? prefixMatch[1] : "[O-WA]";
                const newStatus = `${prefix} ${status.charAt(0).toUpperCase() + status.slice(1)}`;

                // Failure events carry an error reason — capture it
                let failureReason = "";
                if (status === "failed" && statusObj.errors?.[0]) {
                  const err = statusObj.errors[0];
                  failureReason = `: ${err.title || err.message || err.code || "Unknown error"}`;
                }

                await prisma.automation_log.update({
                  where: { id: log.id },
                  data: { status: newStatus + failureReason }
                });
              }

              // UPDATE 2: campaign_log — same logic (bulk campaign messages)
              const campaignLogs = await prisma.campaign_log.findMany({
                where: { external_id: messageId } as any
              });

              for (const log of campaignLogs) {
                // Preserve channel prefix like "[O-WA] Sent" → "[O-WA] Delivered"
                const prefixMatch = log.status?.match(/^(\[.*?\])\s*/);
                const prefix = prefixMatch ? prefixMatch[1] : "[O-WA]";
                const capitalizedStatus = status.charAt(0).toUpperCase() + status.slice(1);

                let failureReason = "";
                if (status === "failed" && statusObj.errors?.[0]) {
                  const err = statusObj.errors[0];
                  failureReason = `: ${err.title || err.message || err.code || "Unknown error"}`;
                }

                const newStatus = `${prefix} ${status === "failed" ? "Failed" + failureReason : capitalizedStatus}`;

                await prisma.campaign_log.update({
                  where: { id: log.id },
                  data: { status: newStatus }
                });
              }

              // UPDATE 3: WhatsApp chat panel (preserved from original)
              await prisma.whatsAppMessage.updateMany({
                where: { wamid: messageId },
                data: { status: status }
              });
            }
          }

          // ── INCOMING MESSAGES FROM CUSTOMERS ──
          if (change.value?.messages) {
            for (const incomingMsg of change.value.messages) {
              const fromPhone = incomingMsg.from;
              const text = incomingMsg.text?.body || "[media]";
              const wabaPhoneId = change.value.metadata?.phone_number_id;

              console.log(`📨 Incoming message from ${fromPhone}: ${text}`);

              // Find which tenant this phone_number_id belongs to
              const tenant = await prisma.tenant.findFirst({
                where: { phone_number_id: wabaPhoneId }
              });

              if (!tenant) {
                console.warn(`⚠️ No tenant found for phone_number_id: ${wabaPhoneId}`);
                continue;
              }

              // Upsert the contact
              const contact = await prisma.whatsAppContact.upsert({
                where: {
                  tenantId_phone_channel: {
                    tenantId: tenant.id,
                    phone: fromPhone,
                    channel: "official"
                  }
                },
                create: {
                  tenantId: tenant.id,
                  phone: fromPhone,
                  channel: "official",
                  name: "Customer",
                  unread: 1
                },
                update: {
                  unread: { increment: 1 },
                  updatedAt: new Date()
                }
              });

              // Save the incoming message
              await prisma.whatsAppMessage.create({
                data: {
                  tenantId: tenant.id,
                  contactId: contact.id,
                  text,
                  sender: "them",
                  status: "received",
                  channel: "official",
                  wamid: incomingMsg.id
                }
              });
            }
          }

        }
      }
    }

    return new NextResponse("EVENT_RECEIVED", { status: 200 });
  } catch (error) {
    console.error("❌ Webhook Error:", error);
    return new NextResponse("Internal Server Error", { status: 500 });
  }
}