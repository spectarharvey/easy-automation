import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const eventMapping: Record<string, string> = {
    "new_bill": "New bill",
    "new_bt_bill": "New Blood Test bill",
    "new_academy_bill": "New academy bill",
    "payment_pending": "Pending payment",
    "pending_payment_received": "Pending payment received",
    "feedback_request": "Feedback after 2 mins of new bill generation",
    "new_appointment": "New appointment",
    "appointment_booked": "New appointment",
    "appointment_reschedule": "Appointment re-schedule",
    "appointment_cancelled": "Appointment cancel",
    "appointment_cancel": "Appointment cancel",
    "appointment_reminder": "Appointment reminder before 30 mins of appointment",
    "missed_appointment": "Missed appointment",
    "birthday": "Birthday",
    "birthday_clients": "Birthday",
    "anniversary": "Anniversary",
    "anniversary_clients": "Anniversary",
    "new_enquiry": "New Enquiry / Walkin",
    "service_reminder": "Service reminder",
    "package_service_used": "Package service used",
    "package_expiry": "Package expiry",
    "membership_buy": "Membership buy",
    "new_membership": "Membership buy",
    "membership_expiry": "Membership expiry",
    "wallet_recharge": "Wallet credit",
    "wallet_used": "Wallet debit",
    "earned_points": "Reward points granted / earned",
    "redeem_points": "Reward points redeemed",
    "new_jobcard": "New jobcard",
    "updated_jobcard_status": "Jobcard status updated",
    "share_jobcard_estimate": "Share jobcard estimate",
    "new_consultation": "New consultation",
    "consultation_cancelled": "Consultation cancelled",
    "new_dayboarding": "New dayboarding",
    "emr_report": "EMR Report",
    "new_pos_bill": "New POS bill",
    "new_gym_bill": "New Gym bill",
    "renew_gym_bill": "Renew Gym bill",
    "upgrade_gym_bill": "Upgrade Gym bill",
    "new_pt_bill": "New PT bill",
    "renew_pt_bill": "Renew PT bill",
    "upgrade_pt_bill": "Upgrade PT bill",
    "new_gc_bill": "New GC bill",
    "renew_gc_bill": "Renew GC bill",
    "upgrade_gc_bill": "Upgrade GC bill",
    "customer_dietplan": "Customer Diet Plan",
    "customer_workout": "Customer Workout",
    "customer_measurement": "Customer Measurement",
    "new_sports_bill": "New Sports bill",
    "pause_sports_bill": "Pause Sports bill",
    "gc_install_paid": "GC Install Paid",
    "renewal": "Renewal",
    "gym_renewal_reminder": "Gym renewal reminder",
    "pt_renewal": "Personal Training Membership",
    "gc_renewal": "Group Class Membership",
    "invoice_consent": "Invoice Consent",
    "send_consent": "Invoice Consent",
    "expiry_reminderxx": "Expiry reminderxx",
    "booking_otp": "Booking OTP",
    "day_end_report": "Day end report",
    "appointment_confirmation_1": "Appointment Confirmation 1 ",
    "upcoming_renewal": "Upcoming Renewal",
    "appointment_advance": "Appointment Advance",
    "day_report1": "Day end report",
    "renewal_final": "Renewal final",
    "pending_payment": "Pending payment",
    "admin_renewal_notification": "Admin renewal notification",
    "admin_notification_for_new_member": "Admin notification for new member",
};

async function main() {
    console.log("🌱 Seeding master_events...");

    for (const [key, label] of Object.entries(eventMapping)) {
        await prisma.master_events.upsert({
            where: { event_key: key },
            update: { event_label: label },
            create: { event_key: key, event_label: label }
        });
    }

    console.log("✅ Seeding completed!");
}

main().catch(console.error).finally(() => prisma.$disconnect());
