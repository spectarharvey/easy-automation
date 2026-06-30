"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useParams } from "next/navigation";
import { checkWriteAccess } from "@/app/actions/auth";
import { toast, Toaster } from "sonner";
import { Plus, Trash2, Loader2, Edit, Save, X, Search, CheckCircle, ChevronDown, Check, Copy, ClipboardPaste, MessageSquare, Mail, MessageCircle, QrCode, AlertCircle, AlertTriangle, GitBranch, Activity, Clock, RefreshCw, Info, Download } from "lucide-react";
import {
  getClientAutomations,
  triggerAutomationManual,
  deleteAutomationAction,
  saveAutomationAction,
  getMasterEventsAction,
  getClientIndustry,
  importIndustryAutomations,
  triggerSpecialEventManualAction,
  triggerSingleRuleCronAction,
  getTestPreviewAction,
  getClientNamesByIds,
  getConcurrentCronEvents,
} from "../../../../actions/automation-logic";
import { getClientStoredTemplates, getSystemTemplates } from "../../../../actions/whatsapp-actions";
import { getClientStoredEmailTemplates } from "../../../../actions/email-actions";
import { getClientStoredSmsTemplates } from "../../../../actions/sms-actions";
import "./automation.css";

// ============================================================================
// MASTER CLIENTS — these tenant IDs are the industry blueprints.
// If a rule's copied_from_tenant matches one of these, it was created by the
// "Import {Industry} Defaults" flow, not a manual copy-paste — so we render
// an extra green "IMPORTED" chip next to the From-Client badge.
// ============================================================================
const MASTER_CLIENT_IDS = [14, 11, 10, 12, 13]; // Gym, Salon, Aesthetic, Pet, Car

