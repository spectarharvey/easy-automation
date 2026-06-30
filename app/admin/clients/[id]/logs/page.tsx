"use client";

import React, { useState, useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import { Search, Calendar, CheckCircle2, XCircle, Loader2, MinusCircle, RotateCcw, Mail, Smartphone, MessageSquare, AlertTriangle, ChevronDown, ChevronUp, Clock, FileText, Activity, Database, Eye, Radio } from "lucide-react";
import { toast } from "sonner";
import { getClientLogs, resendEventAction } from "../../../../actions/whatsapp-actions";
import { getClientAutomations } from "../../../../actions/automation-logic";

const getTodayString = () => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// 🟢 BULLETPROOF CHANNEL IDENTIFIER
const identifyChannels = (status: string) => {
  const s = (status || "").toUpperCase();
  if (s.startsWith('[EMAIL]')) return ['EMAIL'];
  if (s.startsWith('[SMS]')) return ['SMS'];
  if (s.startsWith('[U-WA]')) return ['UNOFFICIAL'];
  if (s.startsWith('[O-WA]')) return ['OFFICIAL'];

  const lower = (status || "").toLowerCase();
  const channels: string[] = [];
  if (lower.includes('email') || lower.includes('brevo')) channels.push('EMAIL');
  if (lower.includes('sms') || lower.includes('kaleyra')) channels.push('SMS');
  if (lower.includes('u-wa') || lower.includes('unofficial')) channels.push('UNOFFICIAL');
  if (lower.includes('o-wa') || (lower.includes('official') && !lower.includes('unofficial')) || lower.includes('meta') || lower.includes('aoc')) channels.push('OFFICIAL');

  if (channels.length === 0) return ['UNKNOWN'];
  return channels;
};

// 🟢 SMART STATUS FORMATTER
const getSmartStatus = (rawStatus: string, rawDataStr?: string) => {
  const cleanStatus = rawStatus.replace(/^\[(EMAIL|SMS|U-WA|O-WA)\]\s*/i, '');
  const s = cleanStatus.toLowerCase();
  const hasMissing = rawDataStr ? (rawDataStr.includes('"N/A"') || rawDataStr.includes('undefined')) : false;

  if (s.includes("fail") || s.includes("error")) {
    return { text: "Failed", theme: "error", icon: XCircle, exactError: cleanStatus };
  }
  if (s.includes("sent") || s.includes("delivered") || s.includes("read")) {
    if (hasMissing && rawStatus.includes("O-WA")) {
      return {
        text: "Async Meta Error",
        theme: "error",
        icon: AlertTriangle,
        exactError: "Rejected asynchronously by Meta due to missing variables."
      };
    }
    return { text: "Sent", theme: "success", icon: CheckCircle2, exactError: cleanStatus };
  }
  return { text: "Skipped", theme: "neutral", icon: MinusCircle, exactError: cleanStatus };
};

// ─── Channel Badge ───
const ChannelBadge = ({ rawStatus }: { rawStatus: string }) => {
  const channels = identifyChannels(rawStatus);
  const ch = channels[0] || 'UNKNOWN';

  let theme = "bg-slate-100 text-slate-500 border-slate-200";
  let icon = <MinusCircle size={12} />;
  let label = "UNKNOWN";

  if (ch === 'OFFICIAL') { theme = "bg-blue-50 text-blue-600 border-blue-200"; icon = <MessageSquare size={12} />; label = "O-WA"; }
  else if (ch === 'UNOFFICIAL') { theme = "bg-indigo-50 text-indigo-600 border-indigo-200"; icon = <Smartphone size={12} />; label = "U-WA"; }
  else if (ch === 'SMS') { theme = "bg-emerald-50 text-emerald-600 border-emerald-200"; icon = <MessageSquare size={12} />; label = "SMS"; }
  else if (ch === 'EMAIL') { theme = "bg-rose-50 text-rose-600 border-rose-200"; icon = <Mail size={12} />; label = "EMAIL"; }

  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 border rounded text-[9px] font-black uppercase tracking-wider ${theme}`}>
      {icon} {label}
    </span>
  );
};

// ─── Log Inspector Panel ───
type InspectorTab = "payload" | "db" | "message" | "channel";

const LogInspector = ({
  branch,
  parseData,
  getTemplate,
  getPhone,
  getEmail,
  identifyChannels,
  formatDate,
}: {
  branch: any;
  parseData: (s: string) => any;
  getTemplate: (log: any, parsed: any) => string | null;
  getPhone: (log: any, parsed: any) => string;
  getEmail: (parsed: any) => string;
  identifyChannels: (s: string) => string[];
  formatDate: (s: string) => string;
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>("payload");
  const parsed = parseData(branch.data);
  const channel = identifyChannels(branch.status)[0] || "UNKNOWN";
  const templateStr = getTemplate(branch, parsed);

  const tabs: { key: InspectorTab; label: string; icon: React.ReactNode }[] = [
    { key: "payload", label: "Payload Sent", icon: <FileText size={11} /> },
    { key: "db", label: "DB Record", icon: <Database size={11} /> },
    { key: "message", label: "Message Preview", icon: <Eye size={11} /> },
    { key: "channel", label: "Channel Info", icon: <Radio size={11} /> },
  ];

  // Rendered message preview — uses the server-reconstructed content (same as message-logs page)
  const hasMissingVariables = (text: string) =>
    text.includes("N/A") || text.includes("undefined") || text.includes("  ") || text.includes("{{") || text.includes("{#");

  const renderedContent: string | null = (branch as any).content || null;
  const variables: Record<string, any> = (branch as any).variables || {};
  const hasMissingVars = (branch as any).has_missing_vars || false;

  const isValidContent = renderedContent && renderedContent !== "null" && renderedContent !== "undefined" && renderedContent !== "{}";
  const hasVariables = Object.keys(variables).length > 0;
  const missingVarEntries = Object.entries(variables).filter(([, v]) => hasMissingVariables(String(v)));

  const renderMessagePreview = () => {
    const msgBgClass = channel === 'EMAIL'
      ? 'bg-amber-50 text-amber-900 border-amber-200'
      : channel === 'SMS'
        ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
        : (hasMissingVars ? 'bg-amber-50 text-amber-900 border-amber-200' : 'bg-slate-50 text-slate-700 border-slate-200');

    return (
      <div className="flex flex-col gap-4">
        {/* Bubble */}
        <div className="flex justify-end">
          <div className="max-w-[80%]">
            <div className={`rounded-2xl rounded-tr-sm px-4 py-3 text-[13px] leading-relaxed shadow-sm ${channel === 'EMAIL'
              ? 'bg-rose-50 border border-rose-100 text-rose-900'
              : channel === 'SMS'
                ? 'bg-emerald-50 border border-emerald-100 text-emerald-900'
                : 'bg-[#dcf8c6] text-slate-800'
              }`}>
              {templateStr && (
                <span className="font-bold text-[11px] uppercase tracking-wider opacity-60 block mb-1">{templateStr}</span>
              )}
              {isValidContent ? (
                <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed">{renderedContent}</pre>
              ) : templateStr ? (
                <span className="text-slate-400 text-[12px] italic">Template body could not be reconstructed — variables shown below</span>
              ) : (
                <span className="text-slate-400 text-[12px] italic">No message content found in this log</span>
              )}
            </div>
            <div className="text-[10px] text-slate-400 text-right mt-1.5 flex items-center justify-end gap-1.5">
              <Clock size={9} /> {formatDate(branch.created_at)}
              {(channel === 'UNOFFICIAL' || channel === 'OFFICIAL') && (
                <span className="text-blue-400">✓✓</span>
              )}
            </div>
          </div>
        </div>

        {/* Variables Table */}
        {hasVariables && (
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2 flex items-center gap-1">
              <FileText size={10} /> Payload Variables
            </p>
            <div className={`p-3 rounded-lg border ${hasMissingVars ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-100 shadow-inner'}`}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                {Object.entries(variables).map(([k, v]) => {
                  const isMissing = hasMissingVariables(String(v));
                  return (
                    <div key={k} className="flex items-start gap-1.5 text-[11px] font-mono">
                      <span className="text-slate-500 font-bold shrink-0">{k}:</span>
                      <span className={`break-all ${isMissing ? 'text-amber-600 font-bold' : 'text-emerald-600'}`}>
                        {String(v ?? "N/A")}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            {missingVarEntries.length > 0 && (
              <div className="mt-2 flex items-center gap-2 bg-red-50 border border-red-100 rounded-lg px-3 py-2 text-[11px] text-red-600 font-bold">
                <AlertTriangle size={12} /> {missingVarEntries.length} variable{missingVarEntries.length > 1 ? 's' : ''} missing — may cause async rejection by Meta
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mt-3 border border-slate-200 rounded-xl overflow-hidden shadow-sm">
      {/* Inspector Header */}
      <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-800 text-slate-300">
        <FileText size={12} />
        <span className="text-[10px] font-black uppercase tracking-widest">Log Inspector</span>
        <span className="ml-auto text-[10px] font-mono text-slate-500">id: {branch.id} · event_id: {branch.event_id}</span>
      </div>

      {/* Tab Bar */}
      <div className="flex border-b border-slate-200 bg-slate-50">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-[10px] font-black uppercase tracking-widest border-b-2 transition-colors ${activeTab === tab.key
              ? 'border-indigo-500 text-indigo-600 bg-white'
              : 'border-transparent text-slate-400 hover:text-slate-600 hover:bg-slate-100'
              }`}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </div>

      {/* ── Tab: Payload Sent ── */}
      {activeTab === "payload" && (
        <div className="p-4 bg-slate-950 rounded-b-xl">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-3">Incoming trigger payload (stored in events.data)</p>
          <pre className="text-[11px] font-mono text-green-400 overflow-x-auto leading-relaxed whitespace-pre-wrap">
            {JSON.stringify(parsed, null, 2)}
          </pre>
        </div>
      )}

      {/* ── Tab: DB Record ── */}
      {activeTab === "db" && (
        <div className="p-4 bg-white">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Raw events table row</p>
          <div className="border border-slate-100 rounded-lg overflow-hidden">
            {[
              ["id", branch.id],
              ["event_id", branch.event_id],
              ["event_type", branch.event_type],
              ["status (raw)", branch.status],
              ["template_name", getTemplate(branch, parsed) || "—"],
              ["phone", getPhone(branch, parsed)],
              ["email", getEmail(parsed)],
              ["created_at", branch.created_at],
              ["trigger_type", parsed.trigger_type || "—"],
            ].map(([key, value], i) => (
              <div key={String(key)} className={`flex gap-4 px-4 py-2.5 border-b border-slate-100 last:border-0 text-[12px] ${i % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}`}>
                <span className="text-slate-400 font-bold min-w-[130px] font-mono text-[11px]">{String(key)}</span>
                <span className="font-mono text-slate-700 break-all">{String(value)}</span>
              </div>
            ))}
          </div>

          {/* Raw data expandable */}
          <details className="mt-3 border border-slate-200 rounded-lg overflow-hidden">
            <summary className="px-4 py-2.5 text-[11px] font-black uppercase tracking-widest text-slate-500 bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors">
              ▶ data column (raw JSON)
            </summary>
            <pre className="p-4 bg-slate-950 text-[11px] font-mono text-green-400 overflow-x-auto leading-relaxed whitespace-pre-wrap">
              {JSON.stringify(parsed, null, 2)}
            </pre>
          </details>
        </div>
      )}

      {/* ── Tab: Message Preview ── */}
      {activeTab === "message" && (
        <div className="p-4 bg-white">
          {renderMessagePreview()}
        </div>
      )}

      {/* ── Tab: Channel Info ── */}
      {activeTab === "channel" && (
        <div className="p-4 bg-white">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Delivery channel details</p>
          <div className="border border-slate-100 rounded-lg overflow-hidden">
            {[
              ["Channel", channel],
              ["Raw status string", branch.status],
              ["Recipient phone", getPhone(branch, parsed)],
              ["Recipient email", getEmail(parsed)],
              ["Template", getTemplate(branch, parsed) || "—"],
              ["Dispatched at", formatDate(branch.created_at)],
              ["Provider", channel === 'OFFICIAL' ? 'Meta / AOC (Official WhatsApp API)' :
                channel === 'UNOFFICIAL' ? 'Internal U-WA Gateway' :
                  channel === 'SMS' ? 'Kaleyra SMS' :
                    channel === 'EMAIL' ? 'Brevo (Sendinblue)' : 'Unknown'],
              ["Async ACK", branch.status?.toLowerCase().includes('fail') || branch.status?.toLowerCase().includes('error') ? '✗ Failed' : '✓ Confirmed'],
            ].map(([key, value], i) => (
              <div key={String(key)} className={`flex gap-4 px-4 py-2.5 border-b border-slate-100 last:border-0 text-[12px] ${i % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}`}>
                <span className="text-slate-400 font-bold min-w-[150px] font-mono text-[11px]">{String(key)}</span>
                <span className={`font-mono font-bold ${String(value).includes('✗') ? 'text-red-500' :
                  String(value).includes('✓') ? 'text-emerald-600' :
                    'text-slate-700'
                  }`}>{String(value)}</span>
              </div>
            ))}
          </div>

          {/* Channel-specific notes */}
          {channel === 'OFFICIAL' && (
            <div className="mt-3 bg-blue-50 border border-blue-100 rounded-lg px-4 py-3 text-[11px] text-blue-700">
              <span className="font-black uppercase tracking-wider block mb-1">Official WA (Meta)</span>
              Template must be pre-approved by Meta. Missing variables cause async rejection after delivery confirmation.
            </div>
          )}
          {channel === 'UNOFFICIAL' && (
            <div className="mt-3 bg-indigo-50 border border-indigo-100 rounded-lg px-4 py-3 text-[11px] text-indigo-700">
              <span className="font-black uppercase tracking-wider block mb-1">Unofficial WA (U-WA)</span>
              Sent via internal gateway. No template pre-approval required. Delivery status is best-effort.
            </div>
          )}
        </div>
      )}
    </div>
  );
};


export default function ClientReportsPage() {
  const { id } = useParams();

  const [logs, setLogs] = useState<any[]>([]);
  const [totalConfiguredAutomations, setTotalConfiguredAutomations] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [entriesPerPage, setEntriesPerPage] = useState(100);

  const [startDate, setStartDate] = useState(getTodayString());
  const [endDate, setEndDate] = useState(getTodayString());

  const [resendingIds, setResendingIds] = useState<Record<number, boolean>>({});
  const [platformFilter, setPlatformFilter] = useState<"ALL" | "OFFICIAL" | "UNOFFICIAL" | "SMS" | "EMAIL">("ALL");
  const [triggerFilter, setTriggerFilter] = useState<"ALL" | "CRON" | "REALTIME" | "MANUAL">("ALL");

  const [expandedEvents, setExpandedEvents] = useState<Set<any>>(new Set());
  // Track which branch IDs have the inspector open
  const [inspectorOpen, setInspectorOpen] = useState<Set<number>>(new Set());

  const toggleExpand = (eventId: number | string) => {
    setExpandedEvents(prev => {
      const next = new Set(prev);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  };

  const toggleInspector = (e: React.MouseEvent, branchId: number) => {
    e.stopPropagation();
    setInspectorOpen(prev => {
      const next = new Set(prev);
      if (next.has(branchId)) next.delete(branchId);
      else next.add(branchId);
      return next;
    });
  };

  const handleResend = async (e: React.MouseEvent, eventId: number) => {
    e.stopPropagation();
    if (!eventId) return;
    setResendingIds(prev => ({ ...prev, [eventId]: true }));
    try {
      const result = await resendEventAction(eventId);
      if (result.success) toast.success("Message queued for resending!");
      else toast.error(result.error || "Failed to resend message");
    } catch (error) {
      toast.error("An error occurred while resending");
    } finally {
      setResendingIds(prev => ({ ...prev, [eventId]: false }));
    }
  };

  useEffect(() => {
    async function loadRealData() {
      if (!id) return;
      setIsLoading(true);
      const [logsResult, automationsResult] = await Promise.all([
        getClientLogs(id as string, "ALL"),
        getClientAutomations(id as string)
      ]);

      if (logsResult.success && logsResult.logs) setLogs(logsResult.logs);
      else toast.error("Failed to load logs from database.");

      if (Array.isArray(automationsResult)) {
        setTotalConfiguredAutomations(automationsResult.filter(a => a.is_active == true).length);
      }
      setIsLoading(false);
    }
    loadRealData();
  }, [id]);

  const parseData = (dataStr: string) => {
    try { return typeof dataStr === "string" ? JSON.parse(dataStr) : (dataStr || {}); } catch { return {}; }
  };

  const getTemplate = (log: any, parsed: any) => {
    const t = parsed.template_name || parsed.template || log.template_name || log.rule?.template_name || log.rule?.email_template_name || log.rule?.sms_template_name;
    if (t && t !== "N/A" && t !== "null" && t !== "undefined") return t;
    return null;
  };

  const getEvent = (log: any) => log.event_type || "MANUAL";
  const getPhone = (log: any, parsed: any) => parsed.phone_number || parsed.phone || parsed.number || log.phone || "N/A";
  const getEmail = (parsed: any) => parsed.email || parsed.email_address || "N/A";

  const groupedLogs = useMemo(() => {
    const baseFiltered = logs.filter((log) => {
      const parsed = parseData(log.data);
      const searchStr = `${getTemplate(log, parsed) || ""} ${getEvent(log)} ${getPhone(log, parsed)} ${getEmail(parsed)}`.toLowerCase();
      const matchesSearch = searchStr.includes(searchTerm.toLowerCase());

      const logDate = new Date(log.created_at).getTime();
      const isAfterStart = startDate ? logDate >= new Date(`${startDate}T00:00:00`).getTime() : true;
      const isBeforeEnd = endDate ? logDate <= new Date(`${endDate}T23:59:59.999`).getTime() : true;

      let logTriggerType = parsed.trigger_type;
      if (!logTriggerType) {
        const evType = (log.event_type || "").toLowerCase();
        const cronTypes = [
          "birthday", "birthday_client", "anniversary", "anniversary_clients", "service reminder", "expiry reminderxx",
          "missed appointment", "package expiry", "membership expiry",
          "gym renewal reminder", "renewal", "renewal reminder", "renewal final",
          "pending payment", "pending payment reminder", "pending_payment_reminder", "day end report"
        ];
        logTriggerType = cronTypes.includes(evType) ? "cron" : "realtime";
      }

      const matchesTrigger = triggerFilter === "ALL" || logTriggerType.toUpperCase() === triggerFilter;

      return matchesSearch && isAfterStart && isBeforeEnd && matchesTrigger;
    });

    const groupMap: Record<string, any> = {};

    baseFiltered.forEach(log => {
      if (platformFilter !== "ALL") {
        const chs = identifyChannels(log.status);
        if (!chs.includes(platformFilter)) return;
      }

      const parsed = parseData(log.data);
      const evType = getEvent(log);
      const phone = getPhone(log, parsed);
      const email = getEmail(parsed);

      let logTriggerType = parsed.trigger_type;
      if (!logTriggerType) {
        const cronTypes = [
          "birthday", "birthday_client", "anniversary", "anniversary_clients", "service reminder", "expiry reminderxx",
          "missed appointment", "package expiry", "membership expiry",
          "gym renewal reminder", "renewal", "renewal reminder", "renewal final",
          "pending payment", "pending payment reminder", "pending_payment_reminder", "day end report"
        ];
        logTriggerType = cronTypes.includes(evType.toLowerCase()) ? "cron" : "realtime";
      }

      let groupId = log.event_id || log.id;
      if (logTriggerType === "cron" || evType.toLowerCase().includes("expiry") || evType.toLowerCase().includes("renewal")) {
        groupId = `cron_${evType}_${phone}_${email}`;
      }

      if (!groupMap[groupId]) {
        groupMap[groupId] = { event_id: groupId, baseLog: log, branches: [] };
      }

      groupMap[groupId].branches.push(log);

      if (new Date(log.created_at).getTime() > new Date(groupMap[groupId].baseLog.created_at).getTime()) {
        groupMap[groupId].baseLog = log;
      }
    });

    const sortedGroups = Object.values(groupMap)
      .sort((a, b) => new Date(b.baseLog.created_at).getTime() - new Date(a.baseLog.created_at).getTime())
      .map(group => {
        group.branches.sort((a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
        return group;
      });

    return sortedGroups.slice(0, entriesPerPage);
  }, [logs, searchTerm, startDate, endDate, platformFilter, triggerFilter, entriesPerPage]);

  const stats = useMemo(() => {
    let attempted = 0;
    let delivered = 0;

    groupedLogs.forEach((group: any) => {
      group.branches.forEach((branch: any) => {
        const stat = branch.status.toLowerCase();
        if (!stat.includes("skip")) {
          attempted++;
          const smart = getSmartStatus(branch.status, branch.data);
          if (smart.theme === 'success') delivered++;
        }
      });
    });

    return [
      { label: "ATTEMPTED MESSAGES", value: attempted.toLocaleString() },
      { label: "DELIVERY RATE", value: attempted > 0 ? (Math.round((delivered / attempted) * 1000) / 10).toFixed(1) + "%" : "0%" },
      { label: "ACTIVE AUTOMATIONS", value: totalConfiguredAutomations.toString() },
    ];
  }, [groupedLogs, totalConfiguredAutomations]);

  const formatDate = (dateString: string) => {
    if (!dateString) return "N/A";
    const d = new Date(dateString);
    return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
  };

  return (
    <main className="min-h-screen bg-[#f8fafc] text-slate-900 font-sans antialiased w-full pb-20">
      <div className="w-full px-6 md:px-12 py-8">

        {/* Stats Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
          {stats.map((stat, index) => (
            <div key={index} className="border border-slate-200 rounded-lg p-6 bg-white shadow-sm">
              <p className="text-[12px] font-black text-slate-400 uppercase tracking-widest mb-3">{stat.label}</p>
              <p className="text-[36px] font-black text-slate-800 tracking-tight">
                {isLoading ? <Loader2 size={24} className="animate-spin text-slate-300 mt-1" /> : stat.value}
              </p>
            </div>
          ))}
        </div>

        {/* Filter Pills */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-8">
          <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
            <button onClick={() => setPlatformFilter("ALL")} className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-lg transition-all ${platformFilter === 'ALL' ? 'bg-slate-800 text-white shadow-lg' : 'text-slate-500 hover:bg-slate-50'}`}>All Logs</button>
            <div className="w-[1px] h-4 bg-slate-200 mx-1" />
            <button onClick={() => setPlatformFilter("OFFICIAL")} className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-2 ${platformFilter === 'OFFICIAL' ? 'bg-blue-600 text-white shadow-lg' : 'text-blue-600 hover:bg-blue-50'}`}><MessageSquare size={14} /> Official WA</button>
            <button onClick={() => setPlatformFilter("UNOFFICIAL")} className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-2 ${platformFilter === 'UNOFFICIAL' ? 'bg-indigo-600 text-white shadow-lg' : 'text-indigo-600 hover:bg-indigo-50'}`}><Smartphone size={14} /> Unofficial WA</button>
            <button onClick={() => setPlatformFilter("SMS")} className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-2 ${platformFilter === 'SMS' ? 'bg-emerald-600 text-white shadow-lg' : 'text-emerald-600 hover:bg-emerald-50'}`}><MessageSquare size={14} /> SMS Logs</button>
            <button onClick={() => setPlatformFilter("EMAIL")} className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-2 ${platformFilter === 'EMAIL' ? 'bg-rose-600 text-white shadow-lg' : 'text-rose-600 hover:bg-rose-50'}`}><Mail size={14} /> Email Logs</button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 pl-2 pr-1">Trigger:</span>
            <button onClick={() => setTriggerFilter("ALL")} className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all ${triggerFilter === 'ALL' ? 'bg-slate-700 text-white shadow' : 'text-slate-500 hover:bg-slate-50'}`}>All</button>
            <button onClick={() => setTriggerFilter("CRON")} className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-1 ${triggerFilter === 'CRON' ? 'bg-amber-600 text-white shadow' : 'text-amber-600 hover:bg-amber-50'}`}>🕒 Cron</button>
            <button onClick={() => setTriggerFilter("REALTIME")} className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-1 ${triggerFilter === 'REALTIME' ? 'bg-sky-600 text-white shadow' : 'text-sky-600 hover:bg-sky-50'}`}>⚡ Realtime</button>
            <button onClick={() => setTriggerFilter("MANUAL")} className={`px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-lg transition-all flex items-center gap-1 ${triggerFilter === 'MANUAL' ? 'bg-purple-600 text-white shadow' : 'text-purple-600 hover:bg-purple-50'}`}>👤 Manual</button>
          </div>
        </div>

        {/* Search & Dates Row */}
        <div className="flex flex-col xl:flex-row justify-between items-center gap-4 mb-4">
          <div className="flex items-center gap-2 text-[13px] font-bold text-slate-500 uppercase tracking-wider">
            <span>Show</span>
            <select className="border border-slate-200 rounded px-2 py-1.5 outline-none focus:border-indigo-500 bg-white" value={entriesPerPage} onChange={(e) => setEntriesPerPage(Number(e.target.value))}>
              <option value={10}>10</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>

          <div className="flex items-center gap-3 w-full xl:w-auto">
            <div className="flex items-center bg-white border border-slate-300 rounded-lg overflow-hidden shadow-sm">
              <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-50 border-r border-slate-200">
                <Calendar size={14} className="text-slate-500" />
                <input type="date" className="text-[13px] text-slate-700 outline-none w-[115px] bg-transparent font-bold uppercase" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div className="flex items-center gap-2 px-4 py-2.5">
                <Calendar size={14} className="text-slate-500" />
                <input type="date" className="text-[13px] text-slate-700 outline-none w-[115px] bg-transparent font-bold uppercase" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
            </div>
            <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-lg px-4 py-2.5 shadow-sm w-[280px]">
              <Search size={14} className="text-slate-400" />
              <input type="text" placeholder="Search..." className="text-[13px] text-slate-700 outline-none w-full bg-transparent font-medium" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
            </div>
            <button onClick={() => { setStartDate(""); setEndDate(""); setSearchTerm(""); setTriggerFilter("ALL"); }} className="text-[12px] font-bold text-red-500 hover:bg-red-50 px-3 py-2 rounded transition-colors uppercase tracking-widest">Clear</button>
          </div>
        </div>

        {/* ─── TABLE ─── */}
        <div className="w-full border border-slate-200 rounded-lg overflow-hidden bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse whitespace-nowrap">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-black uppercase tracking-widest text-slate-400 bg-slate-50/50">
                  <th className="px-6 py-5">Trigger Event</th>
                  <th className="px-6 py-5">Contact Details</th>
                  <th className="px-6 py-5">Communication Activity</th>
                  <th className="px-6 py-5">Initial Trigger Time</th>
                  <th className="px-6 py-5 w-[80px]"></th>
                </tr>
              </thead>
              <tbody className="text-[13px] font-medium text-slate-600">
                {isLoading ? (
                  <tr><td colSpan={5} className="px-6 py-12 text-center text-slate-400"><Loader2 size={28} className="animate-spin mx-auto mb-3 text-indigo-500" /></td></tr>
                ) : groupedLogs.length > 0 ? (
                  groupedLogs.map((group: any) => {
                    const parsed = parseData(group.baseLog.data);
                    const isExpanded = expandedEvents.has(group.event_id);

                    const totalBranches = group.branches.length;
                    const errorCount = group.branches.filter((b: any) => getSmartStatus(b.status, b.data).theme === 'error').length;
                    const successCount = group.branches.filter((b: any) => getSmartStatus(b.status, b.data).theme === 'success').length;

                    return (
                      <React.Fragment key={group.event_id}>
                        {/* ─── MASTER ROW ─── */}
                        <tr
                          onClick={() => toggleExpand(group.event_id)}
                          className="border-b border-slate-100 hover:bg-slate-50 cursor-pointer transition-colors"
                        >
                          <td className="px-6 py-4">
                            <span className="bg-[#f8fafc] text-slate-600 border border-slate-200 px-2.5 py-1 rounded text-[11px] uppercase tracking-wider font-black shadow-sm">
                              {getEvent(group.baseLog).replace(/_/g, " ")}
                            </span>
                            {(() => {
                              const tType = parsed.trigger_type || (() => {
                                const evType = (group.baseLog.event_type || "").toLowerCase();
                                const cronTypes = [
                                  "birthday", "birthday_client", "anniversary", "anniversary_clients", "service reminder", "expiry reminderxx",
                                  "missed appointment", "package expiry", "membership expiry",
                                  "gym renewal reminder", "renewal", "renewal reminder", "renewal final",
                                  "pending payment", "pending payment reminder", "pending_payment_reminder", "day end report"
                                ];
                                return cronTypes.includes(evType) ? "cron" : "realtime";
                              })();

                              if (tType === "cron") return <div className="mt-2 text-[10px] font-bold text-amber-600 uppercase tracking-widest flex items-center gap-1">🕒 CRON</div>;
                              if (tType === "manual") return <div className="mt-2 text-[10px] font-bold text-purple-600 uppercase tracking-widest flex items-center gap-1">👤 MANUAL</div>;
                              return <div className="mt-2 text-[10px] font-bold text-sky-600 uppercase tracking-widest flex items-center gap-1">⚡ REALTIME</div>;
                            })()}
                          </td>

                          <td className="px-6 py-4 font-mono text-[12px]">
                            <div className="flex flex-col gap-1.5 mt-2">
                              {getPhone(group.baseLog, parsed) !== "N/A" && (
                                <span className="flex items-center gap-1.5"><Smartphone size={13} className="text-slate-400" /> {getPhone(group.baseLog, parsed)}</span>
                              )}
                              {getEmail(parsed) !== "N/A" && (
                                <span className="flex items-center gap-1.5"><Mail size={13} className="text-slate-400" /> {getEmail(parsed)}</span>
                              )}
                            </div>
                          </td>

                          <td className="px-6 py-4">
                            <div className="flex flex-col gap-1.5">
                              <span className="text-[13px] font-bold text-slate-700">
                                {totalBranches} {totalBranches === 1 ? 'Message Fired' : 'Messages Fired'}
                              </span>
                              <div className="flex items-center gap-3 text-[11px] font-bold uppercase tracking-widest">
                                {successCount > 0 && <span className="text-emerald-600 flex items-center gap-1"><CheckCircle2 size={12} /> {successCount} Delivered</span>}
                                {errorCount > 0 && <span className="text-red-500 flex items-center gap-1"><XCircle size={12} /> {errorCount} Errors</span>}
                              </div>
                            </div>
                          </td>

                          <td className="px-6 py-4 text-slate-500 text-[12px]">
                            {formatDate(group.baseLog.created_at)}
                          </td>

                          <td className="px-6 py-4 text-right">
                            <button className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-full transition-colors">
                              {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                            </button>
                          </td>
                        </tr>

                        {/* ─── EXPANDED TIMELINE (BRANCHES) ─── */}
                        {isExpanded && (
                          <tr className="bg-slate-50/80 shadow-inner">
                            <td colSpan={5} className="p-0 border-b-2 border-slate-200">
                              <div className="py-4 pl-12 pr-6">
                                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3 ml-2 flex items-center gap-2">
                                  <Activity size={12} /> Event Message Timeline
                                </div>

                                <div className="flex flex-col gap-3 pl-8 border-l-2 border-slate-200/60 ml-4">
                                  {group.branches.map((branch: any) => {
                                    const smart = getSmartStatus(branch.status, branch.data);
                                    const StatusIcon = smart.icon;
                                    const templateStr = getTemplate(branch, parseData(branch.data));
                                    const isBranchInspectorOpen = inspectorOpen.has(branch.id);

                                    return (
                                      <div key={branch.id} className="relative">
                                        {/* ── Branch Card ── */}
                                        <div className="flex items-start justify-between bg-white p-4 rounded-xl border border-slate-200 shadow-sm transition-all hover:shadow-md">

                                          {/* Left: Template & Channel */}
                                          <div className="flex flex-col gap-2 w-1/3">
                                            <ChannelBadge rawStatus={branch.status} />
                                            {templateStr && (
                                              <div className="text-[13px] font-bold text-slate-800">
                                                Template: <span className="text-blue-600">{templateStr}</span>
                                              </div>
                                            )}
                                          </div>

                                          {/* Middle: Status */}
                                          <div className="flex flex-col items-start gap-1.5 w-1/3">
                                            <span className={`flex items-center gap-1.5 font-bold text-[11px] uppercase tracking-wider w-fit px-2.5 py-1 rounded border ${smart.theme === 'error' ? 'bg-red-50 text-[#ef4444] border-red-100' : smart.theme === 'success' ? 'bg-emerald-50 text-[#22c55e] border-emerald-100' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                                              <StatusIcon size={13} /> {smart.text.split(':')[0]}
                                            </span>
                                            {smart.exactError && (
                                              <span className={`text-[10px] p-1.5 rounded w-full whitespace-normal leading-tight font-mono ${smart.theme === 'error' ? 'text-red-600 bg-red-50 border border-red-100' : 'text-slate-500 bg-slate-50 border border-slate-100'}`}>
                                                {smart.exactError}
                                              </span>
                                            )}
                                          </div>

                                          {/* Right: Time, Resend, Inspect */}
                                          <div className="flex flex-col items-end gap-2 w-1/4 text-right">
                                            <div className="text-[11px] font-black uppercase text-slate-400 flex items-center gap-1.5">
                                              <Clock size={12} /> {formatDate(branch.created_at)}
                                            </div>
                                            <div className="flex items-center gap-2">
                                              <button
                                                onClick={(e) => handleResend(e, branch.event_id)}
                                                disabled={resendingIds[branch.event_id]}
                                                className={`flex items-center gap-2 px-3 py-1.5 rounded text-[10px] font-black uppercase tracking-widest transition-all ${resendingIds[branch.event_id] ? "bg-slate-100 text-slate-400" : "bg-indigo-50 text-indigo-600 hover:bg-indigo-100 border border-indigo-100"}`}
                                              >
                                                {resendingIds[branch.event_id] ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Resend
                                              </button>
                                              <button
                                                onClick={(e) => toggleInspector(e, branch.id)}
                                                className={`flex items-center gap-2 px-3 py-1.5 rounded text-[10px] font-black uppercase tracking-widest transition-all border ${isBranchInspectorOpen
                                                  ? 'bg-slate-800 text-white border-slate-700'
                                                  : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border-slate-200'
                                                  }`}
                                              >
                                                <FileText size={12} /> {isBranchInspectorOpen ? 'Close' : 'Inspect'}
                                              </button>
                                            </div>
                                          </div>
                                        </div>

                                        {/* ── Log Inspector Panel ── */}
                                        {isBranchInspectorOpen && (
                                          <LogInspector
                                            branch={branch}
                                            parseData={parseData}
                                            getTemplate={getTemplate}
                                            getPhone={getPhone}
                                            getEmail={getEmail}
                                            identifyChannels={identifyChannels}
                                            formatDate={formatDate}
                                          />
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5} className="px-6 py-20 text-center text-slate-400 bg-slate-50/30">
                      <p className="font-bold text-[15px] text-slate-600">No logs found for this filter.</p>
                      <p className="text-[13px] mt-2">Try clearing your search or selecting an older date range.</p>
                      <button
                        onClick={() => { setStartDate(""); setEndDate(""); setSearchTerm(""); setTriggerFilter("ALL"); }}
                        className="mt-4 text-[12px] font-bold bg-white border border-slate-200 text-indigo-600 px-4 py-2 rounded hover:bg-slate-50 transition-colors uppercase tracking-widest shadow-sm"
                      >
                        View All Time Logs
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}