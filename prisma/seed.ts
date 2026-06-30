import { PrismaClient } from "@prisma/client";
// import bcrypt from "bcryptjs";
import fs from 'fs';
import path from 'path';
import csv from 'csv-parser';

const prisma = new PrismaClient();

// ✅ Inline Helper to count variables so seed.ts doesn't break
function getTemplateVariableCounts(components: any[]) {
  let headerVars = 0;
  let bodyVars = 0;
  const regex = /{{(\d+)}}/g;

  if (!Array.isArray(components)) return { total: 0 };

  components.forEach((comp) => {
    if (comp.text) {
      const matches = comp.text.match(regex);
      if (matches) {
        const uniqueVars = new Set(matches).size;
        if (comp.type === "HEADER") headerVars = uniqueVars;
        else if (comp.type === "BODY") bodyVars = uniqueVars;
      }
    }
  });

  return { total: headerVars + bodyVars };
}

// 🟢 SHARED AUTOMATED MAPPING GENERATOR (FOR WA)
function getDefaultMappings(templateName: string): any {
  switch (templateName) {
    case "appointment_cancellation": return { "1": "client_name", "2": "business_name", "3": "appointment_date", "4": "appointment_time" };
    case "appointment_confirmation": return { "1": "client_name", "2": "business_name", "3": "service_name", "4": "appointment_date", "5": "appointment_time" };
    case "appointment_rescheduled": return { "1": "client_name", "2": "appointment_datetime", "3": "service_name", "4": "appointment_id" };
    case "missed_appointment": return { "1": "client_name", "2": "business_name", "3": "appointment_datetime", "4": "business_phone" };

    // 🟢 FIXED: Your CRM sends 'paid', so we map to 'paid_amount'
    case "billing__feedback": return { "1": "client_name", "2": "business_name", "3": "paid_amount", "4": "inv_link", "5": "feedback_link" };

    case "new_enquiry": return { "1": "client_name", "2": "business_name", "3": "enquiry" };
    case "feedback": return { "1": "business_name" };
    case "birthday__anniversary": return { "1": "client_name", "2": "business_name" };
    case "payment_received": return { "1": "paid_amount", "2": "service_name" };
    case "payment_reminder": return { "1": "paid_amount", "2": "appointment_date", "3": "appointment_id" };
    case "wallet_recharge": return { "1": "client_name", "2": "business_name", "3": "wallet_amount", "4": "wallet_balance" };
    case "wallet_redeem": return { "1": "client_name", "2": "business_name", "3": "wallet_amount", "4": "remaining_points" };
    case "reward_points_earned": return { "1": "client_name", "2": "business_name", "3": "earned_points", "4": "total_points" };
    case "reward_points_redeemed": return { "1": "client_name", "2": "business_name", "3": "used_points", "4": "remaining_points" };
    case "otp": return { "1": "otp" };
    case "body_measurement": case "diet_plan": case "workout_plan": return { "1": "client_name", "2": "link" };
    case "emr_report": return { "1": "client_name", "2": "service_name", "3": "emr_link" };
    case "membership_activated": return { "1": "client_name", "2": "business_name", "3": "membership_name", "4": "membership_expiry_date" };
    case "membership_expiry": return { "1": "client_name", "2": "business_name", "3": "membership_expiry_date" };
    case "membership_freeze": return { "1": "client_name", "2": "freeze_start", "3": "freeze_end" };
    case "day_boarding_booking": return { "1": "client_name", "2": "business_name", "3": "appointment_id", "4": "appointment_date", "5": "drop_off", "6": "pick_up" };
    case "kennel_booking": return { "1": "client_name", "2": "business_name", "3": "appointment_id", "4": "pick_up", "5": "drop_off" };
    case "pet_service_reminder": return { "1": "client_name", "2": "business_name", "3": "service_name", "4": "pet_name", "5": "appointment_date" };
    case "billing__feedback": return { "1": "client_name", "2": "business_name", "3": "paid_amount", "4": "inv_link", "5": "feedback_link" };
    case "emr_reminder": return { "1": "client_name", "2": "business_name", "3": "appointment_id", "4": "appointment_date" };
    case "new_job_card": case "jobcard_status_updated": return { "1": "client_name", "2": "jobcard_id", "3": "jobcard_link" };
    case "eprescription": return { "1": "client_name", "2": "business_name", "3": "appointment_id", "4": "emr_link" };
    case "package_activated": return { "1": "client_name", "2": "business_name", "3": "package_name", "4": "package_expiry" };
    case "package_expiry": return { "1": "client_name", "2": "business_name", "3": "package_expiry" };
    case "service_reminder": return { "1": "client_name", "2": "service_name", "3": "appointment_datetime" };
    case "simple_invoice": return { "1": "inv_link" };
    case "consultation_date_confirmation": return { "1": "client_name", "2": "consultation_date" };
    case "renewal": return { "1": "client_name", "2": "package_expiry", "3": "package_price" };
    case "renewal_final": return { "1": "client_name", "2": "package_expiry", "3": "business_name", "4": "business_phone" };
    case "pending_payment": return { "1": "client_name", "2": "paid_amount", "3": "business_name", "4": "business_phone" };
    default: return {};
  }
}

