"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import Link from "next/link";
import { toast, Toaster } from "sonner";
import { 
  ChevronLeft, Database, MessageSquare, Save, Activity, 
  CheckCircle, AlertCircle, Loader2, Send, Search, PlusCircle, Check,
  ChevronDown, Type, Globe, Link2, Copy, Trash2, Edit3, X, UploadCloud,
  Mail, RefreshCw, MessageCircle, QrCode, PhoneOff, ClipboardPaste, Plus
} from "lucide-react";

import { 
  getClientAutomations,
  triggerAutomationManual,
  deleteAutomationAction,
  saveAutomationAction,
  triggerSpecialEventManualAction
} from "@/app/actions/automation-logic";
import { getClientStoredTemplates, getSystemTemplates } from "@/app/actions/whatsapp-actions";
import { getClientStoredEmailTemplates } from "@/app/actions/email-actions";
import { getClientStoredSmsTemplates } from "@/app/actions/sms-actions";
import "./automation.css";
import { getCurrentTenantId } from "@/app/actions/client-settings";

// ============================================================================
// 1. CUSTOM SEARCHABLE SELECT COMPONENT
// ============================================================================
function SearchableSelect({ 
  options, 
  value, 
  onChange, 
  placeholder, 
  name,
  form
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

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredOptions = options.filter(opt => 
    opt.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="relative w-full" ref={wrapperRef}>
      <input type="hidden" name={name} value={value} form={form} />
      <div 
        onClick={() => setIsOpen(!isOpen)}
        className="automation-custom-select-trigger"
      >
        <span className={!value ? "text-gray-400" : "text-gray-700 font-medium"}>
          {value || placeholder}
        </span>
        <ChevronDown size={14} className="text-gray-500" />
      </div>

      {isOpen && (
        <div className="automation-custom-select-dropdown">
          <div className="p-2 border-b border-gray-100 sticky top-0 bg-white z-10">
            <div className="flex items-center gap-2 bg-gray-50 px-2 py-1.5 rounded-md border border-gray-200">
              <Search size={12} className="text-gray-400" />
              <input 
                autoFocus
                type="text" 
                placeholder="Search templates..." 
                className="bg-transparent border-none outline-none text-xs w-full text-slate-900 placeholder:text-gray-400"                
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="max-h-48 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className="p-3 text-xs text-gray-400 text-center italic">No active templates found</div>
            ) : (
              filteredOptions.map((opt) => (
                <div 
                  key={opt.name}
                  onClick={() => {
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
  count,
  onConfirm,
  onCancel,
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
            <button
              key={opt.value}
              type="button"
              onClick={() => setSelected(opt.value)}
              className={`flex items-center gap-2 px-3 py-3 rounded-lg border-2 text-sm font-medium transition-all
                ${selected === opt.value
                  ? colorMap[opt.color]
                  : "border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300 hover:bg-gray-100"
                }`}
            >
              {opt.icon}
              {opt.label}
              {selected === opt.value && <Check size={12} className="ml-auto" />}
            </button>
          ))}
        </div>

        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selected)}
            className="px-4 py-2 text-xs rounded-lg bg-gray-900 text-white hover:bg-gray-700 font-medium"
          >
            Paste as {selected}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 3. MANUAL TRIGGER MODAL
// ============================================================================
function ManualTriggerModal({
  onConfirm,
  onCancel,
  isExecuting
}: {
  onConfirm: (eventTypes: string[]) => void;
  onCancel: () => void;
  isExecuting: boolean;
}) {
  const eventOptions = [
    "Birthday", "Anniversary", "Service reminder", "Missed appointment",
    "Package expiry", "Membership expiry", "Renewal", "Renewal reminder",
    "Gym renewal reminder", "Renewal final", "Pending payment", "Day end report"
  ];
  
  const [selected, setSelected] = useState<string[]>([]);

  const toggle = (evt: string) => {
    setSelected(prev => prev.includes(evt) ? prev.filter(e => e !== evt) : [...prev, evt]);
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
        <h2 className="text-base font-bold text-gray-800 mb-1">Manual Event Trigger</h2>
        <p className="text-xs text-gray-500 mb-5">Select special events to trigger manually at the same time.</p>
        
        <div className="grid grid-cols-2 gap-2 mb-6 max-h-60 overflow-y-auto p-1">
          {eventOptions.map(evt => (
            <label key={evt} className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-all ${selected.includes(evt) ? "border-orange-500 bg-orange-50 text-orange-700" : "border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300"}`}>
              <input type="checkbox" className="hidden" checked={selected.includes(evt)} onChange={() => toggle(evt)} />
              <span className="text-[10px] font-bold uppercase">{evt}</span>
              {selected.includes(evt) && <Check size={10} className="ml-auto" />}
            </label>
          ))}
        </div>

        <div className="flex gap-2 justify-end">
          <button onClick={onCancel} className="px-4 py-2 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium">Cancel</button>
          <button onClick={() => onConfirm(selected)} disabled={isExecuting || selected.length === 0} className="px-6 py-2 text-xs rounded-lg bg-orange-600 text-white hover:bg-orange-700 font-bold uppercase tracking-wider flex items-center gap-2 disabled:opacity-50">
            {isExecuting ? <Loader2 size={14} className="animate-spin" /> : <Activity size={14} />}
            {isExecuting ? "Executing..." : "Trigger Now"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 4. MAIN PAGE COMPONENT
// ============================================================================
export default function ClientAutomationList() {
  // 🟢 NEW: Extract tenant ID automatically from client cookie
  const [id, setId] = useState<string | null>(null);
  
  useEffect(() => {
    getCurrentTenantId().then((tenantId) => {
      if (tenantId) setId(tenantId);
    });
  }, []);

  
  const [loading, setLoading] = useState(true);
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [automations, setAutomations] = useState<any[]>([]);
  
  const [readyTemplates, setReadyTemplates] = useState<{ name: string; status: string }[]>([]);
  const [readyUnofficialTemplates, setReadyUnofficialTemplates] = useState<{ name: string; }[]>([]);
  const [readyEmailTemplates, setReadyEmailTemplates] = useState<{ name: string }[]>([]);
  const [readySmsTemplates, setReadySmsTemplates] = useState<{ name: string }[]>([]);

  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  
  const [isPasting, setIsPasting] = useState(false);
  const [hasCopiedData, setHasCopiedData] = useState(false);

  // ── SELECTION STATE ──
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // ── CHANNEL REMAP MODAL STATE ──
  const [remapModal, setRemapModal] = useState<{
    automations: any[];
    targetClientId: string;
  } | null>(null);

  const [isManualTriggerOpen, setIsManualTriggerOpen] = useState(false);
  const [isExecutingManual, setIsExecutingManual] = useState(false);

  const [tempFormState, setTempFormState] = useState({
    channel: "WhatsApp",
    templateName: ""
  });

  const salonEvents = [
    "Birthday", "Anniversary", "New Enquiry / Walkin",
    "New appointment", "Appointment re-schedule", "Appointment cancel",
    "Appointment reminder before 30 mins of appointment", "Missed appointment",
    "New bill", "Pending payment", "Pending payment received",
    "Feedback after 2 mins of new bill generation", "New Blood Test bill", "New academy bill",
    "Wallet credit", "Wallet debit", "Membership buy", "Membership expiry",
    "Package service used", "Package expiry",
    "Reward points granted / earned", "Reward points redeemed", "Service reminder",
    "New jobcard", "Jobcard status updated", "Share jobcard estimate",
    "New consultation", "Consultation cancelled", "New dayboarding", "EMR Report",
    "New POS bill", "New Gym bill", "Renew Gym bill", "Upgrade Gym bill",
    "New PT bill", "Renew PT bill", "Upgrade PT bill",
    "New GC bill", "Renew GC bill", "Upgrade GC bill",
    "Customer Diet Plan", "Customer Workout", "Customer Measurement",
    "New Sports bill", "Pause Sports bill", "GC Install Paid", "Renewal",
    "Gym renewal reminder", 
    "Personal Training Membership", 
    "Group Class Membership", 
    "Invoice Consent",
    "Expiry reminderxx",
    "Booking OTP",
    "Day end report",
    "Appointment Confirmation 1 ",
    "Upcoming Renewal",
    "Appointment Advance",
    "Renewal final",
    "Pending payment",
  ];

  const channels = ["WhatsApp", "Unofficial WA", "SMS", "Email"];

  useEffect(() => {
    if (typeof window !== "undefined") {
      setHasCopiedData(!!localStorage.getItem("easyk_copied_automations"));
    }
  }, []);

  const loadData = async () => {
    if (!id) return;
    setLoading(true);
    const autoData = await getClientAutomations(id as string);
    setAutomations(Array.isArray(autoData) ? autoData : []);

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
    } catch(e) {}

    try {
      const sysTmplResult = await getSystemTemplates();
      if (sysTmplResult.success && sysTmplResult.templates) {
        setReadyUnofficialTemplates([...customUnofficial, ...sysTmplResult.templates]);
      } else {
        setReadyUnofficialTemplates(customUnofficial);
      }
    } catch(e) {
      setReadyUnofficialTemplates(customUnofficial);
    }

    setLoading(false);
  };

  useEffect(() => {
    if (id) loadData();
  }, [id]);

  useEffect(() => {
    if (isCreating) {
      setTempFormState({ channel: "WhatsApp", templateName: "" });
    }
  }, [isCreating]);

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
      let ch = a.channel || "WhatsApp";
      if (ch === "WhatsApp" && a.email_template_name && !a.template_name) ch = "Email";
      if (ch === "WhatsApp" && a.sms_template_name && !a.template_name) ch = "SMS";
      if (ch === "Email") email++;
      else if (ch === "SMS") sms++;
      else if (ch === "Unofficial WA") unofficial++;
      else wa++;
    });
    return { wa, unofficial, email, sms };
  }, [automations]);

  // ── SELECTION HELPERS ──
  const toggleSelect = (itemId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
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

    const copiedAutomations = JSON.parse(stored);
    if (!Array.isArray(copiedAutomations) || copiedAutomations.length === 0) {
      return toast.error("Copied data is empty.");
    }

    const copiedFromClient = localStorage.getItem("easyk_copied_from_client");
    const isSameClient = copiedFromClient === (id as string);

    const hasWaAutomations = copiedAutomations.some(a => {
      let ch = a.channel || "WhatsApp";
      if (ch === "WhatsApp" && a.email_template_name && !a.template_name) ch = "Email";
      if (ch === "WhatsApp" && a.sms_template_name && !a.template_name) ch = "SMS";
      return ch === "WhatsApp" || ch === "Unofficial WA";
    });

    if (isSameClient && hasWaAutomations) {
      setRemapModal({ automations: copiedAutomations, targetClientId: id as string });
      return;
    }

    if (!confirm(`Are you sure you want to paste ${copiedAutomations.length} automations here?`)) return;
    await executePaste(copiedAutomations, null);
  };

  const executePaste = async (copiedAutomations: any[], channelOverride: string | null) => {
    setIsPasting(true);
    setRemapModal(null);

    let successCount = 0, existCount = 0, missingTmplCount = 0;

    for (const auto of copiedAutomations) {
      let ch = auto.channel || "WhatsApp";
      if (ch === "WhatsApp" && auto.email_template_name && !auto.template_name) ch = "Email";
      if (ch === "WhatsApp" && auto.sms_template_name && !auto.template_name) ch = "SMS";

      const isWaOrigin = ch === "WhatsApp" || ch === "Unofficial WA";
      if (channelOverride && isWaOrigin) {
        ch = channelOverride;
      }

      const tName = ch === "Email" ? auto.email_template_name : 
                    ch === "SMS" ? auto.sms_template_name : 
                    auto.template_name;

      if (ch === "Email") {
        if (!readyEmailTemplates.some(t => t.name === tName)) {
          toast.error(`❌ Skipped [${auto.event_type}]: Email template '${tName}' is missing.`);
          missingTmplCount++; continue;
        }
      } else if (ch === "SMS") {
        if (!readySmsTemplates.some(t => t.name === tName)) {
          toast.error(`❌ Skipped [${auto.event_type}]: SMS template '${tName}' is missing.`);
          missingTmplCount++; continue;
        }
      } else if (ch === "Unofficial WA") {
        if (!readyUnofficialTemplates.some(t => t.name === tName)) {
          toast.error(`❌ Skipped [${auto.event_type}]: Unofficial WA template '${tName}' is missing.`);
          missingTmplCount++; continue;
        }
      } else {
        if (!readyTemplates.some(t => t.name === tName)) {
          toast.error(`❌ Skipped [${auto.event_type}]: WA template '${tName}' is missing.`);
          missingTmplCount++; continue;
        }
      }

      const isDuplicate = automations.some(a => {
        let aCh = a.channel || "WhatsApp";
        if (aCh === "WhatsApp" && a.email_template_name && !a.template_name) aCh = "Email";
        if (aCh === "WhatsApp" && a.sms_template_name && !a.template_name) aCh = "SMS";
        return a.event_type === auto.event_type && aCh === ch;
      });

      if (isDuplicate) {
        toast.info(`⚠️ Skipped [${auto.event_type}]: Automation already exists.`);
        existCount++;
        continue;
      }

      const formData = new FormData();
      formData.set("channel", ch);
      formData.set("template_name", ch === "WhatsApp" || ch === "Unofficial WA" ? (tName || "") : "");
      formData.set("email_template_name", ch === "Email" ? (tName || "") : "");
      formData.set("sms_template_name", ch === "SMS" ? (tName || "") : "");
      formData.set("eventType", auto.event_type);
      formData.set("event_type", auto.event_type);
      formData.set("delayValue", String(auto.delay_value));
      formData.set("delay_value", String(auto.delay_value));
      formData.set("delayUnit", auto.delay_unit);
      formData.set("delay_unit", auto.delay_unit);
      formData.set("delayType", auto.delay_type || "After");
      formData.set("delay_type", auto.delay_type || "After");

      const result = await saveAutomationAction(id as string, formData);
      if (result && 'error' in result && result.error) {
        toast.error(`Failed [${auto.event_type}]: ${result.error}`);
      } else {
        successCount++;
      }
    }

    toast.success(
      `Paste Complete! Added: ${successCount} | Exists: ${existCount} | Missing Templates: ${missingTmplCount}`,
      { duration: 6000 }
    );
    setIsPasting(false);
    loadData();
  };

  const handleRunNow = async (configId: string, eventName: string, channel: string) => {
    const isEmail = channel === "Email";
    const promptText = isEmail 
      ? "Enter Email Address for this test (e.g., name@example.com):" 
      : "Enter Phone Number for this test (e.g., 919876543210):";
    
    const testTarget = prompt(promptText);
    if (!testTarget) return;

    setExecutingId(configId);

    try {
      const result = await triggerAutomationManual(
        configId, 
        isEmail ? testTarget : undefined,
        !isEmail ? testTarget : undefined 
      );
      
      if (result && result.success) {
        toast.success(`Triggered: ${eventName}`);
      } else {
        toast.error(`Failed: ${result?.error || "Unknown Error"}`);
      }
    } catch (err: any) { 
      toast.error(`System error: ${err.message || "Failed to reach server"}`); 
    } finally {
      setExecutingId(null);
    }
  };

  const handleDelete = async (ruleId: string) => {
    if (!confirm("Delete this automation?")) return;
    setAutomations((prev) => prev.filter((a) => a.id !== ruleId));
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

    if (!tName) {
      toast.error(`You must select a Template for ${channelValue}.`);
      setSavingId(null);
      return;
    }

    formData.set("channel", channelValue);
    formData.set("template_name", channelValue === "WhatsApp" || channelValue === "Unofficial WA" ? tName : "");
    formData.set("email_template_name", channelValue === "Email" ? tName : "");
    formData.set("sms_template_name", channelValue === "SMS" ? tName : ""); 
    if (formData.has("eventType")) formData.set("event_type", formData.get("eventType") as string);
    if (formData.has("delayValue")) formData.set("delay_value", formData.get("delayValue") as string);
    if (formData.has("delayUnit")) formData.set("delay_unit", formData.get("delayUnit") as string);
    if (formData.has("delayType")) formData.set("delay_type", formData.get("delayType") as string);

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

    if (!tName) {
      toast.error(`Template is required to save edits.`);
      setSavingId(null);
      return;
    }

    formData.set("channel", channelValue);
    formData.set("template_name", channelValue === "WhatsApp" || channelValue === "Unofficial WA" ? tName : "");
    formData.set("email_template_name", channelValue === "Email" ? tName : "");
    formData.set("sms_template_name", channelValue === "SMS" ? tName : "");
    if (formData.has("eventType")) formData.set("event_type", formData.get("eventType") as string);
    if (formData.has("delayValue")) formData.set("delay_value", formData.get("delayValue") as string);
    if (formData.has("delayUnit")) formData.set("delay_unit", formData.get("delayUnit") as string);
    if (formData.has("delayType")) formData.set("delay_type", formData.get("delayType") as string);

    await deleteAutomationAction(automationId, id as string);
    const result = await saveAutomationAction(id as string, formData);
    setSavingId(null);
    if (result && 'error' in result && result.error) { toast.error(result.error); loadData(); }
    else { toast.success("Updated!"); setEditingId(null); loadData(); }
  };

  const allFilteredSelected = filteredAutomations.length > 0 && filteredAutomations.every(a => selectedIds.has(a.id));

  // 🟢 Show loading spinner while reading cookie
  if (!id) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center">
        <Loader2 className="animate-spin text-indigo-500 w-10 h-10" />
      </div>
    );
  }

  return (
    <main className="w-full relative">
      <Toaster position="top-right" />

      {remapModal && (
        <ChannelRemapModal
          count={remapModal.automations.length}
          onConfirm={(channel) => executePaste(remapModal.automations, channel)}
          onCancel={() => setRemapModal(null)}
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
              if (res.logs && res.logs.length > 0) {
                res.logs.forEach(log => toast.info(log));
              }
            } else {
              toast.error(res.error || "Failed to trigger events");
            }
          }}
        />
      )}

      <div className="w-full px-6 md:px-10 py-6 max-w-[1600px] mx-auto">
        
        {/* 🟢 NEW: Updated Navigation for Client Portal */}
        <nav className="flex items-center gap-2 text-[13px] font-bold uppercase tracking-widest text-slate-400 mb-6">
          <Link href="/dashboard" className="hover:text-indigo-600 flex items-center gap-1 transition-colors">
            <ChevronLeft size={16} /> Dashboard
          </Link>
          <span>/</span>
          <span className="text-slate-900 font-black">Automations</span>
        </nav>

        <header className="automation-header">
          <div className="automation-header-info">
            <h1 className="text-3xl font-black text-slate-900 uppercase tracking-tight">Active Automations</h1>
            <p className="text-[13px] text-slate-500 mt-2 font-medium">Set up triggers to automatically send messages to your clients.</p>
          </div>
          
          <div className="flex items-center gap-2 flex-wrap mt-4 md:mt-0">
            {selectedIds.size > 0 && (
              <button 
                onClick={handleCopySelected} 
                className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded-md font-medium text-xs transition-colors"
              >
                <Copy size={14} /> Copy Selected ({selectedIds.size})
              </button>
            )}

            <button 
              onClick={handleCopyAll} 
              className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md font-medium text-xs transition-colors"
            >
              <Copy size={14} /> Copy All
            </button>

            {hasCopiedData && (
              <button 
                onClick={handlePasteAutomations} 
                disabled={isPasting}
                className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-md font-medium text-xs transition-colors disabled:opacity-50"
              >
                {isPasting ? <Loader2 size={14} className="animate-spin" /> : <ClipboardPaste size={14} />} 
                {isPasting ? "Pasting..." : "Paste"}
              </button>
            )}

            <button 
              onClick={() => setIsManualTriggerOpen(true)} 
              className="automation-btn-test flex items-center gap-1.5 px-3 py-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 rounded-md font-bold text-xs transition-colors shadow-sm"
              disabled={loading}
            >
              <Activity size={14} /> Manual Trigger
            </button>

            <button onClick={() => setIsCreating(true)} className="automation-btn-add" disabled={isCreating || isPasting}>
              <Plus size={14} /> Add Automation
            </button>
          </div>
        </header>

        <div className="grid grid-cols-4 gap-4 mb-6 animate-in fade-in mt-6">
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

        {isCreating && (
          <form id="create-form" onSubmit={handleCreateNew} style={{ display: 'none' }} />
        )}
        {!loading && filteredAutomations.map((item) => (
          editingId === item.id && (
            <form
              key={`form-${item.id}`}
              id={`edit-form-${item.id}`}
              onSubmit={(e) => handleSaveEdit(e, item.id)}
              style={{ display: 'none' }}
            />
          )
        ))}

        <div className="automation-table-wrapper">
          <table className="automation-table">
            <thead>
              <tr>
                <th style={{width: '3%'}}>
                  <input 
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAll}
                    className="w-3.5 h-3.5 rounded border-gray-300 cursor-pointer accent-gray-700"
                    title="Select all"
                  />
                </th>
                <th style={{width: '23%'}}>Trigger Event</th>
                <th style={{width: '14%'}}>Channel</th>
                <th style={{width: '30%'}}>Template (Mapped Only)</th>
                <th style={{width: '20%'}}>Timing</th>
                <th style={{width: '10%'}}>Actions</th>
              </tr>
            </thead>
            <tbody className="text-[13px] font-medium text-slate-700">

              {isCreating && (
                <tr className="automation-edit-row">
                  <td />
                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">When</span>
                      <select name="eventType" form="create-form" required className="automation-form-select-column">
                        <option value="">Select Event</option>
                        {salonEvents.map(e => <option key={e} value={e}>{e}</option>)}
                      </select>
                    </div>
                  </td>

                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">Via</span>
                      <select 
                        name="channel" 
                        form="create-form"
                        className="automation-form-select-column"
                        value={tempFormState.channel}
                        onChange={(e) => setTempFormState({ channel: e.target.value, templateName: "" })}
                      >
                        {channels.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </td>

                  <td>
                    <div className="automation-form-field-column">
                      <span className="automation-form-label-small">Send Template</span>
                      {tempFormState.channel === "Email" ? (
                        <SearchableSelect name="emailTemplateName" form="create-form" options={readyEmailTemplates} placeholder="Select email template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                      ) : tempFormState.channel === "SMS" ? (
                        <SearchableSelect name="smsTemplateName" form="create-form" options={readySmsTemplates} placeholder="Select SMS template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                      ) : tempFormState.channel === "Unofficial WA" ? (
                        <SearchableSelect name="templateName" form="create-form" options={readyUnofficialTemplates} placeholder="Select Unofficial WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                      ) : (
                        <SearchableSelect name="templateName" form="create-form" options={readyTemplates} placeholder="Select WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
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
                let itemChannel = item.channel || "WhatsApp";
                if (itemChannel === "WhatsApp" && item.email_template_name && !item.template_name) itemChannel = "Email";
                if (itemChannel === "WhatsApp" && item.sms_template_name && !item.template_name) itemChannel = "SMS";
                
                if (editingId === item.id) {
                  return (
                    <tr key={item.id} className="automation-edit-row">
                      <td />
                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">When</span>
                          <select name="eventType" form={`edit-form-${item.id}`} required defaultValue={item.event_type} className="automation-form-select-column">
                            {salonEvents.map(e => <option key={e} value={e}>{e}</option>)}
                          </select>
                        </div>
                      </td>

                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">Via</span>
                          <select 
                            name="channel" 
                            form={`edit-form-${item.id}`}
                            className="automation-form-select-column"
                            value={tempFormState.channel} 
                            onChange={(e) => setTempFormState({ channel: e.target.value, templateName: "" })}
                          >
                            {channels.map(c => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </div>
                      </td>

                      <td>
                        <div className="automation-form-field-column">
                          <span className="automation-form-label-small">Send Template</span>
                          {tempFormState.channel === "Email" ? (
                            <SearchableSelect name="emailTemplateName" form={`edit-form-${item.id}`} options={readyEmailTemplates} placeholder="Select email template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                          ) : tempFormState.channel === "SMS" ? (
                            <SearchableSelect name="smsTemplateName" form={`edit-form-${item.id}`} options={readySmsTemplates} placeholder="Select SMS template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                          ) : tempFormState.channel === "Unofficial WA" ? (
                            <SearchableSelect name="templateName" form={`edit-form-${item.id}`} options={readyUnofficialTemplates} placeholder="Select Unofficial WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
                          ) : (
                            <SearchableSelect name="templateName" form={`edit-form-${item.id}`} options={readyTemplates} placeholder="Select WA template..." value={tempFormState.templateName} onChange={(val) => setTempFormState({...tempFormState, templateName: val})} />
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
                        </div>
                      </td>

                      <td>
                        <div className="automation-actions-cell">
                          <button form={`edit-form-${item.id}`} type="submit" disabled={savingId === item.id} className="automation-btn-save-inline">
                            {savingId === item.id ? <Loader2 size={14} className="automation-loading-spinner" /> : <Save size={14} />}
                          </button>
                          <button type="button" onClick={() => { setEditingId(null); setTempFormState({ channel: "WhatsApp", templateName: "" }); }} className="automation-btn-cancel-inline">
                            <X size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                } else {
                  return (
                    <tr 
                      key={item.id}
                      className={selectedIds.has(item.id) ? "bg-amber-50" : ""}
                    >
                      {/* ROW CHECKBOX */}
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggleSelect(item.id)}
                          className="w-3.5 h-3.5 rounded border-gray-300 cursor-pointer accent-gray-700"
                        />
                      </td>

                      <td>{item.event_type}</td>
                      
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
                        {itemChannel === "Email" ? item.email_template_name : 
                         itemChannel === "SMS" ? item.sms_template_name :
                         item.template_name}
                      </td>
                      <td>
                        {item.delay_value} {item.delay_unit}{" "}
                        <span className="text-gray-500 text-xs font-medium ml-1 bg-gray-100 px-1.5 py-0.5 rounded">
                          {item.delay_type || "After"}
                        </span>
                      </td>
                      <td>
                        <div className="automation-actions-cell">
                          <button disabled={executingId === item.id} onClick={() => handleRunNow(item.id, item.event_type, itemChannel)} className="automation-btn-test">
                            {executingId === item.id ? <Loader2 size={12} className="animate-spin"/> : "Test"}
                          </button>
                          
                          <button onClick={() => { 
                            setEditingId(item.id); 
                            setTempFormState({ 
                              channel: itemChannel, 
                              templateName: itemChannel === "Email" ? item.email_template_name : 
                                            itemChannel === "SMS" ? item.sms_template_name : 
                                            item.template_name 
                            }); 
                          }} className="automation-btn-edit">
                            <Edit3 size={14} />
                          </button>

                          <button onClick={() => handleDelete(item.id)} className="automation-btn-delete">
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }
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