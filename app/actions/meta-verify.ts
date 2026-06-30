"use server";
import { requireWriteAccess } from "@/lib/auth-guard";

// ============================================================================
// 1. REQUEST OTP VIA SMS
// ============================================================================
export async function requestWhatsAppCode(phoneId: string, token: string) {
  await requireWriteAccess();
  try {
    console.log(`\n--- 📲 REQUESTING OTP FOR PHONE ID: ${phoneId} ---`);
    
    const response = await fetch(`https://graph.facebook.com/v18.0/${phoneId}/request_code`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        code_method: "SMS",
        language: "en_US" // 🟢 Meta prefers standard locale formats like en_US over just 'en'
      })
    });

    const data = await response.json();
    
    console.log("---------------- META API RESPONSE ----------------");
    console.log(`HTTP Status: ${response.status} ${response.statusText}`);
    console.log(JSON.stringify(data, null, 2));
    console.log("---------------------------------------------------\n");

    if (data.error) throw new Error(data.error.error_user_msg || data.error.message);
    
    return { success: true, data };
  } catch (error: any) {
    console.error("❌ OTP Request Failed:", error.message);
    return { success: false, error: error.message || "Failed to request code from Meta." };
  }
}

// ============================================================================
// 2. VERIFY OTP
// ============================================================================
export async function verifyWhatsAppCode(phoneId: string, token: string, otp: string) {
  await requireWriteAccess();
  try {
    console.log(`\n--- 🔐 VERIFYING OTP FOR PHONE ID: ${phoneId} ---`);

    const response = await fetch(`https://graph.facebook.com/v18.0/${phoneId}/verify_code`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ 
        messaging_product: "whatsapp",
        code: otp 
      })
    });

    const data = await response.json();

    console.log("---------------- META API RESPONSE ----------------");
    console.log(`HTTP Status: ${response.status} ${response.statusText}`);
    console.log(JSON.stringify(data, null, 2));
    console.log("---------------------------------------------------\n");

    if (data.error) throw new Error(data.error.error_user_msg || data.error.message);
    
    return { success: true, data };
  } catch (error: any) {
    console.error("❌ OTP Verification Failed:", error.message);
    return { success: false, error: error.message || "Failed to verify OTP with Meta." };
  }
}

// ============================================================================
// 3. ACTIVATE / REGISTER WA NUMBER
// ============================================================================
export async function registerWhatsAppNumber(phoneId: string, token: string, pin: string) {
  await requireWriteAccess();
  try {
    console.log(`\n--- ✅ REGISTERING NUMBER FOR PHONE ID: ${phoneId} ---`);

    const response = await fetch(`https://graph.facebook.com/v18.0/${phoneId}/register`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        pin: pin
      })
    });

    const data = await response.json();

    console.log("---------------- META API RESPONSE ----------------");
    console.log(`HTTP Status: ${response.status} ${response.statusText}`);
    console.log(JSON.stringify(data, null, 2));
    console.log("---------------------------------------------------\n");

    if (data.error) throw new Error(data.error.error_user_msg || data.error.message);
    
    return { success: true, data };
  } catch (error: any) {
    console.error("❌ Number Registration Failed:", error.message);
    return { success: false, error: error.message || "Failed to register number with Meta." };
  }
}