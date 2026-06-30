"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export async function logout() {
  const cookieStore = await cookies();
  
  // Destroy the cookies by setting them to empty and expired
  cookieStore.delete("userId");
  cookieStore.delete("userRole");
  cookieStore.delete("auth_role"); // Matches your layout check
  
  redirect("/login");
}