// 🟢 NEW: HELPER TO TRANSLATE WA MAPPINGS TO EMAIL MAPPINGS
function getDefaultEmailMappings(templateName: string): any {
  const waMappings = getDefaultMappings(templateName);
  const emailMappings: Record<string, string> = {};

  Object.keys(waMappings).forEach(key => {
    emailMappings[`var${key}`] = waMappings[key];
  });

  return emailMappings;
}

// 🟢 NEW: SMART HELPER TO MAP SMS CSV VARIABLES AUTOMATICALLY
function getDefaultSmsMappings(csvName: string): any {
  const name = csvName.toLowerCase();

  if (name.includes("otp")) return { "1": "otp" };
  if (name.includes("birthday") || name.includes("anniversary")) return { "1": "client_name", "2": "business_name" };
  if (name.includes("wallet recharge")) return { "1": "wallet_amount", "2": "business_name", "3": "wallet_balance" };
  if (name.includes("wallet redeem")) return { "1": "wallet_amount", "2": "business_name", "3": "wallet_balance" };
  if (name.includes("reward points")) return { "1": "client_name", "2": "business_name", "3": "total_points_balance" };
  if (name.includes("billing") || name.includes("bill")) return { "1": "client_name", "2": "business_name", "3": "paid_amount", "4": "inv_link", "5": "feedback_link" };
  if (name.includes("pending payment")) return { "1": "client_name", "2": "paid_amount", "3": "business_name", "4": "business_phone" };
  if (name.includes("job card status") || name.includes("job card complete")) return { "1": "jobcard_id", "2": "business_name", "3": "jobcard_link" };
  if (name.includes("job card") || name.includes("job card")) return { "1": "client_name", "2": "vehicle_number", "3": "jobcard_link" };
  if (name.includes("cancellation")) return { "1": "appointment_datetime", "2": "business_name" };
  if (name.includes("reschedule")) return { "1": "appointment_datetime", "2": "business_name" };
  if (name.includes("appointment confirmation") || name.includes("clinic")) return { "1": "client_name", "2": "appointment_datetime", "3": "business_name" };
  if (name.includes("service reminder") || name.includes("vaccination")) return { "1": "client_name", "2": "business_name", "3": "appointment_date" };
  if (name.includes("inquiry")) return { "1": "client_name", "2": "business_phone" };
  if (name.includes("membership active")) return { "1": "client_name", "2": "business_name", "3": "inv_link" };
  if (name.includes("renewal") || name.includes("pkg expire")) return { "1": "client_name", "2": "package_expiry", "3": "business_phone", "4": "business_name" };
  if (name.includes("pkg redeem")) return { "1": "package_name", "2": "package_service", "3": "package_left", "4": "business_name" };
  if (name.includes("salon closed")) return { "1": "business_name" };

  // Default fallback if it doesn't match the smart filters above
  return { "1": "client_name", "2": "business_name" };
}

