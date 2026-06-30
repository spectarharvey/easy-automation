"use server";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";

export async function loginUser(formData: FormData) {
  // 1. Safe Retrieval: Fallback to empty string to prevent '.trim()' on null
  const emailInput = formData.get("email") as string | null;
  const passwordInput = formData.get("password") as string | null;

  // 2. Immediate Validation
  if (!emailInput || !passwordInput) {
    return { success: false, error: "Please provide both email and password." };
  }

  const email = emailInput.trim();
  const password = passwordInput;

  console.log("--- EASY-AUTOMATIONS Auth Started ---");
  console.log("Authenticating:", email);

  try {
    // 3. Database Lookup (Matches new 'model user' schema)
    const user = await prisma.user.findUnique({
      where: { email: email }
    });

    if (!user) {
      console.log("Auth Result: Identity not found.");
      return { success: false, error: "Invalid credentials." };
    }

    // 4. Plain Text Password Verification
    const isPasswordValid = password === user.password;
    console.log("Auth Result: Password valid:", isPasswordValid);

    if (!isPasswordValid) {
      return { success: false, error: "Invalid credentials." };
    }

    // 5. Establish Session
    const cookieStore = await cookies();
    
    cookieStore.set("userId", String(user.id), { 
      httpOnly: true, 
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24 // 24 Hours
    });
    
    cookieStore.set("userRole", user.role, { 
      httpOnly: true, 
      secure: process.env.NODE_ENV === "production" 
    });

    // Inject the tenant_id into the session cookie
    if (user.tenant_id) {
       cookieStore.set("tenantId", String(user.tenant_id), {
         httpOnly: true, 
         secure: process.env.NODE_ENV === "production",
         sameSite: "lax",
         maxAge: 60 * 60 * 24 
       });
    }

    // 6. Define Redirect Path based on Role
    // Only ADMIN and VIEWER get admin access; all others go to customer dashboard
    let path = "/dashboard"; // Default: customer portal

    if (user.role === "ADMIN" || user.role === "VIEWER") {
      path = "/admin/clients"; // Admin panel for Admins and Viewers
    }

    console.log(`--- Auth Successful: Routing ${user.role} to ${path} ---`);
    
    return { 
      success: true, 
      role: user.role, 
      path: path 
    };
    
  } catch (error) {
    console.error("CRITICAL AUTH ERROR:", error);
    return { success: false, error: "The authentication server is currently unresponsive." };
  }
}