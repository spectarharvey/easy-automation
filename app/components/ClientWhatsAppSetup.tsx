"use client";

import { useState, useEffect } from "react";
import IntegratedWhatsAppPanel from "./WhatsAppWebPanel"; // Ensure this matches your file name
import { QrCode, Loader2, AlertTriangle, X } from "lucide-react";
import { startWhatsAppEngine, getWhatsAppEngineStatus, disconnectWhatsAppEngine, getUnofficialProvider, setUnofficialProvider } from "../actions/unofficial-wa-actions";
import { toast } from "sonner";

export default function ClientWhatsAppSetup({ tenantId }: { tenantId: number }) {
  const [status, setStatus] = useState<"UNLINKED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "ERROR" | "LOADING">("LOADING");
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  // Which engine this client links through: baileys (Node, default) or whatsmeow (Go).
  const [provider, setProvider] = useState<"baileys" | "whatsmeow">("baileys");

  useEffect(() => {
    getUnofficialProvider(tenantId).then((p) => { if (p) setProvider(p as "baileys" | "whatsmeow"); }).catch(() => {});
  }, [tenantId]);

  // Switch engine (only when not connected). Saves the choice, then regenerates a
  // fresh QR on the newly-selected engine so the code shown matches the engine.
  const handleSwitchEngine = async (next: "baileys" | "whatsmeow") => {
    if (next === provider) return;
    if (status === "CONNECTED") { toast.error("Disconnect the device first to switch engine."); return; }
    setProvider(next);
    setQrCodeUrl(null);
    const r = await setUnofficialProvider(tenantId, next);
    if (!r?.success) { toast.error(r?.error || "Failed to switch engine"); return; }
    toast.success(`Engine set to ${next === "whatsmeow" ? "WhatsApp Web (whatsmeow)" : "Baileys"}`);
    setStatus("INITIALIZING");
    await startWhatsAppEngine(tenantId); // regenerate QR on the new engine
  };

  useEffect(() => {
    const pollStatus = async () => {
      try {
        const data = await getWhatsAppEngineStatus(tenantId);
        const newStatus = data.status || "UNLINKED";
        setStatus(newStatus);
        if (data.qr) setQrCodeUrl(data.qr);

        // Auto-open the QR modal when the engine is ready
        if (newStatus === "QR_READY" && data.qr) setShowQrModal(true);

        // Auto-close the modal if it successfully connects
        if (newStatus === "CONNECTED") setShowQrModal(false);
      } catch {
        setStatus("UNLINKED");
      }
    };
    
    pollStatus();
    const interval = setInterval(pollStatus, 3000);
    return () => clearInterval(interval);
  }, [tenantId]);

  const handleStartLinking = async () => {
    setShowQrModal(true);
    setStatus("INITIALIZING");
    await startWhatsAppEngine(tenantId);
  };

  // 🟢 Force Reset Handler to clear corrupted sessions
  const handleForceReset = async () => {
    if (!confirm("This will clear the corrupted session from the server. Continue?")) return;
    setStatus("LOADING");
    try {
      await disconnectWhatsAppEngine(tenantId); 
      setStatus("UNLINKED");
      setQrCodeUrl(null);
      setShowQrModal(false);
      toast.success("Ghost session cleared! You can now generate a new QR code.");
    } catch (err) {
      toast.error("Failed to reset the engine.");
      setStatus("ERROR");
    }
  };

  if (status === "LOADING") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[#111b21]">
        <Loader2 className="w-10 h-10 animate-spin text-[#00a884] mb-4" />
        <p className="text-[#8696a0] text-sm">Loading Omnichannel Workspace...</p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full relative overflow-hidden bg-[#111b21]">

      {/* 🔴 WARNING BANNER IF UNOFFICIAL IS DISCONNECTED */}
      {status !== "CONNECTED" && (
        <div className="bg-[#2a2015] border-b border-[#facc15]/30 px-4 py-2 flex items-center justify-between shrink-0 z-20">
          <div className="flex items-center gap-2 text-[#facc15] text-[13px] font-medium">
            <AlertTriangle size={16} />
            {status === "ERROR" 
              ? "WhatsApp Web Engine is stuck in an Error state for this client." 
              : "WhatsApp Web Engine is disconnected. You can currently only send/receive via the Official Meta API."}
          </div>
          
          <div className="flex items-center gap-2">
            {/* 🟢 FORCE RESET BUTTON (Shows if stuck in Error, Initializing, or QR Ready) */}
            {(status === "ERROR" || status === "INITIALIZING" || status === "QR_READY") && (
              <button
                onClick={handleForceReset}
                className="text-white bg-red-600 hover:bg-red-700 px-4 py-1.5 rounded text-[12px] font-bold transition-colors shadow-sm"
              >
                Force Reset Session
              </button>
            )}

            {/* 🟢 VIEW QR BUTTON (Shows if they closed the modal but QR is ready) */}
            {status === "QR_READY" && !showQrModal && (
              <button
                onClick={() => setShowQrModal(true)}
                className="text-[#111b21] bg-[#00a884] hover:bg-[#00d998] px-4 py-1.5 rounded text-[12px] font-bold transition-colors shadow-sm flex items-center gap-1.5"
              >
                <QrCode size={14} /> View QR Code
              </button>
            )}

            {/* 🟢 NORMAL LINK BUTTON (Shows if Unlinked or Error) */}
            {(status === "UNLINKED" || status === "ERROR") && (
              <button
                onClick={handleStartLinking}
                className="text-[#111b21] bg-[#facc15] hover:bg-[#eab308] px-4 py-1.5 rounded text-[12px] font-bold transition-colors shadow-sm"
              >
                Link Web Device
              </button>
            )}
          </div>
        </div>
      )}

      {/* 🟢 ALWAYS RENDER THE MAIN PANEL */}
      <div className="flex-1 overflow-hidden relative z-10">
        <IntegratedWhatsAppPanel 
          tenantId={tenantId}
          unofficialEngineStatus={
            status === "CONNECTED" ? "connected" :
            status === "INITIALIZING" ? "initializing" :
            status === "QR_READY" ? "qr_ready" :
            status === "ERROR" ? "error" : "disconnected"
          }
          unofficialNumber={null}
          unofficialQrCodeUrl={qrCodeUrl} // ✅ FIX 1: Pass the QR Code to the child!
          onLinkDevice={handleStartLinking}
        />
      </div>

      {/* 🟣 QR CODE MODAL OVERLAY */}
      {showQrModal && status !== "CONNECTED" && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in p-4">
          <div className="bg-[#1c2b33] p-8 rounded-2xl shadow-2xl border border-[#222e35] text-center max-w-lg w-full relative">
            <button 
              onClick={() => setShowQrModal(false)} 
              className="absolute top-4 right-4 text-[#8696a0] hover:text-white transition-colors"
            >
              <X size={20} />
            </button>

            <h2 className="text-2xl font-light text-[#e9edef] mb-2 flex items-center justify-center gap-3">
              <QrCode className="text-[#00a884] w-6 h-6" /> Link WhatsApp Web
            </h2>
            <p className="text-[#8696a0] mb-4 text-sm">
              Scan this code to enable the Unofficial Web Engine alongside your Official API.
            </p>

            {/* 🟢 Engine selector — differentiate which engine the QR belongs to */}
            <div className="mb-4">
              <div className="text-[11px] font-semibold text-[#8696a0] uppercase tracking-wide mb-1.5">Connection Engine</div>
              <div className="inline-flex rounded-lg border border-[#222e35] bg-[#2a3942] p-1 gap-1">
                {([
                  { key: "baileys", label: "Baileys (Default)" },
                  { key: "whatsmeow", label: "WhatsApp Web (whatsmeow)" },
                ] as const).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSwitchEngine(opt.key)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                      provider === opt.key ? "bg-[#00a884] text-[#111b21]" : "text-[#8696a0] hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-[#2a1616] border border-[#ef4444]/40 p-4 rounded-xl mb-6 text-left shadow-sm">
              <div className="flex items-start gap-3">
                <AlertTriangle className="text-[#ef4444] shrink-0 mt-0.5" size={18} />
                <div className="text-[13px] text-[#ef4444]/90 space-y-2 leading-relaxed">
                  <p>
                    We do not recommend using unofficial/scan WhatsApp integrations. As a prime client, we want to ensure you don't face issues again. It is un-official tool it may have small bugs sometimes.
                  </p>
                  <p>
                    We recommend switching to the <strong>FREE official WhatsApp by Meta</strong>. You'll only pay for messages sent directly, and our team will handle 100% setup for you!
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-[#2a3942] p-6 rounded-xl border border-[#222e35] min-h-[260px] flex flex-col items-center justify-center shadow-inner">
              {status === "INITIALIZING" && (
                <div className="flex flex-col items-center">
                  <Loader2 className="w-10 h-10 animate-spin text-[#00a884] mb-4" />
                  <p className="text-[#e9edef] font-medium text-sm">Waking up {provider === "whatsmeow" ? "WhatsApp Web (whatsmeow)" : "Node (Baileys)"} engine...</p>
                </div>
              )}
              
              {status === "QR_READY" && qrCodeUrl && (
                <div className="flex flex-col items-center animate-in zoom-in">
                  <div className="bg-white p-3 rounded-xl shadow-lg mb-4">
                    <img 
                      src={qrCodeUrl.startsWith('data:') ? qrCodeUrl : qrCodeUrl.startsWith('http') ? qrCodeUrl : `data:image/png;base64,${qrCodeUrl}`} 
                      alt="WhatsApp QR Code" 
                      className="w-56 h-56" 
                    />
                  </div>
                  <p className="text-[#00a884] text-xs font-bold animate-pulse">Open WhatsApp and scan!</p>
                </div>
              )}
              
              {status === "ERROR" && (
                <div className="flex flex-col items-center text-[#f15c6d]">
                  <p className="mb-4 text-sm">Failed to connect to engine. Ensure your Node server is running.</p>
                  <button 
                    onClick={handleStartLinking} 
                    className="bg-[#2a3942] hover:bg-[#374045] border border-[#f15c6d] text-[#f15c6d] px-4 py-2 rounded-lg text-sm transition-colors"
                  >
                    Retry Connection
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}