// ==========================================
// RECOMMENDED EMAIL TEMPLATES ARRAY
// ==========================================
const recommendedEmailTemplates = [
  { name: "appointment_confirmation", subject: "Appointment Confirmation - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello {{ params.var1 }},<br><br>Thank you for booking with {{ params.var2 }}.<br>Your appointment for {{ params.var3 }} on {{ params.var4 }} at {{ params.var5 }} is confirmed.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4", "var5"]) },
  { name: "appointment_cancellation", subject: "Appointment Cancellation - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello {{ params.var1 }},<br><br>Your upcoming appointment with {{ params.var2 }} on {{ params.var3 }} at {{ params.var4 }} has been canceled.<br>Let us know if you have any questions or need to reschedule.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "appointment_rescheduled", subject: "Your Appointment has been Rescheduled", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>Your appointment has been rescheduled to {{ params.var2 }}.<br>Service: {{ params.var3 }}<br>Confirmation number: {{ params.var4 }}<br><br>We're looking forward to your visit.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "missed_appointment", subject: "We missed you! Let's reschedule.", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>We missed you at your scheduled {{ params.var2 }} appointment on {{ params.var3 }}.<br>Please reply to reschedule or contact {{ params.var4 }} to book a new appointment.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "billing__feedback", subject: "Your Invoice from {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your invoice from {{ params.var2 }} is available.<br><br>Amount: {{ params.var3 }}<br>Invoice Link: <a href='{{ params.var4 }}'>View Invoice</a><br>Feedback Link: <a href='{{ params.var5 }}'>Leave Feedback</a><br><br>Regards,</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4", "var5"]) },
  { name: "new_enquiry", subject: "We received your enquiry! - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, we have received your enquiry at {{ params.var2 }}.<br><br>Service: {{ params.var3 }}<br>Our team will contact you shortly.</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "feedback", subject: "How was your experience with us?", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Your feedback is important to us.<br><br>Please take a quick survey about your recent {{ params.var1 }} experience.</p></div>", variables: JSON.stringify(["var1"]) },
  { name: "birthday__anniversary", subject: "Special Greetings from {{ params.var2 }}!", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, greetings from {{ params.var2 }}.<br><br>Wishing you a wonderful day.<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2"]) },
  { name: "payment_received", subject: "Payment Receipt - Thank you!", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Your payment of {{ params.var1 }} for {{ params.var2 }} has been processed successfully.<br><br>We appreciate your business.</p></div>", variables: JSON.stringify(["var1", "var2"]) },
  { name: "payment_reminder", subject: "Reminder: Invoice #{{ params.var3 }} is due", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Payment reminder:<br><br>Amount due: {{ params.var1 }}<br>Due date: {{ params.var2 }}<br>Invoice ID: #{{ params.var3 }}<br><br>Please ignore this if you have already paid.</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "wallet_recharge", subject: "Wallet Update at {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, wallet balance used at {{ params.var2 }}.<br><br>Amount Used: {{ params.var3 }}<br>Remaining Balance: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "wallet_redeem", subject: "Wallet Redemption at {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your wallet balance has been successfully redeemed at {{ params.var2 }}.<br><br>Amount Used: {{ params.var3 }}<br>Remaining Balance: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "reward_points_earned", subject: "You earned new reward points at {{ params.var2 }}!", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, reward points credited at {{ params.var2 }}.<br><br>Points Earned: {{ params.var3 }}<br>Total Points: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "reward_points_redeemed", subject: "Reward Points Redeemed - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, reward points redeemed at {{ params.var2 }}.<br><br>Points Used: {{ params.var3 }}<br>Remaining Points: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "otp", subject: "Your Verification Code", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p><strong>{{ params.var1 }}</strong> is your verification code.</p></div>", variables: JSON.stringify(["var1"]) },
  { name: "hello_world", subject: "Test Email Automation", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Welcome and congratulations!! This message demonstrates your ability to send an email notification from the system. Thank you for taking the time to test with us.</p></div>", variables: JSON.stringify([]) },
  { name: "body_measurement", subject: "Your body measurement report is ready", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your body measurement report is ready!<br><br>View it here: <a href='{{ params.var2 }}'>View Report</a><br><br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2"]) },
  { name: "diet_plan", subject: "Your Diet Plan is Ready!", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your diet plan is ready!<br><br>Access it here: <a href='{{ params.var2 }}'>View Diet Plan</a><br><br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2"]) },
  { name: "workout_plan", subject: "Your Workout Plan is Ready!", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your personalized workout plan is ready!<br><br>Access it here: <a href='{{ params.var2 }}'>View Workout Plan</a><br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2"]) },
  { name: "membership_activated", subject: "Welcome! Your membership is active.", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your membership at {{ params.var2 }} is active.<br><br>Package name: {{ params.var3 }}<br>Valid Until: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "membership_expiry", subject: "Notice: Membership Expiry", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your membership at {{ params.var2 }} is nearing expiry.<br><br>Expiry Date: {{ params.var3 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "membership_freeze", subject: "Membership Freeze Approved", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your membership freeze request has been approved from {{ params.var2 }} to {{ params.var3 }}.<br><br>Your membership will automatically resume after the freeze period.</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "day_boarding_booking", subject: "Day Boarding Booking Confirmation", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>Your day boarding booking with {{ params.var2 }} has been confirmed.<br>Booking Reference: {{ params.var3 }}<br>Date: {{ params.var4 }}<br>Drop-off Time: {{ params.var5 }}<br>Pick-up Time: {{ params.var6 }}<br><br>For any assistance, please contact us.<br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4", "var5", "var6"]) },
  { name: "kennel_booking", subject: "Kennel Booking Confirmation", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>Your kennel booking with {{ params.var2 }} has been confirmed.<br>Booking Reference: {{ params.var3 }}<br>Check-in Date: {{ params.var4 }}<br>Check-out Date: {{ params.var5 }}<br><br>For any assistance, please contact us.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4", "var5"]) },
  { name: "pet_service_reminder", subject: "Upcoming Pet Service Reminder", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, this is a reminder from {{ params.var2 }} regarding your pet's scheduled service.<br><br>Service: {{ params.var3 }}<br>Pet Name: {{ params.var4 }}<br>Date: {{ params.var5 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4", "var5"]) },
  { name: "emr_reminder", subject: "EMR Reminder - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>This is a reminder regarding your EMR at {{ params.var2 }}.<br>Reference / ID: {{ params.var3 }}<br>Scheduled Date: {{ params.var4 }}<br><br>Please contact us if you require any assistance.<br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "emr_report", subject: "Your Report is Ready", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your {{ params.var2 }} report is ready!<br><br>View it here: <a href='{{ params.var3 }}'>View Report</a><br><br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "new_job_card", subject: "New Job Card Created - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello {{ params.var1 }}<br><br>A new job card {{ params.var2 }} has been created for your request.<br>You can view the job card details here:<br><a href='{{ params.var3 }}'>View Job Card</a><br><br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "jobcard_status_updated", subject: "Job Card Status Update - {{ params.var2 }}", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello {{ params.var1 }}<br><br>The status of your job card {{ params.var2 }} has been updated.<br>You can view the latest details using the link below:<br><a href='{{ params.var3 }}'>View Job Card</a><br><br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "eprescription", subject: "Your E-Prescription is Available", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }},<br><br>Your e-prescription from {{ params.var2 }} is now available.<br>Prescription Reference: {{ params.var3 }}<br>Access your prescription here: <a href='{{ params.var4 }}'>View Prescription</a><br><br>For any questions, please contact us.</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "package_activated", subject: "Your Package has been Activated", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your package at {{ params.var2 }} has been activated.<br><br>Package: {{ params.var3 }}<br>Valid Until: {{ params.var4 }}<br><br>Regards</p></div>", variables: JSON.stringify(["var1", "var2", "var3", "var4"]) },
  { name: "package_expiry", subject: "Notice: Package Expiry", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, your package at {{ params.var2 }} is nearing expiry.<br><br>Expiry Date: {{ params.var3 }}<br><br>Regards,</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "service_reminder", subject: "Upcoming Service Reminder", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hi {{ params.var1 }}, a friendly reminder that {{ params.var2 }} is due on {{ params.var3 }}.<br><br>Book your appointment now.<br>Thank you</p></div>", variables: JSON.stringify(["var1", "var2", "var3"]) },
  { name: "simple_invoice", subject: "Your Invoice is Ready", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello,<br><br>Your invoice is ready. You can view it here: <a href='{{ params.var1 }}'>View Invoice</a>.<br><br>Thank you.</p></div>", variables: JSON.stringify(["var1"]) },
  { name: "consultation_date_confirmation", subject: "Consultation Confirmation", html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>Hello {{ params.var1 }},<br><br>This is to confirm your clinic consultation appointment scheduled on {{ params.var2 }}.<br><br>Thank you!</p></div>", variables: JSON.stringify(["var1", "var2"]) },

  // 🟢 ADDED EMAIL VERSIONS FOR NEW TEMPLATES
  {
    name: "renewal_final",
    subject: "Membership Expiry Alert",
    html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>🏋️‍♂️ Membership Expiry Alert! 🏋️‍♀️<br><br>Hi {{ params.var1 }}, your membership expires on {{ params.var2 }}. Keep up your fitness momentum! 💪 Renew today and stay on track. 🏆<br><br>For more information, please contact: {{ params.var3 }} ({{ params.var4 }})</p></div>",
    variables: JSON.stringify(["var1", "var2", "var3", "var4"])
  },
  {
    name: "pending_payment",
    subject: "Pending Payment Reminder",
    html_content: "<div style='font-family: Arial, sans-serif; font-size: 16px;'><p>💳 Pending Payment Reminder 💳<br><br>Hi {{ params.var1 }}, this is a friendly reminder that your payment of {{ params.var2 }} is still pending.<br><br>Kindly clear the dues at your earliest convenience to avoid any interruption in services. 🙏<br><br>For more information, please contact: {{ params.var3 }} ({{ params.var4 }})</p></div>",
    variables: JSON.stringify(["var1", "var2", "var3", "var4"])
  }
];

async function main() {
  console.log("🔐 Starting Database Seed...");

  // ==========================================
  // 1. ADMIN & TENANT SETUP
  // ==========================================

  const hashedPassword = ")OP.3t+54-~5";

  console.log("🏢 Ensuring default tenant exists...");

  const tenant = await prisma.tenant.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      business_name: "Master Admin HQ",
      business_type: "HQ",
      db_host: "localhost",
      db_user: "root",
      db_password: "",
      db_name: "easy_automation",
    },
  });

  console.log("🔎 Checking for admin user...");

  const adminEmail = "shivsofts2026";

  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      password: hashedPassword,
      role: "ADMIN",
      tenant_id: tenant.id,
    },
    create: {
      email: adminEmail,
      name: "System Admin",
      password: hashedPassword,
      role: "ADMIN",
      phone: "9999999999",
      tenant_id: tenant.id,
    },
  });

  console.log(`✅ SUCCESS! Admin user ready.`);

  // ==========================================
  // 2. MASSIVE TEMPLATE SEED (AVAILABLE TO ALL)
  // ==========================================
  console.log("\n🌱 Seeding Universal System WhatsApp Templates...");

  const templates = [
    {
      name: "appointment_confirmation",
      label: "Appointment Confirmation",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hello {{1}},\n\nThank you for booking with {{2}}.\n\nYour appointment for {{3}} on {{4}} at {{5}} is confirmed." }]
    },
    {
      name: "appointment_cancellation",
      label: "Appointment Cancellation",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hello {{1}},\n\nYour upcoming appointment with {{2}} on {{3}} at {{4}} has been canceled.\n\nLet us know if you have any questions or need to reschedule." }]
    },
    {
      name: "appointment_rescheduled",
      label: "Appointment Rescheduled",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, Your appointment has been rescheduled to {{2}}. Service: {{3}} Confirmation number: {{4}} We're looking forward to your visit." }]
    },
    {
      name: "missed_appointment",
      label: "Missed Appointment",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Missed visit\nHi {{1}}, we missed you at your scheduled {{2}} appointment on {{3}}. Please reply to reschedule or contact {{4}} to book a new appointment." }]
    },
    {
      name: "billing__feedback",
      label: "Billing & Feedback",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your invoice from {{2}} is available.\n\nAmount: {{3}}\nInvoice Link: {{4}}\n\nFeedback Link: {{5}}\n\nRegards," }]
    },
    {
      name: "new_enquiry",
      label: "New Enquiry",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, we have received your enquiry at {{2}}.\n\nService :-  {{3}}\n\nOur team will contact you shortly." }]
    },
    {
      name: "feedback",
      label: "Feedback Request",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Rate your experience\nYour feedback is important to us. \n\nPlease take a quick survey about your recent {{1}} experience." }]
    },
    {
      name: "birthday__anniversary",
      label: "Birthday / Anniversary",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, greetings from {{2}}.\n\nWishing you a wonderful day.\n\nRegards" }]
    },
    {
      name: "payment_received",
      label: "Payment Received",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Successful payment\nYour payment of {{1}} for {{2}} has been processed successfully. \n\nWe appreciate your business." }]
    },
    {
      name: "payment_reminder",
      label: "Payment Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Payment reminder:\nAmount due: {{1}}\nDue date: {{2}}\nInvoice ID #{{3}}\n\nPlease ignore this if you have already paid." }]
    },
    {
      name: "wallet_recharge",
      label: "Wallet Recharge",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, wallet balance used at {{2}}.\n\nAmount Used: {{3}}\nRemaining Balance: {{4}}\n\nRegards" }]
    },
    {
      name: "wallet_redeem",
      label: "Wallet Redeemed",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your wallet balance has been successfully redeemed at {{2}}.\n\nAmount Used: {{3}}\nRemaining Balance: {{4}}\n\nRegards" }]
    },
    {
      name: "reward_points_earned",
      label: "Reward Points Earned",
      category: "MARKETING",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, reward points credited at {{2}}.\n\nPoints Earned: {{3}}\nTotal Points: {{4}}\n\nRegards" }]
    },
    {
      name: "reward_points_redeemed",
      label: "Reward Points Redeemed",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, reward points redeemed at {{2}}.\n\nPoints Used: {{3}}\nRemaining Points: {{4}}\n\nRegards" }]
    },
    {
      name: "otp",
      label: "OTP Authentication",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi,{{1}} is your verification code." }]
    },
    {
      name: "hello_world",
      label: "Hello World",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta. Thank you for taking the time to test with us." }]
    },
    {
      name: "body_measurement",
      label: "Body Measurement",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your body measurement report is ready! View it here: {{2}} . Thank you" }]
    },
    {
      name: "diet_plan",
      label: "Diet Plan",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Diet plan\nHi {{1}}, your diet plan is ready! Access it here: {{2}}\nThank you" }]
    },
    {
      name: "workout_plan",
      label: "Workout Plan",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Workout plan\nHi {{1}}, your personalized workout plan is ready! Access it here: {{2}}\nRegards" }]
    },
    {
      name: "membership_activated",
      label: "Membership Activated",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your membership at {{2}} is active.\n\nPackage name {{3}}\nValid Until: {{4}}\n\nRegard" }]
    },
    {
      name: "membership_expiry",
      label: "Membership Expiry",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your membership at {{2}} is nearing expiry.\n\nExpiry Date: {{3}}\n\nRegards" }]
    },
    {
      name: "membership_freeze",
      label: "Membership Freeze",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Membership freeze\nHi {{1}}, your membership freeze request has been approved from {{2}} to {{3}}. Your membership will automatically resume after the freeze period." }]
    },
    {
      name: "day_boarding_booking",
      label: "Day Boarding Booking",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}},\n\nYour day boarding booking with {{2}} has been confirmed.\n\nBooking Reference: {{3}}\nDate: {{4}}\nDrop-off Time: {{5}}\nPick-up Time: {{6}}\n\nFor any assistance, please contact us.\n\nRegards" }]
    },
    {
      name: "kennel_booking",
      label: "Kennel Booking",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}},\n\nYour kennel booking with {{2}} has been confirmed.\n\nBooking Reference: {{3}}\nCheck-in Date: {{4}}\nCheck-out Date: {{5}}\n\nFor any assistance, please contact us." }]
    },
    {
      name: "pet_service_reminder",
      label: "Pet Service Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, this is a reminder from {{2}} regarding your pet's scheduled service.\n\nService: {{3}}\nPet Name: {{4}}\nDate: {{5}}\n\nRegards" }]
    },
    {
      name: "emr_reminder",
      label: "EMR Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}},\n\nThis is a reminder regarding your EMR at {{2}}.\n\nReference / ID: {{3}}\nScheduled Date: {{4}}\n\nPlease contact us if you require any assistance.\n\nRegards" }]
    },
    {
      name: "emr_report",
      label: "EMR Report",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Report\nHi {{1}}, your {{2}} report is ready! View it here: {{3}}\nThank you" }]
    },
    {
      name: "new_job_card",
      label: "New Job Card",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hello  {{1}} \n\nA new job card  {{2}}  has been created for your request.\n\nYou can view the job card details here:\n {{3}} \n\nThank you" }]
    },
    {
      name: "jobcard_status_updated",
      label: "Job Card Update",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Job Card Update\nHello  {{1}} \n\nThe status of your job card  {{2}}  has been updated .\n\nYou can view the latest details using the link below: {{3}} \n\nThank you" }]
    },
    {
      name: "eprescription",
      label: "E-Prescription",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}},\n\nYour e-prescription from {{2}} is now available.\n\nPrescription Reference: {{3}}\nAccess your prescription here: {{4}}\n\nFor any questions, please contact us." }]
    },
    {
      name: "package_activated",
      label: "Package Activated",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your package at {{2}} has been activated.\n\nPackage: {{3}}\nValid Until: {{4}}\n\nRegards" }]
    },
    {
      name: "package_expiry",
      label: "Package Expiry",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, your package at {{2}} is nearing expiry.\n\nExpiry Date: {{3}}\n\nRegards," }]
    },
    {
      name: "service_reminder",
      label: "Service Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hi {{1}}, a friendly reminder that {{2}} is due on {{3}}. Book your appointment now. Thank you" }]
    },
    {
      name: "simple_invoice",
      label: "Simple Invoice",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hello, Your invoice is ready. You can view it here: {{1}}. Thank you." }]
    },
    {
      name: "consultation_date_confirmation",
      label: "Consultation Date Confirmation",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "Hello {{1}}, This is to confirm your clinic consultation appointment scheduled on {{2}}. Thank you!" }]
    },
    {
      name: "renewal",
      label: "Membership Renewal Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{
        type: "BODY",
        text: "Hi {{1}},\n\nThis is a friendly reminder that your membership is due for renewal on {{2}}. The renewal amount is {{3}}.\n\nKindly renew your membership to continue enjoying our services without interruption.\n\nThank you!"
      }]
    },
    // 🟢 ADDED NEW TEMPLATES FOR WHATSAPP
    {
      name: "renewal_final",
      label: "Membership Expiry Alert",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "🏋️‍♂️ Membership Expiry Alert! 🏋️‍♀️\nHi {{1}}, your membership expires on {{2}}. Keep up your fitness momentum! 💪 Renew today and stay on track. 🏆\nFor more information, please contact: {{3}} ({{4}})" }]
    },
    {
      name: "pending_payment",
      label: "Pending Payment Reminder",
      category: "UTILITY",
      industry: "All",
      components: [{ type: "BODY", text: "💳 Pending Payment Reminder 💳\nHi {{1}}, this is a friendly reminder that your payment of {{2}} is still pending.\n\nKindly clear the dues at your earliest convenience to avoid any interruption in services. 🙏\nFor more information, please contact: {{3}} ({{4}})" }]
    }
  ];

  for (const t of templates) {
    const exists = await prisma.system_template.findFirst({ where: { name: t.name } });
    const counts = getTemplateVariableCounts(t.components);
    if (!exists) {
      await prisma.system_template.create({
        data: {
          name: t.name,
          label: t.label,
          category: t.category,
          industry: t.industry,
          components: t.components as any,
          total_variables: counts.total,
          mappings: getDefaultMappings(t.name) as any
        }
      });
      console.log(`✅ Created WA Template: ${t.name} (Global)`);
    } else {
      await prisma.system_template.update({
        where: { id: exists.id },
        data: {
          label: t.label,
          category: t.category,
          industry: t.industry,
          components: t.components as any,
          total_variables: counts.total,
          mappings: getDefaultMappings(t.name) as any
        }
      });
      console.log(`🔄 UPDATED WA Template: ${t.name} (Text, Vars & Mappings)!`);
    }
  }

  // ==========================================
  // 3. SEED RECOMMENDED EMAIL TEMPLATES
  // ==========================================
  console.log("\n📧 Seeding 35 Recommended Email Templates...");

  for (const t of recommendedEmailTemplates) {
    const exists = await prisma.recommended_email_template.findFirst({ where: { name: t.name } });
    const mappedEmailVars = JSON.stringify(getDefaultEmailMappings(t.name));

    if (!exists) {
      await prisma.recommended_email_template.create({
        data: {
          name: t.name,
          subject: t.subject,
          html_content: t.html_content,
          variables: t.variables,
          mappings: mappedEmailVars
        }
      });
      console.log(`✅ Created Email Template: ${t.name} (With Mappings)`);
    } else {
      await prisma.recommended_email_template.update({
        where: { id: exists.id },
        data: {
          subject: t.subject,
          html_content: t.html_content,
          variables: t.variables,
          mappings: mappedEmailVars
        }
      });
      console.log(`🔄 UPDATED Email Template: ${t.name} (With Mappings)`);
    }
  }

  // ==========================================
  // 4. SEED MASTER SMS TEMPLATES (VIA CSV) - DIAGNOSTIC VERSION
  // ==========================================
  console.log("\n📱 Seeding Master SMS Templates from CSV...");

  // Search multiple locations for the file in case it was put in the wrong folder
  const possiblePaths = [
    path.join(__dirname, 'templates.csv'),
    path.join(process.cwd(), 'templates.csv'),
    path.join(__dirname, 'approved templates (4).xlsx - Sheet1.csv'),
    path.join(process.cwd(), 'approved templates (4).xlsx - Sheet1.csv')
  ];

  let actualCsvPath = "";
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      actualCsvPath = p;
      break;
    }
  }

  if (!actualCsvPath) {
    console.warn("⚠️ ERROR: Could not find templates.csv anywhere. Skipping SMS Templates.");
  } else {
    console.log(`✅ Found CSV file at: ${actualCsvPath}`);

    await new Promise<void>((resolve, reject) => {
      const results: any[] = [];
      fs.createReadStream(actualCsvPath)
        // 🟢 CRITICAL FIX: Explicitly set headers since CSV is missing them
        .pipe(csv({ headers: ['name', 'id', 'sender', 'category', 'content'] }))
        .on('data', (data) => results.push(data))
        .on('end', async () => {
          console.log(`📄 Parsed ${results.length} rows from CSV. Uploading...`);

          let successCount = 0;

          for (const row of results) {
            const name = row['name'] || '';
            const dltId = row['id'] || '';
            const senderId = row['sender'] || '';
            const category = row['category'] || '';
            const content = row['content'] || '';

            if (!name || !content) {
              console.log(`⚠️ SKIPPED ROW: Missing data -> Name: "${name}", Content: "${content}"`);
              continue;
            }

            const matches = content.match(/{#[a-zA-Z0-9_]+#}/g) || [];
            const variablesJson = JSON.stringify(matches);

            // 🟢 GET SMART MAPPINGS
            const defaultMappings = JSON.stringify(getDefaultSmsMappings(String(name).trim()));

            try {
              await prisma.master_sms_template.upsert({
                where: { name: String(name).trim() },
                update: {
                  content: String(content).trim(),
                  category: String(category).trim(),
                  sender_id: String(senderId).trim(),
                  dlt_id: String(dltId).trim(),
                  variables: variablesJson
                  // ❌ REMOVED the mappings line here
                },
                create: {
                  name: String(name).trim(),
                  content: String(content).trim(),
                  category: String(category).trim(),
                  sender_id: String(senderId).trim(),
                  dlt_id: String(dltId).trim(),
                  variables: variablesJson
                  // ❌ REMOVED the mappings line here
                }
              });
              successCount++;
            } catch (err: any) {

              console.error(`❌ Failed on template: ${name} - Error: ${err.message}`);
            }
          }
          console.log(`✅ Successfully seeded ${successCount} SMS templates into Database!`);
          resolve();
        })
        .on('error', (err) => reject(err));
    });
  }

  // ==========================================
  // 5. SEED SYSTEM SETTINGS (GLOBAL SMS KEYS)
  // ==========================================
  console.log("\n⚙️ Seeding System Settings (Global SMS Credentials)...");

  // 🔴 IMPORTANT: Replace these strings with your actual Kaleyra SID and API Key!
  const settings = [
    { key_name: "GLOBAL_KALEYRA_SID", key_value: "HXIN1698532611IN", description: "Master Kaleyra SID for SaaS" },
    { key_name: "GLOBAL_KALEYRA_API_KEY", key_value: "A5f4a1d29d952eb5c05c306af22f689cc", description: "Master Kaleyra API Key for SaaS" }
  ];

  for (const s of settings) {
    const exists = await prisma.system_settings.findFirst({ where: { key_name: s.key_name } });

    if (!exists) {
      await prisma.system_settings.create({
        data: {
          key_name: s.key_name,
          key_value: s.key_value,
          description: s.description
        }
      });
      console.log(`✅ Created System Setting: ${s.key_name}`);
    } else {
      await prisma.system_settings.update({
        where: { id: exists.id },
        data: {
          description: s.description
        }
      });
      console.log(`🔄 UPDATED System Setting: ${s.key_name} (Description only)`);
    }
  }

  console.log("\n🎉 Database Seed Completed Successfully!");
}

main()
  .catch((e) => {
    console.error("❌ Seed Error:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });


