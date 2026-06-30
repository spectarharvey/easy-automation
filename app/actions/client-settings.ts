"use server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth-guard";

export async function updateClientPassword(formData: FormData) {
  try {
    // authenticate only — any logged-in user may change THEIR OWN password
    const currentUser = await getCurrentUser();
    if (!currentUser) return { success: false, error: "Not authenticated." };

    const oldPassword = formData.get("oldPassword") as string;
    const newPassword = formData.get("newPassword") as string;
    if (!oldPassword || !newPassword) return { success: false, error: "All fields required." };
    if (newPassword.length < 6) return { success: false, error: "New password must be at least 6 characters." };

    const user = await prisma.user.findUnique({ where: { id: currentUser.id } });
    if (!user) return { success: false, error: "User not found." };

    // Verify old password (plain text)
    if (oldPassword !== user.password) {
      return { success: false, error: "Incorrect current password." };
    }

    await prisma.user.update({
      where: { id: currentUser.id },
      data: { password: newPassword },
    });

    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to update password." };
  }
}

export async function getCurrentTenantId() {
  const cookieStore = await cookies();
  return cookieStore.get("tenantId")?.value || null;
}

export async function getCurrentTenantConfig() {
  try {
    const cookieStore = await cookies();
    const id = parseInt(cookieStore.get("tenantId")?.value || "");
    if (!id) return null;
    return await prisma.tenant.findUnique({
      where: { id },
      select: {
        brevo_api_key: true,
        wa_unofficial_status: true,
        kaleyra_sid: true,
      },
    });
  } catch {
    return null;
  }
}