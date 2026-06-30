"use client";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Users, LogOut, UserCog, Briefcase, Search, X, Settings, Zap, ScrollText, BarChart3 } from "lucide-react";
import { logoutUser } from "@/app/actions/auth";
import { getAllClients } from "@/app/actions/client";

interface NavbarProps {
  role?: string;
}

// ── Quick-nav links shown in the dropdown for each client ─────────────────────
const CLIENT_QUICK_LINKS = [
  { label: "Settings", icon: Settings, path: "settings" },
  { label: "Automations", icon: Zap, path: "automation" },
  { label: "Logs", icon: ScrollText, path: "logs" },
  { label: "Reports", icon: BarChart3, path: "reports" },
];

export default function Navbar({ role = "admin" }: NavbarProps) {
  const router = useRouter();
  const pathname = usePathname();

  // ── Client search state ───────────────────────────────────────────────────
  const [allClients, setAllClients] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load clients once on mount (lightweight — just name + id)
  useEffect(() => {
    setIsLoading(true);
    getAllClients()
      .then((res) => {
        if (res.success) setAllClients(res.clients || []);
      })
      .catch(() => { })
      .finally(() => setIsLoading(false));
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setExpandedId(null);
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  // Filter by name or ID
  const filtered = searchQuery.trim()
    ? allClients.filter((c) =>
      (c.name ?? "").toLowerCase().includes(searchQuery.toLowerCase()) ||
      String(c.id).includes(searchQuery.trim())
    ).slice(0, 8)
    : allClients.slice(0, 6); // show top 6 when no query

  const handleSelect = (clientId: number, path: string) => {
    router.push(`/admin/clients/${clientId}/${path}`);
    setIsOpen(false);
    setSearchQuery("");
    setExpandedId(null);
  };

  const handleLogout = async () => {
    await logoutUser();
  };

  const isActive = (path: string) => pathname === path;

  return (
    <nav className="sticky top-0 z-50 bg-white/70 backdrop-blur-xl border-b border-slate-200/60 text-slate-900">
      <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between gap-4">

        {/* Logo */}
        <Link href="/admin/dashboard" className="flex items-center gap-2 flex-shrink-0">
          <div className="bg-blue-600 p-1.5 rounded-lg" />
          <span className="font-black text-sm uppercase tracking-tighter text-slate-900">
            Easy Automation <span className="text-blue-600">{role || "Admin"}</span>
          </span>
        </Link>

        {/* ── Client Search ─────────────────────────────────────────────────── */}
        <div className="flex-1 max-w-sm relative" ref={wrapperRef}>
          <div
            className={`flex items-center gap-2 bg-slate-50 border rounded-lg px-3 py-1.5 transition-all ${isOpen ? "border-blue-400 ring-2 ring-blue-100 bg-white" : "border-slate-200 hover:border-slate-300"
              }`}
          >
            <Search size={13} className="text-slate-400 flex-shrink-0" />
            <input
              ref={inputRef}
              type="text"
              placeholder="Search client..."
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setIsOpen(true); setExpandedId(null); }}
              onFocus={() => setIsOpen(true)}
              className="flex-1 bg-transparent outline-none text-[12px] text-slate-700 placeholder:text-slate-400 font-medium"
            />
            {searchQuery && (
              <button
                onClick={() => { setSearchQuery(""); inputRef.current?.focus(); }}
                className="text-slate-400 hover:text-slate-600"
              >
                <X size={12} />
              </button>
            )}
            {isLoading && (
              <div className="w-3 h-3 border-2 border-blue-400 border-t-transparent rounded-full animate-spin flex-shrink-0" />
            )}
          </div>

          {/* Dropdown */}
          {isOpen && (
            <div className="absolute top-full left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl z-[200] overflow-hidden">
              {/* Header */}
              <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                  {searchQuery ? `${filtered.length} result${filtered.length !== 1 ? "s" : ""}` : "Recent clients"}
                </span>
                <button onClick={() => { setIsOpen(false); setSearchQuery(""); }} className="text-slate-400 hover:text-slate-600">
                  <X size={12} />
                </button>
              </div>

              {filtered.length === 0 ? (
                <div className="px-4 py-6 text-center text-[12px] text-slate-400 italic">
                  No clients found for "{searchQuery}"
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  {filtered.map((client) => {
                    const isExpanded = expandedId === client.id;
                    return (
                      <div key={client.id} className="border-b border-slate-50 last:border-0">
                        {/* Client row */}
                        <div
                          className="flex items-center justify-between px-3 py-2.5 hover:bg-slate-50 cursor-pointer group transition-colors"
                          onClick={() => setExpandedId(isExpanded ? null : client.id)}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {/* Avatar */}
                            <div className="w-6 h-6 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white text-[9px] font-black flex-shrink-0">
                              {(client.name || "?")[0].toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <p className="text-[12px] font-bold text-slate-800 truncate leading-tight">
                                {client.name || "Unnamed"}
                              </p>
                              <p className="text-[10px] text-slate-400 font-mono">
                                #{client.id}
                                {client.email && (
                                  <span className="ml-1.5 text-slate-300">· {client.email}</span>
                                )}
                              </p>
                            </div>
                          </div>
                          {/* Expand chevron */}
                          <svg
                            className={`w-3.5 h-3.5 text-slate-400 transition-transform flex-shrink-0 ml-2 ${isExpanded ? "rotate-180" : ""}`}
                            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                          </svg>
                        </div>

                        {/* Quick-nav links (expanded) */}
                        {isExpanded && (
                          <div className="grid grid-cols-4 gap-1 px-3 pb-2.5 animate-in fade-in slide-in-from-top-1">
                            {CLIENT_QUICK_LINKS.map((link) => {
                              const Icon = link.icon;
                              const isCurrentPage = pathname?.includes(`/clients/${client.id}/${link.path}`);
                              return (
                                <button
                                  key={link.path}
                                  onClick={() => handleSelect(client.id, link.path)}
                                  className={`flex flex-col items-center gap-1 py-2 px-1 rounded-lg text-[10px] font-bold transition-all border ${isCurrentPage
                                    ? "bg-blue-50 text-blue-600 border-blue-200"
                                    : "bg-slate-50 text-slate-600 border-slate-100 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200"
                                    }`}
                                >
                                  <Icon size={13} />
                                  {link.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Footer hint */}
              <div className="px-3 py-1.5 border-t border-slate-100 bg-slate-50">
                <p className="text-[10px] text-slate-400 text-center">
                  Click a client to expand · select a section to navigate
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Right nav links */}
        <div className="flex items-center gap-1 flex-shrink-0">
          {(role === "admin" || role === "ADMIN") && (
            <>
              <Link
                href="/admin/clients"
                className={`px-4 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg flex items-center gap-2 transition-all ${isActive("/admin/clients") ? "bg-slate-100 text-blue-600" : "text-slate-400 hover:text-slate-900"
                  }`}
              >
                <Briefcase size={15} /> Clients
              </Link>
              <Link
                href="/admin/employees"
                className={`px-4 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg flex items-center gap-2 transition-all ${isActive("/admin/employees") ? "bg-slate-100 text-blue-600" : "text-slate-400 hover:text-slate-900"
                  }`}
              >
                <UserCog size={15} /> Employees
              </Link>
            </>
          )}
          <div className="w-px h-4 bg-slate-200 mx-3" />
          <button
            onClick={handleLogout}
            className="flex items-center gap-2 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-red-500 hover:bg-red-50 rounded-lg transition-colors"
          >
            <LogOut size={14} /> Exit
          </button>
        </div>

      </div>
    </nav>
  );
}