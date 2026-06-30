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
    Browsers
} = require('@whiskeysockets/baileys');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const activeClients = new Map();
const sessionData = new Map();
const initializingLocks = new Map();
const currentSock = new Map();       // strTenantId -> the socket we consider live (newest)
const reconnectAttempts = new Map(); // strTenantId -> consecutive reconnect count (for backoff)
const sendFailCounts = new Map();    // strTenantId -> consecutive send ack-timeouts (ghost detection)

const MAX_RECONNECT_DELAY_MS = 60000;
// After this many consecutive un-acked sends we treat the session as a ghost
// (phone unlinked / deauthorized while the socket looked alive) and mark it UNLINKED.
const GHOST_FAIL_THRESHOLD = 3;

const NEXTJS_WEBHOOK_URL = process.env.NEXTJS_WEBHOOK_URL || "http://127.0.0.1:3000/api/whatsapp-engine/webhook";

// Force a tenant to UNLINKED everywhere (memory + DB via webhook) and tear down its
// socket. Used when we detect a ghost/dead session so the customer panel stops
// showing "connected" on a number that has actually been unlinked.
function markSessionUnlinked(strTenantId, reason) {
    console.log(`[Tenant ${strTenantId}] 🔌 Marking UNLINKED — ${reason}`);
    const sock = activeClients.get(strTenantId);
    cleanupSocket(sock);
    activeClients.delete(strTenantId);
    currentSock.delete(strTenantId);
    sendFailCounts.delete(strTenantId);
    sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });
    fetch(NEXTJS_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType: "status_update", tenantId: strTenantId, status: "UNLINKED", number: null }),
    }).catch(() => { });
}

// Fully dispose a socket we're abandoning: drop all listeners and close the WS so
// it can't linger, fire stale events, or hold a SECOND connection open on the same
// auth — which WhatsApp punishes with a conflict/replaced (440) disconnect, i.e. a
// self-inflicted reconnect storm. Safe to call multiple times / on a dead socket.
function cleanupSocket(sock) {
    if (!sock) return;
    try { sock.ev.removeAllListeners(); } catch (e) { }
    try { sock.ws.close(); } catch (e) { }
    try { sock.end?.(undefined); } catch (e) { }
}

// True only if the underlying WebSocket is actually OPEN. The CONNECTED flag in
// sessionData can lie when a socket goes half-open (TCP dead, no 'close' event yet);
// sending on it drops the message into the void → ack timeout. Checking the live WS
// lets us re-wake a fresh socket BEFORE sending instead of failing the send.
function isSocketAlive(sock) {
    try { return sock?.ws?.isOpen === true; } catch (e) { return false; }
}

// Exponential backoff per tenant so a session that keeps dropping isn't hammered
// with immediate reconnects (which makes the churn worse). Reset on a healthy open.
function nextReconnectDelay(strTenantId, baseMs) {
    const n = reconnectAttempts.get(strTenantId) || 0;
    reconnectAttempts.set(strTenantId, n + 1);
    return Math.min(baseMs * Math.pow(2, n), MAX_RECONNECT_DELAY_MS);
}

// How long (ms) to wait for WhatsApp's SERVER_ACK before treating a send as
// unconfirmed/failed. A resolved sendMessage() only means the stanza reached the
// socket — NOT that WhatsApp accepted & relayed it. Override via env if needed.
const MESSAGE_ACK_TIMEOUT_MS = Number(process.env.MESSAGE_ACK_TIMEOUT_MS) || 15000;

// PER-TENANT ACK REGISTRY (socket-independent).
//
// A WhatsApp SERVER_ACK is the real proof a message left the device — the
// sendMessage() promise only means the stanza hit the socket. So we wait for that
// ack before reporting success.
//
// CRITICAL: the ack can arrive on a DIFFERENT socket than the one that sent the
// message, because a flaky unofficial session may drop & reconnect during the wait.
// If the waiter is bound to the sending socket (the old design), that swapped-in
// ack is missed and we falsely report "did not acknowledge". So the registry is
// keyed by TENANT, not socket: every socket (old or freshly reconnected) feeds acks
// into the same per-tenant buffer via recordAck(), and a waiter resolves regardless
// of which socket the ack landed on.
//
// SERVER_ACK=2 (accepted/relayed), DELIVERY_ACK=3, READ=4/5 all count. We also
// BUFFER acks that arrive before wait() is called, so a fast ack is never missed.
const ackRegistries = new Map(); // strTenantId -> { seen: Map<wamid,status>, waiters: Map<wamid,fn> }