// ============================================================================
// 1. CUSTOM SEARCHABLE SELECT COMPONENT
// ============================================================================
function SearchableSelect({
  options, value, onChange, placeholder, name, form
}: {
  options: { name: string }[];
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  name: string;
  form?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearch("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) {
      const t = setTimeout(() => searchRef.current?.focus(), 20);
      return () => clearTimeout(t);
    } else {
      setSearch("");
    }
  }, [isOpen]);

  const filteredOptions = options.filter(opt =>
    opt.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="relative w-full" ref={wrapperRef}>
      <input type="hidden" name={name} value={value} form={form} />
      <div
        onClick={() => setIsOpen(prev => !prev)}
        className="automation-custom-select-trigger"
      >
        <span className={!value ? "text-gray-400" : "text-gray-700 font-medium"}>
          {value || placeholder}
        </span>
        <ChevronDown size={14} className="text-gray-500" />
      </div>
      {isOpen && (
        <div
          className="automation-custom-select-dropdown"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="p-2 border-b border-gray-100 sticky top-0 bg-white z-10">
            <div className="flex items-center gap-2 bg-gray-50 px-2 py-1.5 rounded-md border border-gray-200">
              <Search size={12} className="text-gray-400 flex-shrink-0" />
              <input
                ref={searchRef}
                type="text"
                placeholder="Search..."
                className="bg-transparent border-none outline-none text-xs w-full text-slate-900 placeholder:text-gray-400"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") { setIsOpen(false); setSearch(""); }
                }}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => { setSearch(""); searchRef.current?.focus(); }}
                  className="text-gray-400 hover:text-gray-600 flex-shrink-0"
                >
                  <X size={10} />
                </button>
              )}
            </div>
          </div>
          <div className="max-h-48 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className="p-3 text-xs text-gray-400 text-center italic">
                {search ? `No results for "${search}"` : "No options found"}
              </div>
            ) : (
              filteredOptions.map((opt) => (
                <div
                  key={opt.name}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(opt.name);
                    setIsOpen(false);
                    setSearch("");
                  }}
                  className={`automation-custom-select-option ${value === opt.name ? 'bg-blue-50 text-blue-600' : ''}`}
                >
                  <span>{opt.name}</span>
                  {value === opt.name && <Check size={12} />}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 2. CHANNEL REMAP MODAL
// ============================================================================
function ChannelRemapModal({
  count, onConfirm, onCancel,
}: {
  count: number;
  onConfirm: (channel: string) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState("WhatsApp");
  const options = [
    { value: "WhatsApp", label: "Official WhatsApp", icon: <MessageSquare size={16} />, color: "emerald" },
    { value: "Unofficial WA", label: "Unofficial WA", icon: <QrCode size={16} />, color: "blue" },
    { value: "SMS", label: "SMS", icon: <MessageCircle size={16} />, color: "sky" },
    { value: "Email", label: "Email", icon: <Mail size={16} />, color: "indigo" },
  ];
  const colorMap: Record<string, string> = {
    emerald: "border-emerald-400 bg-emerald-50 text-emerald-700",
    blue: "border-blue-400 bg-blue-50 text-blue-700",
    sky: "border-sky-400 bg-sky-50 text-sky-700",
    indigo: "border-indigo-400 bg-indigo-50 text-indigo-700",
  };
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
        <h2 className="text-base font-bold text-gray-800 mb-1">Paste to which channel?</h2>
        <p className="text-xs text-gray-500 mb-5">
          You're pasting <span className="font-semibold text-gray-700">{count}</span> automation(s) to the same client.
          Choose the target channel — templates will be validated for that channel.
        </p>
        <div className="grid grid-cols-2 gap-3 mb-6">
          {options.map((opt) => (
            <button key={opt.value} type="button" onClick={() => setSelected(opt.value)}
              className={`flex items-center gap-2 px-3 py-3 rounded-lg border-2 text-sm font-medium transition-all
                ${selected === opt.value ? colorMap[opt.color] : "border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300 hover:bg-gray-100"}`}>
              {opt.icon} {opt.label}
              {selected === opt.value && <Check size={12} className="ml-auto" />}
            </button>
          ))}
        </div>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onCancel}
            className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium">
            Cancel
          </button>
          <button type="button" onClick={() => onConfirm(selected)}
            className="px-4 py-2 text-xs rounded-lg bg-gray-900 text-white hover:bg-gray-700 font-medium">
            Paste as {selected}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 3. IMPORT INDUSTRY MODAL
// ============================================================================
function ImportIndustryModal({
  industry, onConfirm, onCancel, isImporting
}: {
  industry: string;
  onConfirm: (channels: string[]) => void;
  onCancel: () => void;
  isImporting: boolean;
}) {
  const [selectedChannels, setSelectedChannels] = useState<string[]>(["WhatsApp", "Unofficial WA", "Email", "SMS"]);
  const toggleChannel = (ch: string) => {
    setSelectedChannels(prev => prev.includes(ch) ? prev.filter(c => c !== ch) : [...prev, ch]);
  };
  const channelOptions = [
    { id: "WhatsApp", label: "Official WhatsApp", icon: <MessageSquare size={16} /> },
    { id: "Unofficial WA", label: "Unofficial WA", icon: <QrCode size={16} /> },
    { id: "Email", label: "Email", icon: <Mail size={16} /> },
    { id: "SMS", label: "SMS", icon: <MessageCircle size={16} /> },
  ];
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6 overflow-hidden">
        <h2 className="text-base font-bold text-gray-800 mb-1">Import {industry} Automations</h2>
        <p className="text-xs text-gray-500 mb-5">Select which channels you want to import rules for.</p>
        <div className="space-y-3 mb-6">
          <div className="grid grid-cols-2 gap-3">
            {channelOptions.map((opt) => (
              <label key={opt.id}
                className={`flex items-center gap-2 px-3 py-3 rounded-lg border-2 cursor-pointer transition-all
                  ${selectedChannels.includes(opt.id) ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300"}`}>
                <input type="checkbox" className="hidden" checked={selectedChannels.includes(opt.id)} onChange={() => toggleChannel(opt.id)} />
                {opt.icon}
                <span className="text-xs font-bold uppercase tracking-wider">{opt.id}</span>
                {selectedChannels.includes(opt.id) && <Check size={12} className="ml-auto" />}
              </label>
            ))}
          </div>
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex gap-3">
            <AlertCircle size={20} className="text-amber-500 shrink-0" />
            <div>
              <p className="text-[11px] font-bold text-amber-800 uppercase tracking-tight">Disclaimer</p>
              <p className="text-[10px] text-amber-700 leading-tight">
                Official WhatsApp templates MUST exist in your dashboard. If a standard template is not found, that rule will be skipped.
              </p>
            </div>
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onCancel} disabled={isImporting}
            className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={() => onConfirm(selectedChannels)} disabled={isImporting || selectedChannels.length === 0}
            className="px-6 py-2 text-xs rounded-lg bg-blue-600 text-white hover:bg-blue-700 font-bold uppercase tracking-wider flex items-center gap-2 disabled:opacity-50">
            {isImporting ? <Loader2 size={14} className="animate-spin" /> : <ClipboardPaste size={14} />}
            {isImporting ? "Importing..." : "Start Import"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 4. MANUAL TRIGGER MODAL
// ============================================================================
function ManualTriggerModal({
  onConfirm, onCancel, isExecuting
}: {
  onConfirm: (eventTypes: string[]) => void;
  onCancel: () => void;
  isExecuting: boolean;
}) {
  const eventOptions = [
    "Birthday", "Anniversary", "Service reminder", "Missed appointment",
    "Package expiry", "Membership expiry", "Renewal", "Renewal reminder",
    "reminder", "Renewal final", "Pending payment",
    "Appointment reminder",       // 🟢 matches cron mapEventTypeToAction
    "Appointment Confirmation 1", // 🟢 matches cron mapEventTypeToAction
    "Vaccination reminder",
    "Provider reminder", "Day End Report", "Client List", "Enquiry"
  ];
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (evt: string) => {
    setSelected(prev => prev.includes(evt) ? prev.filter(e => e !== evt) : [...prev, evt]);
  };
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
        <h2 className="text-base font-bold text-gray-800 mb-1">Manual Event Trigger</h2>
        <p className="text-xs text-gray-500 mb-5">Select special events to trigger manually for this client.</p>
        <div className="grid grid-cols-2 gap-2 mb-6 max-h-60 overflow-y-auto p-1">
          {eventOptions.map(evt => (
            <label key={evt}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-all
                ${selected.includes(evt) ? "border-orange-500 bg-orange-50 text-orange-700" : "border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300"}`}>
              <input type="checkbox" className="hidden" checked={selected.includes(evt)} onChange={() => toggle(evt)} />
              <span className="text-[10px] font-bold uppercase">{evt}</span>
              {selected.includes(evt) && <Check size={10} className="ml-auto" />}
            </label>
          ))}
        </div>
        <div className="flex gap-2 justify-end">
          <button onClick={onCancel}
            className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium">
            Cancel
          </button>
          <button onClick={() => onConfirm(selected)} disabled={isExecuting || selected.length === 0}
            className="px-6 py-2 text-xs rounded-lg bg-orange-600 text-white hover:bg-orange-700 font-bold uppercase tracking-wider flex items-center gap-2 disabled:opacity-50">
            {isExecuting ? <Loader2 size={14} className="animate-spin" /> : <Activity size={14} />}
            {isExecuting ? "Executing..." : "Trigger Now"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 5. TEMPLATE PREVIEW MODAL
// ============================================================================
function TemplatePreviewModal({
  template, channel, onClose
}: {
  template: any;
  channel: string;
  onClose: () => void;
}) {
  const getBody = (): string | null => {
    if (template.components) {
      try {
        const comps = typeof template.components === "string"
          ? JSON.parse(template.components)
          : template.components;
        const bodyComp = Array.isArray(comps)
          ? comps.find((c: any) => c.type === "BODY" || c.type === "body")
          : null;
        if (bodyComp?.text) return bodyComp.text;
        if (bodyComp?.body) return bodyComp.body;
      } catch { }
    }
    if (template.content) return template.content;
    if (template.body) return template.body;
    if (template.html_content) return template.html_content;
    if (template.message) return template.message;
    if (template.text) return template.text;
    return null;
  };

  const getVariables = (): string[] => {
    if (template.variables) {
      try {
        const vars = typeof template.variables === "string"
          ? JSON.parse(template.variables)
          : template.variables;
        if (Array.isArray(vars) && vars.length > 0) {
          return vars.map((v: any) =>
            typeof v === "object" ? v.key || v.name || JSON.stringify(v) : String(v)
          );
        }
      } catch { }
    }
    const body = getBody() || "";
    const waMatches = body.match(/\{\{[^}]+\}\}/g) || [];
    const smsMatches = body.match(/\{#[^#]+#\}/g) || [];
    const all = [...waMatches, ...smsMatches];
    return [...new Set(all)];
  };

  const body = getBody();
  const variables = getVariables();
  const hasVariables = variables.length > 0;

  const channelColor: Record<string, string> = {
    "WhatsApp": "bg-emerald-50 text-emerald-700 border-emerald-200",
    "Unofficial WA": "bg-blue-50 text-blue-700 border-blue-200",
    "Email": "bg-indigo-50 text-indigo-700 border-indigo-200",
    "SMS": "bg-sky-50 text-sky-700 border-sky-200",
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 z-[200] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 bg-gray-50">
          <div className="flex items-center gap-2">
            <Info size={15} className="text-blue-500" />
            <h2 className="text-sm font-bold text-gray-800">Template Preview</h2>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded-md hover:bg-gray-200 transition-colors">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          <div className="flex items-center gap-2 flex-wrap">
            <code className="text-[13px] font-bold text-gray-800 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
              {template.name}
            </code>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${channelColor[channel] || "bg-gray-50 text-gray-600 border-gray-200"}`}>
              {channel}
            </span>
            {template.status && (
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${["APPROVED", "active", "ACTIVE"].includes(template.status)
                ? "bg-green-50 text-green-700 border-green-200"
                : "bg-amber-50 text-amber-700 border-amber-200"
                }`}>
                {template.status}
              </span>
            )}
            {template.category && template.category !== "UNOFFICIAL_CUSTOM" && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-slate-50 text-slate-600 border-slate-200">
                {template.category}
              </span>
            )}
            {template.language && (
              <span className="text-[10px] text-slate-500 border border-slate-200 bg-slate-50 px-2 py-0.5 rounded-full font-medium">
                {template.language}
              </span>
            )}
          </div>

          <div>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5">Message Content</p>
            {body ? (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-[12px] text-gray-700 font-mono whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                {body}
              </div>
            ) : (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-[12px] text-amber-700 flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-500" />
                <span>Message body not cached locally. It's stored in Meta Business Manager / your CRM — open the template there to view the full content.</span>
              </div>
            )}
          </div>

          <div>
            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5">
              Variables {hasVariables ? `(${variables.length})` : ""}
            </p>
            {hasVariables ? (
              <div className="flex flex-wrap gap-2">
                {variables.map((v, i) => (
                  <span key={i} className="text-[11px] font-bold px-2.5 py-1 bg-violet-50 text-violet-700 border border-violet-200 rounded font-mono">
                    {v}
                  </span>
                ))}
              </div>
            ) : (
              <span className="text-[12px] text-gray-400 italic">No variables — message sends as-is</span>
            )}
          </div>

          <div className="flex items-center gap-4 text-[11px] pt-1 border-t border-gray-100">
            {"is_mapped" in template && (
              <span className={`flex items-center gap-1 font-bold ${template.is_mapped === 1 ? "text-green-600" : "text-amber-600"}`}>
                <span className={`w-2 h-2 rounded-full ${template.is_mapped === 1 ? "bg-green-500" : "bg-amber-400"}`} />
                {template.is_mapped === 1 ? "Variables mapped" : "Variables not mapped yet"}
              </span>
            )}
            {"total_variables" in template && (
              <span className="text-slate-500">
                Total placeholders: <strong>{template.total_variables}</strong>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 6. TEST PREVIEW MODAL
// ============================================================================
function TestPreviewModal({
  ruleId, eventType, channel, onClose, onSend,
}: {
  ruleId: string; eventType: string; channel: string;
  onClose: () => void;
  onSend: (phone: string, email: string) => Promise<void>;
}) {
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<any>(null);
  const [contact, setContact] = useState("");
  const [sending, setSending] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const isEmail = channel === "Email";

  useEffect(() => {
    getTestPreviewAction(ruleId).then((data) => { setPreview(data); setLoading(false); });
  }, [ruleId]);

  const missingCount: number = preview?.missingCount ?? 0;
  const handleSend = async () => {
    if (!contact.trim()) return;
    setSending(true);
    await onSend(isEmail ? "" : contact.trim(), isEmail ? contact.trim() : "");
    setSending(false);
  };

  const sourceBadge = (src: string) => {
    if (src === "payload") return "bg-green-100 text-green-700 border-green-200";
    if (src === "alias") return "bg-blue-100 text-blue-700 border-blue-200";
    if (src === "resolver") return "bg-violet-100 text-violet-700 border-violet-200";
    return "bg-red-100 text-red-700 border-red-200";
  };
  const sourceLabel = (src: string) => {
    if (src === "payload") return "event";
    if (src === "alias") return "alias";
    if (src === "resolver") return "system";
    return "✗ missing";
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in-95" onClick={(e) => e.stopPropagation()}>

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100 bg-gray-50">
          <div className="flex items-center gap-2.5">
            <div className="bg-blue-100 p-1.5 rounded-lg"><Activity size={14} className="text-blue-600" /></div>
            <div>
              <h2 className="text-sm font-bold text-gray-800">Test Message Preview</h2>
              <p className="text-[10px] text-gray-500 font-medium">{eventType} · {channel}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded-md hover:bg-gray-200 transition-colors"><X size={16} /></button>
        </div>

        <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <Loader2 size={24} className="animate-spin text-blue-500" />
              <span className="text-sm text-gray-500">Loading variable data from last {eventType} event…</span>
            </div>
          ) : !preview?.success ? (
            <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-[12px] text-red-700">
              {preview?.error || "Failed to load preview"}
            </div>
          ) : (
            <>
              <div className={`flex items-center gap-2 px-3 py-2 rounded-lg text-[11px] font-medium border ${preview.lastEventFound
                ? "bg-green-50 border-green-200 text-green-700"
                : "bg-amber-50 border-amber-200 text-amber-700"
                }`}>
                {preview.lastEventFound ? (
                  <>
                    <CheckCircle size={12} className="flex-shrink-0" />
                    Using real payload from last <strong className="mx-1">{eventType}</strong> event
                    {preview.lastEventDate && (
                      <span className="opacity-70">
                        · {new Date(preview.lastEventDate).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <AlertCircle size={12} className="flex-shrink-0" />
                    No <strong className="mx-1">{eventType}</strong> event found — using sample fallback data
                  </>
                )}
              </div>

              {missingCount > 0 && (
                <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg text-[11px] bg-red-50 border border-red-200 text-red-700">
                  <AlertCircle size={13} className="flex-shrink-0 mt-0.5" />
                  <div>
                    <strong>{missingCount} variable{missingCount > 1 ? "s" : ""} not resolved.</strong>
                    {" "}Check the <em>Payload</em> panel below — the key your mapping uses may differ from what the CRM sends.
                  </div>
                </div>
              )}

              {preview.variables?.length > 0 && (
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">
                    Variable Resolution ({preview.variables.length})
                  </p>
                  <div className="border border-gray-200 rounded-lg overflow-hidden">
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="bg-gray-50 border-b border-gray-200">
                          <th className="px-3 py-2 text-left text-[9px] font-black text-gray-400 uppercase tracking-widest w-14">Slot</th>
                          <th className="px-3 py-2 text-left text-[9px] font-black text-gray-400 uppercase tracking-widest">Mapped Key</th>
                          <th className="px-3 py-2 text-left text-[9px] font-black text-gray-400 uppercase tracking-widest">Resolved Value</th>
                          <th className="px-3 py-2 text-left text-[9px] font-black text-gray-400 uppercase tracking-widest w-20">Source</th>
                          <th className="px-3 py-2 text-left text-[9px] font-black text-gray-400 uppercase tracking-widest w-14">OK?</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.variables.map((v: any, i: number) => (
                          <tr key={v.index} className={`border-b border-gray-100 last:border-0 ${v.isEmpty ? "bg-red-50" : i % 2 === 0 ? "" : "bg-gray-50/40"}`}>
                            <td className="px-3 py-2 font-mono font-bold text-slate-400 text-[10px]">{`{{${v.index}}}`}</td>
                            <td className="px-3 py-2 font-mono text-blue-600 text-[10px] font-semibold">{v.mappedKey}</td>
                            <td className="px-3 py-2 max-w-[200px]">
                              {v.isEmpty ? (
                                <span className="flex items-center gap-1 text-red-500 font-bold text-[10px] italic">
                                  <AlertCircle size={10} /> not found in payload
                                </span>
                              ) : (
                                <span className="text-green-700 font-semibold text-[11px] truncate block" title={v.resolvedValue}>
                                  {v.resolvedValue}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex text-[9px] font-bold px-1.5 py-0.5 rounded border ${sourceBadge(v.source)}`}>
                                {sourceLabel(v.source)}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              {v.isEmpty
                                ? <span className="text-[11px] text-red-500 font-black">✗</span>
                                : <span className="text-[11px] text-green-600 font-black">✓</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center gap-3 mt-1.5 px-1">
                    {[["event", "bg-green-100 text-green-700 border-green-200", "direct from CRM payload"],
                    ["alias", "bg-blue-100 text-blue-700 border-blue-200", "resolved via key alias"],
                    ["system", "bg-violet-100 text-violet-700 border-violet-200", "resolved by system resolver"]].map(([lbl, cls, tip]) => (
                      <span key={lbl} className="flex items-center gap-1" title={tip}>
                        <span className={`text-[9px] font-bold border px-1 py-0.5 rounded ${cls}`}>{lbl}</span>
                        <span className="text-[9px] text-gray-400">{tip}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {preview.compiledMessage && preview.compiledMessage !== "(Email compiled server-side via Brevo)" && (
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5">
                    Compiled Message
                    {missingCount > 0 && <span className="ml-2 normal-case font-medium text-red-400">(missing fields shown in ⚠ brackets)</span>}
                  </p>
                  <div className={`border rounded-lg p-3.5 text-[12px] font-mono whitespace-pre-wrap leading-[1.7] max-h-52 overflow-y-auto ${missingCount > 0 ? "bg-red-50/30 border-red-200" : "bg-slate-50 border-slate-200"
                    }`}>
                    {preview.compiledMessage}
                  </div>
                </div>
              )}

              {preview.payloadKeys?.length > 0 && (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <button
                    onClick={() => setShowPayload(p => !p)}
                    className="w-full flex items-center justify-between px-3 py-2 bg-slate-50 hover:bg-slate-100 transition-colors"
                  >
                    <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                      <ChevronDown size={11} className={`transition-transform ${showPayload ? "rotate-180" : ""}`} />
                      CRM Payload — {preview.payloadKeys.length} fields received
                    </span>
                    <span className="text-[9px] text-slate-400">
                      {missingCount > 0 ? "→ compare with missing keys above" : "all resolved ✓"}
                    </span>
                  </button>
                  {showPayload && (
                    <div className="border-t border-slate-200 max-h-48 overflow-y-auto">
                      <table className="w-full text-[10px]">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-100">
                            <th className="px-3 py-1.5 text-left font-black text-slate-400 uppercase tracking-wider">Key (CRM sends)</th>
                            <th className="px-3 py-1.5 text-left font-black text-slate-400 uppercase tracking-wider">Value</th>
                          </tr>
                        </thead>
                        <tbody>
                          {preview.payloadKeys.map(({ key, value }: { key: string; value: string }, i: number) => {
                            const isMissingMatch = preview.variables?.some(
                              (v: any) => v.isEmpty && (
                                v.mappedKey === key ||
                                v.mappedKey.toLowerCase() === key.toLowerCase()
                              )
                            );
                            return (
                              <tr key={key} className={`border-b border-slate-50 last:border-0 ${isMissingMatch ? "bg-amber-50" : i % 2 === 0 ? "" : "bg-slate-50/50"
                                }`}>
                                <td className="px-3 py-1.5 font-mono font-bold text-slate-600 flex items-center gap-1">
                                  {isMissingMatch && <span className="text-amber-500" title="possible match for a missing variable">⚡</span>}
                                  {key}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-500 max-w-[260px] truncate" title={value}>
                                  {value || <span className="italic text-slate-300">empty</span>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              <div>
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1.5">
                  {isEmail ? "Send test to email address" : "Send test to phone number"}
                </p>
                <input
                  type={isEmail ? "email" : "tel"}
                  placeholder={isEmail ? "you@example.com" : "919876543210"}
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSend()}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-[13px] outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 transition-all"
                  autoFocus
                />
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-t border-gray-100 bg-gray-50">
          <button onClick={onClose} className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 font-medium">
            Cancel
          </button>
          <button
            disabled={sending || loading || !contact.trim()}
            onClick={handleSend}
            className="px-6 py-2 text-xs rounded-lg bg-blue-600 text-white hover:bg-blue-700 font-bold flex items-center gap-2 disabled:opacity-50 transition-colors"
          >
            {sending ? <><Loader2 size={13} className="animate-spin" /> Sending…</> : <><Activity size={13} /> Send Test</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// HELPERS
// ============================================================================
function resolveChannel(auto: any): string {
  let ch = auto.channel || "WhatsApp";
  if (ch === "WhatsApp" && auto.email_template_name && !auto.template_name) ch = "Email";
  if (ch === "WhatsApp" && auto.sms_template_name && !auto.template_name) ch = "SMS";
  return ch;
}

function resolveTemplateName(auto: any, channel: string): string {
  if (channel === "Email") return auto.email_template_name || "";
  if (channel === "SMS") return auto.sms_template_name || "";
  return auto.template_name || "";
}

function minutesUntil(scheduledHHMM: string): number {
  const now = new Date();
  const [sh, sm] = scheduledHHMM.slice(0, 5).split(":").map(Number);
  const target = new Date(now);
  target.setHours(sh, sm, 0, 0);
  if (target <= now) target.setDate(target.getDate() + 1);
  return Math.round((target.getTime() - now.getTime()) / 60_000);
}

// ============================================================================
// MAIN PAGE COMPONENT
// ============================================================================
export default function ClientAutomationList() {
  const { id } = useParams();
  const [loading, setLoading] = useState(true);

  // 🟢 tenant_id → client name, populated from getClientNamesByIds
  const [masterClientNames, setMasterClientNames] = useState<Record<number, string>>({});

  const [executingId, setExecutingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [automations, setAutomations] = useState<any[]>([]);
  const [hasWriteAccess, setHasWriteAccess] = useState(false);

  const [readyTemplates, setReadyTemplates] = useState<any[]>([]);
  const [readyUnofficialTemplates, setReadyUnofficialTemplates] = useState<any[]>([]);
  const [readyEmailTemplates, setReadyEmailTemplates] = useState<any[]>([]);
  const [readySmsTemplates, setReadySmsTemplates] = useState<any[]>([]);

  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [isPasting, setIsPasting] = useState(false);
  const [hasCopiedData, setHasCopiedData] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [remapModal, setRemapModal] = useState<{
    automations: any[];
    targetClientId: string;
    sourceClientId: string | null;
  } | null>(null);

  const [previewTemplate, setPreviewTemplate] = useState<{
    template: any;
    channel: string;
  } | null>(null);

  const [testingRule, setTestingRule] = useState<{
    ruleId: string;
    eventType: string;
    channel: string;
  } | null>(null);

  const [tempFormState, setTempFormState] = useState({
    channel: "WhatsApp",
    templateName: "",
    eventType: "",
    scheduledTime: ""
  });

  const [salonEvents, setSalonEvents] = useState<{ name: string }[]>([]);
  const [clientIndustry, setClientIndustry] = useState<string>("General");
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isManualTriggerOpen, setIsManualTriggerOpen] = useState(false);
  const [isExecutingManual, setIsExecutingManual] = useState(false);

  // Events that require a concurrent PHP-side cron job on the client's CRM server
  const [concurrentCronEvents, setConcurrentCronEvents] = useState<Set<string>>(new Set());

  const [autoSyncedToday, setAutoSyncedToday] = useState<Record<string, string>>({});
  const [currentTime, setCurrentTime] = useState<string>(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  });

  const channels = ["WhatsApp", "Unofficial WA", "SMS", "Email"];

  useEffect(() => {
    if (typeof window !== "undefined") {
      setHasCopiedData(!!localStorage.getItem("easyk_copied_automations"));
    }
    checkWriteAccess().then(setHasWriteAccess);
  }, []);

  async function loadData() {
    setLoading(true);
    const autoData = await getClientAutomations(id as string);
    const autoList: any[] = Array.isArray(autoData) ? autoData : [];
    setAutomations(autoList);

    let customUnofficial: any[] = [];
    let officialWa: any[] = [];

    const tmplResult = await getClientStoredTemplates(id as string);
    if (tmplResult.success && tmplResult.templates) {
      const valid = tmplResult.templates.filter((t: any) =>
        t.status === "APPROVED" && (t.is_mapped === 1 || t.total_variables === 0)
      );
      officialWa = valid.filter((t: any) => t.category !== "UNOFFICIAL_CUSTOM");
      customUnofficial = valid.filter((t: any) => t.category === "UNOFFICIAL_CUSTOM");
      setReadyTemplates(officialWa);
    }

    const emailTmplResult = await getClientStoredEmailTemplates(id as string);
    if (emailTmplResult.success && emailTmplResult.templates) {
      const validEmail = emailTmplResult.templates.filter((t: any) => {
        const isTmplActive = t.status === 'active' || t.isActive === true || t.is_active === 1 || t.is_active === true;
        const varsLength = JSON.parse(t.variables || "[]").length;
        return isTmplActive && (t.is_mapped === 1 || varsLength === 0);
      });
      setReadyEmailTemplates(validEmail);
    }

    try {
      const smsTmplResult = await getClientStoredSmsTemplates(id as string);
      if (smsTmplResult.success && smsTmplResult.templates) {
        const validSms = smsTmplResult.templates.filter((t: any) =>
          (t.status === "APPROVED" || t.status === "ACTIVE") && (t.is_mapped === 1 || !t.content.includes("{#"))
        );
        setReadySmsTemplates(validSms);
      }
    } catch (e) { }

    try {
      const sysTmplResult = await getSystemTemplates();
      if (sysTmplResult.success && sysTmplResult.templates) {
        setReadyUnofficialTemplates([...customUnofficial, ...sysTmplResult.templates]);
      } else {
        setReadyUnofficialTemplates(customUnofficial);
      }
    } catch (e) {
      setReadyUnofficialTemplates(customUnofficial);
    }

    try {
      const eventsData = await getMasterEventsAction();
      setSalonEvents(eventsData.map((e: any) => ({ name: e.event_label })));
    } catch (e) { console.error("Failed to fetch master events", e); }

    try {
      const industryRes = await getClientIndustry(id as string);
      if (industryRes.success) setClientIndustry(industryRes.industry || "General");
    } catch (e) { }

    // 🟢 Resolve names for: every tenant referenced via copied_from_tenant +
    // all canonical master IDs (so future imports immediately render with name).
    try {
      const referenced = autoList
        .map((a) => a.copied_from_tenant)
        .filter((x) => x != null)
        .map((x) => Number(x));
      const uniqueIds = Array.from(new Set([...MASTER_CLIENT_IDS, ...referenced]));
      if (uniqueIds.length > 0) {
        const namesRes = await getClientNamesByIds(uniqueIds);
        if (namesRes?.success) {
          setMasterClientNames(namesRes.names || {});
        }
      }
    } catch (e) {
      console.error("Failed to fetch client names", e);
    }

    // Fetch list of events that need a concurrent cron job warning
    try {
      const cronEventsList = await getConcurrentCronEvents();
      setConcurrentCronEvents(new Set(cronEventsList));
    } catch (e) { }

    setLoading(false);
  }

  useEffect(() => { loadData(); }, [id]);

  useEffect(() => {
    if (isCreating) {
      setTempFormState({ channel: "WhatsApp", templateName: "", eventType: "", scheduledTime: "" });
    }
  }, [isCreating]);

  const handleFetchCronForRule = useCallback(async (ruleId: string, eventName: string) => {
    setSyncingId(ruleId);
    try {
      const result = await triggerSingleRuleCronAction(id as string, ruleId);
      if (result?.success) {
        toast.success(result.message || `Synced ${eventName}`, { duration: 8000 });
      } else {
        toast.error(result?.error || "Failed to sync.", { duration: 10000 });
      }
    } catch (err: any) {
      toast.error(`System error: ${err.message || "Failed to reach server"}`);
    } finally {
      setSyncingId(null);
    }
  }, [id]);

  useEffect(() => {
    const tick = setInterval(() => {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const today = now.toISOString().slice(0, 10);

      setCurrentTime(hhmm);

      automations.forEach((item) => {
        if (!item.scheduled_time) return;

        const scheduledHHMM = item.scheduled_time.slice(0, 5);
        if (scheduledHHMM !== hhmm) return;

        setAutoSyncedToday((prev) => {
          if (prev[item.id] === today) return prev;

          const next = { ...prev, [item.id]: today };

          toast.info(`⏰ Auto-syncing: ${item.event_type} @ ${item.scheduled_time}`, {
            duration: 5000,
          });
          handleFetchCronForRule(item.id, item.event_type);

          return next;
        });
      });
    }, 10_000);

    return () => clearInterval(tick);
  }, [automations, handleFetchCronForRule]);

  const filteredAutomations = useMemo(() => {
    if (!searchTerm) return automations;
    return automations.filter(automation =>
      automation.event_type.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (automation.template_name || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (automation.email_template_name || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (automation.sms_template_name || "").toLowerCase().includes(searchTerm.toLowerCase())
    );
  }, [automations, searchTerm]);

  const counts = useMemo(() => {
    let wa = 0, unofficial = 0, email = 0, sms = 0;
    automations.forEach(a => {
      const ch = resolveChannel(a);
      if (ch === "Email") email++;
      else if (ch === "SMS") sms++;
      else if (ch === "Unofficial WA") unofficial++;
      else wa++;
    });
    return { wa, unofficial, email, sms };
  }, [automations]);

  const toggleSelect = (itemId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId); else next.add(itemId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredAutomations.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredAutomations.map(a => a.id)));
    }
  };

  const handleCopySelected = () => {
    const toCopy = automations.filter(a => selectedIds.has(a.id));
    if (toCopy.length === 0) return toast.error("No automations selected!");
    localStorage.setItem("easyk_copied_automations", JSON.stringify(toCopy));
    localStorage.setItem("easyk_copied_from_client", id as string);
    setHasCopiedData(true);
    setSelectedIds(new Set());
    toast.success(`Copied ${toCopy.length} selected automation(s)!`);
  };

  const handleCopyAll = () => {
    if (automations.length === 0) return toast.error("No automations to copy!");
    localStorage.setItem("easyk_copied_automations", JSON.stringify(automations));
    localStorage.setItem("easyk_copied_from_client", id as string);
    setHasCopiedData(true);
    toast.success(`Copied ${automations.length} automations to clipboard!`);
  };

  const handlePasteAutomations = async () => {
    const stored = localStorage.getItem("easyk_copied_automations");
    if (!stored) return toast.error("No copied automations found!");

    let copiedAutomations: any[];
    try {
      copiedAutomations = JSON.parse(stored);
    } catch {
      return toast.error("Clipboard data is corrupted. Please copy again.");
    }

    if (!Array.isArray(copiedAutomations) || copiedAutomations.length === 0) {
      return toast.error("Copied data is empty.");
    }

    const copiedFromClient = localStorage.getItem("easyk_copied_from_client");
    const isSameClient = copiedFromClient === (id as string);

    if (isSameClient) {
      const hasWaAutomations = copiedAutomations.some(a => {
        const ch = resolveChannel(a);
        return ch === "WhatsApp" || ch === "Unofficial WA";
      });

      if (hasWaAutomations) {
        setRemapModal({ automations: copiedAutomations, targetClientId: id as string, sourceClientId: copiedFromClient });
        return;
      }
    }

    if (!confirm(`Paste ${copiedAutomations.length} automation(s) to this client?`)) return;
    await executePaste(copiedAutomations, null, copiedFromClient);
  };

  const executePaste = async (
    copiedAutomations: any[],
    channelOverride: string | null,
    sourceClientId: string | null
  ) => {
    setIsPasting(true);
    setRemapModal(null);

    let successCount = 0, existCount = 0, missingTmplCount = 0;

    for (const auto of copiedAutomations) {
      const originalChannel = resolveChannel(auto);
      const isWaFamily = originalChannel === "WhatsApp" || originalChannel === "Unofficial WA";
      const finalChannel = (channelOverride && isWaFamily) ? channelOverride : originalChannel;
      const tName = resolveTemplateName(auto, originalChannel);

      if (!tName) {
        toast.error(`❌ Skipped [${auto.event_type}]: No template name found in copied data.`);
        missingTmplCount++;
        continue;
      }

      let templateExists = false;
      let missingReason = "";

      if (finalChannel === "Email") {
        templateExists = readyEmailTemplates.some(t => t.name === tName);
        missingReason = `Email template "${tName}" not found in this client's email templates.`;
      } else if (finalChannel === "SMS") {
        templateExists = readySmsTemplates.some(t => t.name === tName);
        missingReason = `SMS template "${tName}" not found in this client's SMS templates.`;
      } else if (finalChannel === "Unofficial WA") {
        templateExists = readyUnofficialTemplates.some(t => t.name === tName);
        missingReason = `Unofficial WA template "${tName}" not found. Add it first or use a different channel.`;
      } else {
        templateExists = readyTemplates.some(t => t.name === tName);
        missingReason = `WhatsApp template "${tName}" not found. It may not be approved or mapped yet.`;
      }

      if (!templateExists) {
        toast.error(`❌ Skipped [${auto.event_type}]: ${missingReason}`, { duration: 6000 });
        missingTmplCount++;
        continue;
      }

      const isDuplicate = automations.some(existing => {
        const existingChannel = resolveChannel(existing);
        return existing.event_type === auto.event_type && existingChannel === finalChannel;
      });

      if (isDuplicate) {
        toast.info(`⚠️ Skipped [${auto.event_type}] (${finalChannel}): Rule already exists.`);
        existCount++;
        continue;
      }

      const formData = new FormData();
      formData.set("channel", finalChannel);
      formData.set("template_name", (finalChannel === "WhatsApp" || finalChannel === "Unofficial WA") ? tName : "");
      formData.set("email_template_name", finalChannel === "Email" ? tName : "");
      formData.set("sms_template_name", finalChannel === "SMS" ? tName : "");
      formData.set("eventType", auto.event_type);
      formData.set("event_type", auto.event_type);
      formData.set("delayValue", String(auto.delay_value ?? 0));
      formData.set("delay_value", String(auto.delay_value ?? 0));
      formData.set("delayUnit", auto.delay_unit || "Minutes");
      formData.set("delay_unit", auto.delay_unit || "Minutes");
      formData.set("delayType", auto.delay_type || "After");
      formData.set("delay_type", auto.delay_type || "After");
      if (auto.scheduled_time) formData.set("scheduledTime", auto.scheduled_time);
      if (sourceClientId) {
        formData.set("copied_from_tenant", sourceClientId);
        formData.set("copied_at", new Date().toISOString());
      }

      const result = await saveAutomationAction(id as string, formData);
      if (result && 'error' in result && result.error) {
        toast.error(`❌ Failed [${auto.event_type}]: ${result.error}`);
      } else {
        successCount++;
      }
    }

    toast.success(
      `Done! ✅ Added: ${successCount} | ⚠️ Already exists: ${existCount} | ❌ Missing template: ${missingTmplCount}`,
      { duration: 7000 }
    );
    setIsPasting(false);
    loadData();
  };

  const handleRunNow = (configId: string, eventName: string, channel: string) => {
    setTestingRule({ ruleId: configId, eventType: eventName, channel });
  };

  const handleRunNowConfirm = async (configId: string, phone: string, email: string, channel: string) => {
    setExecutingId(configId);
    try {
      const result = await triggerAutomationManual(
        configId,
        email || undefined,
        phone || undefined
      );
      if (result?.success) toast.success(`✅ Test sent successfully`);
      else toast.error(`Failed: ${result?.error || "Unknown Error"}`);
    } catch (err: any) {
      toast.error(`System error: ${err.message || "Failed to reach server"}`);
    } finally {
      setExecutingId(null);
      setTestingRule(null);
    }
  };

  const handleDelete = async (ruleId: string) => {
    if (!confirm("Delete this automation?")) return;
    setAutomations(prev => prev.filter(a => a.id !== ruleId));
    setSelectedIds(prev => { const n = new Set(prev); n.delete(ruleId); return n; });
    toast.info("Deleting...");
    const result = await deleteAutomationAction(ruleId, id as string);
    if (result.success) toast.success("Deleted.");
    else { toast.error("Failed to delete."); loadData(); }
  };

  const handleCreateNew = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSavingId("new");
    const formData = new FormData(e.currentTarget);
    const channelValue = tempFormState.channel;
    const tName = tempFormState.templateName;
    if (!tName) { toast.error(`You must select a Template for ${channelValue}.`); setSavingId(null); return; }
    formData.set("channel", channelValue);
    formData.set("template_name", channelValue === "WhatsApp" || channelValue === "Unofficial WA" ? tName : "");
    formData.set("email_template_name", channelValue === "Email" ? tName : "");
    formData.set("sms_template_name", channelValue === "SMS" ? tName : "");
    if (formData.has("eventType")) formData.set("event_type", formData.get("eventType") as string);
    if (formData.has("delayValue")) formData.set("delay_value", formData.get("delayValue") as string);
    if (formData.has("delayUnit")) formData.set("delay_unit", formData.get("delayUnit") as string);
    if (formData.has("delayType")) formData.set("delay_type", formData.get("delayType") as string);
    if (tempFormState.scheduledTime) formData.set("scheduledTime", tempFormState.scheduledTime);
    const result = await saveAutomationAction(id as string, formData);
    setSavingId(null);
    if (result && 'error' in result && result.error) toast.error(result.error);
    else { toast.success("Created!"); setIsCreating(false); loadData(); }
  };

  const handleSaveEdit = async (e: React.FormEvent<HTMLFormElement>, automationId: string) => {
    e.preventDefault();
    setSavingId(automationId);
    const formData = new FormData(e.currentTarget);
    const channelValue = tempFormState.channel;
    const tName = tempFormState.templateName;
    if (!tName) { toast.error(`Template is required to save edits.`); setSavingId(null); return; }
    formData.set("channel", channelValue);
    formData.set("template_name", channelValue === "WhatsApp" || channelValue === "Unofficial WA" ? tName : "");
    formData.set("email_template_name", channelValue === "Email" ? tName : "");
    formData.set("sms_template_name", channelValue === "SMS" ? tName : "");
    if (formData.has("eventType")) formData.set("event_type", formData.get("eventType") as string);
    if (formData.has("delayValue")) formData.set("delay_value", formData.get("delayValue") as string);
    if (formData.has("delayUnit")) formData.set("delay_unit", formData.get("delayUnit") as string);
    if (formData.has("delayType")) formData.set("delay_type", formData.get("delayType") as string);
    if (tempFormState.scheduledTime) formData.set("scheduledTime", tempFormState.scheduledTime);
    await deleteAutomationAction(automationId, id as string);
    const result = await saveAutomationAction(id as string, formData);
    setSavingId(null);
    if (result && 'error' in result && result.error) { toast.error(result.error); loadData(); }
    else { toast.success("Updated!"); setEditingId(null); loadData(); }
  };

  const allFilteredSelected = filteredAutomations.length > 0 && filteredAutomations.every(a => selectedIds.has(a.id));

  const openTemplatePreview = (templateName: string, channel: string) => {
    if (!templateName) return;
    let tmpl: any = null;
    if (channel === "Email") tmpl = readyEmailTemplates.find(t => t.name === templateName);
    else if (channel === "SMS") tmpl = readySmsTemplates.find(t => t.name === templateName);
    else if (channel === "Unofficial WA") tmpl = readyUnofficialTemplates.find(t => t.name === templateName);
    else tmpl = readyTemplates.find(t => t.name === templateName);

    if (tmpl) {
      setPreviewTemplate({ template: tmpl, channel });
    } else {
      setPreviewTemplate({ template: { name: templateName }, channel });
    }
  };

  const renderScheduledBadge = (item: any) => {
    if (!item.scheduled_time) return null;
    const today = new Date().toISOString().slice(0, 10);
    const firedToday = autoSyncedToday[item.id] === today;
    const minsLeft = minutesUntil(item.scheduled_time);
    const isImminent = !firedToday && minsLeft <= 5;

    return (
      <div className="flex items-center gap-1 mt-0.5">
        <Clock
          size={10}
          className={
            firedToday ? "text-green-500" :
              isImminent ? "text-orange-500 animate-pulse" :
                "text-violet-500"
          }
        />
        <span
          title={firedToday ? "Auto-synced today ✓" : `Auto-syncs in ${minsLeft}m`}
          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border flex items-center gap-1
            ${firedToday
              ? "bg-green-50 text-green-700 border-green-200"
              : isImminent
                ? "bg-orange-50 text-orange-700 border-orange-200"
                : "bg-violet-50 text-violet-600 border-violet-200"
            }`}
        >
          {firedToday ? "✓" : isImminent ? "⚡" : "⏰"} Daily @ {item.scheduled_time}
          {!firedToday && (
            <span className="ml-1 text-[9px] opacity-70 font-normal">
              ({minsLeft < 60
                ? `${minsLeft}m`
                : `${Math.floor(minsLeft / 60)}h ${minsLeft % 60}m`})
            </span>
          )}
        </span>
      </div>
    );
  };

  const renderSourceBadge = (item: any) => {
    if (!item.copied_from_tenant) return null;

    const tid = Number(item.copied_from_tenant);
    const isImported = MASTER_CLIENT_IDS.includes(tid);
    const resolvedName = masterClientNames[tid];
    const displayName = resolvedName
      ? `${resolvedName} (#${tid})`
      : `Client #${tid}`;
    const tooltip = `${isImported ? "Imported" : "Copied"} at ${item.copied_at ? new Date(item.copied_at).toLocaleString() : "N/A"
      }`;

    return (
      <div className="flex items-center gap-1 flex-wrap">
        <span
          className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold border flex items-center gap-1 w-fit ${isImported
            ? "bg-blue-50 text-blue-700 border-blue-200"
            : "bg-slate-100 text-slate-500 border-slate-200"
            }`}
          title={tooltip}
        >
          <GitBranch size={8} /> From {displayName}
        </span>
        {isImported && (
          <span
            className="text-[9px] px-1.5 py-0.5 rounded-full font-black bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1 w-fit"
            title="This rule was created by the Import Industry Defaults flow"
          >
            <Download size={8} /> IMPORTED
          </span>
        )}
      </div>
    );
  };

  return (
    <main className="w-full relative">
      <Toaster position="top-right" />

      {remapModal && (
        <ChannelRemapModal
          count={remapModal.automations.length}
          onConfirm={(channel) => executePaste(remapModal.automations, channel, remapModal.sourceClientId)}
          onCancel={() => setRemapModal(null)}
        />
      )}

      {previewTemplate && (
        <TemplatePreviewModal
          template={previewTemplate.template}
          channel={previewTemplate.channel}
          onClose={() => setPreviewTemplate(null)}
        />
      )}

      {testingRule && (
        <TestPreviewModal
          ruleId={testingRule.ruleId}
          eventType={testingRule.eventType}
          channel={testingRule.channel}
          onClose={() => setTestingRule(null)}
          onSend={(phone, email) =>
            handleRunNowConfirm(testingRule.ruleId, phone, email, testingRule.channel)
          }
        />
      )}

      <div className="w-full px-6 md:px-10 py-6 max-w-[1600px] mx-auto">
        <header className="automation-header">
          <div className="automation-header-info">
            <h1>Client Automations</h1>
            <p>System ID: <span className="automation-header-info-id">{id}</span></p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {hasWriteAccess && (
              <>
                {selectedIds.size > 0 && (
                  <button onClick={handleCopySelected}
                    className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded-md font-medium text-xs transition-colors">
                    <Copy size={14} /> Copy Selected ({selectedIds.size})
                  </button>
                )}
                <button onClick={handleCopyAll}
                  className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md font-medium text-xs transition-colors">
                  <Copy size={14} /> Copy All
                </button>
                {hasCopiedData && (
                  <button onClick={handlePasteAutomations} disabled={isPasting}
                    className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-md font-medium text-xs transition-colors disabled:opacity-50">
                    {isPasting ? <Loader2 size={14} className="animate-spin" /> : <ClipboardPaste size={14} />}
                    {isPasting ? "Pasting..." : "Paste"}
                  </button>
                )}
                <button onClick={() => setIsManualTriggerOpen(true)} disabled={loading}
                  className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 rounded-md font-bold text-xs transition-colors shadow-sm">
                  <Activity size={14} /> Manual Trigger
                </button>
                <button onClick={() => setIsImportModalOpen(true)} disabled={loading}
                  className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-md font-bold text-xs transition-colors shadow-lg">
                  <ClipboardPaste size={14} /> Import {clientIndustry} Defaults
                </button>
                <button onClick={() => setIsCreating(true)} className="automation-btn-add" disabled={isCreating || isPasting}>
                  <Plus size={14} /> Add Automation
                </button>
              </>
            )}
          </div>
        </header>

        {isImportModalOpen && (
          <ImportIndustryModal
            industry={clientIndustry}
            isImporting={isImporting}
            onCancel={() => setIsImportModalOpen(false)}
            onConfirm={async (channels) => {
              setIsImporting(true);
              const result = await importIndustryAutomations(id as string, clientIndustry, channels);
              setIsImporting(false);
              setIsImportModalOpen(false);
              if (result.success) { toast.success(result.message, { duration: 6000 }); loadData(); }
              else toast.error(result.error);
            }}
          />
        )}

        {isManualTriggerOpen && (
          <ManualTriggerModal
            isExecuting={isExecutingManual}
            onCancel={() => setIsManualTriggerOpen(false)}
            onConfirm={async (eventTypes) => {
              setIsExecutingManual(true);
              const res = await triggerSpecialEventManualAction(id as string, eventTypes);
              setIsExecutingManual(false);
              setIsManualTriggerOpen(false);
              if (res.success) {
                toast.success(res.message);
                res.logs?.forEach((log: string) => toast.info(log));
              } else {
                toast.error(res.error || "Failed to trigger events");
              }
            }}
          />
        )}

        <div className="grid grid-cols-4 gap-4 mb-6 animate-in fade-in">
          <div className="bg-emerald-50 border border-emerald-100 rounded-lg p-3 flex items-center justify-between shadow-sm">
            <div className="flex items-center gap-2">
              <MessageSquare size={16} className="text-emerald-600" />
              <span className="text-emerald-800 font-bold text-[11px] uppercase tracking-wider">WhatsApp</span>
            </div>
            <span className="text-emerald-600 font-black text-lg">{counts.wa}</span>
          </div>
          <div className="bg-blue-50 border border-blue-100 rounded-lg p-3 flex items-center justify-between shadow-sm">
            <div className="flex items-center gap-2">
              <QrCode size={16} className="text-blue-600" />
              <span className="text-blue-800 font-bold text-[11px] uppercase tracking-wider">Unofficial WA</span>
            </div>
            <span className="text-blue-600 font-black text-lg">{counts.unofficial}</span>
          </div>
          <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 flex items-center justify-between shadow-sm">
            <div className="flex items-center gap-2">
              <Mail size={16} className="text-indigo-600" />
              <span className="text-indigo-800 font-bold text-[11px] uppercase tracking-wider">Email</span>
            </div>
            <span className="text-indigo-600 font-black text-lg">{counts.email}</span>
          </div>
          <div className="bg-sky-50 border border-sky-100 rounded-lg p-3 flex items-center justify-between shadow-sm">
            <div className="flex items-center gap-2">
              <MessageCircle size={16} className="text-sky-600" />
              <span className="text-sky-800 font-bold text-[11px] uppercase tracking-wider">SMS</span>
            </div>
            <span className="text-sky-600 font-black text-lg">{counts.sms}</span>
          </div>
        </div>

        <div className="automation-search-wrapper">
          <Search className="automation-search-icon" size={16} />
          <input
            type="text"
            placeholder="Search automations..."
            className="automation-search-input"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        {isCreating && <form id="create-form" onSubmit={handleCreateNew} style={{ display: 'none' }} />}
        {!loading && filteredAutomations.map((item) =>
          editingId === item.id && (
            <form key={`form-${item.id}`} id={`edit-form-${item.id}`}
              onSubmit={(e) => handleSaveEdit(e, item.id)} style={{ display: 'none' }} />
          )
        )}

        <div className="automation-table-wrapper">
          <table className="automation-table">
            <thead>
              <tr>
                <th style={{ width: '3%' }}>
                  <input type="checkbox" checked={allFilteredSelected} onChange={toggleSelectAll}
                    className="w-3.5 h-3.5 rounded border-gray-300 cursor-pointer accent-gray-700" title="Select all" />
                </th>
                <th style={{ width: '23%' }}>Trigger Event</th>
                <th style={{ width: '12%' }}>Channel</th>
                <th style={{ width: '27%' }}>Template (Mapped Only)</th>
                <th style={{ width: '15%' }}>Timing</th>
                <th style={{ width: '20%' }}>Actions</th>
              </tr>
            </thead>
            <tbody className="text-[13px] font-medium text-slate-700">
              {isCreating && (
                <tr className="automation-edit-row">
                  <td />
                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">When</span>
                      <SearchableSelect name="eventType" form="create-form" options={salonEvents}
                        placeholder="Select Event" value={tempFormState.eventType || ""}
                        onChange={(val) => setTempFormState({ ...tempFormState, eventType: val })} />
                    </div>
                  </td>
                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">Via</span>
                      <select name="channel" form="create-form" className="automation-form-select-column"
                        value={tempFormState.channel}
                        onChange={(e) => setTempFormState({ ...tempFormState, channel: e.target.value, templateName: "" })}>
                        {channels.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </td>
                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">Send Template</span>
                      {tempFormState.channel === "Email" ? (
                        <SearchableSelect name="emailTemplateName" form="create-form" options={readyEmailTemplates} placeholder="Select email template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                      ) : tempFormState.channel === "SMS" ? (
                        <SearchableSelect name="smsTemplateName" form="create-form" options={readySmsTemplates} placeholder="Select SMS template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                      ) : tempFormState.channel === "Unofficial WA" ? (
                        <SearchableSelect name="templateName" form="create-form" options={readyUnofficialTemplates} placeholder="Select Unofficial WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                      ) : (
                        <SearchableSelect name="templateName" form="create-form" options={readyTemplates} placeholder="Select WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">Time Offset</span>
                      <div className="automation-delay-inputs" style={{ display: 'flex', gap: '4px' }}>
                        <input form="create-form" name="delayValue" type="number" defaultValue="0" min="0" className="automation-form-input-number-column" style={{ width: '50px' }} />
                        <select form="create-form" name="delayUnit" defaultValue="Minutes" className="automation-form-select-small-column">
                          <option value="Minutes">Min</option>
                          <option value="Hours">Hrs</option>
                          <option value="Days">Days</option>
                        </select>
                        <select form="create-form" name="delayType" defaultValue="After" className="automation-form-select-small-column">
                          <option value="After">After</option>
                          <option value="Before">Before</option>
                        </select>
                      </div>
                      <div className="flex items-center gap-1.5 mt-2">
                        <Clock size={12} className="text-violet-500" />
                        <input form="create-form" name="scheduledTime" type="time"
                          className="automation-form-input-number-column text-[11px]" style={{ width: '90px' }}
                          value={tempFormState.scheduledTime}
                          onChange={(e) => setTempFormState({ ...tempFormState, scheduledTime: e.target.value })} />
                        <span className="text-[9px] text-gray-400 font-medium">Exact time (optional)</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="automation-actions-cell">
                      <button form="create-form" type="submit" disabled={savingId === "new"} className="automation-btn-save-inline">
                        {savingId === "new" ? <Loader2 size={14} className="automation-loading-spinner" /> : <Save size={14} />}
                      </button>
                      <button type="button" onClick={() => setIsCreating(false)} className="automation-btn-cancel-inline">
                        <X size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              )}

              {!loading && filteredAutomations.map((item) => {
                const itemChannel = resolveChannel(item);

                if (editingId === item.id) {
                  return (
                    <tr key={item.id} className="automation-edit-row">
                      <td />
                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">When</span>
                          <SearchableSelect name="eventType" form={`edit-form-${item.id}`} options={salonEvents}
                            placeholder="Select Event" value={tempFormState.eventType || item.event_type}
                            onChange={(val) => setTempFormState({ ...tempFormState, eventType: val })} />
                        </div>
                      </td>
                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">Via</span>
                          <select name="channel" form={`edit-form-${item.id}`} className="automation-form-select-column"
                            value={tempFormState.channel}
                            onChange={(e) => setTempFormState({ ...tempFormState, channel: e.target.value, templateName: "" })}>
                            {channels.map(c => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </div>
                      </td>
                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">Send Template</span>
                          {tempFormState.channel === "Email" ? (
                            <SearchableSelect name="emailTemplateName" form={`edit-form-${item.id}`} options={readyEmailTemplates} placeholder="Select email template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                          ) : tempFormState.channel === "SMS" ? (
                            <SearchableSelect name="smsTemplateName" form={`edit-form-${item.id}`} options={readySmsTemplates} placeholder="Select SMS template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                          ) : tempFormState.channel === "Unofficial WA" ? (
                            <SearchableSelect name="templateName" form={`edit-form-${item.id}`} options={readyUnofficialTemplates} placeholder="Select Unofficial WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                          ) : (
                            <SearchableSelect name="templateName" form={`edit-form-${item.id}`} options={readyTemplates} placeholder="Select WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({ ...tempFormState, templateName: val })} />
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">Time Offset</span>
                          <div className="automation-delay-inputs" style={{ display: 'flex', gap: '4px' }}>
                            <input form={`edit-form-${item.id}`} name="delayValue" type="number" defaultValue={item.delay_value} min="0" className="automation-form-input-number-column" style={{ width: '50px' }} />
                            <select form={`edit-form-${item.id}`} name="delayUnit" defaultValue={item.delay_unit} className="automation-form-select-small-column">
                              <option value="Minutes">Min</option>
                              <option value="Hours">Hrs</option>
                              <option value="Days">Days</option>
                            </select>
                            <select form={`edit-form-${item.id}`} name="delayType" defaultValue={item.delay_type || "After"} className="automation-form-select-small-column">
                              <option value="After">After</option>
                              <option value="Before">Before</option>
                            </select>
                          </div>
                          <div className="flex items-center gap-1.5 mt-2">
                            <Clock size={12} className="text-violet-500" />
                            <input form={`edit-form-${item.id}`} name="scheduledTime" type="time"
                              className="automation-form-input-number-column text-[11px]" style={{ width: '90px' }}
                              value={tempFormState.scheduledTime}
                              onChange={(e) => setTempFormState({ ...tempFormState, scheduledTime: e.target.value })} />
                            <span className="text-[9px] text-gray-400 font-medium">Exact time (optional)</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="automation-actions-cell">
                          <button form={`edit-form-${item.id}`} type="submit" disabled={savingId === item.id} className="automation-btn-save-inline">
                            {savingId === item.id ? <Loader2 size={14} className="automation-loading-spinner" /> : <Save size={14} />}
                          </button>
                          <button type="button" onClick={() => { setEditingId(null); setTempFormState({ channel: "WhatsApp", templateName: "", eventType: "", scheduledTime: "" }); }} className="automation-btn-cancel-inline">
                            <X size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr key={item.id} className={selectedIds.has(item.id) ? "bg-amber-50" : "group"}>
                    <td>
                      <input type="checkbox" checked={selectedIds.has(item.id)} onChange={() => toggleSelect(item.id)}
                        className="w-3.5 h-3.5 rounded border-gray-300 cursor-pointer accent-gray-700" />
                    </td>
                    <td>
                      <div className="flex flex-col gap-0.5">
                        <span>{item.event_type}</span>
                        {concurrentCronEvents.has(item.event_type) && (
                          <span
                            className="inline-flex items-center gap-1 text-[9px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded mt-0.5 w-fit"
                            title="This event depends on a scheduled task running on the client's CRM server. If the client's developer hasn't configured the matching PHP cron job, this rule will silently fail to fetch any data even when it exists."
                          >
                            <AlertTriangle size={9} />
                            Requires concurrent cron on CRM
                            Ask developer for same
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span className={`px-2 py-0.5 rounded text-[10px] font-medium border
                        ${itemChannel === 'Email' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' :
                          itemChannel === 'Unofficial WA' ? 'bg-blue-50 text-blue-600 border-blue-100' :
                            itemChannel === 'SMS' ? 'bg-sky-50 text-sky-600 border-sky-100' :
                              'bg-emerald-50 text-emerald-600 border-emerald-100'}`}>
                        {itemChannel}
                      </span>
                    </td>
                    <td>
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium">{resolveTemplateName(item, itemChannel)}</span>
                          {resolveTemplateName(item, itemChannel) && (
                            <button
                              onClick={() => openTemplatePreview(resolveTemplateName(item, itemChannel), itemChannel)}
                              className="text-blue-400 hover:text-blue-600 hover:bg-blue-50 p-0.5 rounded transition-colors flex-shrink-0"
                              title="View template content & variables"
                            >
                              <Info size={13} />
                            </button>
                          )}
                        </div>
                        {renderSourceBadge(item)}
                      </div>
                    </td>
                    <td>
                      <div className="flex flex-col gap-1">
                        <div>
                          {item.delay_value} {item.delay_unit}{" "}
                          <span className="text-gray-500 text-xs font-medium ml-1 bg-gray-100 px-1.5 py-0.5 rounded">
                            {item.delay_type || "After"}
                          </span>
                        </div>
                        {renderScheduledBadge(item)}
                      </div>
                    </td>
                    <td>
                      <div className="automation-actions-cell" style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        {hasWriteAccess && (
                          <div className="flex gap-2 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                            <button disabled={syncingId === item.id}
                              onClick={() => handleFetchCronForRule(item.id, item.event_type)}
                              className="automation-btn-test flex items-center justify-center bg-indigo-50 text-indigo-600 hover:bg-indigo-100 border-indigo-200"
                              title="Sync/Fetch users for this specific rule from CRM" style={{ minWidth: '65px' }}>
                              {syncingId === item.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} className="mr-1" />}
                              Sync
                            </button>
                            <button disabled={executingId === item.id}
                              onClick={() => handleRunNow(item.id, item.event_type, itemChannel)}
                              className="automation-btn-test" title="Send a manual test message to yourself">
                              {executingId === item.id ? <Loader2 size={12} className="animate-spin" /> : "Test"}
                            </button>
                            <button onClick={() => {
                              setEditingId(item.id);
                              setTempFormState({
                                channel: itemChannel,
                                templateName: resolveTemplateName(item, itemChannel),
                                eventType: item.event_type,
                                scheduledTime: item.scheduled_time || ""
                              });
                            }} className="automation-btn-edit">
                              <Edit size={14} />
                            </button>
                            <button onClick={() => handleDelete(item.id)} className="automation-btn-delete">
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {!loading && automations.length === 0 && !isCreating && (
                <tr>
                  <td colSpan={6} className="automation-empty-cell">No active salon automations found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}