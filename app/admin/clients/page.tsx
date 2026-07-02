"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { checkWriteAccess } from "../../actions/auth";
import { getAllClients, createClient, toggleClientChannel, updateClientInfo, getClientBusinessTypes, getRepeatedUwaConnections, getWellzoneIds, setWellzoneId } from "../../actions/client";
import { getAllMessageLogs } from "../../actions/whatsapp-actions";
import { requestWhatsAppCode, verifyWhatsAppCode, registerWhatsAppNumber } from "../../actions/meta-verify";
import {
  Loader2, ChevronDown, UserPlus, X, Search, ExternalLink, Edit3,
  Activity, ShieldCheck, Send, CheckCircle, AlertCircle, AlertTriangle,
  ChevronUp, PhoneOff, Filter, History as HistoryIcon, XCircle, User,
  Briefcase, Settings, Info, FileText, RefreshCw, Repeat, Clock
} from "lucide-react";
import { toast, Toaster } from "sonner";
import Link from "next/link";
import "./clients.css";
import PhoneInput from 'react-phone-number-input';
import 'react-phone-number-input/style.css';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const isOfficialError = (error: string | null) => {
  if (!error) return false;
  const lower = error.toLowerCase();
  const unofficialKeywords = ["disconnected", "rescan", "qr code", "connection closed", "baileys", "session", "unlinked", "socket"];
  return !unofficialKeywords.some(kw => lower.includes(kw));
};

const getErrorCategory = (error: string | null) => {
  if (!error) return null;
  const lower = error.toLowerCase();
  if (!isOfficialError(error)) return { label: "Unofficial error", color: "text-slate-700", bg: "bg-slate-100", border: "border-slate-200" };
  if (lower.includes("aoc")) return { label: "AOC error", color: "text-amber-700", bg: "bg-amber-100", border: "border-amber-200" };
  if (lower.includes("meta") || lower.includes("facebook") || lower.includes("api error") || lower.includes("insufficient")) return { label: "Meta API Error", color: "text-blue-700", bg: "bg-blue-100", border: "border-blue-200" };
  if (lower.includes("missing") || lower.includes("required parameter") || lower.includes("expected")) return { label: "Variable Mismatch", color: "text-rose-700", bg: "bg-rose-100", border: "border-rose-200" };
  return { label: "Meta WA Failure", color: "text-slate-700", bg: "bg-slate-100", border: "border-slate-200" };
};

const getTodayString = () => new Date().toISOString().split("T")[0];

const getFixSuggestion = (error: string | null): string => {
  if (!error) return "No action needed.";
  const lower = error.toLowerCase();
  if (lower.includes("missing") || lower.includes("variable") || lower.includes("{{") || lower.includes("n/a") || lower.includes("undefined"))
    return "Remap the variables in your automation rules so all placeholders are populated before sending.";
  if (lower.includes("aoc") || lower.includes("outside conversation window"))
    return "Message was sent outside the 24-hour customer-initiated window. Use a pre-approved template to re-engage.";
  if (lower.includes("insufficient") || lower.includes("permission") || lower.includes("access"))
    return "Check that your Meta System User token has the required WhatsApp Business permissions.";
  if (lower.includes("rate limit") || lower.includes("too many"))
    return "You have hit Meta's rate limit. Reduce send frequency or request a higher tier from Meta.";
  if (lower.includes("invalid") && lower.includes("phone"))
    return "The recipient's phone number is invalid or not registered on WhatsApp. Verify the number format (E.164).";
  if (lower.includes("template") && (lower.includes("rejected") || lower.includes("paused") || lower.includes("disabled")))
    return "The template has been rejected or paused by Meta. Review and resubmit it in Meta Business Manager.";
  if (lower.includes("disconnected") || lower.includes("session") || lower.includes("qr"))
    return "The unofficial WhatsApp session has expired. Re-scan the QR code from the client's connection page.";
  if (lower.includes("expired") || lower.includes("token"))
    return "The access token has expired. Generate a new permanent System User token in Meta Business Suite.";
  if (lower.includes("network") || lower.includes("timeout") || lower.includes("econnreset"))
    return "A transient network error occurred. The automation will retry automatically; no action needed unless it persists.";
  return "Review the error details and check your Meta Business Manager settings or contact support.";
};

const formatLogDateTime = (d: string | Date) => {
  if (!d) return "\u2014";
  return new Date(d).toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
};

