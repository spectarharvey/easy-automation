import "./globals.css"; // 🔹 This MUST be here
import { cookies } from "next/headers";
import Navbar from "@/components/Navbar";

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // 1. Access the cookies on the server
  const cookieStore = await cookies();
  const userId = cookieStore.get("userId")?.value;
  const userRole = cookieStore.get("userRole")?.value;

  // 2. Define if the user is logged in
  const isLoggedIn = !!userId;

  return (
    <html lang="en">
      <body className="antialiased bg-slate-50">
        
        {children}
      </body>
    </html>
  );
}