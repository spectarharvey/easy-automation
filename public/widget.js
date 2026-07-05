/* ============================================================================
   EASY AUTOMATION — CRM STATUS WIDGET  v3.3 (O-WA status, View logs, checking timer)
   Embed in any PHP CRM with:
   <script src="https://automation.easyk.in/widget.js" data-branch="BRANCH_ID" async></script>
   Everything renders inside a Shadow DOM — the CRM's CSS cannot break it.
   - RED banner (U-WA disconnected): persistent, cannot be dismissed.
   - GREEN banner (connected): persistent, shows the CRM URL.
   - "Reconnect Now" opens a modal: consent → Stackpost Instance ID + Access Token
     → Connect → scan the QR — all from inside the CRM.
   ========================================================================== */
(function () {
    "use strict";

    var scriptEl = document.currentScript;
    if (!scriptEl) {
        var all = document.querySelectorAll('script[src*="widget.js"][data-branch]');
        scriptEl = all[all.length - 1];
    }
    if (!scriptEl) return;

    var BRANCH = scriptEl.getAttribute("data-branch");
    if (!BRANCH) { console.warn("[EasyAutomation] widget.js: data-branch missing"); return; }
    var SOFT_URL = scriptEl.getAttribute("data-url") || window.location.href;
    var AUTHQ = "branch=" + encodeURIComponent(BRANCH) + "&url=" + encodeURIComponent(SOFT_URL);

    var BASE = (function () {
        try { return new URL(scriptEl.src).origin; }
        catch (e) { return "https://automation.easyk.in"; }
    })();

    var POLL_MS = 60 * 1000;
    var QR_POLL_MS = 5 * 1000;
    var state = { dismissedKey: null, qrTimer: null, host: null, root: null };

    function cleanUrl(u) { return String(u || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, ""); }

    // ── Shadow DOM host ──
    function ensureHost() {
        if (state.host) return state.root;
        var host = document.createElement("div");
        host.id = "ea-status-widget";
        host.style.cssText = "all:initial;position:relative;z-index:2147483000;";
        document.body.insertBefore(host, document.body.firstChild);
        var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
        state.host = host; state.root = root;

        var style = document.createElement("style");
        style.textContent = [
            ".ea-bar{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:14px;",
            " display:flex;align-items:center;gap:10px;padding:10px 16px;color:#fff;",
            " box-shadow:0 2px 8px rgba(0,0,0,.15);line-height:1.4}",
            ".ea-red{background:#dc2626}.ea-orange{background:#d97706}.ea-green{background:#059669}",
            ".ea-gray{background:#475569}",
            ".ea-spin{display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,.4);",
            " border-top-color:#fff;border-radius:50%;animation:ea-rot .7s linear infinite;vertical-align:-1px;margin-right:2px}",
            "@keyframes ea-rot{to{transform:rotate(360deg)}}",
            ".ea-btn{background:rgba(255,255,255,.95);color:#111;border:none;border-radius:6px;",
            " padding:6px 14px;font-weight:700;font-size:13px;cursor:pointer}",
            ".ea-x{margin-left:auto;background:transparent;border:none;color:rgba(255,255,255,.85);",
            " font-size:18px;cursor:pointer;padding:0 4px}",
            ".ea-url{opacity:.85;font-size:12px;margin-left:2px}",
            ".ea-badge{font-weight:800;letter-spacing:.3px;font-size:11px;text-transform:uppercase;",
            " background:rgba(255,255,255,.2);border-radius:4px;padding:2px 8px;white-space:nowrap}",
            ".ea-overlay{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;",
            " align-items:center;justify-content:center;z-index:2147483001}",
            ".ea-modal{background:#fff;border-radius:14px;padding:24px;max-width:360px;width:92%;",
            " text-align:center;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-height:90vh;overflow:auto}",
            ".ea-modal h3{margin:0 0 6px;font-size:17px;color:#111}",
            ".ea-modal p{margin:0 0 12px;font-size:13px;color:#555}",
            ".ea-consent{display:flex;gap:8px;text-align:left;font-size:12px;color:#92400e;",
            " background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px;margin-bottom:12px;cursor:pointer}",
            ".ea-consent input{margin-top:2px}",
            ".ea-connect input{width:100%;box-sizing:border-box;border:1px solid #d1d5db;border-radius:8px;",
            " padding:9px 11px;font-size:13px;margin-bottom:8px;outline:none}",
            ".ea-connect input[readonly]{background:#f3f4f6;color:#4b5563;cursor:default}",
            ".ea-hint{font-size:11px;color:#047857;text-align:left;margin-bottom:8px}",
            ".ea-diff{color:#2563eb;cursor:pointer;text-decoration:underline}",
            ".ea-do-connect{width:100%;background:#059669;color:#fff;border:none;border-radius:8px;",
            " padding:10px;font-weight:700;font-size:13px;cursor:pointer;margin-bottom:6px}",
            ".ea-do-connect:disabled{opacity:.55}",
            ".ea-qr{width:220px;height:220px;margin:8px auto 4px;border:1px solid #eee;border-radius:8px;display:block}",
            ".ea-msg{font-size:12px;color:#374151;min-height:16px;margin:6px 0}",
            ".ea-close{background:#111;color:#fff;border:none;border-radius:8px;padding:8px 20px;",
            " font-weight:700;cursor:pointer;font-size:13px;margin-top:8px}",
            ".ea-text{flex:1;text-align:center}",
            ".ea-logs{text-align:left;font-size:12px;max-height:52vh;overflow:auto;margin:6px 0}",
            ".ea-today{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;justify-content:center}",
            ".ea-chip{font-size:11px;font-weight:700;border-radius:20px;padding:3px 10px;background:#f3f4f6;color:#374151}",
            ".ea-chip.ea-o{background:#dcfce7;color:#166534}.ea-chip.ea-u{background:#e0f2fe;color:#075985}",
            ".ea-chip.ea-s{background:#fef3c7;color:#92400e}",
            ".ea-loglist{border-top:1px solid #eee}",
            ".ea-logrow{display:flex;align-items:center;gap:8px;padding:7px 2px;border-bottom:1px solid #f1f1f1}",
            ".ea-lstatus{flex:1;font-weight:600}.ea-ltime{color:#9ca3af;font-size:11px;white-space:nowrap}"
        ].join("");
        root.appendChild(style);
        var mount = document.createElement("div");
        mount.className = "ea-mount";
        root.appendChild(mount);
        return root;
    }

    function mountEl() { return ensureHost().querySelector(".ea-mount"); }
    function clearBar() { mountEl().innerHTML = ""; }

    function esc(s) { return String(s == null ? "" : s).replace(/[<>&]/g, function (c) { return c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"; }); }

    // buttons = [{label, fn}]; dismissable=false → no ✗ (banner stays);
    // dismissKey null → reappears every poll even after ✗ ("always show").
    function renderBar(cls, badge, textHtml, buttons, dismissable, dismissKey) {
        if (dismissKey && state.dismissedKey === dismissKey) return;
        var m = mountEl(); m.innerHTML = "";
        var bar = document.createElement("div");
        bar.className = "ea-bar " + cls;

        var b = document.createElement("span"); b.className = "ea-badge"; b.textContent = badge;
        var t = document.createElement("span"); t.className = "ea-text"; t.innerHTML = textHtml;
        bar.appendChild(b); bar.appendChild(t);

        (buttons || []).forEach(function (cfg) {
            if (!cfg || !cfg.label) return;
            var btn = document.createElement("button");
            btn.className = "ea-btn"; btn.textContent = cfg.label; btn.onclick = cfg.fn;
            bar.appendChild(btn);
        });
        if (dismissable) {
            var x = document.createElement("button");
            x.className = "ea-x"; x.innerHTML = "&times;";
            x.onclick = function () { state.dismissedKey = dismissKey || "any"; clearBar(); };
            bar.appendChild(x);
        }
        m.appendChild(bar);
    }

    // ── "View logs" modal: today's counts split by channel + recent entries ──
    function openLogsModal() {
        var root = ensureHost();
        var old = root.querySelector(".ea-overlay"); if (old) old.remove();
        var ov = document.createElement("div"); ov.className = "ea-overlay";
        var md = document.createElement("div"); md.className = "ea-modal";
        md.innerHTML = '<h3>Message Logs</h3><div class="ea-logs">Loading…</div><button class="ea-close">Close</button>';
        ov.appendChild(md); root.appendChild(ov);
        md.querySelector(".ea-close").onclick = function () { ov.remove(); };
        ov.addEventListener("click", function (e) { if (e.target === ov) ov.remove(); });

        fetch(BASE + "/api/widget/status?" + AUTHQ + "&logs=1", { cache: "no-store" })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                var box = md.querySelector(".ea-logs");
                if (!d || !d.ok) { box.textContent = "Could not load logs (open this from your CRM page)."; return; }
                var t = d.today || {};
                var html = '<div class="ea-today">' +
                    '<span class="ea-chip ea-o">Official: <b>' + (t.official || 0) + '</b></span>' +
                    '<span class="ea-chip ea-u">Unofficial: <b>' + (t.unofficial || 0) + '</b></span>' +
                    (t.sms ? '<span class="ea-chip ea-s">SMS: <b>' + t.sms + '</b></span>' : '') +
                    '<span class="ea-chip">Total today: <b>' + (t.total || 0) + '</b></span></div>';
                var logs = d.logs || [];
                if (!logs.length) { html += '<p style="text-align:center;color:#888">No messages logged yet.</p>'; }
                else {
                    html += '<div class="ea-loglist">';
                    logs.forEach(function (l) {
                        var chCls = l.channel === "Official" ? "ea-o" : l.channel === "Unofficial" ? "ea-u" : "ea-s";
                        var good = /sent|delivered|read|success/i.test(l.status);
                        html += '<div class="ea-logrow"><span class="ea-chip ' + chCls + '">' + esc(l.channel) + '</span>' +
                            '<span class="ea-lstatus" style="color:' + (good ? "#059669" : "#dc2626") + '">' + esc(l.status) + '</span>' +
                            '<span class="ea-ltime">' + esc(l.time) + '</span></div>';
                    });
                    html += '</div>';
                }
                box.innerHTML = html;
            }).catch(function () { md.querySelector(".ea-logs").textContent = "Network error."; });
    }

    // ── Reconnect modal (consent → Stackpost keys → Connect → QR) ──
    function openReconnectModal() {
        var root = ensureHost();
        var old = root.querySelector(".ea-overlay");
        if (old) old.remove();

        var ov = document.createElement("div"); ov.className = "ea-overlay";
        var md = document.createElement("div"); md.className = "ea-modal";
        md.innerHTML =
            '<h3>Reconnect WhatsApp</h3>' +
            '<p>Connect your Unofficial WhatsApp to resume automatic messages.</p>' +
            '<label class="ea-consent"><input type="checkbox" class="ea-cb">' +
            '<span>I understand this is <b>unofficial</b> WhatsApp and I use it entirely <b>at my own risk</b> — Easy Software is not responsible for any account ban, block, or suspension.</span></label>' +
            '<div class="ea-connect" style="display:none">' +
            '<div class="ea-hint" style="display:none">✓ Your saved keys are loaded — just scan the QR below. <span class="ea-diff">Use different keys</span></div>' +
            '<input class="ea-inst" placeholder="Stackpost Instance ID" autocomplete="off">' +
            '<input class="ea-tok" placeholder="Stackpost Access Token" autocomplete="off">' +
            '<button class="ea-do-connect">Connect via Stackpost</button>' +
            '<div class="ea-qrslot"></div>' +
            '</div>' +
            '<div class="ea-msg"></div>' +
            '<button class="ea-close">Close</button>';
        ov.appendChild(md); root.appendChild(ov);

        var cb = md.querySelector(".ea-cb");
        var connectDiv = md.querySelector(".ea-connect");
        var msg = md.querySelector(".ea-msg");
        cb.addEventListener("change", function () {
            connectDiv.style.display = cb.checked ? "block" : "none";
            if (cb.checked) startQrPoll(md);   // prefill saved keys + show existing QR (if logged out)
            else stopQrPoll();
        });

        // "Use different keys" — unlock the read-only prefilled fields to enter new ones.
        md.querySelector(".ea-diff").onclick = function () {
            var instEl = md.querySelector(".ea-inst"), tokEl = md.querySelector(".ea-tok");
            instEl.readOnly = false; tokEl.readOnly = false;
            instEl.value = ""; tokEl.value = ""; instEl.dataset.edited = "1";
            md.querySelector(".ea-hint").style.display = "none";
            instEl.focus();
        };

        md.querySelector(".ea-close").onclick = closeReconnectModal;
        ov.addEventListener("click", function (e) { if (e.target === ov) closeReconnectModal(); });

        md.querySelector(".ea-do-connect").onclick = function () {
            var inst = md.querySelector(".ea-inst").value.trim();
            var tok = md.querySelector(".ea-tok").value.trim();
            if (!inst || !tok) { msg.textContent = "Enter both Instance ID and Access Token."; return; }
            msg.textContent = "Verifying…";
            fetch(BASE + "/api/widget/status", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ branch: BRANCH, url: SOFT_URL, instance_id: inst, access_token: tok })
            }).then(function (r) { return r.json(); }).then(function (d) {
                if (!d || !d.ok) { msg.textContent = (d && d.error) || "Failed to connect."; return; }
                msg.textContent = d.connected ? "Connected!" : "Saved — scan the QR below to log in.";
                startQrPoll(md);
            }).catch(function () { msg.textContent = "Network error — try again."; });
        };
    }

    function startQrPoll(md) {
        stopQrPoll();
        function refresh() {
            fetch(BASE + "/api/widget/status?" + AUTHQ + "&qr=1", { cache: "no-store" })
                .then(function (r) { return r.json(); })
                .then(function (d) {
                    if (!d || !d.ok) return;
                    // Prefill saved keys read-only (only returned to a matching CRM origin).
                    var instEl = md.querySelector(".ea-inst"), tokEl = md.querySelector(".ea-tok");
                    if (d.stackpost_instance && instEl && instEl.dataset.edited !== "1") {
                        instEl.value = d.stackpost_instance; instEl.readOnly = true;
                        if (tokEl) { tokEl.value = d.stackpost_token || ""; tokEl.readOnly = true; }
                        var hint = md.querySelector(".ea-hint"); if (hint) hint.style.display = "block";
                    }
                    if (d.uwa_status === "CONNECTED") { closeReconnectModal(); fetchStatus(true); return; }
                    var slot = md.querySelector(".ea-qrslot");
                    if (slot && d.qr) {
                        slot.innerHTML = '<p style="margin:12px 0 4px">Scan with WhatsApp → Linked Devices → Link a Device:</p>';
                        var img = document.createElement("img"); img.className = "ea-qr";
                        img.src = d.qr.indexOf("data:") === 0 ? d.qr : ("data:image/png;base64," + d.qr);
                        slot.appendChild(img);
                    }
                }).catch(function () { });
        }
        refresh();
        state.qrTimer = setInterval(refresh, QR_POLL_MS);
    }
    function stopQrPoll() { if (state.qrTimer) { clearInterval(state.qrTimer); state.qrTimer = null; } }
    function closeReconnectModal() {
        stopQrPoll();
        var ov = ensureHost().querySelector(".ea-overlay");
        if (ov) ov.remove();
    }

    // ── Status polling / banner painting ──
    function paint(d) {
        var name = d.business_name || "";
        var viewBtn = { label: "View logs", fn: openLogsModal };

        // 1) Unofficial WA active but NOT connected → RED, persistent, non-dismissable.
        if (d.uwa_active && d.uwa_status !== "CONNECTED") {
            renderBar("ea-red", "WhatsApp",
                "WhatsApp is disconnected — your automatic messages are NOT being sent.",
                [{ label: "Reconnect Now", fn: openReconnectModal }, viewBtn], false, null);
            return;
        }
        // 2) Official WA error → ORANGE.
        if (d.owa_active && d.owa_error) {
            renderBar("ea-orange", "Official WA", "Official WhatsApp issue: " + esc(d.owa_error),
                [viewBtn], true, "owa:" + d.owa_error);
            return;
        }
        // 3) Working → GREEN. Covers Unofficial connected and/or Official working. Always shown.
        var okParts = [];
        if (d.uwa_active && d.uwa_status === "CONNECTED") okParts.push("Unofficial WhatsApp connected");
        if (d.owa_active && !d.owa_error) okParts.push("Official WhatsApp working");
        if (okParts.length) {
            renderBar("ea-green", "✓ Working",
                (name ? "<b>" + esc(name) + "</b> — " : "") + okParts.join(" · ") + ".",
                [viewBtn], true, null);
            return;
        }
        // 4) No active channel status — show delivered-today if any, else nothing.
        if (d.sent_today > 0) {
            renderBar("ea-green", "✓ Active",
                d.sent_today + " message" + (d.sent_today === 1 ? "" : "s") + " delivered today.",
                [viewBtn], true, null);
        } else {
            clearBar();
        }
    }

    // ── "Checking…" banner with a live seconds timer, shown while the status is
    //    still loading/settling (initial load, and after a reconnect). ──
    var checkTimer = null, checkStart = 0;
    function renderChecking() {
        var s = Math.floor((Date.now() - checkStart) / 1000);
        if (s > 120) { stopChecking(); return; } // give up after 2 min
        renderBar("ea-gray", "WhatsApp", '<span class="ea-spin"></span> Checking status… ' + s + "s", [], false, null);
    }
    function startChecking() {
        stopChecking();
        checkStart = Date.now();
        renderChecking();
        checkTimer = setInterval(renderChecking, 1000);
    }
    function stopChecking() { if (checkTimer) { clearInterval(checkTimer); checkTimer = null; } }

    function fetchStatus(showTimer) {
        if (showTimer) startChecking();
        fetch(BASE + "/api/widget/status?" + AUTHQ, { cache: "no-store" })
            .then(function (r) { return r.json(); })
            .then(function (d) { if (d && d.ok) { stopChecking(); paint(d); } })
            .catch(function () { /* silent — leave the timer running until the next poll */ });
    }

    function start() {
        fetchStatus(true);   // initial load — show the checking timer until it settles green/red
        setInterval(function () { fetchStatus(false); }, POLL_MS + Math.floor(Math.random() * 10000));
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