function getAckRegistry(strTenantId) {
    let reg = ackRegistries.get(strTenantId);
    if (!reg) { reg = { seen: new Map(), waiters: new Map() }; ackRegistries.set(strTenantId, reg); }
    return reg;
}

// Feed an ack (from ANY socket) into the tenant buffer; resolve a pending waiter.
function recordAck(strTenantId, wamid, status) {
    if (!wamid || typeof status !== 'number' || status < 2) return;
    const reg = getAckRegistry(strTenantId);
    // keep the highest status seen so a later READ doesn't downgrade
    if (!reg.seen.has(wamid) || status > reg.seen.get(wamid)) reg.seen.set(wamid, status);
    // bound memory: keep only the most recent ~1000 acks per tenant (Map is FIFO)
    if (reg.seen.size > 1000) reg.seen.delete(reg.seen.keys().next().value);
    const w = reg.waiters.get(wamid);
    if (w) { reg.waiters.delete(wamid); w({ acked: true, status }); }
}

// Resolves { acked:true, status } as soon as (or once) the ack arrives, or
// { acked:false } after timeoutMs. Survives a socket swap mid-wait.
function waitForAck(strTenantId, wamid, timeoutMs) {
    const reg = getAckRegistry(strTenantId);
    return new Promise((resolve) => {
        if (reg.seen.has(wamid)) return resolve({ acked: true, status: reg.seen.get(wamid) });
        const timer = setTimeout(() => {
            reg.waiters.delete(wamid);
            resolve({ acked: false, status: null });
        }, timeoutMs);
        reg.waiters.set(wamid, (r) => { clearTimeout(timer); resolve(r); });
    });
}

