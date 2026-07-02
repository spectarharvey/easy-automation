// =============================================================================
// EASY AUTOMATION — Unofficial WhatsApp Engine (Baileys)  [fresh clean build]
// -----------------------------------------------------------------------------
// One Node process serves ALL tenants. Each tenant has ONE live socket keyed by
// tenant id. HTTP API (same contract the app + worker already call):
//   POST /api/whatsapp/start        { tenantId }            -> begin linking (QR)
//   GET  /api/whatsapp/status/:id                           -> { status, qr, number }
//   POST /api/whatsapp/send         { tenantId, to, message, media? }
//   POST /api/whatsapp/disconnect   { tenantId }            -> logout + wipe creds
//   GET  /health                                            -> engine + session count
//
// Design goals (why this is stable):
//   • ONE socket per tenant. A second socket on the same creds makes WhatsApp fire
//     a 440 "connection replaced" and both fight -> reconnect storm. We supersede.
//   • Confirm sends with WhatsApp's SERVER_ACK, not just sendMessage() resolving.
//   • Per-tenant ack registry that survives a socket swap mid-send.
//   • Exponential backoff reconnect; never auto-reconnect on logout(401)/conflict(440).
//   • Ghost detection: repeated un-acked sends on a "connected" socket => UNLINKED.
//   • PROCESS-LEVEL CRASH GUARDS: one tenant's unhandled error must NEVER crash the
//     process, or every tenant's session would drop at once (mass disconnect).
// =============================================================================

const express = require('express');
const cors = require('cors');
const qrcode = require('qrcode');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    makeCacheableSignalKeyStore,
    fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

// -----------------------------------------------------------------------------
// CRASH GUARDS — the most important stability fix. If ANY tenant's async work
// throws without a catch, Node would exit and PM2 would restart the engine,
// dropping ALL sessions simultaneously. Log and keep running instead.
// -----------------------------------------------------------------------------
process.on('uncaughtException', (err) => {
    console.error('🛑 [uncaughtException] (engine kept alive):', err?.stack || err?.message || err);
});
process.on('unhandledRejection', (reason) => {
    console.error('🛑 [unhandledRejection] (engine kept alive):', reason?.stack || reason?.message || reason);
});

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

// -----------------------------------------------------------------------------
// PER-TENANT STATE
// -----------------------------------------------------------------------------
const sockets = new Map();            // tid -> the live socket we consider current
const sessionData = new Map();        // tid -> { status, qr, number }
const initLocks = new Map();          // tid -> in-flight wake promise (dedupe)
const reconnectAttempts = new Map();  // tid -> consecutive reconnects (backoff)
const sendFailCounts = new Map();     // tid -> consecutive un-acked sends (ghost)

const MAX_RECONNECT_DELAY_MS = 60000;
const GHOST_FAIL_THRESHOLD = 3;       // un-acked sends before we declare the session dead
const MESSAGE_ACK_TIMEOUT_MS = Number(process.env.MESSAGE_ACK_TIMEOUT_MS) || 15000;
const logger = pino({ level: 'silent' });

const NEXTJS_WEBHOOK_URL = process.env.NEXTJS_WEBHOOK_URL || 'http://127.0.0.1:3000/api/whatsapp-engine/webhook';

const authDir = (tid) => path.join(__dirname, `baileys_auth/tenant_${tid}`);
const hasCreds = (tid) => fs.existsSync(path.join(authDir(tid), 'creds.json'));

// Fire-and-forget webhook to Next.js (never throws into caller).
function notify(payload) {
    return fetch(NEXTJS_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    }).catch(() => { });
}

// True only if the underlying WebSocket is actually OPEN. The CONNECTED flag can
// lie when a socket goes half-open (TCP dead, no 'close' yet) — sending on it just
// drops the message into the void. Checking the live WS lets us re-wake first.
function isSocketAlive(sock) {
    try { return sock?.ws?.isOpen === true; } catch { return false; }
}

// Fully dispose a socket we're abandoning: drop listeners + close the WS so it
// can't linger, fire stale events, or hold a SECOND connection open on the same
// creds (which WhatsApp punishes with a 440). Safe to call on a dead socket.
function cleanupSocket(sock) {
    if (!sock) return;
    try { sock.ev.removeAllListeners(); } catch { }
    try { sock.ws?.close(); } catch { }
    try { sock.end?.(undefined); } catch { }
}

// Exponential backoff per tenant, reset on a healthy 'open'.
function nextReconnectDelay(tid, baseMs) {
    const n = reconnectAttempts.get(tid) || 0;
    reconnectAttempts.set(tid, n + 1);
    return Math.min(baseMs * Math.pow(2, n), MAX_RECONNECT_DELAY_MS);
}