const fmt = (d: string | null | undefined) => {
  if (!d) return "N/A";
  try {
    const date = new Date(d);
    if (isNaN(date.getTime())) return "N/A";
    return date.toLocaleString('en-IN', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  } catch { return "N/A"; }
};

// ─── Channel badge style per label ────────────────────────────────────────────

const parseMedium = (status: string): string => {
  if (!status) return "Unknown";
  if (status.startsWith("[O-WA]")) return "Official WA (Direct Meta)";
  if (status.startsWith("[U-WA]")) return "Unofficial WA";
  if (status.startsWith("[SMS]")) return "SMS";
  if (status.startsWith("[EMAIL]")) return "Email";
  return "Unknown";
};

const parseStatusText = (status: string): string =>
  (status || "").replace(/^\[.*?\]\s*/, "").trim();

const isErrorRow = (status: string): boolean => {
  const text = parseStatusText(status).toLowerCase();
  return text.startsWith("failed") || text.startsWith("error");
};

const mediumStyle = (medium: string) => {
  if (medium.includes("Official")) return { bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" };
  if (medium.includes("Unofficial")) return { bg: "#f0fdf4", color: "#15803d", border: "#bbf7d0" };
  if (medium === "SMS") return { bg: "#fefce8", color: "#854d0e", border: "#fef08a" };
  if (medium === "Email") return { bg: "#f5f3ff", color: "#6d28d9", border: "#ddd6fe" };
  return { bg: "#f1f5f9", color: "#475569", border: "#cbd5e1" };
};

function HighlightText({ text }: { text: string }) {
  const regex = /(N\/A|undefined|\{\{[^}]*\}\}|\{#[^#]*#\})/g;
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        part.match(regex) ? (
          <span key={i} style={{
            display: "inline-flex", alignItems: "center", gap: 3,
            background: "#fef2f2", color: "#dc2626", fontWeight: 800,
            padding: "1px 5px", borderRadius: 4,
            border: "1px solid #fca5a5", fontSize: 10, margin: "0 2px"
          }}>
            {"\u26A0"} {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

function MessageCell({ log }: { log: any }) {
  const content: string = log.content || "";
  const templateName: string = log.template_name || "";
  const hasMissingVars: boolean = content.includes('N/A') || content.includes('undefined') || content.includes('{{');

  const rawData: Record<string, any> = (() => {
    try {
      const d = log.raw_event_data || "{}";
      return typeof d === "object" ? d : JSON.parse(d);
    } catch { return {}; }
  })();

  const skipKeys = new Set([
    "token", "branch_id", "action", "date", "time",
    "template_name", "template", "compiled_message",
    "compiled_sms", "compiled_email_body", "phone",
    "phone_number", "id", "event_id"
  ]);

  const variables = Object.entries(rawData).filter(
    ([k, v]) => !skipKeys.has(k) && v !== null && v !== undefined && String(v).trim() !== ""
  );

  const isMissingVal = (v: any) => {
    const s = String(v ?? "");
    return s === "N/A" || s === "null" || s === "undefined" || s === "" || s.includes("{{");
  };

  return (
    <td style={{ padding: "10px 14px", maxWidth: 340, verticalAlign: "top" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        {templateName && (
          <span style={{
            fontSize: 10, fontWeight: 700, color: "#1d4ed8",
            background: "#eff6ff", border: "1px solid #bfdbfe",
            borderRadius: 4, padding: "2px 7px", display: "inline-block", width: "fit-content"
          }}>
            {templateName}
          </span>
        )}
        {content ? (
          <div>
            {hasMissingVars && (
              <div style={{
                background: "#fef2f2", border: "1px solid #fca5a5",
                borderRadius: 4, padding: "3px 8px", marginBottom: 4,
                fontSize: 10, fontWeight: 700, color: "#dc2626",
                display: "flex", alignItems: "center", gap: 4
              }}>
                {"\u26A0"} Unresolved Variable Detected
              </div>
            )}
            <div style={{
              background: hasMissingVars ? "#fff7f7" : "#f8fafc",
              border: `1px solid ${hasMissingVars ? "#fecaca" : "#e2e8f0"}`,
              borderRadius: 6, padding: "8px 10px",
              fontSize: 11, lineHeight: 1.6, fontFamily: "monospace",
            }}>
              <HighlightText text={content} />
            </div>
          </div>
        ) : (
          variables.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {variables.map(([k, v]) => {
                const missing = isMissingVal(v);
                return (
                  <div key={k} style={{ display: "flex", gap: 5, fontSize: 11, fontFamily: "monospace" }}>
                    {missing ? (
                      <span style={{ background: "#fef2f2", color: "#dc2626", fontWeight: 700, padding: "0 5px", borderRadius: 3, border: "1px solid #fca5a5", fontSize: 10 }}>{"\u26A0"} {String(v)}</span>
                    ) : (
                      <span style={{ color: "#15803d", fontWeight: 600, wordBreak: "break-all" }}>{String(v)}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <span style={{ color: "#94a3b8", fontStyle: "italic", fontSize: 11 }}>No content captured</span>
          )
        )}
      </div>
    </td>
  );
}

function EventLogTable({ logs, loading }: { logs: any[]; loading: boolean }) {
  const today = getTodayString();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [searchQuery, setSearchQuery] = useState("");

  const filtered = useMemo(() => {
    const from = fromDate ? new Date(fromDate + "T00:00:00") : null;
    const to = toDate ? new Date(toDate + "T23:59:59") : null;
    const query = searchQuery.toLowerCase();
    return logs.filter(log => {
      const s = (log.status || "").toLowerCase();
      const isSent = s.includes("sent") || s.includes("delivered") || s.includes("read") || s.includes("success");
      const isFailed = s.includes("fail") || s.includes("error");
      if (!isSent && !isFailed) return false;
      const d = new Date(log.created_at);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (query) {
        const matchesSearch =
          (log.event_type || "").toLowerCase().includes(query) ||
          (log.business_name || "").toLowerCase().includes(query) ||
          (log.template_name || "").toLowerCase().includes(query) ||
          (log.content || "").toLowerCase().includes(query) ||
          (log.customer_phone || "").toLowerCase().includes(query);
        if (!matchesSearch) return false;
      }
      return true;
    });
  }, [logs, fromDate, toDate, searchQuery]);

  const inputStyle: React.CSSProperties = {
    border: "1px solid #cbd5e1", borderRadius: 6,
    padding: "5px 10px", fontSize: 12, outline: "none",
    background: "#fff", color: "#334155"
  };

  const thStyle: React.CSSProperties = {
    padding: "10px 14px", textAlign: "left", fontWeight: 700,
    background: "#f8fafc", borderBottom: "2px solid #e2e8f0"
  };

  return (
    <div className="animate-in fade-in slide-in-from-top-4">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, flexWrap: "wrap", gap: 10 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 800, color: "#0f172a" }}>Event &amp; Message Log</div>
          <div style={{ fontSize: 11, color: "#64748b", marginTop: 1 }}>
            Active channel attempts only · <strong>{filtered.length}</strong> rows shown
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
            <Search size={14} style={{ position: "absolute", left: 8, color: "#94a3b8" }} />
            <input type="text" placeholder="Search logs..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} style={{ ...inputStyle, paddingLeft: 28, width: 200 }} />
          </div>
          <span style={{ fontSize: 12, color: "#64748b", fontWeight: 600 }}>From</span>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} style={inputStyle} />
          <span style={{ fontSize: 12, color: "#64748b", fontWeight: 600 }}>To</span>
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} style={inputStyle} />
          <button onClick={() => { setFromDate(today); setToDate(today); setSearchQuery(""); }} style={{ ...inputStyle, cursor: "pointer", fontWeight: 700, background: "#f1f5f9", padding: "5px 14px" }}>
            Today & Clear
          </button>
        </div>
      </div>
      <div style={{ overflowX: "auto", border: "1px solid #e2e8f0", borderRadius: 10, background: "#fff", boxShadow: "0 1px 4px rgba(0,0,0,0.04)" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr>
              <th style={thStyle}>#</th>
              <th style={thStyle}>Event Name</th>
              <th style={thStyle}>Event Date &amp; Time</th>
              <th style={thStyle}>Client Name</th>
              <th style={thStyle}>Medium</th>
              <th style={thStyle}>Template / Message Sent</th>
              <th style={thStyle}>Sent At</th>
              <th style={thStyle}>Error</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} style={{ padding: 40, textAlign: "center", color: "#94a3b8", fontSize: 13 }}><Loader2 size={20} className="animate-spin inline mr-2" /> Loading events…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} style={{ padding: 40, textAlign: "center", color: "#94a3b8", fontSize: 13 }}>No events found for the selected date range or search query.</td></tr>
            ) : (
              filtered.map((log, idx) => {
                const contentStr = log.content || "";
                const hasMissingVars = contentStr.includes('N/A') || contentStr.includes('undefined') || contentStr.includes('{{');
                let statusTxt = parseStatusText(log.status);
                const isFailedLog = statusTxt.toLowerCase().startsWith("failed") || statusTxt.toLowerCase().startsWith("error");
                const hasError = isFailedLog || (statusTxt.toLowerCase().includes("sent") && hasMissingVars);
                if (hasMissingVars && statusTxt.toLowerCase().includes("sent")) statusTxt = "Missing variables!";
                const medium = parseMedium(log.status);
                const ms = mediumStyle(medium);
                const errorText = hasError ? statusTxt : null;
                const rowBg = hasError ? "#fff5f5" : idx % 2 === 0 ? "#ffffff" : "#f8fafc";
                const rowBorder = hasError ? "1px solid #fecaca" : "1px solid #f1f5f9";
                return (
                  <tr key={log.id} style={{ background: rowBg, borderBottom: rowBorder, verticalAlign: "top" }}>
                    <td style={{ padding: "9px 14px", color: "#94a3b8", fontWeight: 600, whiteSpace: "nowrap" }}>{idx + 1}</td>
                    <td style={{ padding: "9px 14px", whiteSpace: "nowrap" }}>
                      <span style={{ background: "#1e293b", color: "#fff", borderRadius: 4, padding: "2px 7px", fontSize: 10, fontWeight: 800, letterSpacing: "0.05em" }}>
                        {(log.event_type || "Unknown").replace(/_/g, " ").toUpperCase()}
                      </span>
                    </td>
                    <td style={{ padding: "9px 14px", color: "#475569", whiteSpace: "nowrap" }}>{formatLogDateTime(log.created_at)}</td>
                    <td style={{ padding: "9px 14px", whiteSpace: "nowrap" }}>
                      <Link href={`/admin/clients/${log.client_id}/logs`} style={{ color: "#2563eb", fontWeight: 700, textDecoration: "none", fontSize: 12 }}>{log.business_name || "Unknown"}</Link>
                      <span style={{ color: "#94a3b8", fontSize: 10, marginLeft: 5 }}>#{log.client_id}</span>
                    </td>
                    <td style={{ padding: "9px 14px", whiteSpace: "nowrap" }}>
                      <span style={{ padding: "2px 10px", borderRadius: 99, fontSize: 10, fontWeight: 700, background: ms.bg, color: ms.color, border: `1px solid ${ms.border}`, display: "inline-block" }}>{medium}</span>
                    </td>
                    <MessageCell log={log} />
                    <td style={{ padding: "9px 14px", color: "#475569", whiteSpace: "nowrap" }}>{formatLogDateTime(log.created_at)}</td>
                    <td style={{ padding: "9px 14px", maxWidth: 260 }}>
                      {errorText ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <span style={{ color: "#dc2626", fontWeight: 600, fontSize: 11, display: "block", wordBreak: "break-word", whiteSpace: "pre-wrap", maxWidth: 280, lineHeight: 1.5 }}>{errorText.replace(/^(Failed:\s*)/i, '')}</span>
                          <span style={{ fontSize: 10, fontWeight: 600, color: "#b45309", background: "#fefce8", padding: "4px 8px", borderRadius: 4, border: "1px solid #fef08a", display: "inline-block" }}>{"\uD83D\uDCA1"} Solution: {getFixSuggestion(errorText)}</span>
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <span style={{ color: "#16a34a", fontWeight: 700, display: "flex", alignItems: "center", gap: 4 }}><CheckCircle size={12} /> Successfully Sent</span>
                          {hasMissingVars && <span style={{ fontSize: 10, fontWeight: 600, color: "#b45309", background: "#fefce8", padding: "4px 8px", borderRadius: 4, border: "1px solid #fef08a", display: "inline-block" }}>{"\uD83D\uDCA1"} Solution: Remap the variables properly in automation rules.</span>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

const getChannelFromLog = (status: string): 'OFFICIAL' | 'UNOFFICIAL' | 'SMS' | 'EMAIL' | 'SYNC' | 'OTHER' => {
  if (!status) return 'OTHER';
  if (status.startsWith('[O-WA]')) return 'OFFICIAL';
  if (status.startsWith('[U-WA]')) return 'UNOFFICIAL';
  if (status.startsWith('[SMS]')) return 'SMS';
  if (status.startsWith('[EMAIL]')) return 'EMAIL';
  if (status.startsWith('[SYNC]')) return 'SYNC';
  return 'OTHER';
};

export default function ClientManagement() {
  const [clients, setClients] = useState<any[]>([]);
  const [filteredClients, setFilteredClients] = useState<any[]>([]);
  const [errorLogs, setErrorLogs] = useState<any[]>([]);
  const [allLogs, setAllLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [openDropdown, setOpenDropdown] = useState<number | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState("ALL");
  const [showFilterDropdown, setShowFilterDropdown] = useState(false);
  const [showDefaulters, setShowDefaulters] = useState(false);
  const [showErrorPanel, setShowErrorPanel] = useState(false);
  const [showEventLogs, setShowEventLogs] = useState(false);

  const [phoneNumber, setPhoneNumber] = useState<string | undefined>("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newClientIndustry, setNewClientIndustry] = useState<string>("");

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<any>(null);
  const [editPhoneNumber, setEditPhoneNumber] = useState<string | undefined>("");

  const [isWaModalOpen, setIsWaModalOpen] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [waCreds, setWaCreds] = useState({ phoneId: "", token: "" });
  const [waOtp, setWaOtp] = useState("");
  const [waPin, setWaPin] = useState("");
  const [waLoading, setWaLoading] = useState({ req: false, verify: false, register: false });
  const [waError, setWaError] = useState("");
  const [errorView, setErrorView] = useState<'OFFICIAL' | 'UNOFFICIAL' | 'SMS' | 'EMAIL' | 'SYNC'>('OFFICIAL');

  const [businessTypeFilter, setBusinessTypeFilter] = useState<string>("ALL");
  const [businessTypeMap, setBusinessTypeMap] = useState<Record<number, string>>({});
  const [showBizTypeDropdown, setShowBizTypeDropdown] = useState(false);
  const [hasWriteAccess, setHasWriteAccess] = useState(false);

  // 🔴 NEW (CHANGE 1): State for disconnected U-WA panel
  const [showDisconnectedUwa, setShowDisconnectedUwa] = useState(false);

  // 🟢 NEW: Flaky U-WA panel — clients whose unofficial session reconnected
  // more than once in the last 48h (keeps dropping & reconnecting).
  const FLAKY_UWA_HOURS = 48;
  const [showFlakyUwa, setShowFlakyUwa] = useState(false);
  const [flakyUwaClients, setFlakyUwaClients] = useState<any[]>([]);

  // 🟢 Wellzone ID — inline-editable per client (saved on the tenant row).
  const [wellzone, setWellzone] = useState<Record<number, string>>({});
  const wellzoneSaved = useRef<Record<number, string>>({});
  const saveWellzone = async (id: number, value: string) => {
    const v = value.trim();
    if ((wellzoneSaved.current[id] || "") === v) return; // no change → skip
    const r = await setWellzoneId(id, v);
    if (r?.success) { wellzoneSaved.current[id] = v; toast.success("Wellzone ID saved"); }
    else toast.error(r?.error || "Failed to save Wellzone ID");
  };

  const filterOptions = [
    { label: "All Clients", value: "ALL" },
    { label: "Defaulter Users for Official Whatsapp", value: "DEFAULTERS" },
    { label: "Official WA (Active)", value: "OWA_ACTIVE" },
    { label: "Unofficial WA (Active)", value: "UWA_ACTIVE" },
    { label: "Only Official WA", value: "OWA_ONLY" },
    { label: "Only Unofficial WA", value: "UWA_ONLY" },
    { label: "Email (Active)", value: "MAIL_ACTIVE" },
    { label: "SMS (Active)", value: "SMS_ACTIVE" },
    // 🔴 NEW (CHANGE 2): Added filter option for disconnected U-WA
    { label: "Disconnected U-WA (Previously Connected)", value: "UWA_DISCONNECTED" },
    { label: "All Channels Disabled", value: "INACTIVE_ALL" },
  ];

  const getBusinessType = (client: any): string =>
    businessTypeMap[client.id] || client.branches?.[0]?.business_type || client.business_type || "";

  const businessTypes = useMemo(() => {
    const types = new Set<string>();
    Object.values(businessTypeMap).forEach(bt => { if (bt) types.add(bt); });
    return Array.from(types).sort();
  }, [businessTypeMap]);

  async function fetchData() {
    setLoading(true);
    try {
      const [clientsResult, logsResult, bizTypes, flakyResult, wellzoneMap] = await Promise.all([
        getAllClients(),
        getAllMessageLogs(),
        getClientBusinessTypes(),
        getRepeatedUwaConnections(FLAKY_UWA_HOURS),
        getWellzoneIds(),
      ]);
      setWellzone(wellzoneMap || {});
      wellzoneSaved.current = { ...(wellzoneMap || {}) };
      if (clientsResult.success) {
        setClients(clientsResult.clients || []);
        setFilteredClients(clientsResult.clients || []);
      } else {
        toast.error(clientsResult.error || "Failed to fetch clients");
      }
      setFlakyUwaClients(flakyResult?.success ? (flakyResult.clients || []) : []);
      if (logsResult.success) {
        const all = logsResult.logs || [];
        setAllLogs(all);
        const failedLogs = all.filter((l: any) => {
          const s = (l.status || "").toLowerCase();
          const c = (l.content || "");
          const hardFail = s.includes('fail') || s.includes('error');
          const softFail = (s.includes('sent') || s.includes('delivered'))
            && (c.includes('N/A') || c.includes('undefined') || c.includes('{{'));
          return hardFail || softFail;
        });
        const seen = new Set();
        const deduplicatedErrors = failedLogs.filter((l: any) => {
          const key = `${l.client_id}_${l.event_type}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        setErrorLogs(deduplicatedErrors);
      } else {
        toast.error(logsResult.error || "Failed to fetch logs");
      }
      setBusinessTypeMap(bizTypes || {});
    } catch (err: any) {
      toast.error(err.message || "An error occurred");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    checkWriteAccess().then(setHasWriteAccess);
    fetchData();
    const close = () => { setOpenDropdown(null); setShowFilterDropdown(false); setShowBizTypeDropdown(false); };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  // ============================================================================
  // Compute per-client last-sent times FROM LOGS (must be declared before the
  // filter useEffect that depends on it).
  // ============================================================================
  const clientLastSentTimes = useMemo(() => {
    const map: Record<number, { officialLastSent: string | null; unofficialLastSent: string | null; }> = {};
    for (const log of allLogs) {
      const cid = log.client_id;
      if (!map[cid]) map[cid] = { officialLastSent: null, unofficialLastSent: null };
      const s = (log.status || "").toLowerCase();
      const isSentOrDelivered = s.includes("sent") || s.includes("delivered") || s.includes("success") || s.includes("read");
      if (!isSentOrDelivered) continue;
      const logTime = log.created_at;
      if (log.status.startsWith("[O-WA]")) {
        if (!map[cid].officialLastSent || new Date(logTime) > new Date(map[cid].officialLastSent!)) {
          map[cid].officialLastSent = logTime;
        }
      } else if (log.status.startsWith("[U-WA]")) {
        if (!map[cid].unofficialLastSent || new Date(logTime) > new Date(map[cid].unofficialLastSent!)) {
          map[cid].unofficialLastSent = logTime;
        }
      }
    }
    return map;
  }, [allLogs]);

  useEffect(() => {
    let result = clients;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(c =>
        (c.name ?? "").toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q) ||
        c.id.toString() === q ||
        c.id.toString().includes(q)
      );
    }
    if (activeFilter !== "ALL") {
      const now = Date.now();
      const ms48 = 48 * 3600 * 1000;
      result = result.filter(c => {
        const lo = c.last_official_sent_at || c.lastOfficialSentAt;
        const err = c.last_official_error || c.lastError;
        switch (activeFilter) {
          case "DEFAULTERS": {
            if (!c.hasOfficialCreds || !c.whatsapp_active) return false;
            const t = lo ? new Date(lo).getTime() : 0;
            return t === 0 || now - t > ms48 || (!!err && isOfficialError(err));
          }
          case "TOTAL_ACTIVE": return c.whatsapp_active || c.unofficial_wa_active || c.email_active || c.sms_active;
          case "UWA_CONNECTED": return c.tenant?.wa_unofficial_status === "CONNECTED";
          case "WA_ACTIVE":
          case "OWA_ACTIVE": {
            if (!c.whatsapp_active) return false;
            const la = c.lastMessageDeliveredAt || lo;
            return la && now - new Date(la).getTime() <= ms48;
          }
          case "UWA_ACTIVE": return c.unofficial_wa_active;
          case "MAIL_ACTIVE": return c.email_active;
          case "SMS_ACTIVE": return c.sms_active;
          case "OWA_ONLY": return c.whatsapp_active && !c.unofficial_wa_active && !c.email_active && !c.sms_active;
          case "UWA_ONLY": return !c.whatsapp_active && c.unofficial_wa_active && !c.email_active && !c.sms_active;
          case "OWA_ONLY_WA": return c.whatsapp_active && !c.unofficial_wa_active;
          case "UWA_ONLY_WA": return !c.whatsapp_active && c.unofficial_wa_active;
          case "BOTH_WA": return c.whatsapp_active && c.unofficial_wa_active;
          // 🔴 NEW (CHANGE 3): Filter — was connected but now NOT connected
          // Uses 3 signals: log-derived U-WA sends, backend lastUnofficialSentAt, or U-WA toggle ON
          case "UWA_DISCONNECTED": {
            const hasUwaHistory = !!(
              clientLastSentTimes[c.id]?.unofficialLastSent ||
              c.lastUnofficialSentAt ||
              c.unofficial_wa_active
            );
            const isNotConnected = c.tenant?.wa_unofficial_status !== "CONNECTED";
            return hasUwaHistory && isNotConnected;
          }
          case "INACTIVE_ALL": return !c.whatsapp_active && !c.unofficial_wa_active && !c.email_active && !c.sms_active;
          default: return true;
        }
      });
    }
    if (businessTypeFilter !== "ALL") {
      result = result.filter(c => getBusinessType(c) === businessTypeFilter);
    }

    // 🔴 Sort descending — most recently disconnected first
    if (activeFilter === "UWA_DISCONNECTED") {
      result.sort((a, b) => {
        const tA = new Date(clientLastSentTimes[a.id]?.unofficialLastSent || a.lastUnofficialSentAt || 0).getTime();
        const tB = new Date(clientLastSentTimes[b.id]?.unofficialLastSent || b.lastUnofficialSentAt || 0).getTime();
        return tB - tA;
      });
    }

    setFilteredClients(result);
    // 🔴 CHANGED (CHANGE 4): Added clientLastSentTimes to deps
  }, [searchQuery, activeFilter, businessTypeFilter, clients, clientLastSentTimes]);

  const defaulterClients = useMemo(() => {
    const now = Date.now();
    const ms48 = 48 * 3600 * 1000;
    return clients.reduce((acc: any[], client: any) => {
      if (!client.hasOfficialCreds || !client.whatsapp_active) return acc;
      const logDerivedOfficialTime = clientLastSentTimes[client.id]?.officialLastSent;
      const lo = logDerivedOfficialTime || client.last_official_sent_at || client.lastOfficialSentAt;
      let err = client.last_official_error || client.lastError;
      const clientLogs = allLogs.filter(l => l.client_id === client.id && l.status.startsWith("[O-WA]"));
      const lastLog = clientLogs.length > 0 ? clientLogs[0] : null;
      let injectedError = null;
      if (lastLog) {
        const s = lastLog.status.toLowerCase();
        let hasMissingVars = false;
        if (lastLog.content) { hasMissingVars = lastLog.content.includes('N/A') || lastLog.content.includes('undefined') || lastLog.content.includes('{{'); }
        if (s.includes("fail") || s.includes("error")) {
          const logErr = lastLog.status.replace(/^\[O-WA\]\s*(Failed:\s*)?/i, '').trim();
          if (isOfficialError(logErr)) { injectedError = logErr; err = injectedError; }
        } else if (s.includes("sent") && hasMissingVars) {
          injectedError = "Async Meta Error: Variable Mismatch / Missing Data";
          err = injectedError;
        } else if (s.includes("sent") || s.includes("delivered")) {
          const lastLogTime = new Date(lastLog.created_at).getTime();
          const dbErrTime = client.last_official_error_at ? new Date(client.last_official_error_at).getTime() : 0;
          if (dbErrTime > 0 && lastLogTime > dbErrTime) err = null;
        }
      }
      const hasError = !!err && isOfficialError(err);
      const errTime = client.last_official_error_at ? new Date(client.last_official_error_at).getTime() : 0;
      const sucTime = lo ? new Date(lo).getTime() : 0;
      const loTime = lo ? new Date(lo).getTime() : 0;
      const isErrorValid = hasError && (injectedError || errTime >= sucTime || sucTime === 0);
      const isDefaulter = isErrorValid || loTime === 0 || now - loTime > ms48;
      if (isDefaulter) acc.push({ ...client, display_error: isErrorValid ? err : null });
      return acc;
    }, []);
  }, [clients, allLogs, clientLastSentTimes]);

  // 🔴 NEW (CHANGE 5): Compute disconnected U-WA clients — was connected but now not
  const disconnectedUwaClients = useMemo(() => {
    return clients
      .filter(c => {
        const hasUwaHistory = !!(
          clientLastSentTimes[c.id]?.unofficialLastSent ||
          c.lastUnofficialSentAt ||
          c.unofficial_wa_active
        );
        const isNotConnected = c.tenant?.wa_unofficial_status !== "CONNECTED";
        return hasUwaHistory && isNotConnected;
      })
      .map(c => ({
        ...c,
        lastUwaActivity: clientLastSentTimes[c.id]?.unofficialLastSent || c.lastUnofficialSentAt || null,
      }))
      .sort((a, b) => {
        const tA = a.lastUwaActivity ? new Date(a.lastUwaActivity).getTime() : 0;
        const tB = b.lastUwaActivity ? new Date(b.lastUwaActivity).getTime() : 0;
        return tB - tA;
      });
  }, [clients, clientLastSentTimes]);

  const erroredOfficialLogs = useMemo(() => errorLogs.filter(l => getChannelFromLog(l.status) === 'OFFICIAL'), [errorLogs]);
  const erroredUnofficialLogs = useMemo(() => errorLogs.filter(l => getChannelFromLog(l.status) === 'UNOFFICIAL'), [errorLogs]);
  const erroredSmsLogs = useMemo(() => errorLogs.filter(l => getChannelFromLog(l.status) === 'SMS'), [errorLogs]);
  const erroredEmailLogs = useMemo(() => errorLogs.filter(l => getChannelFromLog(l.status) === 'EMAIL'), [errorLogs]);
  const erroredSyncLogs = useMemo(() => errorLogs.filter(l => getChannelFromLog(l.status) === 'SYNC'), [errorLogs]);

  const activeErrorLogs =
    errorView === 'OFFICIAL' ? erroredOfficialLogs :
      errorView === 'UNOFFICIAL' ? erroredUnofficialLogs :
        errorView === 'SMS' ? erroredSmsLogs :
          errorView === 'EMAIL' ? erroredEmailLogs :
            erroredSyncLogs;

  const stats = useMemo(() => ({
    totalActive: clients.filter(c => c.whatsapp_active || c.unofficial_wa_active || c.email_active || c.sms_active).length,
    linkedUwa: clients.filter(c => c.tenant?.wa_unofficial_status === "CONNECTED").length,
    activeWa: clients.filter(c => {
      if (!c.whatsapp_active) return false;
      const logDerivedOfficialTime = clientLastSentTimes[c.id]?.officialLastSent;
      const lo = logDerivedOfficialTime || c.last_official_sent_at || c.lastOfficialSentAt;
      return lo && Date.now() - new Date(lo).getTime() <= 48 * 3600 * 1000;
    }).length,
    onlyOwa: clients.filter(c => c.whatsapp_active && !c.unofficial_wa_active).length,
    onlyUwa: clients.filter(c => !c.whatsapp_active && c.unofficial_wa_active).length,
    bothWa: clients.filter(c => c.whatsapp_active && c.unofficial_wa_active).length,
    // 🔴 NEW (CHANGE 5): Disconnected U-WA stat
    disconnectedUwa: clients.filter(c => {
      const hasUwaHistory = !!(
        clientLastSentTimes[c.id]?.unofficialLastSent ||
        c.lastUnofficialSentAt ||
        c.unofficial_wa_active
      );
      const isNotConnected = c.tenant?.wa_unofficial_status !== "CONNECTED";
      return hasUwaHistory && isNotConnected;
    }).length,
  }), [clients, clientLastSentTimes]);

  async function handleAddClient(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setIsSubmitting(true);
    const fd = new FormData(e.currentTarget);
    fd.set("phone", (phoneNumber || "").replace('+', ''));
    try {
      const r = await createClient(fd);
      if (r.success) { toast.success("Client added"); setIsModalOpen(false); setPhoneNumber(""); setNewClientIndustry(""); fetchData(); }
      else toast.error(r.error || "Failed");
    } catch { toast.error("Error"); }
    finally { setIsSubmitting(false); }
  }

  async function handleEditClient(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!editingClient) return; setIsSubmitting(true);
    const fd = new FormData(e.currentTarget);
    try {
      const r = await updateClientInfo(editingClient.id, {
        name: fd.get("name")?.toString() || "",
        email: fd.get("email")?.toString() || "",
        phone: (editPhoneNumber || "").replace('+', ''),
        business_type: fd.get("business_type")?.toString() || "",
      });
      if (r.success) { toast.success("Updated"); setIsEditModalOpen(false); setEditingClient(null); fetchData(); }
      else toast.error(r.error || "Failed");
    } catch { toast.error("Error"); }
    finally { setIsSubmitting(false); }
  }

  function openEditModal(client: any) {
    setEditingClient(client);
    const p = client.phone || client.cont || "";
    setEditPhoneNumber(p.startsWith("+") ? p : `+${p}`);
    setIsEditModalOpen(true); setOpenDropdown(null);
  }

  async function handleToggle(clientId: number, channel: 'whatsapp' | 'unofficial_wa' | 'email' | 'sms', cur: boolean) {
    const nxt = !cur;
    // Restriction: cannot connect any channel until the client has a branch with a generated token.
    if (nxt) {
      const target = clients.find(c => c.id === clientId);
      const canConnect = target?.canConnectChannels ?? (target?.branches || []).some((b: any) => !!b?.token);
      if (!canConnect) {
        return toast.error("Add a branch and generate its token before connecting any channel.");
      }
    }
    setFilteredClients(prev => prev.map(c => c.id === clientId ? { ...c, [`${channel}_active`]: nxt } : c));
    setClients(prev => prev.map(c => c.id === clientId ? { ...c, [`${channel}_active`]: nxt } : c));
    const r = await toggleClientChannel(clientId, channel, nxt);
    if (!r.success) { toast.error(`Failed to update ${channel}`); fetchData(); }
    else toast.success(`${channel.toUpperCase()} ${nxt ? 'Enabled' : 'Disabled'}`);
  }

  const handleRegisterNumber = async () => {
    if (!waCreds.phoneId || !waCreds.token || !waPin) return toast.error("Phone ID, Token, and PIN are required");
    setWaLoading({ ...waLoading, register: true }); setWaError("");
    const r = await registerWhatsAppNumber(waCreds.phoneId, waCreds.token, waPin);
    if (r.success) { toast.success("Activated!"); setIsWaModalOpen(false); setNeedsVerification(false); }
    else { setNeedsVerification(true); setWaError(r.error || "Activation failed \u2014 verify first."); }
    setWaLoading({ ...waLoading, register: false });
  };

  const handleRequestCode = async () => {
    if (!waCreds.phoneId || !waCreds.token) return toast.error("Missing credentials");
    setWaLoading({ ...waLoading, req: true }); setWaError("");
    const r = await requestWhatsAppCode(waCreds.phoneId, waCreds.token);
    if (r.success) toast.success("OTP sent!"); else setWaError(r.error || "Failed to request code.");
    setWaLoading({ ...waLoading, req: false });
  };

  const handleVerifyCode = async () => {
    if (!waCreds.phoneId || !waCreds.token || !waOtp) return toast.error("Missing fields");
    setWaLoading({ ...waLoading, verify: true }); setWaError("");
    const r = await verifyWhatsAppCode(waCreds.phoneId, waCreds.token, waOtp);
    if (r.success) toast.success("Verified! Click Activate."); else setWaError(r.error || "Verification failed.");
    setWaLoading({ ...waLoading, verify: false });
  };

  const bizTypeDot = (bt: string): string => {
    const map: Record<string, string> = { "Salon": "bg-pink-500", "Gym": "bg-emerald-500", "Aesthetic Clinic": "bg-blue-500", "Pet Clinic": "bg-purple-500", "Pet": "bg-purple-500", "Car Detailing": "bg-amber-500", "Clinic": "bg-cyan-500" };
    return map[bt] ?? "bg-slate-400";
  };

  // 🔴 NEW (CHANGE 5): Human-readable time-ago for disconnect panel
  const timeAgo = (dateStr: string | null): string => {
    if (!dateStr) return "Unknown";
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30);
    return `${months}mo ago`;
  };

  return (
    <main className="clients-main">
      <Toaster position="top-right" />

      {/* WA REGISTRATION MODAL */}
      {isWaModalOpen && (
        <div className="modal-overlay z-[150]" onClick={() => { setIsWaModalOpen(false); setNeedsVerification(false); setWaError(""); }}>
          <div className="bg-white rounded-lg shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2"><ShieldCheck className="text-green-600" size={20} /> WhatsApp Activation Hub</h2>
              <button onClick={() => { setIsWaModalOpen(false); setNeedsVerification(false); setWaError(""); }} className="text-slate-400 hover:bg-slate-200 p-1.5 rounded-md transition-colors"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-6">
              <div className="bg-blue-50/50 p-4 rounded-lg border border-blue-100 space-y-3">
                <h3 className="text-[12px] font-bold text-blue-800 uppercase tracking-wider">1. Credentials & PIN</h3>
                <input type="text" placeholder="Phone Number ID" className="w-full text-[14px] border border-blue-200 rounded p-2.5 outline-none focus:border-blue-500 bg-white" value={waCreds.phoneId} onChange={e => setWaCreds({ ...waCreds, phoneId: e.target.value })} />
                <input type="password" placeholder="System User Access Token" className="w-full text-[14px] border border-blue-200 rounded p-2.5 outline-none focus:border-blue-500 bg-white" value={waCreds.token} onChange={e => setWaCreds({ ...waCreds, token: e.target.value })} />
                <input type="text" placeholder="6-Digit PIN" className="w-full text-[14px] border border-blue-200 rounded p-2.5 outline-none focus:border-blue-500 bg-white" value={waPin} onChange={e => setWaPin(e.target.value)} />
                <button onClick={handleRegisterNumber} disabled={waLoading.register} className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-2.5 rounded text-[13px] flex justify-center items-center gap-2 disabled:opacity-50 mt-2">
                  {waLoading.register ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />} Activate Number
                </button>
              </div>
              {needsVerification && (
                <div className="pt-4 border-t border-slate-200 space-y-4 animate-in slide-in-from-top-2">
                  <div className="flex items-center gap-2"><AlertCircle size={16} className="text-amber-500" /><h3 className="text-[13px] font-bold text-amber-700">Verification Required</h3></div>
                  <div className="flex items-center gap-3">
                    <button onClick={handleRequestCode} disabled={waLoading.req} className="w-1/3 bg-slate-800 hover:bg-slate-900 text-white font-bold py-2.5 rounded text-[13px] flex justify-center items-center gap-2 disabled:opacity-50">
                      {waLoading.req ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send OTP
                    </button>
                    <p className="text-[12px] text-slate-500 flex-1">Sends an SMS code to the phone number.</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <input type="text" placeholder="Enter SMS OTP" className="flex-1 text-[14px] border border-slate-300 rounded p-2.5 outline-none focus:border-slate-500" value={waOtp} onChange={e => setWaOtp(e.target.value)} />
                    <button onClick={handleVerifyCode} disabled={waLoading.verify} className="w-1/3 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold py-2.5 rounded text-[13px] flex justify-center items-center gap-2 disabled:opacity-50">
                      {waLoading.verify ? <Loader2 size={14} className="animate-spin" /> : "Verify"}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 italic text-center">Once verified, click Activate Number again.</p>
                </div>
              )}
              {waError && (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-md p-3.5 text-[13px] leading-relaxed flex items-start gap-2.5 animate-in fade-in slide-in-from-top-2">
                  <AlertCircle size={16} className="mt-0.5 flex-shrink-0 text-red-600" /><span>{waError}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CREATE CLIENT MODAL */}
      {isModalOpen && (
        <div className="modal-overlay z-[100]" onClick={() => setIsModalOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <button onClick={() => setIsModalOpen(false)} className="modal-close"><X size={20} /></button>
            {/* <h2 className="modal-title">Add New Client</h2> */}
            <form onSubmit={handleAddClient} className="modal-form">
              <div className="form-group"><input name="name" required placeholder="Full Name" className="form-input" /></div>
              <div className="form-group"><input name="email" type="email" required placeholder="Email Address" className="form-input" /></div>
              <div className="form-group mb-3">
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Industry <span className="text-red-400">*</span></label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { value: "Salon", emoji: "\uD83D\uDC87", color: "hover:border-pink-400 hover:bg-pink-50" },
                    { value: "Gym", emoji: "\uD83C\uDFCB\uFE0F", color: "hover:border-emerald-400 hover:bg-emerald-50" },
                    { value: "Pet Clinic", emoji: "\uD83D\uDC3E", color: "hover:border-purple-400 hover:bg-purple-50" },
                    { value: "Aesthetic Clinic", emoji: "\u2728", color: "hover:border-blue-400 hover:bg-blue-50" },
                    { value: "Car Detailing", emoji: "\uD83D\uDE97", color: "hover:border-amber-400 hover:bg-amber-50" },
                  ].map(opt => (
                    <label key={opt.value} className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border-2 cursor-pointer text-[12px] font-bold transition-all ${newClientIndustry === opt.value ? "border-blue-500 bg-blue-50 text-blue-700" : `border-slate-200 bg-white text-slate-600 ${opt.color}`}`}>
                      <input type="radio" name="business_type" value={opt.value} checked={newClientIndustry === opt.value} onChange={() => setNewClientIndustry(opt.value)} className="hidden" required />
                      <span className="text-base leading-none">{opt.emoji}</span><span>{opt.value}</span>
                      {newClientIndustry === opt.value && (<CheckCircle size={12} className="ml-auto text-blue-500 flex-shrink-0" />)}
                    </label>
                  ))}
                </div>
                {!newClientIndustry && (<p className="text-[10px] text-amber-600 mt-1 flex items-center gap-1"><AlertCircle size={10} /> Please select an industry type</p>)}
              </div>
              <div className="form-group mb-4">
                <div className="border border-slate-300 rounded-md focus-within:border-blue-500 overflow-hidden bg-white px-3 py-2">
                  <PhoneInput placeholder="Enter phone number" defaultCountry="IN" value={phoneNumber} onChange={setPhoneNumber} className="text-[14px] outline-none" required />
                </div>
              </div>
              <button disabled={isSubmitting || !newClientIndustry} className="btn-submit">{isSubmitting ? <Loader2 className="loading-spinner" size={18} /> : "Create Client"}</button>
            </form>
          </div>
        </div>
      )}

      {/* EDIT CLIENT MODAL */}
      {isEditModalOpen && editingClient && (
        <div className="modal-overlay z-[100]" onClick={() => setIsEditModalOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <button onClick={() => setIsEditModalOpen(false)} className="modal-close"><X size={20} /></button>
            <h2 className="modal-title flex items-center gap-2"><Edit3 size={18} /> Edit Client Info</h2>
            <form onSubmit={handleEditClient} className="modal-form mt-4">
              <div className="form-group"><label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Full Name</label><input name="name" defaultValue={editingClient.name} required placeholder="Full Name" className="form-input" /></div>
              <div className="form-group"><label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Email Address</label><input name="email" type="email" defaultValue={editingClient.email} required placeholder="Email Address" className="form-input" /></div>
              <div className="form-group mb-3">
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Industry</label>
                <select name="business_type" defaultValue={getBusinessType(editingClient) || ""} className="form-input w-full text-[13px] border border-slate-300 rounded p-2 outline-none focus:border-blue-500 bg-white">
                  <option value="">Select Industry...</option>
                  {["Salon", "Gym", "Pet Clinic", "Aesthetic Clinic", "Car Detailing"].map(t => (<option key={t} value={t}>{t}</option>))}
                </select>
              </div>
              <div className="form-group mb-4"><label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Phone Number</label>
                <div className="border border-slate-300 rounded-md focus-within:border-blue-500 overflow-hidden bg-white px-3 py-2">
                  <PhoneInput placeholder="Enter phone number" defaultCountry="IN" value={editPhoneNumber} onChange={setEditPhoneNumber} className="text-[14px] outline-none" required />
                </div>
              </div>
              <button disabled={isSubmitting} className="btn-submit flex items-center justify-center gap-2">{isSubmitting ? <Loader2 className="animate-spin" size={16} /> : "Save Changes"}</button>
            </form>
          </div>
        </div>
      )}

      <div className="clients-container">
        <header className="clients-header">
          <div className="clients-header-info"><h1>Client Directory</h1><p>All registered clients from the system</p></div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2 w-full justify-end">
              <button onClick={fetchData} className="flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 font-bold text-[12px] py-1.5 px-3 rounded transition-colors whitespace-nowrap">
                {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Refresh Data
              </button>
              <Link href="/admin/event-coverage" className="flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 font-bold text-[12px] py-1.5 px-3 rounded transition-colors whitespace-nowrap"><Activity size={14} /> Event Coverage</Link>
              <button onClick={() => setShowEventLogs(!showEventLogs)} className="flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 font-bold text-[12px] py-1.5 px-3 rounded transition-colors whitespace-nowrap"><FileText size={14} /> {showEventLogs ? "Close Event Logs" : "Open Event Logs"}</button>
              {/* 🟢 NEW: Flaky U-WA — clients reconnected >1 time in last 48h */}
              <button onClick={() => setShowFlakyUwa(!showFlakyUwa)} title="Clients whose unofficial WhatsApp connected more than once in the last 48 hours (session keeps dropping & reconnecting)" className={`flex items-center justify-center gap-2 border font-bold text-[12px] py-1.5 px-3 rounded transition-colors whitespace-nowrap ${flakyUwaClients.length > 0 ? "bg-amber-50 hover:bg-amber-100 text-amber-700 border-amber-300" : "bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300"}`}><Repeat size={14} /> Flaky U-WA ({flakyUwaClients.length})</button>
              {/* {hasWriteAccess && (<button onClick={() => setIsModalOpen(true)} className="btn-new-client whitespace-nowrap"><UserPlus size={16} /> New Client</button>)} */}
            </div>
            {hasWriteAccess && (<button onClick={() => setIsWaModalOpen(true)} className="flex items-center justify-center gap-2 w-full max-w-[390px] bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-[12px] py-1.5 px-3 rounded transition-colors"><ShieldCheck size={14} /> WA Registration</button>)}
          </div>
        </header>

        {showEventLogs && (<div className="mt-6 mb-8 animate-in fade-in slide-in-from-top-4"><EventLogTable logs={allLogs} loading={loading} /></div>)}

        {/* SEARCH & FILTER */}
        <div className="flex items-center gap-3 mb-5">
          <div className="search-container flex-1 !mb-0"><Search className="search-icon" size={16} /><input type="text" placeholder="Search by name or email..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className="search-input" /></div>
          <div className="relative">
            <button onClick={e => { e.stopPropagation(); setShowFilterDropdown(!showFilterDropdown); setOpenDropdown(null); }}
              className={`flex items-center gap-2 bg-white border px-3 py-2.5 rounded text-[13px] font-bold shadow-sm ${activeFilter !== "ALL" ? "border-blue-500 text-blue-700 bg-blue-50" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
              <Filter size={14} className={activeFilter !== "ALL" ? "text-blue-500" : "text-slate-400"} />
              {filterOptions.find(o => o.value === activeFilter)?.label || "Filter Clients"}
              <ChevronDown size={14} />
            </button>
            {showFilterDropdown && (
              <div className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-lg shadow-xl z-50 py-1 overflow-hidden animate-in fade-in slide-in-from-top-2">
                {filterOptions.map(opt => (
                  <button key={opt.value} onClick={() => { setActiveFilter(opt.value); setShowFilterDropdown(false); }}
                    className={`w-full text-left px-4 py-2.5 text-[13px] flex items-center justify-between ${activeFilter === opt.value ? 'bg-blue-50 text-blue-700 font-bold border-l-2 border-blue-600' : 'text-slate-700 hover:bg-slate-50 border-l-2 border-transparent'}`}>
                    {opt.label}{activeFilter === opt.value && <CheckCircle size={14} className="text-blue-600" />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Link href="/admin/message-logs" className="flex items-center gap-2 bg-slate-900 text-white px-4 py-2.5 rounded-lg hover:bg-slate-800 text-[13px] font-bold shadow-md active:scale-95"><HistoryIcon size={16} /> Message Logs</Link>
          <div className="stats-badges !m-0 !flex-initial">
            <div className={`stat-badge ${activeFilter === 'TOTAL_ACTIVE' ? 'active' : ''}`} onClick={() => setActiveFilter(activeFilter === 'TOTAL_ACTIVE' ? 'ALL' : 'TOTAL_ACTIVE')}>
              <div className="stat-icon-wrapper blue"><User size={14} /></div>
              <div className="stat-content">
                <span className="stat-value">{stats.totalActive}</span>
                <span className="stat-label">Total Active Clients</span>
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  <button type="button" onClick={(e) => { e.stopPropagation(); setActiveFilter(activeFilter === "OWA_ONLY_WA" ? "ALL" : "OWA_ONLY_WA"); }} className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border transition-colors ${activeFilter === "OWA_ONLY_WA" ? "bg-emerald-600 text-white border-emerald-600" : "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"}`} title="Clients with only Official WA enabled">Only O-WA: {stats.onlyOwa}</button>
                  <button type="button" onClick={(e) => { e.stopPropagation(); setActiveFilter(activeFilter === "UWA_ONLY_WA" ? "ALL" : "UWA_ONLY_WA"); }} className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border transition-colors ${activeFilter === "UWA_ONLY_WA" ? "bg-blue-600 text-white border-blue-600" : "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100"}`} title="Clients with only Unofficial WA enabled">Only U-WA: {stats.onlyUwa}</button>
                  <button type="button" onClick={(e) => { e.stopPropagation(); setActiveFilter(activeFilter === "BOTH_WA" ? "ALL" : "BOTH_WA"); }} className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border transition-colors ${activeFilter === "BOTH_WA" ? "bg-violet-600 text-white border-violet-600" : "bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100"}`} title="Clients with both O-WA and U-WA enabled">Both: {stats.bothWa}</button>
                </div>
              </div>
            </div>
            <div className={`stat-badge ${activeFilter === 'UWA_CONNECTED' ? 'active' : ''}`} onClick={() => setActiveFilter(activeFilter === 'UWA_CONNECTED' ? 'ALL' : 'UWA_CONNECTED')}>
              <div className="stat-icon-wrapper emerald"><ShieldCheck size={14} /></div>
              <div className="stat-content"><span className="stat-value">{stats.linkedUwa}</span><span className="stat-label">Linked U-WhatsApp</span></div>
            </div>
            {/* 🔴 NEW (CHANGE 6): Disconnected U-WA stat badge */}
            {stats.disconnectedUwa > 0 && (
              <div className={`stat-badge ${activeFilter === 'UWA_DISCONNECTED' ? 'active' : ''}`} onClick={() => { setActiveFilter(activeFilter === 'UWA_DISCONNECTED' ? 'ALL' : 'UWA_DISCONNECTED'); setShowDisconnectedUwa(activeFilter !== 'UWA_DISCONNECTED'); }}>
                <div className="stat-icon-wrapper" style={{ background: '#fef2f2' }}><PhoneOff size={14} className="text-red-500" /></div>
                <div className="stat-content">
                  <span className="stat-value" style={{ color: '#dc2626' }}>{stats.disconnectedUwa}</span>
                  <span className="stat-label">Disconnected U-WA</span>
                  <span className="text-[8px] text-red-400 font-bold mt-0.5">Previously connected</span>
                </div>
              </div>
            )}
            <div className={`stat-badge ${activeFilter === 'WA_ACTIVE' ? 'active' : ''}`} onClick={() => setActiveFilter(activeFilter === 'WA_ACTIVE' ? 'ALL' : 'WA_ACTIVE')}>
              <div className="stat-icon-wrapper cyan"><Activity size={14} /></div>
              <div className="stat-content"><span className="stat-value">{stats.activeWa}</span><span className="stat-label">Active WhatsApp Clients</span></div>
            </div>
          </div>
        </div>

        {/* BUSINESS TYPE DROPDOWN FILTER */}
        {businessTypes.length > 0 && (
          <div className="relative mb-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest whitespace-nowrap">Industry:</span>
              <div className="relative">
                <button onClick={() => setShowBizTypeDropdown(prev => !prev)} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-[12px] font-bold shadow-sm transition-all ${businessTypeFilter !== "ALL" ? "border-violet-500 text-violet-700 bg-violet-50" : "border-slate-300 text-slate-700 bg-white hover:bg-slate-50"}`}>
                  {businessTypeFilter === "ALL" ? (<><span className="w-2 h-2 rounded-full bg-slate-400" />All Industries</>) : (<><span className={`w-2 h-2 rounded-full ${bizTypeDot(businessTypeFilter)}`} />{businessTypeFilter}<span className="text-[10px] font-black px-1.5 py-0.5 bg-violet-100 text-violet-700 rounded-full ml-1">{clients.filter(c => getBusinessType(c) === businessTypeFilter).length}</span></>)}
                  <ChevronDown size={13} className={`transition-transform ${showBizTypeDropdown ? "rotate-180" : ""}`} />
                </button>
                {showBizTypeDropdown && (
                  <div className="absolute left-0 top-full mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-xl z-50 py-1.5 overflow-hidden animate-in fade-in slide-in-from-top-2">
                    <button onClick={() => { setBusinessTypeFilter("ALL"); setShowBizTypeDropdown(false); }} className={`w-full flex items-center justify-between px-4 py-2.5 text-[12px] font-bold transition-colors ${businessTypeFilter === "ALL" ? "bg-slate-100 text-slate-800 border-l-2 border-slate-600" : "text-slate-600 hover:bg-slate-50 border-l-2 border-transparent"}`}>
                      <span className="flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-slate-400" />All Industries</span><span className="text-[10px] text-slate-400 font-mono">{clients.length}</span>
                    </button>
                    <div className="h-px bg-slate-100 my-1" />
                    {businessTypes.map(bt => {
                      const count = clients.filter(c => getBusinessType(c) === bt).length;
                      const isActive = businessTypeFilter === bt;
                      return (
                        <button key={bt} onClick={() => { setBusinessTypeFilter(bt); setShowBizTypeDropdown(false); }} className={`w-full flex items-center justify-between px-4 py-2.5 text-[12px] font-bold transition-colors ${isActive ? "bg-violet-50 text-violet-800 border-l-2 border-violet-600" : "text-slate-600 hover:bg-slate-50 border-l-2 border-transparent"}`}>
                          <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full flex-shrink-0 ${bizTypeDot(bt)}`} />{bt}</span>
                          <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${isActive ? "bg-violet-100 text-violet-700" : "bg-slate-100 text-slate-500"}`}>{count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {businessTypeFilter !== "ALL" && (
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-violet-50 border border-violet-200 rounded-lg text-[11px]">
                  <span className={`w-1.5 h-1.5 rounded-full ${bizTypeDot(businessTypeFilter)}`} /><span className="font-bold text-violet-700">{businessTypeFilter}</span>
                  <span className="text-violet-500 font-mono">{"\u00B7"} {filteredClients.length} client{filteredClients.length !== 1 ? "s" : ""}</span>
                  <button onClick={() => setBusinessTypeFilter("ALL")} className="ml-1 text-violet-400 hover:text-violet-700 transition-colors" title="Clear filter"><X size={12} /></button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 🟢 NEW: FLAKY U-WA PANEL — connected >1 time in last 48h (reconnect loop) */}
        {showFlakyUwa && (
          <div className="mb-6 rounded-lg border border-amber-200 overflow-hidden shadow-sm bg-white">
            <div className="bg-amber-50 p-4 flex justify-between items-center cursor-pointer hover:bg-amber-100 transition-colors" onClick={() => setShowFlakyUwa(false)}>
              <div className="flex items-center gap-3">
                <div className="bg-amber-200 p-2 rounded-full"><Repeat className="text-amber-600" size={20} /></div>
                <div>
                  <h3 className="font-bold text-amber-800 text-[15px]">Flaky Unofficial WhatsApp ({flakyUwaClients.length})</h3>
                  <p className="text-[12px] text-amber-600">Clients whose unofficial WhatsApp connected more than once in the last {FLAKY_UWA_HOURS}h — the session keeps dropping &amp; reconnecting. Sorted by reconnect count.</p>
                </div>
              </div>
              <ChevronUp className="text-amber-500" />
            </div>
            <div className="p-4 border-t border-amber-100 animate-in slide-in-from-top-2">
              {flakyUwaClients.length === 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2 text-[12px] text-slate-500 py-6 text-center">
                  <CheckCircle size={16} className="text-emerald-500" />
                  No clients have reconnected more than once in the last {FLAKY_UWA_HOURS} hours.
                  <span className="text-slate-400">Connection history is recorded from now onward.</span>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-left">
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">#</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Client</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Industry</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Number</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Reconnects ({FLAKY_UWA_HOURS}h)</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Current Status</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Last Connected</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flakyUwaClients.map((client: any, idx: number) => {
                        const bt = getBusinessType(client);
                        const status = client.currentStatus || "UNKNOWN";
                        const count = client.connectionCount || 0;
                        const countStyle = count >= 5
                          ? "bg-red-100 text-red-700 border-red-200"
                          : count >= 3
                            ? "bg-orange-100 text-orange-700 border-orange-200"
                            : "bg-amber-100 text-amber-700 border-amber-200";
                        const statusStyle = status === "CONNECTED"
                          ? "bg-emerald-100 text-emerald-700 border-emerald-200"
                          : status === "QR_READY" || status === "INITIALIZING"
                            ? "bg-amber-100 text-amber-700 border-amber-200"
                            : "bg-slate-100 text-slate-600 border-slate-200";
                        return (
                          <tr key={`flaky-${client.id}`} className={`${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-amber-50/50 transition-colors border-b border-slate-100`}>
                            <td className="p-2.5 font-mono text-slate-400 font-bold">{idx + 1}</td>
                            <td className="p-2.5">
                              <Link href={`/admin/clients/${client.id}/automation`} className="text-blue-600 hover:underline font-bold text-[12px]">{client.name || "Unnamed"}</Link>
                              <div className="text-[10px] text-slate-400 font-mono">#{client.id}</div>
                              <div className="text-[10px] text-slate-400">{client.email || ""}</div>
                            </td>
                            <td className="p-2.5">
                              {bt ? (<span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-full border bg-slate-100 text-slate-600 border-slate-200"><span className={`w-1.5 h-1.5 rounded-full ${bizTypeDot(bt)}`} />{bt}</span>) : <span className="text-slate-300 text-[10px]">{"—"}</span>}
                            </td>
                            <td className="p-2.5 text-[11px] text-slate-600 font-mono">{client.number || client.phone || "—"}</td>
                            <td className="p-2.5">
                              <span className={`inline-flex items-center gap-1.5 text-[11px] font-black px-2 py-1 rounded-full border ${countStyle}`}>
                                <Repeat size={10} /> {count}{"×"}
                              </span>
                            </td>
                            <td className="p-2.5">
                              <span className={`inline-flex items-center gap-1 text-[9px] font-bold px-2 py-1 rounded-full border uppercase tracking-wider ${statusStyle}`}>
                                {status === "CONNECTED" ? <ShieldCheck size={8} /> : <PhoneOff size={8} />} {status}
                              </span>
                            </td>
                            <td className="p-2.5">
                              <div className="text-[11px] font-bold text-slate-700">{fmt(client.lastConnectedAt)}</div>
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700"><Clock size={9} /> {timeAgo(client.lastConnectedAt)}</span>
                            </td>
                            <td className="p-2.5">
                              <div className="flex items-center gap-1">
                                <Link href={`/admin/clients/${client.id}/settings`} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-all" title="Settings"><Settings size={14} /></Link>
                                <Link href={`/admin/clients/${client.id}/automation`} className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-all" title="Automations"><Activity size={14} /></Link>
                                <Link href={`/admin/clients/${client.id}/logs`} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded transition-all" title="Logs"><HistoryIcon size={14} /></Link>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 🔴 NEW (CHANGE 6): DISCONNECTED U-WA PANEL — collapsible table */}
        {!loading && disconnectedUwaClients.length > 0 && (
          <div className="mb-6 rounded-lg border border-orange-200 overflow-hidden shadow-sm bg-white">
            <div className="bg-orange-50 p-4 flex justify-between items-center cursor-pointer hover:bg-orange-100 transition-colors" onClick={() => setShowDisconnectedUwa(!showDisconnectedUwa)}>
              <div className="flex items-center gap-3">
                <div className="bg-orange-200 p-2 rounded-full"><PhoneOff className="text-orange-600" size={20} /></div>
                <div>
                  <h3 className="font-bold text-orange-800 text-[15px]">Disconnected U-WA Clients ({disconnectedUwaClients.length})</h3>
                  <p className="text-[12px] text-orange-600">Previously connected clients whose U-WA session expired or disconnected. Sorted by last activity (newest first).</p>
                </div>
              </div>
              {showDisconnectedUwa ? <ChevronUp className="text-orange-500" /> : <ChevronDown className="text-orange-500" />}
            </div>
            {showDisconnectedUwa && (
              <div className="p-4 border-t border-orange-100 animate-in slide-in-from-top-2">
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-left">
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">#</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Client</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Industry</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Contact</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Current Status</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Last U-WA Activity</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Disconnected Since</th>
                        <th className="p-2.5 font-bold text-slate-500 text-[10px] uppercase tracking-wider border-b border-slate-200">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {disconnectedUwaClients.map((client: any, idx: number) => {
                        const bt = getBusinessType(client);
                        const uwaStatus = client.tenant?.wa_unofficial_status || "UNKNOWN";
                        return (
                          <tr key={`duwa-${client.id}`} className={`${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-orange-50/50 transition-colors border-b border-slate-100`}>
                            <td className="p-2.5 font-mono text-slate-400 font-bold">{idx + 1}</td>
                            <td className="p-2.5">
                              <Link href={`/admin/clients/${client.id}/automation`} className="text-blue-600 hover:underline font-bold text-[12px]">{client.name || "Unnamed"}</Link>
                              <div className="text-[10px] text-slate-400 font-mono">#{client.id}</div>
                              <div className="text-[10px] text-slate-400">{client.email || ""}</div>
                            </td>
                            <td className="p-2.5">
                              {bt ? (<span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-full border bg-slate-100 text-slate-600 border-slate-200"><span className={`w-1.5 h-1.5 rounded-full ${bizTypeDot(bt)}`} />{bt}</span>) : <span className="text-slate-300 text-[10px]">{"\u2014"}</span>}
                            </td>
                            <td className="p-2.5 text-[11px] text-slate-600 font-mono">{client.phone || client.cont || "\u2014"}</td>
                            <td className="p-2.5">
                              <span className={`inline-flex items-center gap-1 text-[9px] font-bold px-2 py-1 rounded-full border uppercase tracking-wider ${uwaStatus === "DISCONNECTED" ? "bg-red-100 text-red-700 border-red-200" : uwaStatus === "QR_READY" || uwaStatus === "INITIALIZING" ? "bg-amber-100 text-amber-700 border-amber-200" : "bg-slate-100 text-slate-600 border-slate-200"}`}>
                                <PhoneOff size={8} /> {uwaStatus}
                              </span>
                            </td>
                            <td className="p-2.5"><div className="text-[11px] font-bold text-slate-700">{fmt(client.lastUwaActivity)}</div></td>
                            <td className="p-2.5">
                              <span className="inline-flex items-center gap-1.5 text-[10px] font-bold text-orange-700 bg-orange-50 px-2 py-1 rounded border border-orange-200">
                                <AlertTriangle size={10} /> {timeAgo(client.lastUwaActivity)}
                              </span>
                            </td>
                            <td className="p-2.5">
                              <div className="flex items-center gap-1">
                                <Link href={`/admin/clients/${client.id}/settings`} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-all" title="Settings"><Settings size={14} /></Link>
                                <Link href={`/admin/clients/${client.id}/automation`} className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-all" title="Automations"><Activity size={14} /></Link>
                                <Link href={`/admin/clients/${client.id}/logs`} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded transition-all" title="Logs"><HistoryIcon size={14} /></Link>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* DEFAULTER PANEL */}
        {!loading && defaulterClients.length > 0 && (
          <div className="mb-6 rounded-lg border border-red-200 overflow-hidden shadow-sm bg-white">
            <div className="bg-red-50 p-4 flex justify-between items-center cursor-pointer hover:bg-red-100" onClick={() => setShowDefaulters(!showDefaulters)}>
              <div className="flex items-center gap-3">
                <div className="bg-red-200 p-2 rounded-full"><AlertTriangle className="text-red-600" size={20} /></div>
                <div>
                  <h3 className="font-bold text-red-800 text-[15px]">Defaulter Users for Official Whatsapp ({defaulterClients.length})</h3>
                  <p className="text-[12px] text-red-600">Clients with Meta errors or O-WA idle 48h+.</p>
                </div>
              </div>
              {showDefaulters ? <ChevronUp className="text-red-500" /> : <ChevronDown className="text-red-500" />}
            </div>
            {showDefaulters && (
              <div className="p-4 border-t border-red-100 animate-in slide-in-from-top-2">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {defaulterClients.map((client: any) => {
                    const logDerivedOfficialTime = clientLastSentTimes[client.id]?.officialLastSent;
                    const lo = logDerivedOfficialTime || client.last_official_sent_at || client.lastOfficialSentAt;
                    const err = client.display_error;
                    const plt = client.official_platform || (client.use_aoc ? "AOC" : "META DIRECT");
                    const t = lo ? new Date(lo).getTime() : 0;
                    const idle = t === 0 || Date.now() - t > 48 * 3600 * 1000;
                    return (
                      <div key={`d-${client.id}`} className="bg-slate-50 border border-slate-200 p-3 rounded flex flex-col gap-1 hover:border-red-300 cursor-pointer"
                        onClick={() => { setActiveFilter("DEFAULTERS"); setSearchQuery(client.name || ""); setShowDefaulters(false); }}>
                        <div className="font-bold text-slate-800 text-[13px] flex justify-between items-start">
                          <div>
                            {client.name || "Unnamed"}
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              <span className="text-[9px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-black uppercase tracking-wider border border-indigo-200">{plt}</span>
                              {idle && <span className="text-[9px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-black uppercase tracking-wider border border-amber-200">O-WA Idle 48h+</span>}
                            </div>
                          </div>
                          <span className="text-[10px] bg-red-100 text-red-600 px-1.5 py-0.5 rounded font-mono border border-red-200 mt-0.5">#{client.id}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-1">{client.phone || client.cont || "No phone"}</div>
                        {err && isOfficialError(err) ? (
                          <div className="mt-2 bg-red-50 border border-red-200 text-red-700 text-[10px] p-2 rounded">
                            <div className="flex items-start gap-1.5">
                              <AlertCircle size={14} className="mt-0.5 shrink-0 text-red-500" />
                              <div className="flex-1 font-mono break-words">
                                <span className="font-black uppercase tracking-widest text-[9px] text-red-800 block mb-1">Meta API Error:</span>
                                {err}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-2 bg-blue-50 border border-blue-200 text-blue-700 text-[10px] p-2 rounded">
                            <div className="flex items-start gap-1.5">
                              <RefreshCw size={14} className="mt-0.5 shrink-0 text-blue-500" />
                              <div className="flex-1">
                                <span className="font-black uppercase tracking-widest text-[9px] text-blue-800 block mb-1">No Error Detected Yet</span>
                                Please use the <b>SYNC</b> button in automations to trigger a real test and log their connection state.
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* MESSAGE ERRORS DASHBOARD */}
        {!loading && (erroredOfficialLogs.length + erroredUnofficialLogs.length + erroredSmsLogs.length + erroredEmailLogs.length + erroredSyncLogs.length > 0) && (
          <div className="error-panel-container">
            <div className="error-panel-header" onClick={() => setShowErrorPanel(!showErrorPanel)}>
              <div className="flex items-center gap-3">
                <div className="bg-red-100 p-2 rounded-full flex items-center justify-center"><AlertCircle className="text-red-600" size={18} /></div>
                <div>
                  <h3 className="font-bold text-red-800 text-[14px]">Message Errors Dashboard ({erroredOfficialLogs.length + erroredUnofficialLogs.length + erroredSmsLogs.length + erroredEmailLogs.length + erroredSyncLogs.length})</h3>
                  <p className="text-[11px] text-red-500">All failed sends across every channel — including silent variable-mismatch errors.</p>
                </div>
              </div>
              <div className="flex items-center gap-3 mr-4" onClick={e => e.stopPropagation()}>
                <div className="flex bg-white/50 p-1 rounded-lg border border-red-200">
                  <button onClick={() => setErrorView('OFFICIAL')} className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${errorView === 'OFFICIAL' ? 'bg-red-600 text-white shadow-sm' : 'text-red-600 hover:bg-red-100'}`}>Official WA ({erroredOfficialLogs.length})</button>
                  <button onClick={() => setErrorView('UNOFFICIAL')} className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${errorView === 'UNOFFICIAL' ? 'bg-red-600 text-white shadow-sm' : 'text-red-600 hover:bg-red-100'}`}>Unofficial WA ({erroredUnofficialLogs.length})</button>
                  <button onClick={() => setErrorView('SMS')} className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${errorView === 'SMS' ? 'bg-red-600 text-white shadow-sm' : 'text-red-600 hover:bg-red-100'}`}>SMS ({erroredSmsLogs.length})</button>
                  <button onClick={() => setErrorView('EMAIL')} className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${errorView === 'EMAIL' ? 'bg-red-600 text-white shadow-sm' : 'text-red-600 hover:bg-red-100'}`}>Email ({erroredEmailLogs.length})</button>
                  <button onClick={() => setErrorView('SYNC')} className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${errorView === 'SYNC' ? 'bg-red-600 text-white shadow-sm' : 'text-red-600 hover:bg-red-100'}`}>Sync / CRM ({erroredSyncLogs.length})</button>
                </div>
                {showErrorPanel ? <ChevronUp size={18} className="text-red-500" /> : <ChevronDown size={18} className="text-red-500" />}
              </div>
            </div>
            {showErrorPanel && (
              <div className="error-panel-content">
                {activeErrorLogs.map((log: any) => {
                  let exactError = log.status.replace(/^\[.*?\]\s*(Failed:\s*)?/i, '').trim();
                  const channel = getChannelFromLog(log.status);
                  let platformLabel = "Unknown";
                  let platformClass = "bg-slate-100 text-slate-700 border-slate-200";
                  if (channel === 'OFFICIAL') { platformLabel = log.tenant?.use_aoc ? "Official Via AOC" : "Meta Official Direct API"; platformClass = log.tenant?.use_aoc ? "bg-amber-100 text-amber-700 border-amber-200" : "bg-blue-100 text-blue-700 border-blue-200"; }
                  else if (channel === 'UNOFFICIAL') { platformLabel = "Unofficial WA"; platformClass = "bg-slate-100 text-slate-700 border-slate-200"; }
                  else if (channel === 'SMS') { platformLabel = "SMS (Kaleyra)"; platformClass = "bg-sky-100 text-sky-700 border-sky-200"; }
                  else if (channel === 'EMAIL') { platformLabel = "Email (Brevo)"; platformClass = "bg-indigo-100 text-indigo-700 border-indigo-200"; }
                  else if (channel === 'SYNC') { platformLabel = "Sync / CRM"; platformClass = "bg-orange-100 text-orange-700 border-orange-200"; }
                  const hasContent = log.content && log.content !== "null" && log.content !== "{}";
                  return (
                    <div key={`el-${log.id}`} className="error-client-card">
                      <div className="error-card-left">
                        <div className="flex items-start gap-2"><div className="bg-blue-50 p-1.5 rounded-lg text-blue-600"><Briefcase size={14} /></div><div className="min-w-0"><p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Business</p><Link href={`/admin/clients/${log.client_id}/logs`} className="hover:underline decoration-blue-300"><h4 className="error-client-name truncate">{log.business_name || "Unnamed"}</h4></Link><span className="error-client-id">#{log.client_id}</span></div></div>
                        <div className="flex items-start gap-2 mt-1"><div className="bg-emerald-50 p-1.5 rounded-lg text-emerald-600"><User size={14} /></div><div className="min-w-0"><p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Customer</p><p className="text-[11px] font-bold text-slate-600 truncate">{log.customer_phone || "No contact"}</p></div></div>
                      </div>
                      <div className="error-card-middle">
                        <div className="flex items-center justify-between mb-1"><div className="error-badge-status"><XCircle size={10} /> FAILED</div></div>
                        <div className="flex items-center gap-3 mb-1.5 px-2 py-1 text-[10px] bg-slate-50 rounded border border-slate-200/60 text-slate-600">
                          <div className={`flex items-center gap-1 px-1.5 rounded font-black border tracking-tighter ${platformClass}`}>{platformLabel}</div>
                          <div className="flex items-center gap-1 font-bold text-slate-700"><Activity size={10} className="text-blue-500" />{log.event_type}</div>
                        </div>
                        <div className="error-details-box">
                          <div className="flex items-start justify-between gap-3">
                            <div className="font-bold text-red-600 mb-1 flex-1 leading-snug">{exactError}</div>
                            {getErrorCategory(exactError) && (<div className={`error-category-badge ${getErrorCategory(exactError)?.bg} ${getErrorCategory(exactError)?.color} ${getErrorCategory(exactError)?.border}`}><Info size={10} />{getErrorCategory(exactError)?.label}</div>)}
                          </div>
                          {(log.template_name || hasContent) && (
                            <div className="mt-1.5 pt-1.5 border-t border-slate-200 text-[10px] text-slate-500 bg-slate-50/30 p-1.5 rounded">
                              {log.template_name && <p><span className="font-black text-slate-400 uppercase tracking-tighter mr-1">Template:</span><span className="text-blue-600 font-bold">{log.template_name}</span></p>}
                              {hasContent && <div className="mt-1 italic leading-relaxed line-clamp-2">"{typeof log.content === 'object' ? JSON.stringify(log.content) : log.content}"</div>}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="error-card-right">
                        <div className="text-right"><p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Error Time</p><p className="text-[11px] font-bold text-slate-600">{fmt(log.created_at)}</p></div>
                        <Link href={`/admin/clients/${log.client_id}/logs`} className="error-card-link">View Client Logs <ExternalLink size={10} /></Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* CLIENT TABLE */}
        <div className="table-wrapper">
          <table className="clients-table">
            <thead>
              <tr>
                <th className="w-[60px]">ID</th><th>Client</th><th>Link</th>
                <th>Activity</th><th>Contact</th><th>Joined</th>
                <th>Wellzone ID</th><th>Channels</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9} className="loading-cell"><Loader2 className="loading-spinner" size={26} /></td></tr>
              ) : filteredClients.length === 0 ? (
                <tr><td colSpan={9} className="empty-cell">No clients found matching the filter</td></tr>
              ) : filteredClients.map(client => {
                const clientUrl = client.branches?.[0]?.website_url || client.website_url;
                const uwaStatus = client.tenant?.wa_unofficial_status;
                const computedTimes = clientLastSentTimes[client.id];
                const owaLastSent = computedTimes?.officialLastSent || client.last_official_sent_at || client.lastOfficialSentAt;
                const uwaLastSent = computedTimes?.unofficialLastSent || client.lastUnofficialSentAt;
                const delvTime = (() => {
                  const o = owaLastSent ? new Date(owaLastSent).getTime() : 0;
                  const u = uwaLastSent ? new Date(uwaLastSent).getTime() : 0;
                  if (o === 0 && u === 0) return client.lastMessageDeliveredAt || null;
                  if (o >= u) return owaLastSent;
                  return uwaLastSent;
                })();

                return (
                  <tr key={client.id}>
                    <td className="font-mono text-[12px] font-bold text-slate-400">#{client.id}</td>
                    <td>
                      <div className="client-name flex items-center gap-1.5 flex-wrap">
                        <Link href={`/admin/clients/${client.id}/automation`} className="hover:text-blue-600 hover:underline transition-colors decoration-blue-400 decoration-2 underline-offset-4" onClick={e => e.stopPropagation()}>{client.name ?? "Unnamed Client"}</Link>
                        {client.use_aoc && <span className="bg-blue-100 text-blue-700 border border-blue-200 text-[9px] font-bold px-1.5 py-0.5 rounded tracking-wider uppercase">AOC</span>}
                      </div>
                      <div className="client-email">{client.email ?? "No email"}</div>
                      {(() => {
                        const bt = getBusinessType(client);
                        if (!bt) return null;
                        return (
                          <button onClick={(e) => { e.stopPropagation(); setBusinessTypeFilter(bt === businessTypeFilter ? "ALL" : bt); }} className={`mt-1 inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded-full border transition-colors cursor-pointer ${businessTypeFilter === bt ? "bg-violet-100 text-violet-700 border-violet-300" : "text-slate-500 bg-slate-100 border-slate-200 hover:border-slate-400 hover:text-slate-700"}`} title={`Filter by ${bt}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${bizTypeDot(bt)}`} />{bt}
                          </button>
                        );
                      })()}
                      {client.unofficial_wa_active && (
                        <div className="mt-1">
                          {uwaStatus === "CONNECTED" ? (
                            <div className="flex flex-col">
                              <span className="inline-flex items-center gap-1 text-[9px] font-bold bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full border border-green-200 uppercase tracking-wider w-fit"><CheckCircle size={8} /> U-WA Active</span>
                              {uwaLastSent && <span className="text-[8px] text-emerald-600 font-black mt-0.5 ml-1 uppercase tracking-tighter">Last Sent: {fmt(uwaLastSent)}</span>}
                            </div>
                          ) : uwaStatus === "INITIALIZING" || uwaStatus === "QR_READY" ? (
                            <span className="inline-flex items-center gap-1 text-[9px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full border border-amber-200 uppercase tracking-wider"><Loader2 size={8} className="animate-spin" /> QR Link Pending</span>
                          ) : (
                            <div className="flex flex-col">
                              <span className="inline-flex items-center gap-1 text-[9px] font-bold bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full border border-red-200 uppercase tracking-wider w-fit"><PhoneOff size={8} /> U-WA Disconnected</span>
                              {uwaLastSent && <span className="text-[8px] text-slate-400 font-bold mt-0.5 ml-1 uppercase tracking-tighter">Last Sent: {fmt(uwaLastSent)}</span>}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td>
                      {clientUrl ? (
                        <a href={clientUrl.startsWith('http') ? clientUrl : `https://${clientUrl}`} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:text-indigo-800 hover:underline flex items-start gap-1.5 text-[13px] font-medium w-max max-w-[250px]" onClick={e => e.stopPropagation()}>
                          <ExternalLink size={14} className="shrink-0 mt-[2px]" />
                          <span className="break-all whitespace-normal leading-snug">{clientUrl.replace(/^https?:\/\/(www\.)?/, '')}</span>
                        </a>
                      ) : <span className="text-slate-400 text-[12px] italic">-</span>}
                    </td>
                    <td className="w-[200px]">
                      <div className="flex flex-col gap-1 text-[11px] text-slate-600 whitespace-nowrap">
                        <span className="font-semibold text-slate-800 flex items-center gap-1"><Activity size={12} className="text-blue-500" />Automations: <span className="text-blue-600">{client.automationCount || 0}</span></span>
                        <span className={owaLastSent ? "text-slate-500" : "text-slate-400 italic"}>O-WA: <span className="font-mono text-slate-700 bg-slate-100 px-1 rounded">{fmt(owaLastSent)}</span></span>
                        {(client.unofficial_wa_active || uwaLastSent) && (
                          <span className={`font-bold ${uwaLastSent ? "text-emerald-600" : "text-slate-400"}`}>U-WA: <span className="font-mono bg-emerald-50 px-1 rounded border border-emerald-100">{fmt(uwaLastSent)}</span></span>
                        )}
                        <span className="text-slate-500">
                          Delv: <span className="font-mono text-slate-700 bg-slate-100 px-1 rounded">{fmt(delvTime)}</span>
                          {delvTime && uwaLastSent && owaLastSent && (
                            <span className={`ml-1 text-[9px] font-black px-1 rounded ${delvTime === uwaLastSent ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"}`}>
                              {delvTime === uwaLastSent ? "U-WA" : "O-WA"}
                            </span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td className="client-contact">{client.phone ?? client.cont ?? "No phone"}</td>
                    <td className="client-date">{new Date(client.doj).toLocaleDateString()}</td>
                    <td onClick={e => e.stopPropagation()}>
                      <input
                        type="text"
                        value={wellzone[client.id] ?? ""}
                        placeholder="—"
                        disabled={!hasWriteAccess}
                        onChange={e => setWellzone(prev => ({ ...prev, [client.id]: e.target.value }))}
                        onBlur={e => saveWellzone(client.id, e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        className="w-[110px] border border-slate-200 rounded px-2 py-1 text-[12px] outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-400"
                        title="Wellzone ID — type and press Enter (or click away) to save"
                      />
                    </td>
                    <td>
                      {(() => {
                        const canConnect = client.canConnectChannels ?? (client.branches || []).some((b: any) => !!b?.token);
                        return (
                          <div className="channel-toggles" title={!canConnect ? "Add a branch and generate its token before connecting any channel." : undefined}>
                            {[
                              { label: "O-WA", key: "whatsapp", val: client.whatsapp_active },
                              { label: "U-WA", key: "unofficial_wa", val: client.unofficial_wa_active },
                              { label: "MAIL", key: "email", val: client.email_active },
                              { label: "SMS", key: "sms", val: client.sms_active },
                            ].map(ch => {
                              // Block enabling when no branch/token. Disabling an already-active channel stays allowed.
                              const locked = !canConnect && !ch.val;
                              const interactive = hasWriteAccess && !locked;
                              return (
                                <div key={ch.key} className={`toggle-group ${!interactive ? 'opacity-50 cursor-not-allowed' : ''}`}>
                                  <span>{ch.label}</span>
                                  <div className="toggle-switch" data-active={ch.val || false} onClick={e => { e.stopPropagation(); if (interactive) handleToggle(client.id, ch.key as any, ch.val || false); }}>
                                    <div className="toggle-indicator" />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </td>
                    <td>
                      <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg p-1 shadow-sm">
                          {hasWriteAccess && (<button onClick={() => openEditModal(client)} className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all" title="Edit"><Edit3 size={16} /></button>)}
                          <Link href={`/admin/clients/${client.id}/settings`} className="p-2 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded transition-all" title="Settings"><Settings size={16} /></Link>
                          <Link href={`/admin/clients/${client.id}/automation`} className="p-2 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-all" title="Automations"><Activity size={16} /></Link>
                          <Link href={`/admin/clients/${client.id}/logs`} className="p-2 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded transition-all" title="Logs"><HistoryIcon size={16} /></Link>
                        </div>
                        <div className="relative">
                          <button onClick={() => setOpenDropdown(openDropdown === client.id ? null : client.id)} className={`p-2 rounded-lg border transition-all ${openDropdown === client.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'}`}>
                            <ChevronDown size={16} className={`transition-transform ${openDropdown === client.id ? 'rotate-180' : ''}`} />
                          </button>
                          {openDropdown === client.id && (
                            <div className="absolute right-0 mt-2 w-48 bg-white border border-slate-200 rounded-xl shadow-2xl z-[100] py-1.5 overflow-hidden animate-in fade-in slide-in-from-top-2">
                              <DropdownLink href={`/admin/clients/${client.id}/reports`}>Reports</DropdownLink>
                              <DropdownLink href={`/admin/clients/${client.id}/client_reports`}>Clients & Walkins</DropdownLink>
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}

function DropdownLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="dropdown-link">{children}</Link>;
}