// ---------------------------------------------------------
// 🧠 MASTER WAKE-UP FUNCTION (BAILEYS)
// ---------------------------------------------------------
function wakeUpEngine(strTenantId, isFromUI = false) {
    if (initializingLocks.has(strTenantId)) {
        return initializingLocks.get(strTenantId);
    }

    let resolvePromise, rejectPromise;

    const wakeUpPromise = new Promise(async (resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;

        console.log(`\n[Tenant ${strTenantId}] 🔄 WAKING UP BAILEYS SOCKET...`);
        sessionData.set(strTenantId, { status: 'INITIALIZING', qr: null });

        try {
            const authFolder = path.join(__dirname, `baileys_auth/tenant_${strTenantId}`);
            const { state, saveCreds } = await useMultiFileAuthState(authFolder);

            const logger = pino({ level: 'silent' });
            const { version, isLatest } = await fetchLatestBaileysVersion();
            console.log(`[Tenant ${strTenantId}] Using WA v${version.join('.')}, isLatest: ${isLatest}`);

            const sock = makeWASocket({
                version,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, logger),
                },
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

            // ── CONNECTION STATE ──
            sock.ev.on('connection.update', async (update) => {
                const { connection, lastDisconnect, qr } = update;

                if (qr) {
                    console.log(`[Tenant ${strTenantId}] 📲 QR CODE GENERATED!`);
                    try {
                        const qrImage = await qrcode.toDataURL(qr);
                        sessionData.set(strTenantId, { status: 'QR_READY', qr: qrImage });

                        try {
                            await fetch(NEXTJS_WEBHOOK_URL, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                    eventType: "status_update",
                                    tenantId: strTenantId,
                                    status: 'QR_READY',
                                    qr: qrImage
                                })
                            });
                        } catch (webhookErr) {
                            console.error(`[Tenant ${strTenantId}] Webhook error on QR:`, webhookErr.message);
                        }
                    } catch (e) {
                        console.error(`[Tenant ${strTenantId}] QR generation error:`, e.message);
                    }

                    if (!isFromUI) {
                        console.log(`[Tenant ${strTenantId}] 🛑 Background wake — closing socket after QR.`);
                        sock.ev.removeAllListeners('connection.update');
                        try { sock.ws.close(); } catch (e) { }
                        sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });
                        rejectPromise(new Error("Session expired. User must re-scan QR code."));
                    }
                }

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    console.log(`[Tenant ${strTenantId}] 🔴 Connection closed. Code: ${statusCode}`);

                    // If this socket was already superseded by a newer one (e.g. a send
                    // forced a re-wake), this is a stale close from an abandoned socket.
                    // Just tear it down — do NOT reconnect, or we'd spawn a duplicate
                    // socket and start a conflict war. (Self-inflicted churn fix.)
                    if (currentSock.has(strTenantId) && currentSock.get(strTenantId) !== sock) {
                        console.log(`[Tenant ${strTenantId}] ↩️ Stale socket closed — ignoring (superseded).`);
                        cleanupSocket(sock);
                        return;
                    }

                    activeClients.delete(strTenantId);
                    currentSock.delete(strTenantId);
                    cleanupSocket(sock);

                    const isLoggedOut = (
                        statusCode === DisconnectReason.loggedOut ||   // 401
                        statusCode === DisconnectReason.forbidden ||   // 403 (banned)
                        statusCode === DisconnectReason.badSession ||  // 500 (corrupt creds)
                        statusCode === 405
                    );

                    // 440 = connectionReplaced: another client took over this WhatsApp
                    // session (user opened WhatsApp Web elsewhere, or a duplicate socket).
                    // Reconnecting immediately just kicks them back → endless war. Do NOT
                    // auto-reconnect; let the next genuine send auto-wake instead.
                    const isConflict = statusCode === DisconnectReason.connectionReplaced; // 440

                    const shouldReconnect = (
                        statusCode === DisconnectReason.connectionClosed ||   // 428
                        statusCode === DisconnectReason.connectionLost ||     // 408
                        statusCode === DisconnectReason.timedOut ||           // 408
                        statusCode === DisconnectReason.restartRequired ||    // 515
                        statusCode === DisconnectReason.unavailableService    // 503
                    );

                    if (isLoggedOut) {
                        console.log(`[Tenant ${strTenantId}] 🔴 LOGGED OUT (Code: ${statusCode}). Clearing session.`);
                        sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });

                        const authFolder = path.join(__dirname, `baileys_auth/tenant_${strTenantId}`);
                        if (fs.existsSync(authFolder)) {
                            fs.rmSync(authFolder, { recursive: true, force: true });
                        }

                        try {
                            await fetch(NEXTJS_WEBHOOK_URL, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                    eventType: "status_update",
                                    tenantId: strTenantId,
                                    status: 'UNLINKED',
                                    number: null
                                })
                            });
                        } catch (e) { }

                        // ✅ FIX: Release the lock BEFORE rejecting so the next wakeUpEngine can proceed
                        reconnectAttempts.delete(strTenantId);
                        initializingLocks.delete(strTenantId);
                        rejectPromise(new Error(`Logged out (${statusCode})`));

                    } else if (isConflict) {
                        console.log(`[Tenant ${strTenantId}] ⚔️ Connection replaced (440). Not auto-reconnecting (avoids a conflict war).`);
                        sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });
                        reconnectAttempts.delete(strTenantId);
                        initializingLocks.delete(strTenantId);
                        rejectPromise(new Error(`Connection replaced (440)`));

                    } else if (shouldReconnect) {
                        // restartRequired (515) is a normal part of pairing — reconnect
                        // fast and don't count it toward backoff. Everything else backs off
                        // exponentially so a chronically flaky session isn't hammered.
                        const delayMs = statusCode === DisconnectReason.restartRequired
                            ? 500
                            : nextReconnectDelay(strTenantId, 5000);
                        console.log(`[Tenant ${strTenantId}] ⚠️ Auto-reconnecting in ${delayMs}ms... (Code: ${statusCode})`);

                        // ✅ THE CRITICAL FIX:
                        // Release the lock and reject THIS promise BEFORE the timeout fires.
                        // This ensures the new wakeUpEngine() call creates a FRESH socket
                        // instead of getting stuck returning this dead promise.
                        initializingLocks.delete(strTenantId);
                        rejectPromise(new Error(`Reconnecting after code ${statusCode}`));

                        setTimeout(() => {
                            wakeUpEngine(strTenantId, isFromUI).catch((err) => {
                                console.log(`[Tenant ${strTenantId}] Reconnect attempt ended: ${err.message}`);
                            });
                        }, delayMs);

                    } else {
                        // Unknown close code — just clean up
                        sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });
                        reconnectAttempts.delete(strTenantId);
                        initializingLocks.delete(strTenantId);
                        rejectPromise(new Error(`Connection closed with code ${statusCode}`));
                    }
                }

                if (connection === 'open') {
                    const linkedNumber = sock.user?.id?.split(':')[0] || sock.user?.id;
                    console.log(`[Tenant ${strTenantId}] 🟢 CONNECTED! Number: ${linkedNumber}`);

                    reconnectAttempts.delete(strTenantId); // healthy again — reset backoff
                    currentSock.set(strTenantId, sock);     // this is now THE live socket
                    sessionData.set(strTenantId, { status: 'CONNECTED', qr: null, number: linkedNumber });
                    activeClients.set(strTenantId, sock);
                    resolvePromise(sock);

                    try {
                        await fetch(NEXTJS_WEBHOOK_URL, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                eventType: "status_update",
                                tenantId: strTenantId,
                                status: 'CONNECTED',
                                number: linkedNumber
                            })
                        });
                    } catch (e) {
                        console.error(`[Tenant ${strTenantId}] Webhook error:`, e.message);
                    }
                }
            });

            // ── INCOMING MESSAGES ──
            sock.ev.on('messages.upsert', async ({ messages, type }) => {
                if (type !== 'notify') return;

                for (const msg of messages) {
                    if (!msg.message || msg.key.fromMe) continue;

                    const remoteJid = msg.key.remoteJid;
                    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast')) continue;

                    const from = remoteJid.split('@')[0];
                    const senderName = msg.pushName || "Unknown Contact";

                    let text = msg.message.conversation ||
                        msg.message.extendedTextMessage?.text ||
                        msg.message.imageMessage?.caption ||
                        msg.message.videoMessage?.caption ||
                        msg.message.documentMessage?.caption || "";

                    const msgType = Object.keys(msg.message)[0];
                    const hasMedia = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'].includes(msgType);

                    console.log(`[Tenant ${strTenantId}] 📩 Incoming from ${from} | hasMedia: ${hasMedia}`);

                    let payload = {
                        eventType: "incoming_message",
                        tenantId: strTenantId,
                        from,
                        senderName,
                        text,
                        hasMedia,
                        mediaType: null,
                        mediaData: null,
                        mediaName: null,
                        mediaMime: null,
                    };

                    if (hasMedia) {
                        try {
                            const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                            const mediaMsg = msg.message[msgType];

                            payload.mediaMime = mediaMsg.mimetype;
                            payload.mediaData = `data:${mediaMsg.mimetype};base64,${buffer.toString('base64')}`;
                            payload.mediaName = mediaMsg.fileName || `media_${Date.now()}`;

                            if (msgType === 'imageMessage') payload.mediaType = 'image';
                            else if (msgType === 'videoMessage') payload.mediaType = 'video';
                            else if (msgType === 'audioMessage') payload.mediaType = 'audio';
                            else payload.mediaType = 'document';

                            if (!payload.text) payload.text = `[${payload.mediaType}]`;
                        } catch (mediaErr) {
                            console.error(`[Tenant ${strTenantId}] Media error:`, mediaErr.message);
                            payload.text = payload.text || "[media error]";
                        }
                    }

                    try {
                        await fetch(NEXTJS_WEBHOOK_URL, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(payload)
                        });
                    } catch (e) {
                        console.error(`[Tenant ${strTenantId}] Incoming webhook error:`, e.message);
                    }
                }
            });

            // ── MESSAGE ACK ──
            sock.ev.on('messages.update', async (updates) => {
                for (const update of updates) {
                    // Feed the per-tenant ack registry so an in-flight /send resolves even
                    // when this ack arrives on a freshly reconnected socket (not the sender).
                    recordAck(strTenantId, update.key?.id, update.update?.status);

                    if (update.update.status) {
                        const statusVal = update.update.status;
                        let statusStr;
                        if (statusVal === 2) statusStr = 'sent';
                        else if (statusVal === 3) statusStr = 'delivered';
                        else if (statusVal === 4 || statusVal === 5) statusStr = 'read';
                        else continue;

                        const wamid = update.key.id;
                        console.log(`[Tenant ${strTenantId}] ✅ ACK: ${wamid} → ${statusStr.toUpperCase()}`);

                        try {
                            await fetch(NEXTJS_WEBHOOK_URL, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                    eventType: "message_ack",
                                    tenantId: strTenantId,
                                    wamid,
                                    status: statusStr
                                })
                            });
                        } catch (e) { }
                    }
                }
            });

        } catch (err) {
            console.error(`[Tenant ${strTenantId}] ❌ CRASH:`, err.message);
            sessionData.set(strTenantId, { status: 'ERROR', message: err.message });
            initializingLocks.delete(strTenantId);
            rejectPromise(err);
        }
    });

    // ✅ FIX: Don't use .finally() to delete the lock anymore.
    // The lock is now deleted MANUALLY inside the handlers (before reject is called),
    // so the reconnect timer fires AFTER the lock is clear.
    initializingLocks.set(strTenantId, wakeUpPromise);

    return wakeUpPromise;
}

