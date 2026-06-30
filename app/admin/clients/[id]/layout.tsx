"use client";
import Link from "next/link";
import { usePathname, useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Settings, Zap, ScrollText, BarChart3, Users, ChevronLeft } from "lucide-react";
import { getClientIndustry } from "../../../actions/automation-logic";
import { getAllClients } from "../../../actions/client";

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const params = useParams();
  const clientId = params?.id;

  // ── Client name state ─────────────────────────────────────────────────────
  const [clientName, setClientName] = useState<string>("");

  useEffect(() => {
    if (!clientId) return;
    // Fetch client name from the clients list and match by ID
    getAllClients().then((res) => {
      if (res.success && res.clients) {
        const match = res.clients.find(
          (c: any) => String(c.id) === String(clientId)
        );
        if (match?.name) setClientName(match.name);
      }
    }).catch(() => { });
  }, [clientId]);

  const navLinks = [
    { name: "Settings", href: `/admin/clients/${clientId}/settings`, icon: Settings },
    { name: "Automations", href: `/admin/clients/${clientId}/automation`, icon: Zap },
    { name: "Logs", href: `/admin/clients/${clientId}/logs`, icon: ScrollText },
    { name: "Reports", href: `/admin/clients/${clientId}/reports`, icon: BarChart3 },
    { name: "Clients & Walkins", href: `/admin/clients/${clientId}/client_reports`, icon: Users },
  ];

  return (
    <div className="min-h-screen bg-[#f8fafc] w-full flex flex-col">
      {/* SUB-NAVIGATION BAR */}
      <div className="bg-white border-b border-slate-200 shadow-sm mb-6">
        <div className="px-6 md:px-10 max-w-[1600px] mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-4">

          {/* Back Button & Breadcrumb */}
          <div className="flex items-center gap-3 py-3 sm:py-0">
            <Link
              href="/admin/clients"
              className="text-slate-400 hover:text-indigo-600 transition-colors flex items-center justify-center bg-slate-50 hover:bg-indigo-50 w-8 h-8 rounded-md border border-slate-200"
              title="Back to All Clients"
            >
              <ChevronLeft size={18} />
            </Link>

            <div className="h-6 w-px bg-slate-200 hidden sm:block" />

            {/* Client ID */}
            <span className="text-xs font-black text-slate-400 uppercase tracking-widest hidden sm:block whitespace-nowrap">
              Client <span className="text-indigo-500">#{clientId}</span> Workspace
            </span>

            {/* ── Client name pill — appears once loaded ── */}
            {clientName && (
              <>
                <div className="h-4 w-px bg-slate-200 hidden sm:block" />
                <span className="hidden sm:flex items-center gap-1.5 text-[12px] font-bold text-slate-700 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-full max-w-[280px] truncate">
                  {clientName}
                </span>
              </>
            )}
          </div>

          {/* Navigation Links */}
          <nav className="flex items-center overflow-x-auto hide-scrollbar gap-1 sm:gap-2 pb-2 sm:pb-0 pt-2 sm:pt-0">
            {navLinks.map((link) => {
              const isActive = pathname?.includes(link.href);
              const Icon = link.icon;
              return (
                <Link
                  key={link.name}
                  href={link.href}
                  className={`flex items-center gap-2 px-3 sm:px-4 py-3 sm:py-4 text-[12px] font-bold uppercase tracking-wider whitespace-nowrap transition-all border-b-[3px] ${isActive
                    ? "text-indigo-600 border-indigo-600 bg-indigo-50/50"
                    : "text-slate-500 border-transparent hover:text-slate-800 hover:bg-slate-50"
                    }`}
                >
                  <Icon size={14} className={isActive ? "text-indigo-600" : "text-slate-400"} />
                  {link.name}
                </Link>
              );
            })}
          </nav>

        </div>
      </div>

      {/* PAGE CONTENT */}
      <div className="flex-1 max-w-[1600px] mx-auto w-full">
        {children}
      </div>
    </div>
  );
}