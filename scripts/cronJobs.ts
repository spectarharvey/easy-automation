import cron from 'node-cron';
import { NextResponse } from "next/server";
import { prisma } from '@/lib/prisma';
import { eventQueue } from '@/lib/queue';

// ---------------------------------------------------------
// 🔧 SHARED: Maps event_type string to PHP action endpoint
// ---------------------------------------------------------
function mapEventTypeToAction(eventType: string): string {
    const e = (eventType || "").trim().toLowerCase();

    if (e === 'birthday' || e === 'birthday_client' || e === 'birthday client') return 'birthday_clients';
    if (e === 'anniversary' || e === 'anniversary_clients' || e === 'anniversary clients') return 'anniversary_clients';
    if (e === 'service reminder') return 'service_reminders';
    if (e === 'missed appointment') return 'missed_appointments';
    if (e === 'package expiry') return 'package_expiry';
    if (e === 'membership expiry') return 'membership_expiry';
    if (e === 'expiry reminderxx') return 'expiry_reminderxx';
    if (e === 'day end report' || e === 'dayend_report') return 'dayend_report';
    if (e === 'appointment confirmation 1' || e === 'appointment confirmation 1 ') return 'appointment_confirmation_1';
    if (e === 'gym renewal reminder' || e === 'renewal' || e === 'renewal reminder' || e === 'renewal final') return 'renewal_reminder';
    if (e === 'pending payment' || e === 'pending payment reminder' || e === 'pending_payment_reminder') return 'pending_payment_reminder';
    if (e === 'appointment reminder' || e === 'appointment_reminder') return 'appointment_reminder';
    if (e === 'vaccination reminder' || e === 'vaccination_reminder') return 'vaccination_reminders';
    if (e === 'provider reminder' || e === 'provider_reminder') return 'provider_reminders';
    if (e === 'client list' || e === 'client_list') return 'client_list';
    if (e === 'enquiry') return 'enquiry';
    return '';
}

// ---------------------------------------------------------
// 🔧 SHARED: Calculates the time offset in ms from a rule
// ---------------------------------------------------------
function calculateTimeOffset(rule: { delay_value: number; delay_unit: string; delay_type: string }): number {
    const value = Math.abs(rule.delay_value);
    let ms = 0;

    if (rule.delay_unit === "Days") ms = value * 24 * 60 * 60 * 1000;
    else if (rule.delay_unit === "Hours") ms = value * 60 * 60 * 1000;
    else if (rule.delay_unit === "Minutes") ms = value * 60 * 1000;

    // "After" means we look BACK in time, "Before" means we look FORWARD
    return rule.delay_type === "After" ? -ms : ms;
}

// ---------------------------------------------------------
// 🧠 CORE LOGIC: Reusable function to fetch specific events
//    (LEGACY POLLING — skips rules that have scheduled_time)
// ---------------------------------------------------------
async function runDynamicFetcher(eventsToFetch: string[]) {
    console.log(`\n⏳ Running dynamic fetcher for: ${eventsToFetch.join(', ')}`);

    try {
        const branches = await prisma.client_branches.findMany();

        for (const branch of branches) {
            if (!branch.token || !branch.client_id) continue;

            const rules = await prisma.automation_rule.findMany({
                where: {
                    tenant_id: branch.client_id,
                    event_type: { in: eventsToFetch },
                    is_active: true,
                    OR: [
                        { scheduled_time: null },
                        { scheduled_time: '' }
                    ]
                }
            });

            if (rules.length === 0) continue;

            if (!branch.website_url) {
                console.log(`⚠️ Skipping Client ${branch.client_id}: No website_url found in database.`);
                continue;
            }

            const cleanBaseUrl = branch.website_url.replace(/\/$/, "");
            const apiUrl = `${cleanBaseUrl}/automation/special_events.php`;

            for (const rule of rules) {
                const timeOffsetMs = calculateTimeOffset(rule as any);
                const targetDate = new Date(Date.now() + timeOffsetMs);

                const dateString = targetDate.toISOString().split('T')[0]; // YYYY-MM-DD
                const currentHour = targetDate.getHours().toString().padStart(2, '0');
                const timeString = `${currentHour}:00`;

                const action = mapEventTypeToAction(rule.event_type);

                if (!action) {
                    console.log(`⚠️ No action mapped for event_type: ${rule.event_type}. Skipping.`);
                    continue;
                }

                console.log(`Checking ${action} for Client ${branch.client_id} on ${dateString} at ${timeString} (Rule ID: ${rule.id})`);

                await fetchAndQueueEvents(branch, apiUrl, action, dateString, timeString, rule);
            }
        }

    } catch (error) {
        console.error("❌ Global Cron Job Error:", error);
    }
}

