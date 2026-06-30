import { cookies } from "next/headers";
import Navbar from "@/components/Navbar";
import { redirect } from "next/navigation";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const role = cookieStore.get("userRole")?.value; // Use the cookie from login.ts

  return (
    <section className="min-h-screen bg-slate-50">
      {/* Pass the role to Navbar. Convert ADMIN to lowercase for your component */}
      <Navbar role={role?.toLowerCase()} />
      <main>{children}</main>
    </section>
  );
}