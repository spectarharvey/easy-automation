"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  Loader2, Search, ChevronLeft, History, RefreshCw,
  MessageSquare, QrCode, MessageCircle, Mail, CheckCircle, XCircle
} from "lucide-react";
import { toast, Toaster } from "sonner";
import { getClientLogsForCurrentTenant } from "@/app/actions/client-logs";

const channelFilters = [
  { value: "ALL", label: "All Channels" },
  { value: "OFFICIAL", label: "Official WA", icon: MessageSquare, color: "emerald" },
  { value: "UNOFFICIAL", label: "Unofficial WA", icon: QrCode, color: "blue" },
  { value: "SMS", label: "SMS", icon: MessageCircle, color: "sky" },
  { value: "EMAIL", label: "Email", icon: Mail, color: "indigo" },
];

export default function ClientLogsPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<string>("ALL");
  const today = new Date().toISOString().split("T")[0];
  const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const [fromDate, setFromDate] = useState(lastWeek);
  const [toDate, setToDate] = useState(today);
  const [searchTerm, setSearchTerm] = useState("");

  const loadLogs = async () => {
    setLoading(true);
    const res = await getClientLogsForCurrentTenant({
      channel: channel as any,
      fromDate,
      toDate,
      search: searchTerm.trim() || undefined,
      limit: 500,
    });
    if (res.success) setLogs(res.logs);
    else toast.error(res.error || "Failed to load logs.");
    setLoading(false);
  };

  useEffect(() => { loadLogs(); }, [channel, fromDate, toDate]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadLogs();
  };

  const parseChannel = (status: string) => {
    if (!status) return { label: "—", color: "bg-slate-100 text-slate-600" };
    if (status.startsWith("[O-WA]")) return { label: "Official WA", color: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    if (status.startsWith("[U-WA]")) return { label: "Unofficial WA", color: "bg-blue-50 text-blue-700 border-blue-200" };
    if (status.startsWith("[SMS]")) return { label: "SMS", color: "bg-sky-50 text-sky-700 border-sky-200" };
    if (status.startsWith("[EMAIL]")) return { label: "Email", color: "bg-indigo-50 text-indigo-700 border-indigo-200" };
    return { label: "Other", color: "bg-slate-100 text-slate-600 border-slate-200" };
  };

  const parseStatus = (status: string) => {
    const text = (status || "").replace(/^\[.*?\]\s*/, "").trim();
    const lower = text.toLowerCase();
    if (lower.includes("fail") || lower.includes("error")) return { ok: false, text };
    return { ok: true, text: text || "Sent" };
  };

  // 🟢 recipient phone — server action may return it as `phone` or `recipient`.
  // Falls back to "—" until the number is present on the row.
  const getPhone = (log: any): string => {
    const raw = log.phone || log.recipient || log.to || "";
    if (!raw) return "—";
    const digits = String(raw).replace(/\D/g, "");
    if (!digits) return "—";
    // WhatsApp privacy LIDs are 14+ digits — mask them instead of showing a fake number
    if (digits.length >= 14) return `Hidden · #${digits.slice(-6)}`;
    return `+${digits}`;
  };

  const fmtTime = (d: any) => {
    if (!d) return "—";
    return new Date(d).toLocaleString("en-IN", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true,
    });
  };

  const summary = useMemo(() => ({
    total: logs.length,
    sent: logs.filter(l => !parseStatus(l.status).text.toLowerCase().match(/fail|error/)).length,
    failed: logs.filter(l => parseStatus(l.status).text.toLowerCase().match(/fail|error/)).length,
  }), [logs]);

  return (
    <main className="min-h-screen bg-[#f8fafc] w-full pb-20">
      <Toaster position="top-center" richColors />
      <div className="w-full px-4 sm:px-6 lg:px-8 py-8">

        <nav className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-widest text-slate-400 mb-6">
          <Link href="/dashboard" className="hover:text-indigo-600 flex items-center gap-1 transition-colors">
            <ChevronLeft size={16} /> Dashboard
          </Link>
          <span>/</span>
          <span className="text-slate-900 font-black">Message Logs</span>
        </nav>

        <header className="mb-6 flex flex-col xl:flex-row xl:justify-between xl:items-end gap-6">
          <div>
            <h1 className="text-3xl font-black text-slate-900 uppercase tracking-tight flex items-center gap-3">
              <History size={28} className="text-indigo-600" /> Message Logs
            </h1>
            <p className="text-[13px] text-slate-500 mt-2 font-medium">
              Every message sent through your automations and campaigns.
            </p>
          </div>
          <button
            onClick={loadLogs}
            disabled={loading}
            className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50 text-[13px] font-bold px-5 py-2 rounded-lg shadow-sm uppercase tracking-widest flex items-center gap-2 h-[38px]"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </header>

        {/* Summary */}
        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="bg-white border border-slate-200 rounded-lg p-4 shadow-sm">
            <div className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Total Logs</div>
            <div className="text-2xl font-black text-slate-800 mt-1">{summary.total}</div>
          </div>
          <div className="bg-emerald-50 border border-emerald-100 rounded-lg p-4 shadow-sm">
            <div className="text-[11px] font-black text-emerald-600 uppercase tracking-widest">Sent / Delivered</div>
            <div className="text-2xl font-black text-emerald-700 mt-1">{summary.sent}</div>
          </div>
          <div className="bg-red-50 border border-red-100 rounded-lg p-4 shadow-sm">
            <div className="text-[11px] font-black text-red-600 uppercase tracking-widest">Failed</div>
            <div className="text-2xl font-black text-red-700 mt-1">{summary.failed}</div>
          </div>
        </div>

        {/* Filters */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 mb-6 shadow-sm">
          <div className="flex flex-wrap gap-3 items-center">

            <div className="flex flex-wrap items-center gap-2">
              {channelFilters.map(c => (
                <button
                  key={c.value}
                  onClick={() => setChannel(c.value)}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-[12px] font-bold transition-all border
                    ${channel === c.value
                      ? "bg-indigo-600 border-indigo-600 text-white shadow-sm"
                      : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"}`}
                >
                  {c.icon && <c.icon size={12} />} {c.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">From</span>
              <input
                type="date"
                value={fromDate}
                onChange={e => setFromDate(e.target.value)}
                className="text-[12px] border border-slate-300 rounded px-2 py-1.5 outline-none focus:border-indigo-500"
              />
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">To</span>
              <input
                type="date"
                value={toDate}
                onChange={e => setToDate(e.target.value)}
                className="text-[12px] border border-slate-300 rounded px-2 py-1.5 outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <form onSubmit={handleSearch} className="mt-3 flex gap-2">
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded px-3 py-2 flex-1">
              <Search size={14} className="text-slate-400" />
              <input
                type="text"
                placeholder="Search by event, template, phone, or status..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="bg-transparent outline-none text-[13px] w-full text-slate-700"
              />
            </div>
            <button
              type="submit"
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold px-4 py-2 rounded uppercase tracking-wider"
            >
              Search
            </button>
          </form>
        </div>

        {/* Table */}
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-black uppercase tracking-widest text-slate-400">
                  <th className="px-4 py-3">#</th>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Event</th>
                  <th className="px-4 py-3">Template</th>
                  <th className="px-4 py-3">Phone</th>
                  <th className="px-4 py-3">Channel</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="text-[13px]">
                {loading ? (
                  <tr><td colSpan={7} className="py-20 text-center text-slate-400">
                    <Loader2 className="animate-spin mx-auto text-indigo-500 mb-2" size={28} /> Loading logs...
                  </td></tr>
                ) : logs.length === 0 ? (
                  <tr><td colSpan={7} className="py-16 text-center text-slate-400">
                    No logs match the current filters.
                  </td></tr>
                ) : logs.map((log, idx) => {
                  const ch = parseChannel(log.status);
                  const st = parseStatus(log.status);
                  const phone = getPhone(log);
                  const isHidden = phone.startsWith("Hidden");
                  return (
                    <tr key={log.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 text-slate-400 font-mono text-[11px]">{idx + 1}</td>
                      <td className="px-4 py-3 text-slate-600 font-medium whitespace-nowrap">{fmtTime(log.created_at)}</td>
                      <td className="px-4 py-3 text-slate-800 font-bold">{log.event_type}</td>
                      <td className="px-4 py-3 text-slate-500 font-mono text-[12px]">{log.template_name}</td>
                      <td className={`px-4 py-3 font-mono text-[12px] whitespace-nowrap ${isHidden ? "text-amber-600" : "text-slate-600"}`}>
                        {phone}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded border ${ch.color}`}>
                          {ch.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {st.ok ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-bold text-[12px]">
                            <CheckCircle size={12} /> {st.text}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-600 font-bold text-[12px]">
                            <XCircle size={12} /> {st.text}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}