// Force a tenant to UNLINKED everywhere (memory + DB via webhook) and tear down.
function markUnlinked(tid, reason) {
    console.log(`[${tid}] 🔌 UNLINKED — ${reason}`);
    cleanupSocket(sockets.get(tid));
    sockets.delete(tid);
    sendFailCounts.delete(tid);
    sessionData.set(tid, { status: 'UNLINKED', qr: null });
    notify({ eventType: 'status_update', tenantId: tid, status: 'UNLINKED', number: null });
}

// -----------------------------------------------------------------------------
// PER-TENANT ACK REGISTRY (socket-independent)
// A WhatsApp SERVER_ACK (status>=2) is the real proof a message left the device;
// sendMessage() resolving only means the stanza hit the socket. The ack can arrive
// on a DIFFERENT socket than the one that sent it (flaky session reconnects mid
// send), so we key the registry by TENANT, not socket, and buffer early acks.
// -----------------------------------------------------------------------------
const ackRegistries = new Map(); // tid -> { seen: Map<wamid,status>, waiters: Map<wamid,fn> }

function getAckRegistry(tid) {
    let reg = ackRegistries.get(tid);
    if (!reg) { reg = { seen: new Map(), waiters: new Map() }; ackRegistries.set(tid, reg); }
    return reg;
}
function recordAck(tid, wamid, status) {
    if (!wamid || typeof status !== 'number' || status < 2) return;
    const reg = getAckRegistry(tid);
    if (!reg.seen.has(wamid) || status > reg.seen.get(wamid)) reg.seen.set(wamid, status);
    if (reg.seen.size > 1000) reg.seen.delete(reg.seen.keys().next().value); // bound memory
    const w = reg.waiters.get(wamid);
    if (w) { reg.waiters.delete(wamid); w({ acked: true, status }); }
}
function waitForAck(tid, wamid, timeoutMs) {
    const reg = getAckRegistry(tid);
    return new Promise((resolve) => {
        if (reg.seen.has(wamid)) return resolve({ acked: true, status: reg.seen.get(wamid) });
        const timer = setTimeout(() => { reg.waiters.delete(wamid); resolve({ acked: false, status: null }); }, timeoutMs);
        reg.waiters.set(wamid, (r) => { clearTimeout(timer); resolve(r); });
    });
}

