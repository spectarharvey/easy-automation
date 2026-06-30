// lib/industry-template-allowlist.ts
//
// Single source of truth for which WhatsApp templates each industry should
// OFFER to new clients — both the Official WA "Industry Templates" list and
// the Unofficial WA list. Names are the template CODE names (e.g.
// "renewal_final"), matched case-insensitively and ignoring any leading "u_"
// (the prefix used for unofficial copies).
//
// IMPORTANT — existing clients are never affected by this list. Anything a
// client already owns (a tenant_id template: synced from Meta, cloned, or a
// custom one) ALWAYS shows. This list only curates the universal SYSTEM /
// RECOMMENDED templates that are shared across every client.
//
// This is a FILTER: it can only HIDE templates that the source already
// returns. If a name below never appears in the UI, it means that template
// isn't in getRecommendedTemplatesByIndustry / getSystemTemplates yet and
// needs to be added there (or seeded) — the allowlist can't create it.

export const INDUSTRY_TEMPLATE_ALLOWLIST: Record<string, string[]> = {
    Gym: [
        "billing__feedback",
        "new_enquiry",
        "feedback",
        "birthday__anniversary",
        "payment_received",
        "otp",
        "body_measurement",
        "diet_plan",
        "workout_plan",
        "membership_freeze",
        "package_activated",
        "simple_invoice",
        "renewal_final",
        "pending_payment",
    ],
    Salon: [
        "appointment_confirmation",
        "appointment_cancellation",
        "appointment_rescheduled",
        "missed_appointment",
        "billing__feedback",
        "new_enquiry",
        "birthday__anniversary",
        "payment_received",
        "wallet_recharge",
        "wallet_redeem",
        "reward_points_earned",
        "reward_points_redeemed",
        "otp",
        "service_reminder",
    ],
    "Car Detailing": [
        "appointment_confirmation",
        "appointment_cancellation",
        "appointment_rescheduled",
        "missed_appointment",
        "billing__feedback",
        "new_enquiry",
        "birthday__anniversary",
        "payment_received",
        "wallet_recharge",
        "wallet_redeem",
        "reward_points_earned",
        "reward_points_redeemed",
        "otp",
        "new_job_card",
        "jobcard_status_updated",
        "service_reminder",
    ],
    "Pet Clinic": [
        "appointment_confirmation",
        "appointment_cancellation",
        "appointment_rescheduled",
        "missed_appointment",
        "billing__feedback",
        "new_enquiry",
        "birthday__anniversary",
        "payment_received",
        "wallet_recharge",
        "wallet_redeem",
        "reward_points_earned",
        "reward_points_redeemed",
        "otp",
        "day_boarding_booking",
        "kennel_booking",
        "pet_service_reminder",
        "emr_reminder",
        "emr_report",
        "eprescription",
        "consultation_date_confirmation",
        "service_reminder",
    ],
    "Aesthetic Clinic": [
        "appointment_confirmation",
        "appointment_cancellation",
        "appointment_rescheduled",
        "missed_appointment",
        "billing__feedback",
        "new_enquiry",
        "birthday__anniversary",
        "payment_received",
        "wallet_recharge",
        "wallet_redeem",
        "reward_points_earned",
        "reward_points_redeemed",
        "otp",
        "consultation_date_confirmation",
        "eprescription",
        "service_reminder",
    ],
};

// Strip a leading "u_" (unofficial copy prefix) and lowercase.
export function normalizeTemplateName(name: string): string {
    return (name || "").toLowerCase().replace(/^u_/, "");
}

// True if this template name is in the curated list for the given industry.
// Unknown / empty industry → returns true (fail-open, so nothing is
// accidentally hidden while the industry is still loading).
export function isTemplateAllowedForIndustry(
    industry: string | undefined,
    name: string
): boolean {
    if (!industry) return true;
    const list = INDUSTRY_TEMPLATE_ALLOWLIST[industry];
    if (!list) return true; // industry not in the map → don't hide anything
    const target = normalizeTemplateName(name);
    return list.some((n) => n.toLowerCase() === target);
}