// ---------------------------------------------------------
// ⏱️ EXACT TIME DISPATCHER: Fires rules at their scheduled_time
// ---------------------------------------------------------
async function dispatchScheduledAutomations() {
    const now = new Date();
    const currentTimeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

    try {
        const rulesToTrigger = await prisma.automation_rule.findMany({
            where: {
                is_active: true,
                scheduled_time: { in: [currentTimeStr, `${currentTimeStr}:00`] }

            }
        });

        if (rulesToTrigger.length === 0) return;

        console.log(`\n⏱️ [EXACT TIME ${currentTimeStr}] Found ${rulesToTrigger.length} scheduled rule(s) to fire!`);

        const rulesByTenant: Record<number, typeof rulesToTrigger> = {};
        for (const rule of rulesToTrigger) {
            if (!rulesByTenant[rule.tenant_id]) rulesByTenant[rule.tenant_id] = [];
            rulesByTenant[rule.tenant_id].push(rule);
        }

        for (const [tenantId, tenantRules] of Object.entries(rulesByTenant)) {
            const branch = await prisma.client_branches.findFirst({
                where: { client_id: Number(tenantId) }
            });

            if (!branch || !branch.token || !branch.website_url) {
                console.log(`⚠️ [EXACT TIME] Skipping Tenant ${tenantId}: No valid branch found.`);
                continue;
            }

            const cleanBaseUrl = branch.website_url.replace(/\/$/, "");
            const apiUrl = `${cleanBaseUrl}/automation/special_events.php`;

            for (const rule of tenantRules) {
                const action = mapEventTypeToAction(rule.event_type);

                if (!action) {
                    console.log(`⚠️ [EXACT TIME] No action mapped for event_type: ${rule.event_type}. Skipping.`);
                    continue;
                }

                const timeOffsetMs = calculateTimeOffset(rule as any);
                const targetDate = new Date(Date.now() + timeOffsetMs);
                const dateString = targetDate.toISOString().split('T')[0];
                const targetHour = targetDate.getHours().toString().padStart(2, '0');
                const timeString = `${targetHour}:00`;

                console.log(`🚀 [EXACT TIME] Firing ${rule.event_type} → ${action} for Client ${tenantId} on ${dateString} at ${timeString}`);

                await fetchAndQueueEvents(branch, apiUrl, action, dateString, timeString, rule);
            }
        }

    } catch (error) {
        console.error("❌ [EXACT TIME] Dispatcher Error:", error);
    }
}

// ---------------------------------------------------------
// ⏰ CRON 1: Runs EVERY DAY at 08:00 AM
// ---------------------------------------------------------
cron.schedule('0 8 * * *', async () => {
    console.log("🌅 [08:00 AM TRIGGER] Firing daily special events...");
    await runDynamicFetcher([
        'Birthday', 'birthday_client', 'Anniversary', 'anniversary_clients',
        'Service reminder', 'Expiry reminderxx'
    ]);
});

// ---------------------------------------------------------
// ⏰ CRON 2: Runs EVERY HOUR
// ---------------------------------------------------------
cron.schedule('0 * * * *', async () => {
    console.log("⌚ [HOURLY TRIGGER] Checking for missed appointments, package expiries, etc...");
    await runDynamicFetcher([
        'Missed appointment', 'Package expiry', 'Membership expiry',
        'Gym renewal reminder', 'Appointment Confirmation 1', 'Appointment Confirmation 1 ',
        'Renewal', 'Renewal reminder', 'Renewal final', 'Pending payment',
        'Pending payment reminder', 'pending_payment_reminder',
        'Appointment reminder', 'appointment_reminder', "dayend_report", "Day end Report", "Enquiry", "client_list" // 🟢 NEW
    ]);
});

// ---------------------------------------------------------
// ⏰ CRON 3: Runs EVERY DAY at 09:00 PM (21:00)
// ---------------------------------------------------------
cron.schedule('0 21 * * *', async () => {
    console.log("🌙 [09:00 PM TRIGGER] Checking for Day End Reports...");
    await runDynamicFetcher(['Day end report']);
});

// ---------------------------------------------------------
// ⏱️ CRON 4: Runs EVERY MINUTE — Exact Time Dispatcher  
// ---------------------------------------------------------
cron.schedule('* * * * *', async () => {
    await dispatchScheduledAutomations();
});

