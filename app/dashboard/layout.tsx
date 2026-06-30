import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { LogOut, User, MessageSquare, Megaphone, Zap, Settings, History } from "lucide-react";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { logoutUser } from "@/app/actions/auth";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const tenantIdCookie = cookieStore.get("tenantId")?.value;
  const userRoleCookie = cookieStore.get("userRole")?.value;
  const userIdCookie = cookieStore.get("userId")?.value;

  // Allow all non-admin roles: CUSTOMER, EMPLOYEE, EASY_TEAM
  const adminRoles = ["ADMIN", "VIEWER"];
  if (!tenantIdCookie || !userIdCookie || (userRoleCookie && adminRoles.includes(userRoleCookie))) {
    redirect("/login");
  }

  const user = await prisma.user.findUnique({
    where: { id: parseInt(userIdCookie) },
    include: { tenant: true }
  });

  // 🟢 Fetch the matching client row so we can show client.name (the admin-directory name).
  // ASSUMPTION: client is linked to the user by email. If your real link is different
  // (phone = client.cont, or client.id = tenant.id), change ONLY the `where` below.
  const client = user?.email
    ? await prisma.client.findFirst({ where: { email: user.email } })
    : null;

  return (
    // 🟢 True Full Screen & Authentic Dark Theme Background
    <div className="h-screen w-full bg-[#111b21] flex flex-col overflow-hidden font-sans">

      {/* 🟢 TOP NAVIGATION BAR (Blends into the dark theme) */}
      <nav className="bg-[#1c2b33] border-b border-[#222e35] px-6 py-2.5 flex justify-between items-center shrink-0 z-20">
        <div className="font-bold text-[#e9edef] tracking-wide flex items-center gap-2">
          <div className="w-8 h-8 bg-[#00a884] rounded-full flex items-center justify-center text-[#111b21] font-bold text-sm">
            {(client?.name || user?.tenant?.business_name)?.charAt(0).toUpperCase() || "B"}
          </div>
          <span className="text-[15px]">{client?.name || "My Business"} <span className="text-[#00a884] text-xs ml-1">✓</span></span>
        </div>

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 text-[13px] text-[#e9edef] font-medium bg-[#2a3942] px-3 py-1.5 rounded-full border border-[#222e35]">
            <User size={14} className="text-[#00a884]" />
            {client?.name || "Client"}
          </div>

          <form action={logoutUser}>
            <button
              type="submit"
              className="text-[#8696a0] hover:text-[#f15c6d] transition-colors font-medium text-[13px] flex items-center gap-1.5"
              title="Log out"
            >
              <LogOut size={14} /> <span className="hidden sm:inline">Logout</span>
            </button>
          </form>
        </div>
      </nav>

      <div className="flex flex-1 overflow-hidden">
        {/* 🟢 NEW SIDEBAR FOR CLIENTS */}
        <aside className="w-60 bg-[#1c2b33] border-r border-[#222e35] flex flex-col shrink-0 z-10">
          <nav className="flex-1 px-3 py-4 space-y-1.5 overflow-y-auto">
            <Link href="/dashboard" className="flex items-center gap-3 px-3 py-3 rounded-lg text-[13.5px] font-bold transition-colors bg-[#2a3942] text-[#e9edef] hover:bg-[#374045]">
              <MessageSquare size={16} className="text-[#00a884]" />
              Live Chat
            </Link>
            <Link href="/dashboard/campaigns" className="flex items-center gap-3 px-3 py-3 rounded-lg text-[13.5px] font-bold transition-colors text-[#8696a0] hover:bg-[#2a3942] hover:text-[#e9edef]">
              <Megaphone size={16} />
              Bulk Campaigns
            </Link>
            <Link href="/dashboard/automations" className="flex items-center gap-3 px-3 py-3 rounded-lg text-[13.5px] font-bold transition-colors text-[#8696a0] hover:bg-[#2a3942] hover:text-[#e9edef]">
              <Zap size={16} />
              Automations
            </Link>
            <Link href="/dashboard/logs" className="flex items-center gap-3 px-3 py-3 rounded-lg text-[13.5px] font-bold transition-colors text-[#8696a0] hover:bg-[#2a3942] hover:text-[#e9edef]">
              <History size={16} />
              Logs
            </Link>
          </nav>
          <div className="p-3 border-t border-[#222e35]">
            <Link href="/dashboard/settings" className="flex items-center gap-3 px-3 py-3 rounded-lg text-[13.5px] font-bold transition-colors text-[#8696a0] hover:bg-[#2a3942] hover:text-[#e9edef]">
              <Settings size={16} />
              Account Settings
            </Link>
          </div>
        </aside>

        {/* 🟢 MAIN DASHBOARD CONTENT */}
        <main className="flex-1 w-full flex flex-col relative overflow-y-auto bg-[#0b141a]">
          {children}
        </main>
      </div>

    </div>
  );
}