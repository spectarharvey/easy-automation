import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

// Returns the authenticated user (fresh from DB, role re-verified), or null.
export async function getCurrentUser() {
    const cookieStore = await cookies();
    const userId = cookieStore.get("userId")?.value;
    if (!userId) return null;

    const user = await prisma.user.findUnique({
        where: { id: Number(userId) },
        select: { id: true, name: true, email: true, role: true, tenant_id: true }
    });
    return user;
}

// Throws if the user is a VIEWER or not logged in.
// Use this at the TOP of every mutating server action.
export async function requireWriteAccess() {
    const user = await getCurrentUser();
    if (!user) throw new Error("Not authenticated");
    if (user.role === "VIEWER" || user.role === "CUSTOMER") {
        throw new Error("Read-only access — this action is not permitted for your role.");
    }
    return user;
}

// Returns true if the current user can perform write actions.
// Use this in client components to hide buttons.
export async function canWrite(): Promise<boolean> {
    const user = await getCurrentUser();
    if (!user) return false;
    return user.role !== "VIEWER" && user.role !== "CUSTOMER";
}