// -----------------------------------------------------------------------------
// MASTER WAKE-UP — create (or re-create) the socket for a tenant.
//   isFromUI=true  : user is on the QR screen; keep the socket & surface the QR.
//   isFromUI=false : a background send triggered this; if it needs a QR the creds
//                    are dead, so close and reject (don't spawn a QR nobody scans).
// -----------------------------------------------------------------------------
function wakeUp(tid, isFromUI = false) {
    if (initLocks.has(tid)) return initLocks.get(tid);

    let resolveP, rejectP;
    const promise = new Promise(async (resolve, reject) => {
        resolveP = resolve; rejectP = reject;
        console.log(`\n[${tid}] 🔄 Waking Baileys socket (fromUI=${isFromUI})...`);
        sessionData.set(tid, { status: 'INITIALIZING', qr: null });

        try {
            const { state, saveCreds } = await useMultiFileAuthState(authDir(tid));
            const { version } = await fetchLatestBaileysVersion();

            const sock = makeWASocket({
                version,
                auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
                printQRInTerminal: false,
                logger,
                browser: ['Ubuntu', 'Chrome', '110.0.5481.77'],
                syncFullHistory: false,
                generateHighQualityLinkPreview: false,
                connectTimeoutMs: 60000,
                defaultQueryTimeoutMs: 60000,
                keepAliveIntervalMs: 25000,
                retryRequestDelayMs: 2000,
                markOnlineOnConnect: false,
            });

            sock.ev.on('creds.update', saveCreds);

            // ── CONNECTION LIFECYCLE ──
            sock.ev.on('connection.update', async (update) => {
                const { connection, lastDisconnect, qr } = update;

                // QR generated
                if (qr) {
                    console.log(`[${tid}] 📲 QR generated`);
                    try {
                        const qrImage = await qrcode.toDataURL(qr);
                        sessionData.set(tid, { status: 'QR_READY', qr: qrImage });
                        notify({ eventType: 'status_update', tenantId: tid, status: 'QR_READY', qr: qrImage });
                    } catch (e) {
                        console.error(`[${tid}] QR encode error:`, e.message);
                    }
                    // Background wake that hit a QR => creds are dead; don't keep a QR
                    // socket open that nobody is watching.
                    if (!isFromUI) {
                        console.log(`[${tid}] 🛑 Background wake needs QR — closing (creds expired).`);
                        cleanupSocket(sock);
                        sessionData.set(tid, { status: 'UNLINKED', qr: null });
                        initLocks.delete(tid);
                        rejectP(new Error('Session expired. User must re-scan QR code.'));
                    }
                    return;
                }

                // Connected
                if (connection === 'open') {
                    const number = sock.user?.id?.split(':')[0] || sock.user?.id || null;
                    console.log(`[${tid}] 🟢 CONNECTED (${number})`);
                    reconnectAttempts.delete(tid);
                    sendFailCounts.delete(tid);
                    sockets.set(tid, sock);
                    sessionData.set(tid, { status: 'CONNECTED', qr: null, number });
                    initLocks.delete(tid);
                    resolveP(sock);
                    notify({ eventType: 'status_update', tenantId: tid, status: 'CONNECTED', number });
                    return;
                }

                // Closed
                if (connection === 'close') {
                    const code = lastDisconnect?.error?.output?.statusCode;
                    console.log(`[${tid}] 🔴 Closed (code=${code})`);

                    // If a newer socket already superseded this one, this is a stale
                    // close from an abandoned socket — tear down, do NOT reconnect
                    // (reconnecting would spawn a duplicate and start a 440 war).
                    if (sockets.has(tid) && sockets.get(tid) !== sock) {
                        console.log(`[${tid}] ↩️ Stale close ignored (superseded).`);
                        cleanupSocket(sock);
                        return;
                    }

                    cleanupSocket(sock);
                    sockets.delete(tid);

                    const loggedOut = code === DisconnectReason.loggedOut     // 401
                        || code === DisconnectReason.forbidden                // 403 banned
                        || code === DisconnectReason.badSession               // 500 corrupt creds
                        || code === 405;
                    const conflict = code === DisconnectReason.connectionReplaced; // 440
                    const reconnect = code === DisconnectReason.connectionClosed   // 428
                        || code === DisconnectReason.connectionLost               // 408
                        || code === DisconnectReason.timedOut                     // 408
                        || code === DisconnectReason.restartRequired             // 515 (part of pairing)
                        || code === DisconnectReason.unavailableService;         // 503

                    if (loggedOut) {
                        console.log(`[${tid}] 🔴 Logged out — wiping creds.`);
                        sessionData.set(tid, { status: 'UNLINKED', qr: null });
                        try { fs.rmSync(authDir(tid), { recursive: true, force: true }); } catch { }
                        reconnectAttempts.delete(tid);
                        initLocks.delete(tid);
                        notify({ eventType: 'status_update', tenantId: tid, status: 'UNLINKED', number: null });
                        rejectP(new Error(`Logged out (${code})`));
                    } else if (conflict) {
                        // Another client took over. Reconnecting just kicks them back
                        // => endless war. Leave UNLINKED; the next real send re-wakes.
                        console.log(`[${tid}] ⚔️ Connection replaced (440) — not auto-reconnecting.`);
                        sessionData.set(tid, { status: 'UNLINKED', qr: null });
                        reconnectAttempts.delete(tid);
                        initLocks.delete(tid);
                        rejectP(new Error('Connection replaced (440)'));
                    } else if (reconnect) {
                        // 515 restartRequired is normal during pairing — reconnect fast,
                        // don't count toward backoff. Everything else backs off.
                        const delayMs = code === DisconnectReason.restartRequired ? 500 : nextReconnectDelay(tid, 5000);
                        console.log(`[${tid}] ⚠️ Reconnecting in ${delayMs}ms (code=${code})`);
                        // Release the lock + reject BEFORE the timer so the reconnect
                        // makes a FRESH socket instead of returning this dead promise.
                        initLocks.delete(tid);
                        rejectP(new Error(`Reconnecting after ${code}`));
                        setTimeout(() => {
                            wakeUp(tid, isFromUI).catch((e) => console.log(`[${tid}] reconnect ended: ${e.message}`));
                        }, delayMs);
                    } else {
                        console.log(`[${tid}] ❓ Unknown close (code=${code}) — leaving UNLINKED.`);
                        sessionData.set(tid, { status: 'UNLINKED', qr: null });
                        reconnectAttempts.delete(tid);
                        initLocks.delete(tid);
                        rejectP(new Error(`Closed with code ${code}`));
                    }
                    return;
                }
            });

            // ── INCOMING MESSAGES ──
            sock.ev.on('messages.upsert', async ({ messages, type }) => {
                if (type !== 'notify') return;
                for (const msg of messages) {
                    try {
                        if (!msg.message || msg.key.fromMe) continue;
                        const jid = msg.key.remoteJid;
                        if (!jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast')) continue;

                        const from = jid.split('@')[0];
                        const senderName = msg.pushName || 'Unknown Contact';
                        let text = msg.message.conversation
                            || msg.message.extendedTextMessage?.text
                            || msg.message.imageMessage?.caption
                            || msg.message.videoMessage?.caption
                            || msg.message.documentMessage?.caption || '';

                        const msgType = Object.keys(msg.message)[0];
                        const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'];
                        const hasMedia = mediaTypes.includes(msgType);

                        const payload = {
                            eventType: 'incoming_message', tenantId: tid, from, senderName, text,
                            hasMedia, mediaType: null, mediaData: null, mediaName: null, mediaMime: null,
                        };

                        if (hasMedia) {
                            try {
                                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger });
                                const m = msg.message[msgType];
                                payload.mediaMime = m.mimetype;
                                payload.mediaData = `data:${m.mimetype};base64,${buffer.toString('base64')}`;
                                payload.mediaName = m.fileName || `media_${Date.now()}`;
                                payload.mediaType = msgType === 'imageMessage' ? 'image'
                                    : msgType === 'videoMessage' ? 'video'
                                    : msgType === 'audioMessage' ? 'audio' : 'document';
                                if (!payload.text) payload.text = `[${payload.mediaType}]`;
                            } catch (e) {
                                console.error(`[${tid}] media download error:`, e.message);
                                payload.text = payload.text || '[media error]';
                            }
                        }
                        await notify(payload);
                    } catch (e) {
                        console.error(`[${tid}] incoming handler error:`, e.message);
                    }
                }
            });

            // ── ACKS (delivery receipts) ──
            sock.ev.on('messages.update', async (updates) => {
                for (const u of updates) {
                    try {
                        recordAck(tid, u.key?.id, u.update?.status);
                        const s = u.update?.status;
                        if (!s) continue;
                        const statusStr = s === 2 ? 'sent' : s === 3 ? 'delivered' : (s === 4 || s === 5) ? 'read' : null;
                        if (!statusStr) continue;
                        notify({ eventType: 'message_ack', tenantId: tid, wamid: u.key.id, status: statusStr });
                    } catch (e) {
                        console.error(`[${tid}] ack handler error:`, e.message);
                    }
                }
            });

        } catch (err) {
            console.error(`[${tid}] ❌ wakeUp crash:`, err.message);
            sessionData.set(tid, { status: 'ERROR', message: err.message });
            initLocks.delete(tid);
            rejectP(err);
        }
    });

    initLocks.set(tid, promise);
    return promise;
}

// -----------------------------------------------------------------------------
// HTTP API
// -----------------------------------------------------------------------------

// 1) START (from UI)
app.post('/api/whatsapp/start', (req, res) => {
    const { tenantId } = req.body;
    if (!tenantId) return res.status(400).json({ error: 'tenantId is required' });
    const tid = String(tenantId);

    if (sockets.has(tid) && sessionData.get(tid)?.status === 'CONNECTED' && isSocketAlive(sockets.get(tid))) {
        return res.json({ success: true, message: 'Engine already running.' });
    }
    wakeUp(tid, true).catch(() => { });
    res.json({ success: true, message: 'Initialization started.' });
});

// 2) STATUS
app.get(['/api/whatsapp/status/:tenantId', '/api/whatsapp/status'], (req, res) => {
    const tenantId = req.params.tenantId || req.query.tenantId;
    if (!tenantId || tenantId === 'undefined') return res.json({ status: 'UNLINKED', qr: null });
    const tid = String(tenantId);
    const data = sessionData.get(tid) || { status: 'UNLINKED', qr: null };
    // Honesty check: don't report CONNECTED on a dead/half-open socket.
    if (data.status === 'CONNECTED' && !isSocketAlive(sockets.get(tid))) {
        return res.json({ status: 'UNLINKED', qr: null });
    }
    res.json(data);
});

