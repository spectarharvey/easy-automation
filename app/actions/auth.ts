"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export async function logoutUser() {
  const cookieStore = await cookies();
  cookieStore.delete("userId");
  cookieStore.delete("userRole");
  cookieStore.delete("tenantId");
  redirect("/login");
}

import { canWrite } from "@/lib/auth-guard";
export async function checkWriteAccess() {
  return await canWrite();
}