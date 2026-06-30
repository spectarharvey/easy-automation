import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// ✅ Centralized phone cleaner — strips @lid, @c.us, leading +, non-digits
function cleanPhone(raw: string): string {
  return raw
    .replace(/@.*/g, '')   // remove @lid, @c.us, @s.whatsapp.net etc
    .replace(/^\+/, '')    // remove leading +
    .replace(/\D/g, '');   // digits only
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      eventType, tenantId, status, number, wamid,
      from, senderName, text,
      hasMedia, mediaType, mediaData, mediaName, mediaMime,
      active, endsAt
    } = body;

    // ── REACH-OUT TIMELOCK (463 cause) ────────────────────────────────────────
    // Engine tells us this number is restricted until `endsAt` (unix seconds).
    // Persist so the admin UI can show it; clear when no longer active.
    if (eventType === "reachout_timelock") {
      const until = active && Number(endsAt) > 0 ? new Date(Number(endsAt) * 1000) : null;
      try {
        await prisma.$executeRawUnsafe(
          `UPDATE tenant SET wa_timelock_until = ? WHERE id = ?`,
          until, Number(tenantId)
        );
      } catch (e) { console.error("timelock update failed:", e); }
      return NextResponse.json({ success: true });
    }

    // ── STATUS UPDATE (CONNECTED / UNLINKED) ──────────────────────────────────
    if (eventType === "status_update") {
      // Guard against out-of-order webhooks: a QR_READY/INITIALIZING that lands
      // AFTER we're already CONNECTED is stale (the POSTs raced) and must NOT
      // revert us to "not connected" — that would make automations skip a linked
      // number. A genuine re-link always goes through UNLINKED first, so this is safe.
      if (status === "QR_READY" || status === "INITIALIZING") {
        const current = await prisma.tenant.findUnique({
          where: { id: Number(tenantId) },
          select: { wa_unofficial_status: true },
        });
        if (current?.wa_unofficial_status === "CONNECTED") {
          return NextResponse.json({ success: true, ignored: "stale status after connected" });
        }
      }

      await prisma.tenant.update({
        where: { id: Number(tenantId) },
        data: {
          wa_unofficial_status: status,
          wa_unofficial_number: status === "CONNECTED" ? (number || null) : (status === "UNLINKED" ? null : undefined)
        }
      });

      // 🟢 Log each successful (re)connection so we can flag flaky / unstable
      // unofficial sessions (clients whose WhatsApp connects >1 time in 48h).
      // Wrapped separately so a logging failure never breaks the status update.
      if (status === "CONNECTED") {
        try {
          await prisma.wa_connection_event.create({
            data: {
              tenant_id: Number(tenantId),
              number: number || null,
              channel: "unofficial",
            },
          });
        } catch (logErr) {
          console.error("Failed to log wa_connection_event:", logErr);
        }
      }

      return NextResponse.json({ success: true });
    }

    // ── INCOMING MESSAGE ──────────────────────────────────────────────────────
    if (eventType === "incoming_message") {
      // ✅ FIX: Always sanitize the phone before touching the DB
      const phone = cleanPhone(from);

      if (!phone) {
        console.error(`[Webhook] Received incoming_message with unparseable phone: "${from}"`);
        return NextResponse.json({ success: false, error: "Invalid phone number" });
      }

      // Upsert contact using the CLEAN phone number
      const contact = await prisma.whatsAppContact.upsert({
        where: {
          tenantId_phone_channel: {
            tenantId: Number(tenantId),
            phone,                          // ← always clean digits only
            channel: "unofficial"
          }
        },
        create: {
          tenantId: Number(tenantId),
          phone,
          channel: "unofficial",
          name: senderName || "Unknown Contact",
          unread: 1
        },
        update: {
          ...(senderName && senderName !== "Unknown Contact" ? { name: senderName } : {}),
          unread: { increment: 1 },
          updatedAt: new Date()
        }
      });

      // Save the message with optional media fields
      await prisma.whatsAppMessage.create({
        data: {
          tenantId: Number(tenantId),
          contactId: contact.id,
          text: text || (mediaType ? `[${mediaType}]` : "[media]"),
          sender: "them",
          status: "received",
          channel: "unofficial",
          ...(hasMedia && mediaData ? {
            mediaType: mediaType || "document",
            mediaData,
            mediaName: mediaName || "file",
            mediaMime: mediaMime || "application/octet-stream",
          } : {})
        }
      });

      return NextResponse.json({ success: true });
    }

    // ── MESSAGE ACK (delivered / read / blue ticks) ───────────────────────────
    if (eventType === "message_ack" && wamid && status) {
      const updated = await prisma.whatsAppMessage.updateMany({
        where: { wamid },
        data: { status }
      });
      console.log(`[Webhook ACK] wamid=${wamid} → ${status} | rows updated: ${updated.count}`);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("❌ Unofficial Webhook Error:", error);
    return new NextResponse("Internal Server Error", { status: 500 });
  }
}