// import { NextResponse } from "next/server";
// import { prisma } from "@/lib/prisma";
// import { eventQueue } from "@/lib/queue";

// export async function GET(req: Request) {
//     console.log(`\n⏳ [API] Triggering specific renewal_reminder fetch for Client 149...`);
//     const TARGET_CLIENT_ID = 149;
//     const ACTION_NAME = "renewal_reminder";
//     const EVENT_TYPES = ["Renewal", "Renewal reminder", "Gym renewal reminder"];

//     try {
//         // 1. Get ONLY the branches for Client 149 dynamically
//         const branches = await prisma.client_branches.findMany({
//             where: { client_id: TARGET_CLIENT_ID }
//         });

//         if (branches.length === 0) {
//             return NextResponse.json({ success: false, message: `No branches found for Client ${TARGET_CLIENT_ID}` });
//         }

//         let totalQueued = 0;

//         for (const branch of branches) {
//             // Ensure this branch has valid credentials before making requests
//             if (!branch.token || !branch.website_url) {
//                 console.log(`⚠️ Skipping branch ${branch.branch_id} for Client 149: Missing token or website_url.`);
//                 continue;
//             }

//             // // 2. Fetch automation rules specifically for Renewals for this client
//             // const rules = await prisma.automation_rule.findMany({
//             //     where: {
//             //         tenant_id: branch.client_id,
//             //         event_type: { in: EVENT_TYPES },
//             //         is_active: true
//             //     }
//             // });

//             // if (rules.length === 0) {
//             //     console.log(`⚠️ No active Renewal rules found for Client ${branch.client_id}`);
//             //     continue;
//             // }

//             const cleanBaseUrl = branch.website_url.replace(/\/$/, "");
//             const apiUrl = `${cleanBaseUrl}/automation/special_events.php`;
//             const rules: {
//                 event_type: string;
//                 id: number;
//                 tenant_id: number;
//                 created_at: Date;
//                 updated_at: Date;
//                 channel: string | null;
//                 template_name: string | null;
//                 email_template_name: string | null;
//                 sms_template_name: string | null;
//                 delay_value: number;
//                 delay_unit: string;
//                 delay_type: string;
//                 is_active: boolean;
//                 copied_from_tenant: number | null;
//                 copied_at: Date | null;
//             }[] = [
//                     {
//                         event_type: 'Gym renewal reminder',
//                         id: 11022,
//                         tenant_id: 149,
//                         created_at: new Date(),
//                         updated_at: new Date(),
//                         channel: 'all',
//                         template_name: 'renewal_final',
//                         email_template_name: 'Renewal',
//                         sms_template_name: 'Renewal',
//                         delay_value: 2,
//                         delay_unit: 'Days',
//                         delay_type: 'After',
//                         is_active: true,
//                         copied_from_tenant: null,
//                         copied_at: null
//                     }
//                 ];

//             for (const rule of rules) {
//                 // 3. Time Math Calculation for the 'date' parameter
//                 let timeOffsetMs = 0;
//                 const value = Math.abs(rule.delay_value);

//                 if (rule.delay_type === "After") {
//                     if (rule.delay_unit === "Days") timeOffsetMs = -value * 24 * 60 * 60 * 1000;
//                     else if (rule.delay_unit === "Hours") timeOffsetMs = -value * 60 * 60 * 1000;
//                     else if (rule.delay_unit === "Minutes") timeOffsetMs = -value * 60 * 1000;
//                 } else {
//                     if (rule.delay_unit === "Days") timeOffsetMs = value * 24 * 60 * 60 * 1000;
//                     else if (rule.delay_unit === "Hours") timeOffsetMs = value * 60 * 60 * 1000;
//                     else if (rule.delay_unit === "Minutes") timeOffsetMs = value * 60 * 1000;
//                 }

//                 const targetDate = new Date(Date.now() + timeOffsetMs);
//                 const dateString = targetDate.toISOString().split('T')[0];
//                 const timeString = `${targetDate.getHours().toString().padStart(2, '0')}:00`;



//                 console.log(`Checking ${ACTION_NAME} for Client ${branch.client_id} (Branch ${branch.branch_id}) on ${dateString}`);

//                 // 4. Construct Payload EXACTLY like the Postman request
//                 const formData = new URLSearchParams();
//                 formData.append('action', ACTION_NAME);

//                 // 🟢 FIXED: Actively pulling the token, branch_id, and calculated dates!
//                 formData.append('branch_id', branch.branch_id.toString());
//                 formData.append('token', branch.token);
//                 formData.append('date', dateString);
//                 formData.append('time', timeString);

//                 // return NextResponse.json({ success: true, data: Object.fromEntries(formData) }, { status: 200 });
//                 // return NextResponse.json({ success: true, data: apiUrl }, { status: 200 });

//                 // 5. Fetch from External API
//                 const response = await fetch(apiUrl, {
//                     method: 'POST',
//                     body: formData,
//                     headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
//                 });

//                 const responseText = await response.text();
//                 let result;

//                 try {
//                     result = JSON.parse(responseText);
//                 } catch (e) {
//                     console.error(`⚠️ API Error: Non-JSON response from ${apiUrl}`);
//                     continue;
//                 }
//                 return NextResponse.json({ success: true, data: result }, { status: 200 });
//                 // 6. Process the result and add to Queue
//                 if (result.status === 'success' && result.data && result.data.length > 0) {

//                     for (const eventData of result.data) {

//                         // Map back to DB event type (matching the payload)
//                         const mappedEventType = eventData.event_type || 'Gym renewal reminder';

//                         // Duplicate Check (Start of Day)
//                         const startOfDay = new Date();
//                         startOfDay.setHours(0, 0, 0, 0);

//                         // const existingEvent = await prisma.events.findFirst({
//                         //     where: {
//                         //         client_id: branch.client_id,
//                         //         event_type: mappedEventType,
//                         //         created_at: { gte: startOfDay },
//                         //         data: { contains: eventData.data?.phone || eventData.phone }
//                         //     }
//                         // });

//                         // if (existingEvent) {
//                         //     console.log(`⚠️ Already queued ${mappedEventType} for ${eventData.data?.phone || eventData.phone}. Skipping!`);
//                         //     continue;
//                         // }

//                         // const newLocal = await prisma.events.create({
//                         //     data: {
//                         //         client_id: branch.client_id,
//                         //         branch_id: parseInt(branch.branch_id.toString() || "0"),
//                         //         event_type: mappedEventType,
//                         //         data: JSON.stringify(eventData.data || eventData),
//                         //         business_type: eventData.business_type || "Unknown",
//                         //         business_name: eventData.business_name || "Unknown",
//                         //         crm_link: eventData.crm_link || branch.website_url,
//                         //         status: "Pending",
//                         //         created_at: new Date(),
//                         //         updated_at: new Date(),
//                         //     }
//                         // });
//                         // Store & Queue
//                         // const newEvent = newLocal;

//                         //     await eventQueue.add("process-event", { eventId: newEvent.event_id }, { delay: 0 });
//                         //     console.log(`✅ Queued Event ID: ${newEvent.event_id}`);
//                         //     totalQueued++;
//                         // }
//                     }
//                 }
//             }
//         }
//         //         // 🟢 Finally return success after EVERYTHING is queued!
//         //         return NextResponse.json({
//         //             success: true,
//         //             message: `Processed Client ${TARGET_CLIENT_ID}. Successfully queued ${totalQueued} new events.`
//         //         });

//     } catch (error: any) {
//         console.error("❌ API Route Error:", error);
//         return NextResponse.json({ success: false, error: error.message }, { status: 500 });
//     }
// }