// ---------------------------------------------------------
// ⚙️ FETCH & QUEUE LOGIC
// ---------------------------------------------------------
async function fetchAndQueueEvents(branch: any, apiUrl: string, action: string, dateString: string, timeString: string, rule: any) {

    const formData = new URLSearchParams();
    formData.append('action', action);
    formData.append('branch_id', branch.branch_id.toString());
    formData.append('token', branch.token);
    formData.append('date', dateString);
    formData.append('time', timeString);

    try {
        const response = await fetch(apiUrl, {
            method: 'POST',
            body: formData,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        const responseText = await response.text();

        let result;
        try {
            result = JSON.parse(responseText);
        } catch (parseError) {
            console.error(`⚠️ API Error for Client ${branch.client_id} [${action}]: External API returned non-JSON response.`);
            return;
        }

        if (result.status === 'success' && result.data && result.data.length > 0) {

            for (const eventData of result.data) {

                let mappedEventType = '';
                if (action === 'birthday_clients') mappedEventType = 'Birthday';
                else if (action === 'anniversary_clients') mappedEventType = 'Anniversary';
                else if (action === 'service_reminders') mappedEventType = 'Service reminder';
                else if (action === 'missed_appointments') mappedEventType = 'Missed appointment';
                else if (action === 'package_expiry') mappedEventType = 'Package expiry';
                else if (action === 'membership_expiry') mappedEventType = 'Membership expiry';
                else if (action === 'expiry_reminderxx') mappedEventType = 'Expiry reminderxx';
                else if (action === 'day_end_report') mappedEventType = 'Day end report';
                else if (action === 'appointment_confirmation_1') mappedEventType = 'Appointment Confirmation 1';
                else if (action === 'renewal_reminder') mappedEventType = eventData.event_type || 'Gym renewal reminder';
                else if (action === 'renewal_final') mappedEventType = 'Renewal final';
                else if (action === 'pending_payment_reminder' || action === 'pending_payment') mappedEventType = eventData.event_type || 'Pending payment';
                else if (action === 'appointment_reminder') mappedEventType = 'Appointment reminder'; // 🟢 NEW
                else if (action === 'vaccination_reminders') mappedEventType = 'Vaccination reminder';
                else if (action === 'provider_reminders') mappedEventType = 'Provider reminder';
                else if (action === 'dayend_report') mappedEventType = 'Day end report';
                else if (action === 'client_list') mappedEventType = 'Client List';
                else if (action === 'enquiry') mappedEventType = 'Enquiry';

                if (!mappedEventType) continue;

                // =========================================================
                // 🟢 FIXED DEDUP — RECORD-LEVEL, NOT PHONE-LEVEL
                //
                // OLD BUG #1: 3 different records addressed to the SAME
                //   phone (owner reports!) collapsed into 1 message.
                // OLD BUG #2: empty phone → `contains: ""` matched EVERY
                //   event of the day, so only the FIRST event per rule
                //   per day ever got queued.
                //
                // NEW: dedup key = rule + record id (or phone+name as
                //   fallback), stamped into data as "dedup_key" and
                //   matched exactly. If we can't build a meaningful key,
                //   we DO NOT dedup — an occasional duplicate is better
                //   than silently swallowing 2 of 3 owner notifications.
                // =========================================================
                const rawRecord = eventData.data || eventData;
                const recordId = rawRecord.id || rawRecord.bill_id || rawRecord.member_id || rawRecord.appointment_id || rawRecord.client_id || "";
                const phone = rawRecord.phone || "";
                const name = rawRecord.name || rawRecord.client_name || "";

                const identity = recordId ? `id:${recordId}` : (phone || name ? `pn:${phone}|${name}` : "");
                const dedupKey = identity ? `r${rule.id}|${identity}` : "";

                if (dedupKey) {
                    const startOfDay = new Date();
                    startOfDay.setHours(0, 0, 0, 0);

                    const existing = await prisma.events.findFirst({
                        where: {
                            client_id: branch.client_id,
                            event_type: mappedEventType,
                            created_at: { gte: startOfDay },
                            data: { contains: `"dedup_key":"${dedupKey}"` }
                        }
                    });

                    if (existing) {
                        console.log(`⚠️ Already queued ${dedupKey} (${mappedEventType}) today. Skipping!`);
                        continue;
                    }
                }

                // 1. Store in Database WITH RULE_ID + DEDUP_KEY INJECTED
                const newEvent = await prisma.events.create({
                    data: {
                        client_id: branch.client_id,
                        branch_id: parseInt(branch.branch_id.toString() || "0"),
                        event_type: mappedEventType,
                        data: JSON.stringify({
                            ...(eventData.data || eventData),
                            trigger_type: "cron",
                            rule_id: rule.id, // 🟢 CRITICAL: This tells the worker exactly which rule to execute!
                            dedup_key: dedupKey // 🟢 exact-match duplicate token
                        }),
                        payload: JSON.stringify({
                            action,
                            branch_id: branch.branch_id.toString(),
                            token: branch.token,
                            date: dateString,
                            time: timeString
                        }),
                        business_type: eventData.business_type || "Unknown",
                        business_name: eventData.business_name || "Unknown",
                        crm_link: eventData.crm_link || branch.website_url,
                        status: "Pending",
                        created_at: new Date(),
                        updated_at: new Date(),
                    }
                });

                // 2. Push to Redis Queue immediately!
                await eventQueue.add("process-event", {
                    eventId: newEvent.event_id
                }, {
                    delay: 0,
                    removeOnComplete: true,
                    removeOnFail: false,
                });

                console.log(`✅ Queued Rule ID ${rule.id} for Event ID: ${newEvent.event_id} (Client: ${branch.client_id})`);
            }
        }
    } catch (error) {
        console.error(`❌ Error fetching ${action} for Client ${branch.client_id}:`, error);
    }
}