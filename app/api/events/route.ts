import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { eventQueue } from "@/lib/queue";

export async function POST(request: Request) {
  try {
    // 1. Parse the Incoming Data
    const body = await request.json();
    
    // Extract standard fields expected from the external software
    const { 
      client_id,           
      branch_id,      
      event_type,        
      data,   
      business_type,
      business_name,
      crm_link,
      token,
      status      
    } = body;

    // 2. Validate Token
    if (!token) {
      return NextResponse.json(
        { status: 'error', message: "Authentication token missing" }
      );
    }

    // 3. Find the Branch & Client using the Token
    const branch = await prisma.client_branches.findUnique({
      where: { token: token, client_id: client_id }
    });

    if (!branch || !branch.client_id) {
      return NextResponse.json(
        { status: 'error', message: "Invalid token or inactive client" }
      );
    }

    // 4. Store Data in 'events' Table
    const eventData = JSON.stringify({
      ...data,
      trigger_type: "realtime"
    });

    const newEvent = await prisma.events.create({
      data: {
        client_id: client_id,
        branch_id: parseInt(branch_id || "0"), 
        event_type: event_type || "unknown_event",
        data: eventData,
        business_type: business_type,
        business_name: business_name,
        crm_link: crm_link,
        status: status,
        created_at: new Date(),
        updated_at: new Date(),
      }
    });

    // ---------------------------------------------------------
    // 🚀 NEW: CHECK DELAY RULES BEFORE QUEUING
    // ---------------------------------------------------------
    
    // A. Map the event exactly like the worker does
    let searchEventName = event_type || "unknown_event";
    const eventMapping: Record<string, string> = {
        "new_bill": "New bill",
        "new_appointment": "New appointment",              // 👈 Updated
        "appointment_reschedule": "Appointment re-schedule",
        "appointment_cancelled": "Appointment cancel",     // 👈 Updated
        "payment_pending": "Pending payment",
        "birthday": "Birthday",
        "anniversary": "Anniversary",
        "new_enquiry": "New Enquiry / Walkin",
        "wallet_recharge": "Wallet credit",
        "package_service_used": "Package service used"
    };

    if (eventMapping[searchEventName.toLowerCase()]) {
        searchEventName = eventMapping[searchEventName.toLowerCase()];
    }

    // B. Look up the client's automation rule
    const rule = await prisma.automation_rule.findFirst({
      where: {
        tenant_id: client_id,
        event_type: searchEventName,
        is_active: true
      }
    });

    // C. Calculate the delay in milliseconds (BullMQ requires ms)
    let delayInMilliseconds = 0;
    
    if (rule && rule.delay_value > 0) {
        if (rule.delay_unit === "Minutes") {
            delayInMilliseconds = rule.delay_value * 60 * 1000;
        } else if (rule.delay_unit === "Hours") {
            delayInMilliseconds = rule.delay_value * 60 * 60 * 1000;
        } else if (rule.delay_unit === "Days") {
            delayInMilliseconds = rule.delay_value * 24 * 60 * 60 * 1000;
        }
    }

    // ---------------------------------------------------------
    // 🚀 PUSH TO REDIS QUEUE
    // ---------------------------------------------------------
    try {
      await eventQueue.add("process-event", { 
        eventId: newEvent.event_id 
      }, {
        delay: delayInMilliseconds, // <--- BULLMQ WILL WAIT THIS LONG
        removeOnComplete: true, 
        removeOnFail: false,    
      });
      
      const delayInMins = delayInMilliseconds / (60 * 1000);
      console.log(`Event ${newEvent.event_id} queued. Delay: ${delayInMins} minutes.`);
      
    } catch (queueError) {
      console.error("Redis Queue Error:", queueError);
    }
    // ---------------------------------------------------------

    // 5. Success Response
    return NextResponse.json({
      status: 'success',
      message: "Event stored successfully",
      event_id: newEvent.event_id,
      delay_applied: delayInMilliseconds
    });

  } catch (error: any) {
    console.error("API Event Error:", error);
    return NextResponse.json(
      { status: 'error', message: "Internal Server Error" }
    );
  }
}

// Optional: Handle GET requests to check if API is alive
export async function GET() {
  return NextResponse.json({ status: "online", message: "Event Ingestion API is ready" });
}