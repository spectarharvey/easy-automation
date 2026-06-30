"use server";
import { prisma } from "../../lib/prisma";

export async function generateClientLogins() {
  try {
    const clients = await prisma.client.findMany({
      where: { active: 1, email: { not: null } }
    });

    const defaultPasswordText = "EasyK2026!";
    const generatedAccounts = [];

    for (const client of clients) {
      const existingUser = await prisma.user.findUnique({
        where: { email: client.email! }
      });

      if (existingUser) {
        // 🔄 Reset existing user's password
        await prisma.user.update({
          where: { email: client.email! },
          data: { password: defaultPasswordText }
        });
      } else {
        // 🆕 Create new user
        await prisma.user.create({
          data: {
            name: client.name || "Valued Client",
            email: client.email!,
            password: defaultPasswordText,
            role: "CUSTOMER",
            tenant_id: client.id,
            phone: client.cont
          }
        });
      }

      generatedAccounts.push({ email: client.email, password: defaultPasswordText });
    }

    return { 
      success: true, 
      message: `Processed ${generatedAccounts.length} client accounts.`, 
      accounts: generatedAccounts 
    };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}