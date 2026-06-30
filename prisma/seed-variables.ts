import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const variables = [
    // Client Details
    { master_key: "client_name", label: "Client Name", category: "Client Details", aliases: ["name", "client.name"], default_val: "Customer" },
    { master_key: "phone", label: "Client Phone", category: "Client Details", aliases: ["client_phone", "client.phone"] },
    { master_key: "email", label: "Client Email", category: "Client Details", aliases: ["client_email", "client.email"] },
    { master_key: "dob", label: "Date of Birth", category: "Client Details", aliases: ["birth_date", "date_of_birth"] },
    { master_key: "anniversary", label: "Anniversary", category: "Client Details", aliases: ["anniversary_date"] },
    { master_key: "total_points", label: "Reward Points", category: "Client Details", aliases: ["client.rewards", "reward_points"] },
    { master_key: "enquiry_date", label: "Enquiry Date", category: "Client Details", aliases: ["create_date", "enquiry.date"] },

    // Wallet Info
    { master_key: "wallet_amount", label: "Recharge / Credit Amount", category: "Wallet Info", aliases: ["credit_amount", "wallet.amount", "wallet.credit_amount"] },
    { master_key: "wallet_balance", label: "Current Wallet Balance", category: "Wallet Info", aliases: ["balance", "wallet.balance"] },

    // Package Info
    { master_key: "package_name", label: "Package Name", category: "Package Info", aliases: ["package", "package.name"] },
    { master_key: "package_price", label: "Package Price", category: "Package Info", aliases: ["price", "amount", "package.price"] },
    { master_key: "package_service", label: "Service Used", category: "Package Info", aliases: ["service_name", "package.service", "package.service_name"] },
    { master_key: "package_left", label: "Services Left", category: "Package Info", aliases: ["service_left", "package.left", "package.service_left"], default_val: "0" },
    { master_key: "package_expiry", label: "Package Expiry Date", category: "Package Info", aliases: ["expiry_date", "expiry", "package.expiry"] },
    { master_key: "enquiry", label: "Enquiry For Package", category: "Package Info", aliases: ["enquiry_details"] },

    // Membership Info
    { master_key: "membership_name", label: "Membership Name", category: "Membership Info", aliases: ["membership.name"] },
    { master_key: "membership_start_date", label: "Membership Start Date", category: "Membership Info", aliases: ["start_date", "new_membership", "membership.start_date"] },
    { master_key: "membership_expiry_date", label: "Membership Expiry Date", category: "Membership Info", aliases: ["expiry_date", "expiry", "membership.expiry_date", "package.expiry"] },
    { master_key: "end_date", label: "Membership End / Renewal Date", category: "Membership Info", aliases: ["renewal_date", "end.date"] },
    { master_key: "freeze_start", label: "Freeze Start Date", category: "Membership Info", aliases: [] },
    { master_key: "freeze_end", label: "Freeze End Date", category: "Membership Info", aliases: [] },
    { master_key: "membership_status", label: "Membership Status", category: "Membership Info", aliases: [] },
    { master_key: "discount_service", label: "Service Discount %", category: "Membership Info", aliases: ["service_discount"] },
    { master_key: "discount_product", label: "Product Discount %", category: "Membership Info", aliases: ["product_discount"] },
    { master_key: "discount_package", label: "Package Discount %", category: "Membership Info", aliases: ["package_discount", "discount.package"] },

    // Payment Info
    { master_key: "payment_date", label: "Payment Date", category: "Payment Info", aliases: ["bill_date", "invoice_date", "date", "bill.date", "invoice.date"] },
    { master_key: "paid_amount", label: "Amount Paid", category: "Payment Info", aliases: ["paid", "bill_amount", "invoice_amount", "amount", "invoice.amount", "bill.amount", "bill.paid_amount", "payment.paid"], default_val: "0" },
    { master_key: "due", label: "Remaining Balance (Due)", category: "Payment Info", aliases: ["pending", "pending_amount", "bill.pending_amount", "payment.due"], default_val: "0" },
    { master_key: "payment_method", label: "Payment Method / Mode", category: "Payment Info", aliases: ["payment_mode", "payment.method"] },
    { master_key: "advance_payment", label: "Advance Amount Paid", category: "Payment Info", aliases: ["advance.amount", "advance_amount"] },
    { master_key: "balance", label: "Balance Amount", category: "Payment Info", aliases: ["balance.amount", "balance_amount"] },
    { master_key: "price", label: "Price / Total Amount", category: "Payment Info", aliases: ["amount"] },

    // Appointment Info
    { master_key: "appointment_datetime", label: "Appt Date & Time (Combined)", category: "Appointment Info", aliases: ["appointment.datetime"] },
    { master_key: "appointment_date", label: "Appt Date (Only)", category: "Appointment Info", aliases: ["appointment.date", "appdate"] },
    { master_key: "appointment_time", label: "Appt Time (Only)", category: "Appointment Info", aliases: ["appointment.time"] },
    { master_key: "reminder_date", label: "Reminder Date", category: "Appointment Info", aliases: ["followup_date", "reminder.date"] },
    { master_key: "service_name", label: "Service Name", category: "Appointment Info", aliases: ["service.name", "appointment.service"] },
    { master_key: "appointment_status", label: "Status", category: "Appointment Info", aliases: [] },
    { master_key: "appointment_id", label: "Appointment/Confirmation ID", category: "Appointment Info", aliases: ["appointment.id"] },
    { master_key: "cancellation_reason", label: "Cancellation Reason", category: "Appointment Info", aliases: [] },

    // Staff / Provider Info
    { master_key: "staff_name", label: "Staff / Provider Name", category: "Staff / Provider Info", aliases: ["employee_name", "trainer_name", "staff.name"] },
    { master_key: "staff_phone", label: "Staff Phone Number", category: "Staff / Provider Info", aliases: [] },

    // Billing / Invoice
    { master_key: "invoice_number", label: "Bill / Invoice Number", category: "Billing / Invoice", aliases: ["invoice_no", "invoice.number"] },
    { master_key: "invoice_date", label: "Bill Date", category: "Billing / Invoice", aliases: ["bill_date", "bill.date"] },
    { master_key: "invoice_amount", label: "Bill Amount", category: "Billing / Invoice", aliases: ["bill_amount", "bill.amount"] },
    { master_key: "bill_type", label: "Bill Type / Description", category: "Billing / Invoice", aliases: ["bill.type"] },
    { master_key: "inv_link", label: "Invoice PDF Link", category: "Billing / Invoice", aliases: ["invoice_link", "bill_link", "link", "invoice.link", "bill.invoice_link", "inv_link"] },
    { master_key: "feedback_link", label: "Feedback Form Link", category: "Billing / Invoice", aliases: ["bill.feedback_link", "feedback.link"] },
    { master_key: "consent_link", label: "Consent Form Link", category: "Billing / Invoice", aliases: ["estimate_link", "consent_link", "estimate.link", "consent.link"] },

    // Job Card / Car Detailing
    { master_key: "jobcard_id", label: "Job Card ID", category: "Job Card / Car Detailing", aliases: ["jobcard.id"] },
    { master_key: "jobcard_date", label: "Job Card Date", category: "Job Card / Car Detailing", aliases: [] },
    { master_key: "jobcard_link", label: "Job Card Link", category: "Job Card / Car Detailing", aliases: ["jobcard.link"] },
    { master_key: "vehicle_number", label: "Vehicle Number", category: "Job Card / Car Detailing", aliases: ["vehicle.number"] },
    { master_key: "estimate_link", label: "Estimate PDF Link", category: "Job Card / Car Detailing", aliases: [] },
    { master_key: "delivery_date", label: "Expected Delivery Date", category: "Job Card / Car Detailing", aliases: ["delivery.date"] },
    { master_key: "jobcard_status", label: "Job Card Status", category: "Job Card / Car Detailing", aliases: ["jobcard.status"] },

    // Pet Clinic Info
    { master_key: "pet_name", label: "Pet Name", category: "Pet Clinic Info", aliases: ["pet.name"] },
    { master_key: "pet_breed", label: "Pet Breed", category: "Pet Clinic Info", aliases: [] },
    { master_key: "pet_age", label: "Pet Age", category: "Pet Clinic Info", aliases: [] },
    { master_key: "consultation_date", label: "Consultation Date", category: "Pet Clinic Info", aliases: ["consultation.date"] },
    { master_key: "date", label: "Dayboarding Date", category: "Pet Clinic Info", aliases: [] },
    { master_key: "pick_up", label: "Pick-up Date & Time", category: "Pet Clinic Info", aliases: ["dayboarding.pickup"] },
    { master_key: "drop_off", label: "Drop-off Date & Time", category: "Pet Clinic Info", aliases: ["dayboarding.dropoff"] },
    { master_key: "next_vaccination", label: "Next Vaccination Date", category: "Pet Clinic Info", aliases: [] },

    // Business Info
    { master_key: "business_name", label: "Business Name", category: "Business Info", aliases: ["bussiness_name", "system.name"] },
    { master_key: "business_phone", label: "Business Phone", category: "Business Info", aliases: ["system.phone"] },
    { master_key: "business_email", label: "Business Email", category: "Business Info", aliases: [] },
    { master_key: "business_address", label: "Address", category: "Business Info", aliases: [] },
    { master_key: "business_location", label: "Business Location / Maps Link", category: "Business Info", aliases: ["system.location"] },
    { master_key: "business_website", label: "Website / Booking Link", category: "Business Info", aliases: [] },
    { master_key: "branch", label: "Branch Name", category: "Business Info", aliases: ["branch_name"] },
    { master_key: "otp", label: "OTP", category: "Business Info", aliases: [] },

    // Reward Points Info
    { master_key: "earned_points", label: "Points Earned", category: "Reward Points Info", aliases: ["points.earned"] },
    { master_key: "used_points", label: "Points Redeemed/Used", category: "Reward Points Info", aliases: ["points.used"] },
    { master_key: "total_points_balance", label: "Total Points Balance", category: "Reward Points Info", aliases: ["total_points", "points.total"] },
    { master_key: "remaining_points", label: "Remaining Points Balance", category: "Reward Points Info", aliases: ["points.remaining"] },
    { master_key: "points_source", label: "Earned/Redeemed At (Source)", category: "Reward Points Info", aliases: ["earned_at", "redeemed_at", "points.source"] },

    // General Links
    { master_key: "link", label: "General Action Link", category: "General Links", aliases: [] },
    { master_key: "url", label: "Generic URL", category: "General Links", aliases: [] },

    // EMR & Reports
    { master_key: "report_date", label: "Report Date", category: "EMR & Reports", aliases: ["date", "emr.date"] },
    { master_key: "emr_link", label: "Report / Document Link", category: "EMR & Reports", aliases: ["link", "report", "emr.link"] },
    { master_key: "emr_link1", label: "Report Link 1", category: "EMR & Reports", aliases: ["emr.link1"] },
    { master_key: "emr_link2", label: "Report Link 2", category: "EMR & Reports", aliases: ["emr.link2"] },
    { master_key: "emr_link3", label: "Report Link 3", category: "EMR & Reports", aliases: ["emr.link3"] },

    // Fitness & Gym
    { master_key: "fitness_id", label: "Plan / Measurement ID", category: "Fitness & Gym", aliases: ["id"] },
    { master_key: "class_name", label: "Group Class Name", category: "Fitness & Gym", aliases: [] },

    // Marketing / Social
    { master_key: "review_link", label: "Google Review Link", category: "Marketing / Social", aliases: [] },
    { master_key: "facebook_link", label: "Facebook Page Link", category: "Marketing / Social", aliases: [] },
    { master_key: "instagram_link", label: "Instagram Page Link", category: "Marketing / Social", aliases: [] },
    { master_key: "app_download", label: "App Download Link", category: "Marketing / Social", aliases: [] },
  ];

  console.log("🌱 Seeding system_variables...");

  for (const v of variables) {
    await prisma.system_variables.upsert({
      where: { master_key: v.master_key },
      update: {
        label: v.label,
        category: v.category,
        aliases: JSON.stringify(v.aliases),
        default_val: v.default_val || null,
      },
      create: {
        master_key: v.master_key,
        label: v.label,
        category: v.category,
        aliases: JSON.stringify(v.aliases),
        default_val: v.default_val || null,
      },
    });
  }

  console.log("✅ Seeding completed!");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
