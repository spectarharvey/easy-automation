"use client";

import { useEffect, useState, useMemo } from "react";
import { getAllMessageLogs, resendEventAction } from "../../actions/whatsapp-actions";
import {
  History as HistoryIcon, Search, ArrowLeft,
  MessageSquare, User, Building2, Calendar,
  CheckCircle2, XCircle, AlertCircle, Loader2,
  ExternalLink, Phone, RotateCcw, RefreshCw,
  MessageCircle, Mail, Smartphone, ChevronDown, ChevronUp,
  AlertTriangle, Clock, Info, FileText, Activity
} from "lucide-react";
import Link from "next/link";
import { toast, Toaster } from "sonner";

// ─── Helpers ────────────────────────────────────────────────────────────────

const hasMissingVariables = (text: string) => {
  if (!text) return false;
  return (
    text.includes("N/A") ||
    text.includes("undefined") ||
    text.includes("  ") ||
    text.includes("{{") ||
    text.includes("{#")
  );
};

const formatDateTime = (dateString: string) => {
  if (!dateString) return "—";
  const date = new Date(dateString);
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
};

const safeParse = (str: any) => {
  if (!str) return {};
  if (typeof str === 'object') return str;
  try { return JSON.parse(str); } catch { return {}; }
};

// ─── Channel Pill Component ──────────────────────────────────────────────────