// ---------------------------------------------------------
// 1. START FROM UI
// ---------------------------------------------------------
app.post('/api/whatsapp/start', async (req, res) => {
    const { tenantId } = req.body;
    if (!tenantId) return res.status(400).json({ error: "tenantId is required" });

    const strTenantId = String(tenantId);

    if (activeClients.has(strTenantId) && sessionData.get(strTenantId)?.status === 'CONNECTED') {
        return res.json({ success: true, message: "Engine already running." });
    }

    wakeUpEngine(strTenantId, true).catch(() => { });
    res.json({ success: true, message: "Initialization started." });
});

// ---------------------------------------------------------
// 2. GET CURRENT STATUS
// ---------------------------------------------------------
app.get(['/api/whatsapp/status/:tenantId', '/api/whatsapp/status'], (req, res) => {
    const tenantId = req.params.tenantId || req.query.tenantId;

    if (!tenantId || tenantId === 'undefined') {
        return res.json({ status: 'UNLINKED', qr: null });
    }

    const strTenantId = String(tenantId);
    const data = sessionData.get(strTenantId) || { status: 'UNLINKED', qr: null };

    // Honesty check: if we claim CONNECTED, the underlying socket must actually be
    // open. A phone-side unlink can leave a stale CONNECTED (half-open socket) —
    // this stops the customer panel from showing "connected" on a dead socket.
    if (data.status === 'CONNECTED' && !isSocketAlive(activeClients.get(strTenantId))) {
        return res.json({ status: 'UNLINKED', qr: null });
    }

    res.json(data);
});

