"use client";

import { useState, useEffect } from "react";
import IntegratedWhatsAppPanel from "./WhatsAppWebPanel"; // Ensure this matches your file name
import { QrCode, Loader2, AlertTriangle, X } from "lucide-react";
import { startWhatsAppEngine, getWhatsAppEngineStatus, disconnectWhatsAppEngine, getStackpostInfo, saveStackpostCreds, disconnectStackpost, getStackpostStatus } from "../actions/unofficial-wa-actions";
import { toast } from "sonner";

export default function ClientWhatsAppSetup({ tenantId }: { tenantId: number }) {
  const [status, setStatus] = useState<"UNLINKED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "ERROR" | "LOADING">("LOADING");
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  // Risk consent — the QR is hidden until the client explicitly accepts the
  // unofficial-WhatsApp disclaimer (ban/suspension is at their own risk).
  const [consent, setConsent] = useState(false);

  // ── Stackpost (wapptwo) provider — QR-less connect via Instance ID + Access Token ──
  const [spOpen, setSpOpen] = useState(false);
  const [spInstance, setSpInstance] = useState("");
  const [spToken, setSpToken] = useState("");
  const [spConnected, setSpConnected] = useState(false); // "using stackpost" (creds saved)
  const [spSaving, setSpSaving] = useState(false);
  const [spLoggedIn, setSpLoggedIn] = useState(false);   // instance actually logged in on the gateway
  const [spQr, setSpQr] = useState<string | null>(null);
  const [spConsent, setSpConsent] = useState(false);     // ban-risk consent required before using stackpost
  const [spLocked, setSpLocked] = useState(false);       // fields read-only when prefilled from saved keys

  // Poll the real gateway state while using Stackpost; show a QR when logged out.
  useEffect(() => {
    if (!spConnected) { setSpLoggedIn(false); setSpQr(null); return; }
    let alive = true;
    const poll = async () => {
      try {
        const r: any = await getStackpostStatus(tenantId);
        if (!alive || !r?.success) return;
        setSpLoggedIn(!!r.connected);
        setSpQr(r.connected ? null : (r.qr || null));
        if (r.connected) setStatus("CONNECTED");
      } catch {}
    };
    poll();
    const iv = setInterval(poll, 6000);
    return () => { alive = false; clearInterval(iv); };
  }, [spConnected, tenantId]);

  useEffect(() => {
    getStackpostInfo(tenantId).then((r: any) => {
      if (r?.success) {
        setSpConnected(!!r.connected);
        setSpInstance(r.instanceId || "");
        setSpToken(r.accessToken || "");
        setSpLocked(!!r.instanceId);
        if (r.connected || r.instanceId) setSpOpen(true);
      }
    }).catch(() => {});
  }, [tenantId]);

  const handleSaveStackpost = async () => {
    if (!spInstance.trim() || !spToken.trim()) { toast.error("Enter both Instance ID and Access Token."); return; }
    setSpSaving(true);
    try {
      const r: any = await saveStackpostCreds(tenantId, spInstance.trim(), spToken.trim());
      if (r?.success) { setSpConnected(true); setStatus("CONNECTED"); toast.success(r.message || "Connected via Stackpost!"); }
      else toast.error(r?.error || "Failed to connect via Stackpost.");
    } catch (e: any) { toast.error(e?.message || "Failed to connect."); }
    finally { setSpSaving(false); }
  };

  const handleDisconnectStackpost = async () => {
    if (!confirm("Disconnect Stackpost? Your Instance ID & Access Token stay saved so you can reconnect in one click.")) return;
    try {
      await disconnectStackpost(tenantId);
      // keep spInstance / spToken prefilled so reconnecting needs no re-typing
      setSpConnected(false); setSpLoggedIn(false); setSpQr(null); setStatus("UNLINKED"); setSpOpen(true);
      toast.success("Disconnected — keys kept. Click Connect to reconnect.");
    } catch { toast.error("Failed to disconnect Stackpost."); }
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
        if (newStatus === "CONNECTED") { setShowQrModal(false); setConsent(false); }
      } catch {
        setStatus("UNLINKED");
      }
    };

    pollStatus();
    const interval = setInterval(pollStatus, 3000);
    return () => clearInterval(interval);
  }, [tenantId]);

  const handleStartLinking = async () => {
    setConsent(false); // require fresh acceptance every time the modal opens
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

      {/* 🟦 STACKPOST (API) PROVIDER — QR-less connect via Instance ID + Access Token */}
      <div className="bg-[#101d25] border-b border-[#222e35] px-4 py-3 shrink-0 z-20">
        <div className="flex items-center justify-between">
          <div className="text-[13px] font-semibold text-[#8696a0] flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${spConnected ? "bg-[#00a884]" : "bg-[#8696a0]"}`}></span>
            Stackpost API {spConnected ? (spLoggedIn ? "· Connected" : "· Scan QR to log in") : "· connect with your Instance ID + Access Token"}
          </div>
          <button onClick={() => setSpOpen(v => !v)} className="text-[12px] text-[#00a884] hover:underline font-semibold">
            {spOpen ? "Hide" : (spConnected ? "Manage" : "Use Stackpost instead")}
          </button>
        </div>

        {spOpen && (
          <div className="mt-3 grid gap-2 max-w-xl">
            {spConnected ? (
              spLoggedIn ? (
                <div className="flex items-center justify-between bg-[#182b23] border border-[#00a884]/30 rounded-lg px-3 py-2">
                  <div className="text-[12px] text-[#00a884]">Connected via Stackpost — instance <b>{spInstance}</b></div>
                  <button onClick={handleDisconnectStackpost} className="text-[12px] text-red-400 hover:text-red-300 font-bold">Disconnect</button>
                </div>
              ) : (
                <div className="bg-[#1c2b33] border border-[#facc15]/30 rounded-lg p-3 flex flex-col items-center">
                  <p className="text-[12px] text-[#facc15] mb-2 font-semibold text-center">
                    Stackpost instance <b>{spInstance}</b> is logged out — scan to reconnect (same instance &amp; token):
                  </p>
                  {spQr ? (
                    <img src={spQr.startsWith("data:") ? spQr : `data:image/png;base64,${spQr}`} alt="Stackpost QR" className="w-52 h-52 bg-white p-2 rounded-lg" />
                  ) : (
                    <div className="w-52 h-52 flex items-center justify-center text-[#8696a0] text-[12px] border border-dashed border-[#374045] rounded-lg">Generating QR…</div>
                  )}
                  <button onClick={handleDisconnectStackpost} className="mt-3 text-[12px] text-red-400 hover:text-red-300 font-bold">Disconnect / change keys</button>
                </div>
              )
            ) : (
              <>
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input type="checkbox" checked={spConsent} onChange={(e) => setSpConsent(e.target.checked)} className="mt-0.5 w-3.5 h-3.5 accent-[#00a884] cursor-pointer shrink-0" />
                  <span className="text-[11px] text-[#facc15]/90 leading-relaxed">
                    Stackpost is an <b>unofficial</b> WhatsApp method. Easy Software is not responsible for any account ban, block, or suspension — you use it entirely <b>at your own risk</b>.
                  </span>
                </label>
                {spConsent ? (
                  <>
                    {spLocked && (
                      <div className="text-[11px] text-emerald-400">✓ Saved keys loaded (read-only). <button type="button" onClick={() => { setSpLocked(false); setSpInstance(""); setSpToken(""); }} className="text-[#00a884] underline font-semibold">Change keys</button></div>
                    )}
                    <input
                      value={spInstance} onChange={e => setSpInstance(e.target.value)} readOnly={spLocked}
                      placeholder="Instance ID (e.g. 6685640DD324)"
                      className={`bg-[#2a3942] text-[#e9edef] text-[13px] px-3 py-2 rounded-lg border border-[#374045] focus:border-[#00a884] outline-none ${spLocked ? "opacity-70 cursor-default" : ""}`}
                    />
                    <input
                      value={spToken} onChange={e => setSpToken(e.target.value)} readOnly={spLocked}
                      placeholder="Access Token (e.g. 9250yKPgQz)"
                      className={`bg-[#2a3942] text-[#e9edef] text-[13px] px-3 py-2 rounded-lg border border-[#374045] focus:border-[#00a884] outline-none ${spLocked ? "opacity-70 cursor-default" : ""}`}
                    />
                    <button
                      onClick={handleSaveStackpost} disabled={spSaving}
                      className="bg-[#00a884] hover:bg-[#00d998] text-[#111b21] font-bold text-[13px] px-4 py-2 rounded-lg disabled:opacity-50 transition-colors"
                    >
                      {spSaving ? "Verifying…" : "Connect via Stackpost"}
                    </button>
                    <p className="text-[11px] text-[#8696a0]">Paste the Instance ID &amp; Access Token from your Stackpost dashboard. If that instance isn't logged in, a <b>QR to scan appears here right after you connect</b>.</p>
                  </>
                ) : (
                  <p className="text-[11px] text-[#8696a0]">Check the box above to accept the disclaimer, then enter your Stackpost keys.</p>
                )}
              </>
            )}
          </div>
        )}
      </div>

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
              onClick={() => { setShowQrModal(false); setConsent(false); }}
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

            {/* ⚠️ BAN-RISK DISCLAIMER — must be accepted before the QR is revealed */}
            <div className="bg-[#2a2015] border border-[#facc15]/40 p-4 rounded-xl mb-4 text-left shadow-sm">
              <div className="flex items-start gap-3">
                <AlertTriangle className="text-[#facc15] shrink-0 mt-0.5" size={18} />
                <p className="text-[13px] text-[#facc15]/90 leading-relaxed">
                  Easy Software shall not be held responsible for any WhatsApp account being
                  blocked, suspended, or banned while using unofficial WhatsApp platforms. Such
                  actions are determined solely by WhatsApp based on its policies and terms of
                  service and are beyond our control. By continuing, you use this unofficial
                  integration entirely at your own risk.
                </p>
              </div>
            </div>

            {/* ✅ CONSENT — QR stays hidden until this is checked */}
            <label className="flex items-start gap-3 mb-6 text-left cursor-pointer select-none">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#00a884] cursor-pointer"
              />
              <span className="text-[13px] text-[#e9edef] leading-relaxed">
                I have read and understood the above. I agree to use the unofficial WhatsApp
                engine <strong>at my own risk</strong> and accept that Easy Software is not
                responsible for any account ban, block, or suspension.
              </span>
            </label>

            {!consent ? (
              <div className="bg-[#2a3942] p-6 rounded-xl border border-dashed border-[#374045] min-h-[260px] flex flex-col items-center justify-center shadow-inner text-center">
                <AlertTriangle className="text-[#8696a0] mb-3" size={28} />
                <p className="text-[#8696a0] text-sm">
                  Please check the box above to accept the disclaimer.<br />
                  The QR code will appear here once you agree.
                </p>
              </div>
            ) : (
            <div className="bg-[#2a3942] p-6 rounded-xl border border-[#222e35] min-h-[260px] flex flex-col items-center justify-center shadow-inner">
              {status === "INITIALIZING" && (
                <div className="flex flex-col items-center">
                  <Loader2 className="w-10 h-10 animate-spin text-[#00a884] mb-4" />
                  <p className="text-[#e9edef] font-medium text-sm">Waking up WhatsApp engine...</p>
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
            )}
          </div>
        </div>
      )}

    </div>
  );
}
