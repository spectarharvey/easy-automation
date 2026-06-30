"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Search, MoreVertical, Paperclip, Smile, Send,
  MessageSquare, Check, CheckCheck, Loader2, X, Plus,
  AlertTriangle, Clock, XCircle,
  Zap, Shield, Activity, ChevronDown,
  Info, ArrowUpRight, ArrowDownLeft,
  Copy, Image, FileText, Film, QrCode, EyeOff
} from "lucide-react";
import dynamic from "next/dynamic";

const EmojiPicker = dynamic(() => import("emoji-picker-react"), { ssr: false });

import {
  getUnifiedChats,
  getUnifiedMessages,
  sendUnifiedMessage,
  getUnifiedLogs
} from "../actions/unified-wa-actions";

// ─── TYPES ─────────────────────────────────────────────────────────────────────

type Channel = "official" | "unofficial";
type MsgStatus = "queued" | "sent" | "delivered" | "read" | "failed" | "received";
type TabView = "chats" | "logs";

interface Message {
  id: number;
  text: string;
  sender: "me" | "them";
  status: MsgStatus;
  created_at: string;
  channel: Channel;
  error?: string;
  error_code?: string;
  wamid?: string;
  template?: string;
  mediaType?: "image" | "video" | "audio" | "document";
  mediaData?: string;
  mediaName?: string;
  mediaMime?: string;
}

interface Chat {
  id: number;
  name: string;
  phone: string;
  unread: number;
  updated_at: string;
  channel: Channel;
  messages?: Message[];
}

interface LogEntry {
  id: number;
  timestamp: string;
  event: MsgStatus | "webhook";
  channel: Channel;
  phone: string;
  message_preview: string;
  wamid?: string;
  error?: string;
  error_code?: string;
  template?: string;
  direction: "outbound" | "inbound";
}

// ─── HELPERS ────────────────────────────────────────────────────────────────────

const avatarColors = ['#4fc3f7', '#81c784', '#f06292', '#ba68c8', '#ffb74d', '#ff8a65', '#4db6ac', '#7986cb', '#e57373', '#26c6da'];
const getAvatarColor = (phone: string) => avatarColors[[...phone].reduce((a, c) => a + c.charCodeAt(0), 0) % avatarColors.length];
const getInitials = (name: string) => name && name !== "Unknown Contact" ? name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : "?";

const formatTime = (d: string) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const formatDate = (d: string) => {
  const date = new Date(d);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  if (diff < 86400000) return formatTime(d);
  if (diff < 172800000) return "Yesterday";
  return date.toLocaleDateString([], { day: '2-digit', month: 'short' });
};

const relativeTime = (d: string) => {
  const diff = Date.now() - new Date(d).getTime();
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return new Date(d).toLocaleDateString();
};

// ─── 🟢 LID DETECTION + DISPLAY HELPERS ────────────────────────────────────────
// Real phone numbers with country code are typically 10–13 digits.
// WhatsApp LIDs (Linked Device IDs, privacy-protected internal IDs) are 14+ digits.
const isWhatsAppLid = (phone: string): boolean => {
  if (!phone) return false;
  const cleaned = phone.replace(/\D/g, "");
  return cleaned.length >= 14;
};

const formatPhoneDisplay = (phone: string): string => {
  if (!phone) return "Unknown";
  if (isWhatsAppLid(phone)) {
    return `Hidden Contact · #${phone.slice(-6)}`;
  }
  return `+${phone}`;
};

// ─── QR IMAGE HELPER — same logic as settings/page.tsx ────────────────────────
const resolveQrSrc = (qr: string): string => {
  if (qr.startsWith("data:")) return qr;                      // already a data URL
  if (qr.startsWith("http")) return qr;                       // full URL
  return `data:image/png;base64,${qr}`;                       // raw base64 → prefix it
};

// ─── SUB-COMPONENTS ─────────────────────────────────────────────────────────────

const StatusIcon = ({ status, size = 13 }: { status: string; size?: number }) => {
  if (status === "read") return <CheckCheck size={size} className="text-[#53bdeb]" />;
  if (status === "delivered") return <CheckCheck size={size} className="text-white/50" />;
  if (status === "sent") return <Check size={size} className="text-white/50" />;
  if (status === "queued") return <Clock size={size} className="text-white/40" />;
  if (status === "failed") return <XCircle size={size} className="text-[#f15c6d]" />;
  return null;
};

const ChannelBadge = ({ channel }: { channel: Channel }) => (
  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded tracking-wider ${channel === "official"
    ? "bg-[#1a4a3a] text-[#00d998] border border-[#00a884]/30"
    : "bg-[#2a2040] text-[#c084fc] border border-[#a855f7]/30"
    }`}>
    {channel === "official" ? "API" : "WEB"}
  </span>
);

// 🟢 NEW: small badge to flag privacy-protected numbers
const LidBadge = () => (
  <span className="inline-flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 rounded tracking-wider bg-[#2a2a10] text-[#facc15] border border-[#ca8a04]/30">
    <EyeOff size={8} /> PRIVATE
  </span>
);

const EventBadge = ({ event }: { event: string }) => {
  const map: Record<string, { label: string; cls: string }> = {
    sent: { label: "SENT", cls: "bg-[#1c2b33] text-[#8696a0] border-[#374045]" },
    delivered: { label: "DELIVERED", cls: "bg-[#1a3a2a] text-[#4ade80] border-[#16a34a]/30" },
    read: { label: "READ", cls: "bg-[#153040] text-[#53bdeb] border-[#0ea5e9]/30" },
    failed: { label: "FAILED", cls: "bg-[#3a1520] text-[#f15c6d] border-[#dc2626]/30" },
    received: { label: "RECEIVED", cls: "bg-[#2a2040] text-[#c084fc] border-[#a855f7]/30" },
    queued: { label: "QUEUED", cls: "bg-[#2a2a10] text-[#facc15] border-[#ca8a04]/30" },
    webhook: { label: "WEBHOOK", cls: "bg-[#1a2040] text-[#60a5fa] border-[#3b82f6]/30" },
  };
  const { label, cls } = map[event] || { label: event.toUpperCase(), cls: "" };
  return <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border tracking-wider ${cls}`}>{label}</span>;
};

function FilePreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");
  const previewUrl = isImage ? URL.createObjectURL(file) : null;

  return (
    <div className="flex items-center gap-2 bg-[#1c2b33] border border-[#374045] rounded-lg px-3 py-2 mb-2 max-w-[280px]">
      <div className="w-8 h-8 rounded flex items-center justify-center bg-[#2a3942] shrink-0">
        {isImage && previewUrl ? (
          <img src={previewUrl} alt="preview" className="w-8 h-8 object-cover rounded" />
        ) : isVideo ? (
          <Film size={16} className="text-[#8696a0]" />
        ) : (
          <FileText size={16} className="text-[#8696a0]" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[11px] text-[#e9edef] truncate">{file.name}</p>
        <p className="text-[10px] text-[#8696a0]">{(file.size / 1024).toFixed(1)} KB</p>
      </div>
      <button onClick={onRemove} className="text-[#8696a0] hover:text-[#f15c6d] transition-colors">
        <X size={14} />
      </button>
    </div>
  );
}

function MediaBubble({ msg }: { msg: Message }) {
  if (!msg.mediaData && !msg.mediaType) {
    return <span className="whitespace-pre-wrap leading-relaxed">{msg.text}</span>;
  }
  return (
    <div className="flex flex-col gap-1">
      {msg.mediaType === "image" && msg.mediaData && (
        <img src={msg.mediaData} alt={msg.mediaName || "image"}
          className="max-w-[240px] rounded-lg cursor-pointer object-cover"
          onClick={() => { const w = window.open(); if (w) w.document.write(`<img src="${msg.mediaData}" style="max-width:100%">`); }}
        />
      )}
      {msg.mediaType === "video" && msg.mediaData && (
        <video src={msg.mediaData} controls className="max-w-[240px] rounded-lg" />
      )}
      {msg.mediaType === "audio" && msg.mediaData && (
        <audio src={msg.mediaData} controls className="max-w-[240px]" />
      )}
      {msg.mediaType === "document" && (
        <a href={msg.mediaData} download={msg.mediaName || "file"}
          className="flex items-center gap-2 bg-black/20 rounded-lg px-3 py-2 hover:bg-black/30 transition-colors">
          <FileText size={18} className="text-[#8696a0] shrink-0" />
          <div className="min-w-0">
            <p className="text-[12px] text-[#e9edef] truncate">{msg.mediaName || "Document"}</p>
            <p className="text-[10px] text-[#8696a0]">Tap to download</p>
          </div>
        </a>
      )}
      {msg.text && msg.text !== `[${msg.mediaType}]` && (
        <span className="whitespace-pre-wrap leading-relaxed text-[13px] mt-0.5">{msg.text}</span>
      )}
    </div>
  );
}

// ─── MAIN COMPONENT ─────────────────────────────────────────────────────────────

export default function IntegratedWhatsAppPanel({
  tenantId,
  unofficialEngineStatus = "disconnected",
  unofficialNumber = null,
  unofficialQrCodeUrl = null,
  onLinkDevice
}: {
  tenantId: number;
  unofficialEngineStatus?: "connected" | "disconnected" | "error" | "initializing" | "qr_ready";
  unofficialNumber?: string | null;
  unofficialQrCodeUrl?: string | null;
  onLinkDevice?: () => void;
}) {
  const [activeChannel, setActiveChannel] = useState<Channel>("official");
  const [tabView, setTabView] = useState<TabView>("chats");

  const [chats, setChats] = useState<Chat[]>([]);
  const [activeMessages, setActiveMessages] = useState<Message[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [selectedChatId, setSelectedChatId] = useState<number | null>(null);
  const [inputText, setInputText] = useState("");
  const [filter, setFilter] = useState("all");
  const [logFilter, setLogFilter] = useState<"all" | Channel | "failed">("all");
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(false);
  const [expandedLog, setExpandedLog] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [isLoadingChats, setIsLoadingChats] = useState(true);

  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const [officialStatus] = useState<"connected" | "disconnected">("connected");

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);

  const selectedChat = chats.find(c => c.id === selectedChatId) ?? null;

  useEffect(() => {
    if (activeChannel === "unofficial") {
      setTabView("logs");
      setSelectedChatId(null);
      setActiveMessages([]);
    }
  }, [activeChannel]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) setShowEmojiPicker(false);
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) setShowAttachMenu(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const mapMessage = (msg: any): Message => ({
    id: msg.id,
    text: msg.text,
    sender: msg.sender as "me" | "them",
    status: msg.status as MsgStatus,
    created_at: msg.createdAt instanceof Date ? msg.createdAt.toISOString() : msg.createdAt,
    channel: msg.channel as Channel,
    error: msg.error || undefined,
    error_code: msg.errorCode || undefined,
    wamid: msg.wamid || undefined,
    template: msg.template || undefined,
    mediaType: (msg.mediaType as Message["mediaType"]) || undefined,
    mediaData: msg.mediaData || undefined,
    mediaName: msg.mediaName || undefined,
    mediaMime: msg.mediaMime || undefined,
  });

  const loadChats = useCallback(async (silent = false) => {
    if (activeChannel === "unofficial") return;
    if (!silent) setIsLoadingChats(true);
    const res = await getUnifiedChats(tenantId, activeChannel);
    if (res?.success && res.chats) {
      setChats(res.chats.map(chat => ({
        id: chat.id,
        name: chat.name || "Unknown Contact",
        phone: chat.phone,
        unread: chat.unread,
        updated_at: chat.messages?.[0]?.createdAt?.toISOString() || new Date().toISOString(),
        channel: chat.channel as Channel,
        messages: chat.messages?.map(mapMessage),
      })));
    }
    if (!silent) setIsLoadingChats(false);
  }, [tenantId, activeChannel]);

  const loadMessages = useCallback(async (chatId: number) => {
    const res = await getUnifiedMessages(chatId);
    if (res?.success && res.messages) {
      setActiveMessages(res.messages.map(mapMessage));
    }
  }, []);

  const loadLogs = useCallback(async () => {
    const res = await getUnifiedLogs(tenantId);
    if (res?.success && res.logs) setLogs(res.logs.map(log => ({
      id: log.id,
      timestamp: log.timestamp,
      event: log.event as MsgStatus | "webhook",
      channel: log.channel as Channel,
      phone: log.phone,
      message_preview: log.message_preview,
      wamid: log.wamid || undefined,
      error: log.error || undefined,
      error_code: log.error_code || undefined,
      template: log.template || undefined,
      direction: log.direction as "outbound" | "inbound",
    })));
  }, [tenantId]);

  useEffect(() => {
    loadChats();
    setSelectedChatId(null);
    setActiveMessages([]);
  }, [activeChannel, loadChats]);

  useEffect(() => {
    if (selectedChatId) loadMessages(selectedChatId);
  }, [selectedChatId, loadMessages]);

  useEffect(() => {
    loadLogs();
  }, [tabView, loadLogs]);

  useEffect(() => {
    const interval = setInterval(() => {
      loadChats(true);
      loadLogs();
      if (selectedChatId) loadMessages(selectedChatId);
    }, 5000);
    return () => clearInterval(interval);
  }, [loadChats, loadLogs, selectedChatId, loadMessages]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeMessages]);

  // 🟢 U-WA panel is an automation OUTBOUND feed only — never show inbound
  // replies or personal chats. (Server-side getUnifiedLogs should ideally
  // also scope to rule_id/trigger_type so manual Live-Chat sends are excluded;
  // this client guard handles the inbound/personal-chat removal.)
  const isAutomationFeed = activeChannel === "unofficial";

  // Base log set the panel is allowed to see (outbound-only on U-WA)
  const visibleLogs = isAutomationFeed
    ? logs.filter(l => l.direction === "outbound")
    : logs;

  const stats = {
    sent: visibleLogs.filter(l => l.event === "sent").length,
    delivered: visibleLogs.filter(l => l.event === "delivered").length,
    read: visibleLogs.filter(l => l.event === "read").length,
    failed: visibleLogs.filter(l => l.event === "failed").length,
  };

  const filteredChats = chats.filter(c => {
    const matchSearch = !search || c.name.toLowerCase().includes(search.toLowerCase()) || c.phone.includes(search);
    if (filter === "unread") return c.unread > 0 && matchSearch;
    return matchSearch;
  });

  const filteredLogs = visibleLogs.filter(l => {
    if (logFilter === "failed") return l.event === "failed";
    if (logFilter === "official") return l.channel === "official";
    if (logFilter === "unofficial") return l.channel === "unofficial";
    return true;
  });

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inputText.trim() && !attachedFile) return;
    if (!selectedChat) return;

    const textToSend = inputText.trim();
    const currentFile = attachedFile;

    setInputText("");
    setAttachedFile(null);
    setShowEmojiPicker(false);
    setIsUploading(true);

    const tempMsg: Message = {
      id: Date.now(),
      text: currentFile
        ? (textToSend || `[${currentFile.type.startsWith('image/') ? 'image' : currentFile.type.startsWith('video/') ? 'video' : 'document'}]`)
        : textToSend,
      sender: "me",
      status: "queued",
      created_at: new Date().toISOString(),
      channel: activeChannel,
      ...(currentFile ? {
        mediaType: currentFile.type.startsWith('image/') ? 'image' : currentFile.type.startsWith('video/') ? 'video' : 'document',
        mediaData: URL.createObjectURL(currentFile),
        mediaName: currentFile.name,
        mediaMime: currentFile.type,
      } : {})
    };
    setActiveMessages(prev => [...prev, tempMsg]);

    try {
      let fileDataObj: { name: string; type: string; size: number; data: string } | undefined;
      if (currentFile) {
        const toBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.readAsDataURL(file);
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = error => reject(error);
        });
        fileDataObj = { name: currentFile.name, type: currentFile.type, size: currentFile.size, data: await toBase64(currentFile) };
      }

      const res = await sendUnifiedMessage(tenantId, selectedChat.id, selectedChat.phone, textToSend, activeChannel, fileDataObj);
      if (!res.success) {
        setActiveMessages(prev => prev.map(m => m.id === tempMsg.id ? { ...m, status: "failed", error: res.error } : m));
      } else {
        await loadMessages(selectedChat.id);
      }
    } catch {
      setActiveMessages(prev => prev.map(m => m.id === tempMsg.id ? { ...m, status: "failed", error: "File processing failed" } : m));
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileSelect = (file: File) => { setAttachedFile(file); setShowAttachMenu(false); };
  const handleSelectChat = (id: number) => { setSelectedChatId(id); setTabView("chats"); };

  // ─── CHANNEL TABS ─────────────────────────────────────────────────────────────

  const ChannelTabs = () => (
    <div className="flex items-center gap-1 bg-[#0d1a20] px-3 py-2 border-b border-[#222e35] shrink-0">
      {([["official", "Official WA", <Shield size={12} key="s" />], ["unofficial", "Unofficial WA", <Zap size={12} key="z" />]] as const).map(([ch, label, icon]) => (
        <button key={ch} onClick={() => setActiveChannel(ch as Channel)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-all ${activeChannel === ch
            ? ch === "official" ? "bg-[#00a884]/20 text-[#00d998] border border-[#00a884]/40" : "bg-[#a855f7]/20 text-[#c084fc] border border-[#a855f7]/40"
            : "text-[#8696a0] hover:text-[#e9edef] hover:bg-[#1c2b33]"
            }`}>
          <span className={activeChannel === ch ? (ch === "official" ? "text-[#00a884]" : "text-[#a855f7]") : ""}>{icon}</span>
          {label}
          <span className={`w-1.5 h-1.5 rounded-full ${ch === "official"
            ? officialStatus === "connected" ? "bg-[#4ade80]" : "bg-[#f15c6d]"
            : unofficialEngineStatus === "connected" ? "bg-[#4ade80]" : "bg-[#f15c6d]"
            }`} />
        </button>
      ))}
      <div className="flex-1" />
      <div className="flex items-center gap-2 text-[11px]">
        <span className="text-[#4ade80] bg-[#1a3a2a] px-2 py-0.5 rounded-full border border-[#16a34a]/30">{stats.delivered} delivered</span>
        <span className="text-[#f15c6d] bg-[#3a1520] px-2 py-0.5 rounded-full border border-[#dc2626]/30">{stats.failed} failed</span>
      </div>
    </div>
  );

  // ─── VIEW TABS ────────────────────────────────────────────────────────────────

  const ViewTabs = () => (
    <div className="flex gap-0 border-b border-[#222e35] shrink-0">
      {(activeChannel === "unofficial" ? ["logs"] : ["chats", "logs"]).map(v => (
        <button key={v} onClick={() => setTabView(v as TabView)}
          className={`flex-1 py-2.5 text-[13px] font-semibold capitalize transition-colors relative ${tabView === v ? "text-[#00a884]" : "text-[#8696a0] hover:text-[#e9edef]"
            }`}>
          {v === "logs" && visibleLogs.filter(l => l.event === "failed").length > 0 && (
            <span className="absolute top-2 right-[calc(50%-18px)] w-1.5 h-1.5 rounded-full bg-[#f15c6d]" />
          )}
          {v}
          {tabView === v && <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#00a884] rounded-t" />}
        </button>
      ))}
    </div>
  );

  // ─── CHAT LIST ────────────────────────────────────────────────────────────────

  const ChatList = () => (
    <div className="flex flex-col h-full">
      <div className="p-3 shrink-0 space-y-2">
        <div className="bg-[#2a3942] rounded-xl flex items-center px-3 py-2 gap-2 border border-transparent focus-within:border-[#00a884]/50 transition-colors">
          <Search size={14} className="text-[#8696a0] shrink-0" />
          <input value={search} onChange={e => setSearch(e.target.value)} type="text" placeholder="Search conversations..."
            className="bg-transparent outline-none text-[13px] w-full text-[#e9edef] placeholder-[#8696a0]" />
        </div>
        <div className="flex gap-1.5 overflow-x-auto hide-scrollbar">
          {["all", "unread"].map(f => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors border ${filter === f ? "bg-[#025144] text-[#00d998] border-[#00a884]" : "bg-transparent text-[#8696a0] border-[#2a3942]"
                }`}>
              {f.charAt(0).toUpperCase() + f.slice(1)}
              {f === "unread" && chats.filter(c => c.unread > 0).length > 0 &&
                <span className="ml-1 bg-[#00a884] text-[#111b21] px-1 py-0.5 rounded text-[9px]">{chats.filter(c => c.unread > 0).length}</span>
              }
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {isLoadingChats ? (
          <div className="flex justify-center p-10"><Loader2 className="animate-spin text-[#00a884]" size={24} /></div>
        ) : filteredChats.length === 0 ? (
          <div className="p-10 text-center text-[#8696a0] text-[13px]">No conversations found</div>
        ) : filteredChats.map(chat => {
          const last = chat.messages?.[0];
          const isActive = selectedChatId === chat.id;
          const chatIsLid = isWhatsAppLid(chat.phone);
          return (
            <div key={chat.id} onClick={() => handleSelectChat(chat.id)}
              className={`flex items-center px-4 py-3 cursor-pointer border-b border-[#222e35]/50 transition-colors ${isActive ? "bg-[#2a3942]" : "hover:bg-[#1c2b33]"}`}>
              <div className="w-[44px] h-[44px] rounded-full flex items-center justify-center font-bold text-[15px] text-white shrink-0 mr-3 relative"
                style={{ background: getAvatarColor(chat.phone) }}>
                {chatIsLid ? <EyeOff size={18} /> : getInitials(chat.name)}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex justify-between items-center mb-0.5">
                  <h3 className="font-semibold text-[14px] truncate text-[#e9edef] flex items-center gap-1.5">
                    {chatIsLid ? "Hidden Contact" : chat.name}
                    {chatIsLid && <LidBadge />}
                  </h3>
                  <span className={`text-[10px] ${chat.unread > 0 ? "text-[#00a884]" : "text-[#8696a0]"}`}>
                    {formatDate(last?.created_at || chat.updated_at)}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <p className="text-[12px] text-[#8696a0] truncate flex items-center gap-1">
                    {last?.sender === "me" && <StatusIcon status={last.status} size={12} />}
                    {last?.status === "failed"
                      ? <span className="text-[#f15c6d]">⚠ Failed to send</span>
                      : last?.mediaType
                        ? <span className="flex items-center gap-1">
                          {last.mediaType === "image" ? <Image size={11} /> : last.mediaType === "video" ? <Film size={11} /> : <FileText size={11} />}
                          {last.mediaName || last.mediaType}
                        </span>
                        : <span className="truncate">{last?.text || "..."}</span>
                    }
                  </p>
                  {chat.unread > 0 &&
                    <span className="bg-[#00a884] text-[#111b21] text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0">{chat.unread}</span>
                  }
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  // ─── LOGS VIEW ────────────────────────────────────────────────────────────────

  const LogsView = () => (
    <div className="flex flex-col h-full">

      {activeChannel === "unofficial" && (
        <>
          <div className={`px-4 py-3 flex items-center justify-between shrink-0 border-b border-[#222e35] ${unofficialEngineStatus === "connected" ? "bg-[#0d2b1e]" : "bg-[#1e1a0d]"
            }`}>
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full shrink-0 ${unofficialEngineStatus === "connected"
                ? "bg-[#00a884] animate-pulse"
                : unofficialEngineStatus === "qr_ready"
                  ? "bg-[#facc15] animate-pulse"
                  : "bg-[#f15c6d]"
                }`} />
              <div>
                <p className="text-[12px] font-semibold text-[#e9edef]">
                  {unofficialEngineStatus === "connected"
                    ? "WhatsApp Web Connected"
                    : unofficialEngineStatus === "initializing"
                      ? "Starting engine..."
                      : unofficialEngineStatus === "qr_ready"
                        ? "Scan QR code with your phone"
                        : "WhatsApp Web Disconnected"}
                </p>
                {unofficialEngineStatus === "connected" && unofficialNumber && (
                  <p className="text-[10px] text-[#8696a0]">Linked: <span className="text-[#00d998] font-mono">+{unofficialNumber}</span></p>
                )}
                {unofficialEngineStatus === "qr_ready" && (
                  <p className="text-[10px] text-[#facc15]">Open WhatsApp → Linked Devices → Link a Device</p>
                )}
                {(unofficialEngineStatus === "disconnected" || unofficialEngineStatus === "error") && (
                  <p className="text-[10px] text-[#8696a0]">Messages are sent via automations only</p>
                )}
              </div>
            </div>

            {unofficialEngineStatus === "initializing" ? (
              <Loader2 size={16} className="animate-spin text-[#00a884]" />
            ) : unofficialEngineStatus === "qr_ready" ? (
              <QrCode size={16} className="text-[#facc15] animate-pulse" />
            ) : unofficialEngineStatus !== "connected" ? (
              <button
                onClick={onLinkDevice}
                className="bg-[#a855f7] hover:bg-[#9333ea] text-white font-bold text-[11px] px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors shrink-0"
              >
                <QrCode size={12} /> Link Device
              </button>
            ) : null}
          </div>

          {/* 🟢 U-WA feed notice: this list is automation outbound only */}
          <div className="px-4 py-2 bg-[#0d1a20] border-b border-[#222e35] shrink-0">
            <p className="text-[10px] text-[#8696a0] flex items-center gap-1.5">
              <Activity size={11} className="text-[#a855f7]" />
              Showing messages sent from the automation panel only — incoming replies and personal chats are hidden.
            </p>
          </div>

          {unofficialEngineStatus === "qr_ready" && unofficialQrCodeUrl && (
            <div className="flex flex-col items-center py-5 px-4 bg-[#0d1a20] border-b border-[#222e35] shrink-0">
              <div className="bg-white p-2.5 rounded-2xl shadow-lg shadow-black/40">
                <img
                  src={resolveQrSrc(unofficialQrCodeUrl)}
                  alt="WhatsApp QR Code"
                  className="w-52 h-52 block"
                  onError={(e) => {
                    console.error("[QR] Image failed to load. Raw value prefix:", unofficialQrCodeUrl?.substring(0, 80));
                  }}
                  onLoad={() => console.log("[QR] Image loaded successfully")}
                />
              </div>
              <p className="text-[10px] text-[#8696a0] mt-3 text-center">
                QR refreshes automatically · Keep this page open
              </p>
            </div>
          )}

          {unofficialEngineStatus === "qr_ready" && !unofficialQrCodeUrl && (
            <div className="flex flex-col items-center py-5 px-4 bg-[#0d1a20] border-b border-[#222e35] shrink-0">
              <Loader2 size={28} className="animate-spin text-[#facc15] mb-2" />
              <p className="text-[11px] text-[#facc15] font-semibold">Generating QR code...</p>
              <p className="text-[10px] text-[#8696a0] mt-1">This usually takes a few seconds</p>
            </div>
          )}
        </>
      )}

      <div className="grid grid-cols-4 gap-0 border-b border-[#222e35] shrink-0">
        {[
          { label: "Sent", val: stats.sent, color: "text-[#8696a0]" },
          { label: "Delivered", val: stats.delivered, color: "text-[#4ade80]" },
          { label: "Read", val: stats.read, color: "text-[#53bdeb]" },
          { label: "Failed", val: stats.failed, color: "text-[#f15c6d]" },
        ].map(s => (
          <div key={s.label} className="py-3 text-center border-r border-[#222e35] last:border-0">
            <div className={`text-[18px] font-bold ${s.color}`}>{s.val}</div>
            <div className="text-[10px] text-[#8696a0]">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="flex gap-1.5 px-3 py-2 overflow-x-auto hide-scrollbar border-b border-[#222e35] shrink-0">
        {(["all", "official", "unofficial", "failed"] as const).map(f => (
          <button key={f} onClick={() => setLogFilter(f)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors border ${logFilter === f ? "bg-[#025144] text-[#00d998] border-[#00a884]" : "bg-transparent text-[#8696a0] border-[#2a3942]"
              }`}>
            {f === "failed" ? "⚠ Failed" : f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-1.5">
        {filteredLogs.length === 0 ? (
          <div className="text-center p-10 text-[#8696a0] text-[12px]">No logs found for this filter.</div>
        ) : filteredLogs.map(log => {
          const logIsLid = isWhatsAppLid(log.phone);
          return (
            <div key={log.id}>
              <div onClick={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                className={`rounded-xl border p-3 cursor-pointer transition-all ${log.event === "failed"
                  ? "bg-[#1e0d10] border-[#dc2626]/30 hover:border-[#f15c6d]/50"
                  : "bg-[#1c2b33] border-[#222e35] hover:border-[#374045]"
                  }`}>
                <div className="flex items-start gap-3">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${log.direction === "outbound" ? "bg-[#025144]" : "bg-[#2a2040]"
                    }`}>
                    {log.direction === "outbound"
                      ? <ArrowUpRight size={14} className="text-[#00a884]" />
                      : <ArrowDownLeft size={14} className="text-[#c084fc]" />
                    }
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <EventBadge event={log.event} />
                      <ChannelBadge channel={log.channel} />
                      {logIsLid && <LidBadge />}
                      <span className="text-[11px] text-[#8696a0]">{relativeTime(log.timestamp)}</span>
                      {log.template && (
                        <span className="text-[10px] text-[#facc15] bg-[#2a2a10] border border-[#ca8a04]/30 px-1.5 py-0.5 rounded">
                          📋 {log.template}
                        </span>
                      )}
                      <ChevronDown size={12} className={`ml-auto text-[#8696a0] transition-transform ${expandedLog === log.id ? "rotate-180" : ""}`} />
                    </div>
                    <p className="text-[12px] text-[#8696a0]">
                      <span className="text-[#e9edef] font-medium">{formatPhoneDisplay(log.phone)}</span>{" · "}
                      <span className="truncate">{log.message_preview}</span>
                    </p>
                    {log.event === "failed" && log.error && (
                      <p className="text-[11px] text-[#f15c6d] mt-1 flex items-center gap-1">
                        <AlertTriangle size={10} /> {log.error}
                        {log.error_code && <span className="text-[#f15c6d]/60 ml-1">#{log.error_code}</span>}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {expandedLog === log.id && (
                <div className="mx-1 bg-[#0d1a20] border border-[#222e35] border-t-0 rounded-b-xl p-3 space-y-2 text-[12px]">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <div className="text-[10px] text-[#8696a0] mb-0.5">Timestamp</div>
                      <div className="text-[#e9edef] font-mono">{new Date(log.timestamp).toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8696a0] mb-0.5">Phone</div>
                      <div className="text-[#e9edef] font-mono">{formatPhoneDisplay(log.phone)}</div>
                      {logIsLid && (
                        <p className="text-[10px] text-[#facc15] mt-1">
                          ⚠ WhatsApp hid this contact's phone for privacy. Real number unavailable.
                        </p>
                      )}
                    </div>
                    {log.wamid && (
                      <div className="col-span-2">
                        <div className="text-[10px] text-[#8696a0] mb-0.5">WhatsApp Message ID</div>
                        <div className="text-[#e9edef] font-mono text-[10px] bg-[#111b21] px-2 py-1 rounded flex items-center gap-2">
                          <span className="truncate">{log.wamid}</span>
                          <Copy size={10} className="shrink-0 text-[#8696a0] cursor-pointer hover:text-[#00a884]"
                            onClick={() => navigator.clipboard.writeText(log.wamid || "")} />
                        </div>
                      </div>
                    )}
                    <div className="col-span-2">
                      <div className="text-[10px] text-[#8696a0] mb-0.5">Full Message</div>
                      <div className="text-[#e9edef] bg-[#111b21] px-2 py-1.5 rounded leading-relaxed">{log.message_preview}</div>
                    </div>
                    {log.event === "failed" && log.error_code && (
                      <div className="col-span-2 bg-[#3a1520] border border-[#dc2626]/30 rounded-lg p-2">
                        <div className="text-[10px] text-[#f15c6d] font-bold mb-1">❌ FAILURE REASON</div>
                        <div className="text-[#f15c6d]">{log.error}</div>
                        <div className="text-[#f15c6d]/60 mt-1">Error Code: {log.error_code}</div>
                        {log.channel === "official" && (
                          <div className="mt-2 text-[#facc15] text-[10px] flex items-center gap-1">
                            💡 Fix: Use an approved template message for conversations older than 24 hours.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  // ─── CHAT AREA ────────────────────────────────────────────────────────────────

  const ChatArea = () => {
    const chatIsLid = isWhatsAppLid(selectedChat!.phone);
    return (
      <>
        <div className="h-[60px] bg-[#1c2b33] px-4 flex items-center justify-between border-b border-[#222e35] shrink-0 cursor-pointer"
          onClick={() => setIsRightPanelOpen(!isRightPanelOpen)}>
          <div className="flex items-center gap-3">
            <div className="w-[40px] h-[40px] rounded-full flex items-center justify-center font-bold text-white text-[15px]"
              style={{ background: getAvatarColor(selectedChat!.phone) }}>
              {chatIsLid ? <EyeOff size={18} /> : getInitials(selectedChat!.name)}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-[15px] text-[#e9edef]">
                  {chatIsLid ? "Hidden Contact" : selectedChat!.name}
                </h3>
                <ChannelBadge channel={selectedChat!.channel} />
                {chatIsLid && <LidBadge />}
              </div>
              <p className="text-[11px] text-[#8696a0]">{formatPhoneDisplay(selectedChat!.phone)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-[#8696a0]">
            <Search size={17} className="hover:text-[#e9edef] transition-colors" />
            <Info size={17} className="hover:text-[#e9edef] transition-colors" />
            <MoreVertical size={17} className="hover:text-[#e9edef] transition-colors" />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar bg-[#0b141a]">
          <div className="text-center my-2">
            <span className="bg-[#1c2b33] text-[#8696a0] text-[10px] px-3 py-1.5 rounded-lg shadow-sm">
              🔒 End-to-end encrypted · Meta Cloud API
            </span>
          </div>
          {activeMessages.map(msg => {
            const isMe = msg.sender === "me";
            return (
              <div key={msg.id} className={`flex flex-col ${isMe ? "items-end" : "items-start"} mb-1`}>
                <div className={`relative max-w-[75%] rounded-xl px-3 pt-2 pb-1.5 text-[13.5px] shadow-sm ${msg.status === "failed"
                  ? "bg-[#3a1520] border border-[#dc2626]/40 text-[#e9edef]"
                  : isMe ? "bg-[#005c4b] text-[#e9edef] rounded-tr-none" : "bg-[#202c33] text-[#e9edef] rounded-tl-none"
                  }`}>
                  {msg.template && (
                    <div className="text-[10px] text-[#facc15] mb-1 flex items-center gap-1">
                      📋 Template: <span className="font-mono">{msg.template}</span>
                    </div>
                  )}
                  <MediaBubble msg={msg} />
                  <div className="flex items-center justify-end gap-1 mt-1 float-right ml-3">
                    <span className="text-[10px] text-white/50">{formatTime(msg.created_at)}</span>
                    {isMe && <StatusIcon status={msg.status} size={12} />}
                  </div>
                </div>
                {msg.status === "failed" && msg.error && (
                  <div className="flex items-center gap-1 mt-1 text-[11px] text-[#f15c6d] max-w-[75%]">
                    <AlertTriangle size={10} className="shrink-0" />
                    <span>{msg.error}</span>
                    {msg.error_code && <span className="text-[#f15c6d]/60">#{msg.error_code}</span>}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>

        <div className="bg-[#202c33] px-4 pt-2 pb-3 flex flex-col gap-2 shrink-0 relative">
          {attachedFile && <FilePreview file={attachedFile} onRemove={() => setAttachedFile(null)} />}
          {showEmojiPicker && (
            <div ref={emojiPickerRef} className="absolute bottom-20 left-4 z-50 shadow-2xl rounded-xl overflow-hidden">
              <EmojiPicker theme={"dark" as any} height={350} width={300}
                onEmojiClick={(emojiData) => setInputText(prev => prev + emojiData.emoji)}
                searchDisabled={false} skinTonesDisabled previewConfig={{ showPreview: false }} />
            </div>
          )}
          {showAttachMenu && (
            <div ref={attachMenuRef} className="absolute bottom-20 left-12 z-50 bg-[#233138] border border-[#374045] rounded-xl shadow-2xl overflow-hidden">
              <button className="flex items-center gap-3 px-4 py-3 hover:bg-[#2a3942] transition-colors w-full text-left"
                onClick={() => imageInputRef.current?.click()}>
                <div className="w-8 h-8 rounded-full bg-[#bf59cf] flex items-center justify-center"><Image size={16} className="text-white" /></div>
                <span className="text-[13px] text-[#e9edef]">Photos & Videos</span>
              </button>
              <button className="flex items-center gap-3 px-4 py-3 hover:bg-[#2a3942] transition-colors w-full text-left"
                onClick={() => fileInputRef.current?.click()}>
                <div className="w-8 h-8 rounded-full bg-[#0063cb] flex items-center justify-center"><FileText size={16} className="text-white" /></div>
                <span className="text-[13px] text-[#e9edef]">Document</span>
              </button>
            </div>
          )}
          <input ref={imageInputRef} type="file" accept="image/*,video/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); e.target.value = ""; }} />
          <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); e.target.value = ""; }} />
          <div className="flex items-end gap-3">
            <div className="flex gap-3 pb-1 text-[#8696a0]">
              <button type="button" onClick={() => { setShowEmojiPicker(p => !p); setShowAttachMenu(false); }}
                className={`cursor-pointer transition-colors ${showEmojiPicker ? "text-[#00a884]" : "hover:text-[#e9edef]"}`}>
                <Smile size={22} />
              </button>
              <button type="button" onClick={() => { setShowAttachMenu(p => !p); setShowEmojiPicker(false); }}
                className={`cursor-pointer transition-colors ${showAttachMenu ? "text-[#00a884]" : "hover:text-[#e9edef]"}`}>
                <Paperclip size={22} />
              </button>
            </div>
            <form onSubmit={handleSend} className="flex-1 bg-[#2a3942] rounded-xl flex items-center px-4 min-h-[44px]">
              <input type="text" value={inputText} onChange={e => setInputText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { setShowEmojiPicker(false); setShowAttachMenu(false); } }}
                placeholder="Type a message (24hr window applies)..."
                className="bg-transparent outline-none w-full text-[#e9edef] py-2.5 text-[14px] placeholder-[#8696a0]" autoFocus />
            </form>
            <div className="pb-1">
              {(inputText.trim() || attachedFile) ? (
                <button onClick={handleSend} disabled={isUploading}
                  className="bg-[#00a884] p-2.5 rounded-full text-[#111b21] hover:bg-[#00d998] transition-colors disabled:opacity-50">
                  {isUploading ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
                </button>
              ) : (
                <div className="p-2.5 text-[#8696a0]"><MessageSquare size={22} /></div>
              )}
            </div>
          </div>
        </div>
      </>
    );
  };

  // ─── RIGHT PANEL ──────────────────────────────────────────────────────────────

  const RightPanel = () => {
    const chatIsLid = isWhatsAppLid(selectedChat!.phone);
    return (
      <div className="w-[300px] bg-[#111b21] flex flex-col border-l border-[#222e35] shrink-0">
        <div className="h-[60px] bg-[#1c2b33] px-4 flex items-center gap-3 shrink-0 border-b border-[#222e35]">
          <button onClick={() => setIsRightPanelOpen(false)} className="text-[#8696a0] hover:text-[#e9edef]"><X size={18} /></button>
          <span className="font-semibold text-[14px] text-[#e9edef]">Contact Info</span>
        </div>
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          <div className="p-5 flex flex-col items-center border-b border-[#222e35]">
            <div className="w-[100px] h-[100px] rounded-full flex items-center justify-center font-bold text-[36px] text-white mb-3 shadow-lg"
              style={{ background: getAvatarColor(selectedChat!.phone) }}>
              {chatIsLid ? <EyeOff size={44} /> : getInitials(selectedChat!.name)}
            </div>
            <h2 className="text-[17px] font-medium text-[#e9edef] text-center">
              {chatIsLid ? "Hidden Contact" : selectedChat!.name}
            </h2>
            <p className="text-[12px] text-[#8696a0] mt-0.5">{formatPhoneDisplay(selectedChat!.phone)}</p>
            <div className="mt-2 flex items-center gap-2">
              <ChannelBadge channel={selectedChat!.channel} />
              {chatIsLid && <LidBadge />}
            </div>
            {chatIsLid && (
              <p className="text-[10px] text-[#facc15] mt-3 text-center px-3 leading-relaxed">
                ⚠ This contact's real phone number is hidden by WhatsApp privacy settings. You can still reply, but can't initiate new conversations from outside.
              </p>
            )}
          </div>
          <div className="p-4 border-b border-[#222e35]">
            <h3 className="text-[10px] font-bold text-[#00a884] uppercase tracking-wider mb-3">Message Analytics</h3>
            {[
              { label: "Total Messages", val: activeMessages.length },
              { label: "Sent by you", val: activeMessages.filter(m => m.sender === "me").length },
              { label: "Received", val: activeMessages.filter(m => m.sender === "them").length },
              { label: "Failed", val: activeMessages.filter(m => m.status === "failed").length },
            ].map(s => (
              <div key={s.label} className="flex justify-between items-center py-1.5 border-b border-[#222e35]/50 last:border-0">
                <span className="text-[12px] text-[#8696a0]">{s.label}</span>
                <span className={`text-[13px] font-semibold ${s.label === "Failed" && s.val > 0 ? "text-[#f15c6d]" : "text-[#e9edef]"}`}>{s.val}</span>
              </div>
            ))}
          </div>
          {activeMessages.filter(m => m.status === "failed").length > 0 && (
            <div className="p-4 border-b border-[#222e35]">
              <h3 className="text-[10px] font-bold text-[#f15c6d] uppercase tracking-wider mb-3">⚠ Failures</h3>
              {activeMessages.filter(m => m.status === "failed").map(msg => (
                <div key={msg.id} className="bg-[#1e0d10] border border-[#dc2626]/30 rounded-lg p-2.5 mb-2">
                  <p className="text-[11px] text-[#e9edef] truncate mb-1">{msg.text}</p>
                  <p className="text-[10px] text-[#f15c6d]">{msg.error}</p>
                  {msg.error_code && <p className="text-[9px] text-[#f15c6d]/50 mt-0.5">Code: {msg.error_code}</p>}
                </div>
              ))}
            </div>
          )}
          <div className="p-4 border-b border-[#222e35]">
            <h3 className="text-[10px] font-bold text-[#00a884] uppercase tracking-wider mb-3">Labels</h3>
            <div className="flex flex-wrap gap-2">
              <span className="bg-[#2a3942] text-[#e9edef] px-2.5 py-1 rounded-full text-[11px] border border-[#374045]">Customer</span>
              <button className="flex items-center gap-1 border border-dashed border-[#8696a0] text-[#8696a0] hover:text-[#00a884] hover:border-[#00a884] px-2.5 py-1 rounded-full text-[11px] transition-colors">
                <Plus size={11} /> Add
              </button>
            </div>
          </div>
          <div className="p-4">
            <h3 className="text-[10px] font-bold text-[#00a884] uppercase tracking-wider mb-3">Quick Actions</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {['📩 Template', '🔕 Mute', '⛔ Block', '🗑 Clear'].map(a => (
                <button key={a} className="bg-[#1c2b33] hover:bg-[#2a3942] border border-[#222e35] rounded-lg p-2.5 text-[11px] text-center text-[#e9edef] font-medium transition-colors">{a}</button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  };

  // ─── EMPTY STATE ──────────────────────────────────────────────────────────────

  const EmptyState = () => (
    <div className="flex-1 flex flex-col items-center justify-center text-center p-10">
      <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 bg-[#00a884]/10">
        <Shield size={28} className="text-[#00a884]" />
      </div>
      <h2 className="text-[20px] font-light text-[#e9edef] mb-2">Official API Channel</h2>
      <p className="text-[#8696a0] text-[13px] max-w-[320px] leading-relaxed">
        Select a conversation to view messages sent via the Meta Cloud API.
      </p>
      <button onClick={() => setTabView("logs")}
        className="mt-5 flex items-center gap-2 text-[12px] text-[#00a884] border border-[#00a884]/30 px-4 py-2 rounded-lg hover:bg-[#00a884]/10 transition-colors">
        <Activity size={13} /> View Message Logs
      </button>
    </div>
  );

  // ─── RENDER ───────────────────────────────────────────────────────────────────

  return (
    <div className="flex h-full w-full bg-[#111b21] text-[#e9edef] overflow-hidden font-sans">
      <div className="w-[360px] bg-[#1c2b33] flex flex-col border-r border-[#222e35] shrink-0">
        <ChannelTabs />
        <ViewTabs />
        <div className="flex-1 overflow-hidden">
          {activeChannel === "unofficial" || tabView === "logs" ? <LogsView /> : <ChatList />}
        </div>
      </div>

      <div className="flex-1 flex flex-col min-w-0 bg-[#0b141a]">
        {activeChannel === "official" && selectedChat ? <ChatArea /> : <EmptyState />}
      </div>

      {selectedChat && isRightPanelOpen && activeChannel === "official" && <RightPanel />}

      <style dangerouslySetInnerHTML={{
        __html: `
        .custom-scrollbar::-webkit-scrollbar{width:5px}
        .custom-scrollbar::-webkit-scrollbar-track{background:transparent}
        .custom-scrollbar::-webkit-scrollbar-thumb{background:#374045;border-radius:3px}
        .hide-scrollbar::-webkit-scrollbar{display:none}
      `}} />
    </div>
  );
}