// ---------------------------------------------------------
// 3. SEND MESSAGE
// ---------------------------------------------------------
app.post('/api/whatsapp/send', async (req, res) => {
    const { tenantId, to, message, media } = req.body;

    if (!tenantId || !to) {
        return res.status(400).json({ success: false, error: "Missing parameters: tenantId and to are required" });
    }
    if (!message && !media) {
        return res.status(400).json({ success: false, error: "Missing parameters: message or media is required" });
    }

    const strTenantId = String(tenantId);
    let sock = activeClients.get(strTenantId);

    // Re-wake if there's no socket, the status isn't CONNECTED, OR the socket is
    // half-open (status lies). Sending on a half-open socket silently drops the
    // message → ack timeout, so we get a fresh socket first.
    if (!sock || sessionData.get(strTenantId)?.status !== 'CONNECTED' || !isSocketAlive(sock)) {
        const authFolder = path.join(__dirname, `baileys_auth/tenant_${strTenantId}`);
        const hasCreds = fs.existsSync(authFolder) && fs.existsSync(path.join(authFolder, 'creds.json'));

        if (!hasCreds) {
            return res.status(400).json({ success: false, error: "WhatsApp disconnected. Needs re-scan." });
        }

        console.log(`[Tenant ${strTenantId}] 💤 Auto-Waking (socket alive: ${isSocketAlive(sock)})...`);
        try {
            sock = await wakeUpEngine(strTenantId, false);
        } catch (error) {
            return res.status(400).json({ success: false, error: "WhatsApp disconnected. Needs re-scan." });
        }
    }

    try {
        const cleanNumber = to.replace(/\D/g, "");
        const chatId = `${cleanNumber}@s.whatsapp.net`;

        // ✅ Verify the recipient is actually on WhatsApp. Sending to a number that
        // isn't registered silently "succeeds" but never delivers — a major cause of
        // logs showing Sent when nothing arrived. Baileys filters unregistered numbers
        // out of the result, so an EMPTY array = not on WhatsApp. `undefined` = the
        // lookup was inconclusive (e.g. network) → don't block, let the ack decide.
        try {
            const waInfo = await sock.onWhatsApp(cleanNumber);
            if (Array.isArray(waInfo) && waInfo.length === 0) {
                console.warn(`[Tenant ${strTenantId}] ⛔ ${cleanNumber} is NOT on WhatsApp.`);
                return res.status(400).json({ success: false, error: `The number ${cleanNumber} is not registered on WhatsApp.` });
            }
        } catch (checkErr) {
            console.warn(`[Tenant ${strTenantId}] onWhatsApp lookup failed (continuing): ${checkErr.message}`);
        }

        let sentMsg;
        if (media) {
            const base64Data = media.data.includes(',') ? media.data.split(',')[1] : media.data;
            const buffer = Buffer.from(base64Data, 'base64');
            const mimetype = media.mimetype;
            const fileName = media.filename || 'file';

            let msgContent = {};
            if (mimetype.startsWith('image/')) {
                msgContent = { image: buffer, caption: message || '' };
            } else if (mimetype.startsWith('video/')) {
                msgContent = { video: buffer, caption: message || '', mimetype };
            } else if (mimetype.startsWith('audio/')) {
                msgContent = { audio: buffer, mimetype, ptt: false };
            } else {
                msgContent = { document: buffer, mimetype, fileName, caption: message || '' };
            }

            sentMsg = await sock.sendMessage(chatId, msgContent);
        } else {
            sentMsg = await sock.sendMessage(chatId, { text: message });
        }

        const wamid = sentMsg.key.id;

        // ✅ Wait for WhatsApp's SERVER_ACK before reporting success. sendMessage()
        // resolving only means the stanza hit the socket; a dropped/half-open session
        // logs "Sent" even though nothing was delivered. SERVER_ACK (status >= 2) means
        // WhatsApp accepted the message and will relay it (no need for the recipient to
        // be online — that's DELIVERY_ACK=3, which we also accept). The per-tenant
        // registry buffers acks AND survives a socket swap, so a fast or cross-socket
        // ack is never missed.
        const ack = await waitForAck(strTenantId, wamid, MESSAGE_ACK_TIMEOUT_MS);
        if (!ack.acked) {
            console.warn(`[Tenant ${strTenantId}] ⚠️ No WhatsApp ack for ${wamid} within ${MESSAGE_ACK_TIMEOUT_MS}ms — treating as NOT delivered.`);
            // Count consecutive un-acked sends. Repeated failures on a "connected"
            // socket mean the number was actually unlinked/deauthorized (a ghost) —
            // mark it UNLINKED so the panel & automations stop treating it as live.
            const fails = (sendFailCounts.get(strTenantId) || 0) + 1;
            sendFailCounts.set(strTenantId, fails);
            if (fails >= GHOST_FAIL_THRESHOLD) {
                markSessionUnlinked(strTenantId, `${fails} consecutive un-acked sends (likely unlinked)`);
            }
            return res.status(502).json({
                success: false,
                pending: true,
                wamid,
                error: "WhatsApp did not acknowledge the message within the timeout — it was not delivered. The session may have dropped; reconnect and retry."
            });
        }

        sendFailCounts.delete(strTenantId); // healthy send — reset the ghost counter
        console.log(`[Tenant ${strTenantId}] ✉️ Sent & acked to ${to} | WAMID: ${wamid} | ackStatus: ${ack.status}`);
        res.json({ success: true, wamid, ackStatus: ack.status });

    } catch (error) {
        console.error(`[Tenant ${strTenantId}] ❌ Send error:`, error.message);
        if (error.message.includes('Connection Closed') || error.message.includes('timeout')) {
            activeClients.delete(strTenantId);
            sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });
            return res.status(500).json({ success: false, error: "Socket timeout. Please reconnect." });
        }
        res.status(500).json({ success: false, error: "Failed to send: " + error.message });
    }
});

// ---------------------------------------------------------
// 4. DISCONNECT
// ---------------------------------------------------------
app.post('/api/whatsapp/disconnect', async (req, res) => {
    const { tenantId } = req.body;
    const strTenantId = String(tenantId);
    const sock = activeClients.get(strTenantId);

    if (sock) {
        // Mark superseded FIRST so the resulting 'close' event is treated as a stale
        // socket and doesn't schedule a reconnect.
        currentSock.delete(strTenantId);
        try {
            await sock.logout();
            console.log(`[Tenant ${strTenantId}] 🚪 Logged out.`);
        } catch (e) { }
        cleanupSocket(sock);
    }

    activeClients.delete(strTenantId);
    reconnectAttempts.delete(strTenantId);
    sessionData.set(strTenantId, { status: 'UNLINKED', qr: null });

    const authFolder = path.join(__dirname, `baileys_auth/tenant_${strTenantId}`);
    if (fs.existsSync(authFolder)) {
        fs.rmSync(authFolder, { recursive: true, force: true });
    }

    res.json({ success: true });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`🚀 Smart Baileys WhatsApp Engine running on port ${PORT} (Lock-Fixed)`);
});