// 3) SEND
app.post('/api/whatsapp/send', async (req, res) => {
    const { tenantId, to, message, media } = req.body;
    if (!tenantId || !to) return res.status(400).json({ success: false, error: 'Missing tenantId or to' });
    if (!message && !media) return res.status(400).json({ success: false, error: 'Missing message or media' });

    const tid = String(tenantId);
    let sock = sockets.get(tid);

    // Re-wake if no socket / not connected / half-open. Sending on a half-open
    // socket silently drops -> ack timeout, so we get a fresh socket first.
    if (!sock || sessionData.get(tid)?.status !== 'CONNECTED' || !isSocketAlive(sock)) {
        if (!hasCreds(tid)) return res.status(400).json({ success: false, error: 'WhatsApp disconnected. Needs re-scan.' });
        console.log(`[${tid}] 💤 Auto-waking for send (alive=${isSocketAlive(sock)})...`);
        try {
            sock = await wakeUp(tid, false);
        } catch {
            return res.status(400).json({ success: false, error: 'WhatsApp disconnected. Needs re-scan.' });
        }
    }

    try {
        const clean = String(to).replace(/\D/g, '');
        const chatId = `${clean}@s.whatsapp.net`;

        // Verify the recipient is on WhatsApp. Empty array = not registered (a send
        // there "succeeds" but never delivers). undefined/throw = inconclusive -> allow.
        try {
            const info = await sock.onWhatsApp(clean);
            if (Array.isArray(info) && info.length === 0) {
                return res.status(400).json({ success: false, error: `The number ${clean} is not registered on WhatsApp.` });
            }
        } catch (e) {
            console.warn(`[${tid}] onWhatsApp lookup failed (continuing): ${e.message}`);
        }

        let sent;
        if (media) {
            const b64 = media.data.includes(',') ? media.data.split(',')[1] : media.data;
            const buffer = Buffer.from(b64, 'base64');
            const mimetype = media.mimetype;
            const fileName = media.filename || 'file';
            let content;
            if (mimetype.startsWith('image/')) content = { image: buffer, caption: message || '' };
            else if (mimetype.startsWith('video/')) content = { video: buffer, caption: message || '', mimetype };
            else if (mimetype.startsWith('audio/')) content = { audio: buffer, mimetype, ptt: false };
            else content = { document: buffer, mimetype, fileName, caption: message || '' };
            sent = await sock.sendMessage(chatId, content);
        } else {
            sent = await sock.sendMessage(chatId, { text: message });
        }

        const wamid = sent.key.id;

        // Wait for SERVER_ACK before reporting success (see ack registry note above).
        const ack = await waitForAck(tid, wamid, MESSAGE_ACK_TIMEOUT_MS);
        if (!ack.acked) {
            console.warn(`[${tid}] ⚠️ No ack for ${wamid} in ${MESSAGE_ACK_TIMEOUT_MS}ms — not delivered.`);
            const fails = (sendFailCounts.get(tid) || 0) + 1;
            sendFailCounts.set(tid, fails);
            if (fails >= GHOST_FAIL_THRESHOLD) markUnlinked(tid, `${fails} consecutive un-acked sends (likely unlinked)`);
            return res.status(502).json({
                success: false, pending: true, wamid,
                error: 'WhatsApp did not acknowledge the message within the timeout — not delivered. The session may have dropped; reconnect and retry.',
            });
        }

        sendFailCounts.delete(tid); // healthy send resets ghost counter
        console.log(`[${tid}] ✉️ Sent+acked to ${clean} | ${wamid} | ack=${ack.status}`);
        res.json({ success: true, wamid, ackStatus: ack.status });

    } catch (err) {
        console.error(`[${tid}] ❌ Send error:`, err.message);
        if (/Connection Closed|timed? ?out/i.test(err.message)) {
            sockets.delete(tid);
            sessionData.set(tid, { status: 'UNLINKED', qr: null });
            return res.status(500).json({ success: false, error: 'Socket timeout. Please reconnect.' });
        }
        res.status(500).json({ success: false, error: 'Failed to send: ' + err.message });
    }
});

// 4) DISCONNECT
app.post('/api/whatsapp/disconnect', async (req, res) => {
    const { tenantId } = req.body;
    const tid = String(tenantId);
    const sock = sockets.get(tid);
    if (sock) {
        sockets.delete(tid); // mark superseded first so the 'close' won't reconnect
        try { await sock.logout(); console.log(`[${tid}] 🚪 Logged out.`); } catch { }
        cleanupSocket(sock);
    }
    reconnectAttempts.delete(tid);
    sendFailCounts.delete(tid);
    sessionData.set(tid, { status: 'UNLINKED', qr: null });
    try { fs.rmSync(authDir(tid), { recursive: true, force: true }); } catch { }
    res.json({ success: true });
});

// 5) HEALTH
app.get('/health', (_req, res) => {
    let connected = 0;
    for (const [tid] of sockets) if (isSocketAlive(sockets.get(tid))) connected++;
    res.json({ ok: true, sessions: sockets.size, connected, uptime: process.uptime() });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`🚀 Baileys WhatsApp Engine (fresh) running on port ${PORT}`));