function ChannelPill({ label, status, icon }: { label: string; status: string; icon: React.ReactNode }) {
  const styles: Record<string, string> = {
    success: "bg-emerald-100 text-emerald-700 border-emerald-300 shadow-sm",
    failed: "bg-red-100 text-red-700 border-red-300 shadow-sm",
    skipped: "bg-amber-50 text-amber-600 border-amber-200",
    idle: "bg-slate-100 text-slate-400 border-slate-200 opacity-60",
  };

  const icons: Record<string, React.ReactNode> = {
    success: <CheckCircle2 size={10} />,
    failed: <XCircle size={10} />,
    skipped: <AlertCircle size={10} />,
    idle: null,
  };

  const s = styles[status] || styles.idle;
  const ic = icons[status] ?? null;

  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-black uppercase tracking-wider transition-all ${s}`}>
      {icon}
      {label}
      {ic && <span className="ml-0.5">{ic}</span>}
    </span>
  );
}

// ─── Status Banner Component ─────────────────────────────────────────────────

function StatusBanner({ channel, msg, type }: { channel: string, msg: string, type: 'error' | 'skip' }) {
  const isError = type === 'error';
  return (
    <div className={`flex items-start gap-2 px-3 py-2 rounded-lg border text-[11px] font-medium leading-snug w-full ${isError ? 'bg-red-50 border-red-100 text-red-700' : 'bg-amber-50/50 border-amber-100 text-amber-700'}`}>
      {isError ? <XCircle size={14} className="text-red-500 shrink-0 mt-0.5" /> : <Info size={14} className="text-amber-500 shrink-0 mt-0.5" />}
      <div>
        <span className="font-black uppercase tracking-widest text-[9px] block mb-0.5 opacity-80">{channel} {isError ? 'Failed' : 'Skipped'}</span>
        {msg}
      </div>
    </div>
  );
}

// ─── Log Card Component ──────────────────────────────────────────────────────

function LogCard({ eventGroup, onResend, isResending }: { eventGroup: any; onResend: (id: number) => void; isResending: boolean }) {
  const [expanded, setExpanded] = useState(false);

  const isValidContent = eventGroup.content && eventGroup.content !== "null" && eventGroup.content !== "undefined" && eventGroup.content !== "{}";

  const missingContent = isValidContent ? hasMissingVariables(String(eventGroup.content)) : false;
  const missingVars = Object.values(eventGroup.variables || {}).some(v => hasMissingVariables(String(v)));
  const missing = missingContent || missingVars;

  const statuses = Object.values(eventGroup.channels).map((c: any) => c.status);
  const isSuccess = statuses.includes('success');
  const isFailed = statuses.includes('failed');
  const isCompletelySkipped = statuses.every((s: any) => s === 'skipped' || s === 'idle');

  const borderClass = missing ? "border-amber-300" : isFailed ? "border-red-200" : isSuccess ? "border-emerald-200" : "border-slate-200";
  const accentClass = missing ? "bg-amber-400" : isFailed ? "bg-red-400" : isSuccess ? "bg-emerald-400" : "bg-slate-300";

  const hasVariables = eventGroup.variables && Object.keys(eventGroup.variables).length > 0;
  const hasRawData = eventGroup.raw_data && Object.keys(eventGroup.raw_data).length > 0;

  const isLongContent = (isValidContent && eventGroup.content.length > 150) || (hasVariables && Object.keys(eventGroup.variables).length > 4) || (!isValidContent && !hasVariables && hasRawData);

  return (
    <div className={`bg-white rounded-xl border ${borderClass} overflow-hidden shadow-sm hover:shadow-md transition-all`}>
      <div className="flex">
        <div className={`w-1.5 shrink-0 ${accentClass}`} />

        <div className="flex-1 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3 mb-3">
            <div className="flex items-start gap-5 min-w-0">
              <div className="min-w-0">
                <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Business</p>
                <Link href={`/admin/clients/${eventGroup.client_id}/logs`} className="font-bold text-slate-800 text-[13px] hover:text-blue-600 transition-colors hover:underline truncate block">
                  {eventGroup.business_name}
                </Link>
                <span className="text-[10px] font-mono text-slate-400">#{eventGroup.client_id}</span>
              </div>

              <div className="h-8 w-px bg-slate-200 self-center shrink-0" />

              <div className="min-w-0">
                <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Customer</p>
                <p className="font-bold text-slate-700 text-[13px] flex items-center gap-1.5">
                  <Phone size={12} className="text-slate-400 shrink-0" />
                  {eventGroup.customer_phone}
                </p>
              </div>
            </div>

            <div className="flex flex-col items-end gap-1.5 shrink-0">
              <span className="px-2.5 py-1 bg-slate-900 text-white text-[10px] font-black rounded uppercase tracking-widest shadow-sm">
                {eventGroup.event_type?.replace(/_/g, " ")}
              </span>
              <span className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                <Clock size={11} /> {formatDateTime(eventGroup.created_at)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-4">
            <ChannelPill label="O-WA" status={eventGroup.channels.OWA.status} icon={<MessageCircle size={10} />} />
            <ChannelPill label="U-WA" status={eventGroup.channels.UWA.status} icon={<MessageCircle size={10} />} />
            <ChannelPill label="Mail" status={eventGroup.channels.MAIL.status} icon={<Mail size={10} />} />
            <ChannelPill label="SMS" status={eventGroup.channels.SMS.status} icon={<Smartphone size={10} />} />

            {missing && (
              <span className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[9px] font-black uppercase tracking-wider bg-amber-100 text-amber-700 border-amber-300 animate-pulse shadow-sm">
                <AlertTriangle size={10} /> Missing Variables
              </span>
            )}
          </div>

          <div className="flex flex-col gap-1.5 mb-4">
            {Object.entries(eventGroup.channels).map(([key, data]: any) => {
              if (data.status === 'failed') return <StatusBanner key={key} channel={key} msg={data.raw} type="error" />;
              if (data.status === 'skipped') return <StatusBanner key={key} channel={key} msg={data.raw} type="skip" />;
              return null;
            })}
          </div>

          {(isValidContent || hasVariables || eventGroup.template_name || hasRawData) ? (
            <div>
              <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1.5 flex items-center gap-1">
                <FileText size={10} /> Message Data & Templates
              </p>

              <div className={`relative p-3.5 rounded-lg text-[12px] leading-relaxed font-medium border ${missing ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-slate-50 text-slate-700 border-slate-200 shadow-inner"} ${!expanded ? "max-h-[140px] overflow-hidden" : ""}`}>

                {eventGroup.template_name && (
                  <div className="mb-3 pb-3 border-b border-slate-200/70 flex items-center gap-2">
                    <span className="text-[9px] font-black text-slate-500 uppercase tracking-wider">Template Sent:</span>
                    <span className="bg-white px-2 py-0.5 rounded border border-slate-200 text-blue-600 font-bold text-[11px] shadow-sm tracking-wide">
                      {eventGroup.template_name}
                    </span>
                  </div>
                )}

                {isValidContent && (
                  <pre className="whitespace-pre-wrap font-sans text-[12px] mb-3">{eventGroup.content}</pre>
                )}

                {hasVariables && (
                  <div className="bg-white p-2.5 rounded-lg border border-slate-100 shadow-sm mt-2">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-2">Payload Variables:</span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                      {Object.entries(eventGroup.variables).map(([k, v]) => (
                        <div key={k} className="flex items-start gap-1.5 text-[11px] font-mono">
                          <span className="text-slate-500 font-bold shrink-0">{k}:</span>
                          <span className={`break-all ${hasMissingVariables(String(v)) ? 'text-amber-600 font-bold' : 'text-emerald-600'}`}>{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!isValidContent && !hasVariables && hasRawData && (
                  <div className="bg-white p-2.5 rounded-lg border border-slate-100 shadow-sm mt-2">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-2">Raw Event Payload:</span>
                    <pre className="whitespace-pre-wrap font-mono text-[10px] text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200 shadow-inner overflow-x-auto">
                      {JSON.stringify(eventGroup.raw_data, null, 2)}
                    </pre>
                  </div>
                )}

                {!expanded && isLongContent && (
                  <div className={`absolute bottom-0 left-0 right-0 h-12 ${missing ? "bg-gradient-to-t from-amber-50" : "bg-gradient-to-t from-slate-50"}`} />
                )}
              </div>

              {isLongContent && (
                <button onClick={() => setExpanded(!expanded)} className="mt-2 text-[10px] font-black uppercase tracking-widest text-blue-500 hover:text-blue-700 flex items-center gap-1 transition-colors">
                  {expanded ? <><ChevronUp size={12} /> Show less</> : <><ChevronDown size={12} /> Read Full Data</>}
                </button>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-100 text-[12px] italic text-slate-400 flex items-center gap-2">
              <AlertCircle size={14} /> No message content or templates were captured for this event.
            </div>
          )}

          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between flex-wrap gap-3">
            <span className="text-[10px] font-mono font-bold text-slate-400 bg-slate-100 px-2 py-1 rounded border border-slate-200">
              Event ID: {eventGroup.event_id}
            </span>

            <div className="flex items-center gap-4">
              <Link href={`/admin/clients/${eventGroup.client_id}/logs`} className="flex items-center gap-1 text-[10px] font-black text-blue-600 hover:text-blue-700 uppercase tracking-widest transition-colors">
                Client Logs <ExternalLink size={12} />
              </Link>

              <button
                onClick={() => onResend(eventGroup.event_id)}
                disabled={isResending}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[10px] font-black uppercase tracking-widest transition-all ${isResending ? "bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200" : "bg-emerald-50 text-emerald-600 hover:bg-emerald-100 hover:text-emerald-700 border border-emerald-200 shadow-sm"}`}
              >
                {isResending ? <><Loader2 size={12} className="animate-spin" /> Queuing...</> : <><RotateCcw size={12} /> Force Resend</>}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Page Component ──────────────────────────────────────────────────────────

export default function MessageLogsPage() {
  const [rawLogs, setRawLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "SUCCESS" | "FAILED" | "MISSING">("ALL");
  const [resending, setResending] = useState<number | null>(null);

  async function fetchLogs() {
    setLoading(true);
    const result = await getAllMessageLogs();
    if (result.success) setRawLogs(result.logs || []);
    else toast.error(result.error || "Failed to fetch message logs");
    setLoading(false);
  }

  async function handleResend(eventId: number) {
    setResending(eventId);
    const result = await resendEventAction(eventId);
    if (result.success) {
      toast.success("Message re-queued successfully!");
      setTimeout(() => { fetchLogs(); setResending(null); }, 2000);
    } else {
      toast.error(result.error || "Failed to resend message");
      setResending(null);
    }
  }

  useEffect(() => { fetchLogs(); }, []);

  const groupedEvents = useMemo(() => {
    const map = new Map();

    rawLogs.forEach(log => {
      const eid = log.event_id || log.id;

      if (!map.has(eid)) {
        const rawDataStr = log.data || log.event?.data || log.payload || log.raw_data || log.event_data || "{}";
        const parsedData = safeParse(rawDataStr);

        let content = log.content || parsedData.compiled_message || parsedData.text || parsedData.message || null;

        if (content === "null" || content === "undefined" || content === "{}") content = null;
        if (content !== null && typeof content === 'object') content = JSON.stringify(content, null, 2);

        const templateName = log.template_name || log.rule?.template_name || log.rule?.sms_template_name || log.rule?.email_template_name || parsedData.template_name || parsedData.template || null;

        const displayData = { ...parsedData };
        delete displayData.compiled_message;
        delete displayData.text;
        delete displayData.message;
        delete displayData.template_name;
        delete displayData.template;

        if (Object.keys(displayData).length === 0) {
          const ignoreKeys = ["id", "event_id", "client_id", "tenant_id", "business_name", "phone", "customer_phone", "event_type", "created_at", "status", "data", "event", "rule", "template_name", "channel", "content"];
          Object.keys(log).forEach(key => {
            if (!ignoreKeys.includes(key) && log[key] !== null && log[key] !== undefined && typeof log[key] !== 'object') {
              displayData[key] = log[key];
            }
          });
        }

        const phone = log.customer_phone || log.phone || parsedData.phone || parsedData.phone_number || "N/A";

        map.set(eid, {
          event_id: eid,
          client_id: log.client_id || log.tenant_id,
          business_name: log.business_name || log.tenant?.business_name || "Unknown Business",
          customer_phone: phone,
          event_type: log.event_type || log.event?.event_type || "Unknown Event",
          created_at: log.created_at,
          template_name: templateName,
          content: content,
          variables: Object.keys(displayData).length > 0 ? displayData : null,
          raw_data: parsedData,
          channels: {
            OWA: { status: 'idle', raw: 'No attempt made' },
            UWA: { status: 'idle', raw: 'No attempt made' },
            MAIL: { status: 'idle', raw: 'No attempt made' },
            SMS: { status: 'idle', raw: 'No attempt made' },
          }
        });
      }

      const group = map.get(eid);
      const s = log.status || "";

      let chKey = null;
      if (s.startsWith("[O-WA]")) chKey = "OWA";
      else if (s.startsWith("[U-WA]")) chKey = "UWA";
      else if (s.startsWith("[EMAIL]")) chKey = "MAIL";
      else if (s.startsWith("[SMS]")) chKey = "SMS";

      if (chKey) {
        const lower = s.toLowerCase();
        let state = "idle";

        if (lower.includes("sent") || lower.includes("delivered")) state = "success";
        else if (lower.includes("fail") || lower.includes("error")) state = "failed";
        else if (lower.includes("skip")) state = "skipped";

        group.channels[chKey] = {
          status: state,
          raw: s.replace(/^\[.*?\]\s*/, '')
        };
      }

      if (!group.content && log.content && log.content !== "null" && log.content !== "{}") {
        group.content = typeof log.content === 'object' ? JSON.stringify(log.content, null, 2) : log.content;
      }
      if (!group.template_name && log.template_name && log.template_name !== "null") group.template_name = log.template_name;
    });

    return Array.from(map.values()).sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [rawLogs]);

  // 🟢 FIXED: Ultra-robust dynamic search filter
  const filteredGroups = useMemo(() => {
    return groupedEvents.filter((group: any) => {
      const q = searchTerm.toLowerCase();

      const matchesSearch = !searchTerm ||
        (group.business_name || "").toLowerCase().includes(q) ||
        (group.customer_phone || "").toLowerCase().includes(q) ||
        String(group.client_id) === q ||
        String(group.event_id) === q ||
        (group.event_type || "").toLowerCase().includes(q) ||
        (group.template_name || "").toLowerCase().includes(q);

      const statuses = Object.values(group.channels).map((c: any) => c.status);
      const isSuccess = statuses.includes("success");
      const isFailed = statuses.includes("failed");

      const missingContent = (group.content && group.content !== "null") ? hasMissingVariables(group.content) : false;
      const missingVars = Object.values(group.variables || {}).some(v => hasMissingVariables(String(v)));
      const isMissing = missingContent || missingVars;

      const matchesStatus =
        statusFilter === "ALL" ||
        (statusFilter === "SUCCESS" && isSuccess) ||
        (statusFilter === "FAILED" && isFailed) ||
        (statusFilter === "MISSING" && isMissing);

      return matchesSearch && matchesStatus;
    });
  }, [groupedEvents, searchTerm, statusFilter]);

  const stats = useMemo(() => ({
    total: groupedEvents.length,
    success: groupedEvents.filter((g: any) => Object.values(g.channels).some((c: any) => c.status === "success")).length,
    failed: groupedEvents.filter((g: any) => Object.values(g.channels).some((c: any) => c.status === "failed")).length,
    missing: groupedEvents.filter((g: any) => (g.content && g.content !== "null" && hasMissingVariables(g.content)) || Object.values(g.variables || {}).some(v => hasMissingVariables(String(v)))).length,
  }), [groupedEvents]);

  const filterButtons = [
    { label: "All Events", value: "ALL", count: stats.total, color: "bg-slate-900 text-white" },
    { label: "Delivered", value: "SUCCESS", count: stats.success, color: "bg-emerald-600 text-white" },
    { label: "Errors", value: "FAILED", count: stats.failed, color: "bg-red-600 text-white" },
    { label: "Missing Vars", value: "MISSING", count: stats.missing, color: "bg-amber-500 text-white" },
  ] as const;

  return (
    <main className="min-h-screen bg-[#f8fafc] text-slate-900 pb-24 font-sans">
      <Toaster position="top-right" />

      {/* ── Sticky Header ─────────────────────────────── */}
      <div className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-sm">
        <div className="max-w-[1400px] mx-auto px-6 py-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link href="/admin/clients" className="p-2 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors text-slate-600 shadow-sm">
              <ArrowLeft size={18} />
            </Link>
            <div>
              <h1 className="text-[18px] font-black text-slate-800 flex items-center gap-2 tracking-tight">
                <HistoryIcon className="text-blue-600" size={20} /> Omni-Channel Message Audit
              </h1>
              <p className="text-[11px] text-slate-500 font-bold uppercase tracking-widest mt-0.5">
                Real-Time Delivery & Error Tracking
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl border border-slate-200">
              {filterButtons.map(f => (
                <button
                  key={f.value}
                  onClick={() => setStatusFilter(f.value)}
                  className={`px-4 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-widest transition-all ${statusFilter === f.value ? f.color + " shadow-md" : "text-slate-500 hover:bg-white"}`}
                >
                  {f.label}
                  <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono ${statusFilter === f.value ? "bg-white/25 text-white" : "bg-slate-200 text-slate-600"}`}>
                    {f.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="Search phone, template, event..."
                className="pl-10 pr-4 py-2.5 bg-white border border-slate-300 rounded-xl text-[13px] font-medium w-64 outline-none focus:border-blue-500 focus:ring-2 ring-blue-500/20 transition-all shadow-sm"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <button onClick={fetchLogs} disabled={loading} className="p-2.5 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 transition-colors shadow-sm" title="Refresh Logs">
              {loading ? <Loader2 size={18} className="animate-spin text-blue-600" /> : <RefreshCw size={18} className="text-slate-600" />}
            </button>
          </div>
        </div>
      </div>

      {/* ── Body ──────────────────────────────────────── */}
      <div className="max-w-[1200px] mx-auto px-6 mt-8">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-32">
            <Loader2 size={48} className="animate-spin text-blue-600 mb-4" />
            <p className="text-slate-500 font-bold text-[14px] uppercase tracking-widest">Compiling Logs...</p>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="text-center py-24 bg-white rounded-2xl border-2 border-dashed border-slate-300">
            <MessageSquare size={48} className="text-slate-300 mx-auto mb-4" />
            <h3 className="text-[18px] font-black text-slate-700">No events found</h3>
            <p className="text-slate-500 text-[13px] mt-1 font-medium">Try adjusting your filters or search query.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <p className="text-[11px] font-black text-slate-400 uppercase tracking-widest px-1">
              Displaying {filteredGroups.length} Event Groups
            </p>

            {filteredGroups.map((group: any) => (
              <LogCard
                key={group.event_id}
                eventGroup={group}
                onResend={handleResend}
                isResending={resending === group.event_id}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}