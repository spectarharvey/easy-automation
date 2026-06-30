"use server";
import { prisma } from "@/lib/prisma";
// import bcrypt from "bcryptjs";

export async function forceResetPasswords() {
  try {
    const plainPassword = "EasyK2026!";
    
    // This updates EVERY user with the role "CUSTOMER"
    const result = await prisma.user.updateMany({
      where: { role: "CUSTOMER" },
      data: { password: plainPassword }
    });

    return `✅ SUCCESS! Reset passwords for ${result.count} customers.`;
  } catch (error: any) {
    return `❌ Error: ${error.message}`;
  }
}