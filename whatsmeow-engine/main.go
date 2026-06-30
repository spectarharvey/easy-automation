// whatsmeow-engine — a lightweight (Go) unofficial-WhatsApp engine that mirrors
// the Baileys engine's HTTP API and webhook contract, so the Next.js app can use
// either engine per-tenant with no other changes.
//
// HTTP API (same as easy-whatsapp-engine/server.js):
//   POST /api/whatsapp/start         { tenantId }
//   GET  /api/whatsapp/status/{id}   -> { status, qr, number }
//   POST /api/whatsapp/send          { tenantId, to, message, media? } -> { success, wamid, ackStatus }
//   POST /api/whatsapp/disconnect    { tenantId }
//
// Webhooks POSTed to NEXTJS_WEBHOOK_URL (same shapes the Next.js webhook expects):
//   status_update    { eventType, tenantId, status, qr?, number? }
//   message_ack      { eventType, tenantId, wamid, status }
//   incoming_message { eventType, tenantId, from, senderName, text, hasMedia, mediaType, mediaData, mediaName, mediaMime }
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/skip2/go-qrcode"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/proto"

	"database/sql"

	_ "modernc.org/sqlite"
)

// ─── config ────────────────────────────────────────────────────────────────
var (
	port           = env("PORT", "3002")
	webhookURL     = env("NEXTJS_WEBHOOK_URL", "http://127.0.0.1:3000/api/whatsapp-engine/webhook")
	dataDir        = env("WMEOW_DATA_DIR", "./wmeow_data")
	clientLog      = waLog.Stdout("Client", "ERROR", true)
	container      *sqlstore.Container
	nonDigits      = regexp.MustCompile(`\D`)
	httpClient     = &http.Client{Timeout: 20 * time.Second}
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// ─── per-tenant state ────────────────────────────────────────────────────────
type sessionStatus struct {
	Status string `json:"status"` // UNLINKED | INITIALIZING | QR_READY | CONNECTED
	QR     string `json:"qr"`
	Number string `json:"number"`
}

var (
	mu        sync.Mutex
	clients   = map[string]*whatsmeow.Client{}
	statuses  = map[string]*sessionStatus{}
	tenantJID = map[string]string{} // tenantId -> JID string (persisted)
	jidFile   string
)

func setStatus(tid, status, qr, number string) {
	mu.Lock()
	defer mu.Unlock()
	statuses[tid] = &sessionStatus{Status: status, QR: qr, Number: number}
}
func getStatus(tid string) *sessionStatus {
	mu.Lock()
	defer mu.Unlock()
	if s, ok := statuses[tid]; ok {
		return s
	}
	return &sessionStatus{Status: "UNLINKED"}
}
func setClient(tid string, c *whatsmeow.Client) { mu.Lock(); clients[tid] = c; mu.Unlock() }
func getClient(tid string) *whatsmeow.Client {
	mu.Lock()
	defer mu.Unlock()
	return clients[tid]
}
func removeClient(tid string) { mu.Lock(); delete(clients, tid); mu.Unlock() }

// ─── tenant->JID persistence (so we can reconnect without a fresh QR) ────────
func loadJIDs() {
	mu.Lock()
	defer mu.Unlock()
	b, err := os.ReadFile(jidFile)
	if err == nil {
		_ = json.Unmarshal(b, &tenantJID)
	}
}
func saveTenantJID(tid, jid string) {
	mu.Lock()
	tenantJID[tid] = jid
	b, _ := json.MarshalIndent(tenantJID, "", "  ")
	mu.Unlock()
	_ = os.WriteFile(jidFile, b, 0600)
}
func clearTenantJID(tid string) {
	mu.Lock()
	delete(tenantJID, tid)
	b, _ := json.MarshalIndent(tenantJID, "", "  ")
	mu.Unlock()
	_ = os.WriteFile(jidFile, b, 0600)
}
func getTenantJID(tid string) string {
	mu.Lock()
	defer mu.Unlock()
	return tenantJID[tid]
}

// ─── webhook ─────────────────────────────────────────────────────────────────
func postWebhook(payload map[string]interface{}) {
	b, _ := json.Marshal(payload)
	req, err := http.NewRequest("POST", webhookURL, bytes.NewReader(b))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		fmt.Printf("[webhook] error: %v\n", err)
		return
	}
	resp.Body.Close()
}

// ─── session lifecycle ───────────────────────────────────────────────────────
func startSession(tid string, fromUI bool) error {
	if c := getClient(tid); c != nil {
		// A registered client already exists (connected, or auto-reconnecting).
		// Do NOT spawn a second client for the same session — duplicates cause
		// WhatsApp conflicts and a stray QR that reverts CONNECTED→QR_READY.
		if c.IsLoggedIn() {
			if !c.IsConnected() {
				_ = c.Connect()
			}
			return nil
		}
		// Stale/unregistered client — tear it down before re-creating.
		c.Disconnect()
		removeClient(tid)
	}
	setStatus(tid, "INITIALIZING", "", "")

	var device *store.Device
	if jidStr := getTenantJID(tid); jidStr != "" {
		if jid, err := types.ParseJID(jidStr); err == nil {
			if d, err := container.GetDevice(context.Background(), jid); err == nil && d != nil {
				device = d
			}
		}
	}
	if device == nil {
		device = container.NewDevice()
	}

	client := whatsmeow.NewClient(device, clientLog)
	client.EnableAutoReconnect = true
	client.AddEventHandler(makeHandler(tid, client))
	setClient(tid, client)

	if client.Store.ID == nil {
		// A background send (not the UI) hit an unlinked/dead session. Do NOT spin
		// up a QR nobody is watching — that just churns QR_READY in the DB. Report
		// not-linked so the send fails cleanly and the UI shows "needs re-scan".
		if !fromUI {
			removeClient(tid)
			setStatus(tid, "UNLINKED", "", "")
			return fmt.Errorf("device not linked; re-scan required")
		}
		// Not registered yet → QR login flow (UI only)
		qrChan, err := client.GetQRChannel(context.Background())
		if err != nil {
			return err
		}
		if err := client.Connect(); err != nil {
			return err
		}
		go func() {
			for evt := range qrChan {
				switch evt.Event {
				case "code":
					// Ignore a late QR-refresh once the device is already paired —
					// otherwise it would revert CONNECTED back to QR_READY (race).
					if getStatus(tid).Status == "CONNECTED" || client.Store.ID != nil {
						continue
					}
					png, err := qrcode.Encode(evt.Code, qrcode.Medium, 256)
					if err != nil {
						continue
					}
					dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
					setStatus(tid, "QR_READY", dataURL, "")
					postWebhook(map[string]interface{}{
						"eventType": "status_update", "tenantId": tid, "status": "QR_READY", "qr": dataURL,
					})
				case "success":
					// Paired. PairSuccess/Connected handlers report CONNECTED.
					// Stop reading the QR channel so no trailing event can revert status.
					return
				case "timeout", "error":
					// Only treat as failure if we never paired (avoid killing a live session).
					if getStatus(tid).Status != "CONNECTED" && client.Store.ID == nil {
						setStatus(tid, "UNLINKED", "", "")
						postWebhook(map[string]interface{}{
							"eventType": "status_update", "tenantId": tid, "status": "UNLINKED", "number": nil,
						})
						client.Disconnect()
						removeClient(tid)
					}
					return
				}
			}
		}()
		return nil
	}

	// Already registered → just reconnect (no QR needed)
	if err := client.Connect(); err != nil {
		return err
	}
	return nil
}

func makeHandler(tid string, client *whatsmeow.Client) func(interface{}) {
	return func(evt interface{}) {
		switch v := evt.(type) {
		case *events.PairSuccess:
			// DETERMINISTIC connect signal: the phone just scanned the QR. Mark
			// CONNECTED here (events.Connected is unreliable right after pairing).
			saveTenantJID(tid, v.ID.String())
			number := v.ID.User
			setStatus(tid, "CONNECTED", "", number)
			fmt.Printf("[Tenant %s] ✅ PairSuccess → CONNECTED (%s)\n", tid, number)
			postWebhook(map[string]interface{}{
				"eventType": "status_update", "tenantId": tid, "status": "CONNECTED", "number": number,
			})
		case *events.Connected, *events.PushNameSetting:
			// Fires on (re)connect of an already-registered device. Ignore until the
			// device is actually logged in (Store.ID set) so we don't flip to
			// CONNECTED while the QR is still being shown.
			if client.Store.ID == nil {
				return
			}
			number := client.Store.ID.User
			saveTenantJID(tid, client.Store.ID.String())
			setStatus(tid, "CONNECTED", "", number)
			fmt.Printf("[Tenant %s] 🟢 Connected → CONNECTED (%s)\n", tid, number)
			postWebhook(map[string]interface{}{
				"eventType": "status_update", "tenantId": tid, "status": "CONNECTED", "number": number,
			})
		case *events.LoggedOut:
			fmt.Printf("[Tenant %s] 🔴 LoggedOut → UNLINKED\n", tid)
			clearTenantJID(tid)
			setStatus(tid, "UNLINKED", "", "")
			postWebhook(map[string]interface{}{
				"eventType": "status_update", "tenantId": tid, "status": "UNLINKED", "number": nil,
			})
			client.Disconnect()
			removeClient(tid)
		case *events.Disconnected:
			// Transient drop — whatsmeow auto-reconnects. Keep DB status as-is
			// (do NOT flip to UNLINKED) so on-demand sends still wake the session.
			fmt.Printf("[Tenant %s] ⚪ Disconnected (will auto-reconnect)\n", tid)
		case *events.NotifyAccountReachoutTimelock:
			// WhatsApp told us THIS number is reach-out timelocked (the cause of 463s).
			// Surface it loudly + via webhook so the operator can STOP sending on this
			// number and let it rest until the lock expires.
			var endsAt int64
			if !v.TimeEnforcementEnds.IsZero() {
				endsAt = v.TimeEnforcementEnds.Unix()
			}
			fmt.Printf("[Tenant %s] 🚫 ACCOUNT REACH-OUT TIMELOCK active=%v type=%s endsAtUnix=%d — stop sending on this number; let it rest\n",
				tid, v.IsActive, v.EnforcementType, endsAt)
			postWebhook(map[string]interface{}{
				"eventType": "reachout_timelock", "tenantId": tid,
				"active": v.IsActive, "enforcementType": v.EnforcementType,
				"endsAt": endsAt,
			})
		case *events.Message:
			handleIncoming(tid, client, v)
		case *events.Receipt:
			handleReceipt(tid, v)
		}
	}
}

func handleReceipt(tid string, v *events.Receipt) {
	var status string
	switch v.Type {
	case types.ReceiptTypeDelivered:
		status = "delivered"
	case types.ReceiptTypeRead, types.ReceiptTypeReadSelf:
		status = "read"
	default:
		return
	}
	for _, id := range v.MessageIDs {
		postWebhook(map[string]interface{}{
			"eventType": "message_ack", "tenantId": tid, "wamid": id, "status": status,
		})
	}
}

func handleIncoming(tid string, client *whatsmeow.Client, v *events.Message) {
	if v.Info.IsFromMe || v.Info.IsGroup {
		return
	}
	from := v.Info.Sender.User
	name := v.Info.PushName
	text := extractText(v.Message)
	hasMedia, mediaType, mediaData, mediaName, mediaMime := extractMedia(client, v.Message)
	if text == "" && mediaType != "" {
		text = "[" + mediaType + "]"
	}
	payload := map[string]interface{}{
		"eventType": "incoming_message", "tenantId": tid,
		"from": from, "senderName": name, "text": text,
		"hasMedia": hasMedia, "mediaType": nilIfEmpty(mediaType),
		"mediaData": nilIfEmpty(mediaData), "mediaName": nilIfEmpty(mediaName), "mediaMime": nilIfEmpty(mediaMime),
	}
	postWebhook(payload)
}

func nilIfEmpty(s string) interface{} {
	if s == "" {
		return nil
	}
	return s
}

func extractText(m *waE2E.Message) string {
	if m == nil {
		return ""
	}
	if m.GetConversation() != "" {
		return m.GetConversation()
	}
	if e := m.GetExtendedTextMessage(); e != nil {
		return e.GetText()
	}
	if im := m.GetImageMessage(); im != nil {
		return im.GetCaption()
	}
	if vm := m.GetVideoMessage(); vm != nil {
		return vm.GetCaption()
	}
	if dm := m.GetDocumentMessage(); dm != nil {
		return dm.GetCaption()
	}
	return ""
}

// extractMedia downloads supported media (best-effort) and returns a data URL.
func extractMedia(client *whatsmeow.Client, m *waE2E.Message) (bool, string, string, string, string) {
	if m == nil {
		return false, "", "", "", ""
	}
	type dl struct {
		kind string
		mime string
		name string
		msg  whatsmeow.DownloadableMessage
	}
	var d *dl
	switch {
	case m.GetImageMessage() != nil:
		d = &dl{"image", m.GetImageMessage().GetMimetype(), "image", m.GetImageMessage()}
	case m.GetVideoMessage() != nil:
		d = &dl{"video", m.GetVideoMessage().GetMimetype(), "video", m.GetVideoMessage()}
	case m.GetAudioMessage() != nil:
		d = &dl{"audio", m.GetAudioMessage().GetMimetype(), "audio", m.GetAudioMessage()}
	case m.GetDocumentMessage() != nil:
		d = &dl{"document", m.GetDocumentMessage().GetMimetype(), m.GetDocumentMessage().GetFileName(), m.GetDocumentMessage()}
	default:
		return false, "", "", "", ""
	}
	data, err := client.Download(context.Background(), d.msg)
	if err != nil {
		return true, d.kind, "", d.name, d.mime
	}
	dataURL := fmt.Sprintf("data:%s;base64,%s", d.mime, base64.StdEncoding.EncodeToString(data))
	return true, d.kind, dataURL, d.name, d.mime
}

// ─── HTTP handlers ───────────────────────────────────────────────────────────
func writeJSON(w http.ResponseWriter, code int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func handleStart(w http.ResponseWriter, r *http.Request) {
	var body struct{ TenantId interface{} `json:"tenantId"` }
	json.NewDecoder(r.Body).Decode(&body)
	tid := fmt.Sprintf("%v", body.TenantId)
	if tid == "" || tid == "<nil>" {
		writeJSON(w, 400, map[string]interface{}{"error": "tenantId is required"})
		return
	}
	if c := getClient(tid); c != nil && c.IsConnected() && c.IsLoggedIn() {
		writeJSON(w, 200, map[string]interface{}{"success": true, "message": "Engine already running."})
		return
	}
	go func() {
		if err := startSession(tid, true); err != nil {
			fmt.Printf("[Tenant %s] start error: %v\n", tid, err)
			setStatus(tid, "UNLINKED", "", "")
		}
	}()
	writeJSON(w, 200, map[string]interface{}{"success": true, "message": "Initialization started."})
}

func handleStatus(w http.ResponseWriter, r *http.Request) {
	tid := r.PathValue("tenantId")
	if tid == "" || tid == "undefined" {
		writeJSON(w, 200, map[string]interface{}{"status": "UNLINKED", "qr": nil})
		return
	}
	writeJSON(w, 200, getStatus(tid))
}

func handleDisconnect(w http.ResponseWriter, r *http.Request) {
	var body struct{ TenantId interface{} `json:"tenantId"` }
	json.NewDecoder(r.Body).Decode(&body)
	tid := fmt.Sprintf("%v", body.TenantId)
	if c := getClient(tid); c != nil {
		c.Logout(context.Background())
		c.Disconnect()
	}
	clearTenantJID(tid)
	removeClient(tid)
	setStatus(tid, "UNLINKED", "", "")
	writeJSON(w, 200, map[string]interface{}{"success": true})
}

func handleSend(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TenantId interface{} `json:"tenantId"`
		To       string      `json:"to"`
		Message  string      `json:"message"`
		Media    *struct {
			Data     string `json:"data"`
			Mimetype string `json:"mimetype"`
			Filename string `json:"filename"`
		} `json:"media"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, 400, map[string]interface{}{"success": false, "error": "bad request body"})
		return
	}
	tid := fmt.Sprintf("%v", body.TenantId)
	if tid == "" || tid == "<nil>" || body.To == "" {
		writeJSON(w, 400, map[string]interface{}{"success": false, "error": "Missing parameters: tenantId and to are required"})
		return
	}
	if body.Message == "" && body.Media == nil {
		writeJSON(w, 400, map[string]interface{}{"success": false, "error": "Missing parameters: message or media is required"})
		return
	}

	client := getClient(tid)
	if client == nil || !client.IsConnected() || !client.IsLoggedIn() {
		if getTenantJID(tid) == "" {
			writeJSON(w, 400, map[string]interface{}{"success": false, "error": "WhatsApp disconnected. Needs re-scan."})
			return
		}
		if err := startSession(tid, false); err != nil {
			writeJSON(w, 400, map[string]interface{}{"success": false, "error": "WhatsApp disconnected. Needs re-scan."})
			return
		}
		// give the reconnect a moment to come online
		for i := 0; i < 20; i++ {
			client = getClient(tid)
			if client != nil && client.IsConnected() && client.IsLoggedIn() {
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		if client == nil || !client.IsConnected() || !client.IsLoggedIn() {
			writeJSON(w, 400, map[string]interface{}{"success": false, "error": "WhatsApp disconnected. Needs re-scan."})
			return
		}
	}

	number := nonDigits.ReplaceAllString(body.To, "")
	// verify recipient is on WhatsApp
	if resp, err := client.IsOnWhatsApp(context.Background(), []string{number}); err == nil && len(resp) == 1 && !resp[0].IsIn {
		writeJSON(w, 400, map[string]interface{}{"success": false, "error": fmt.Sprintf("The number %s is not registered on WhatsApp.", number)})
		return
	}
	jid := types.NewJID(number, types.DefaultUserServer)

	msg, err := buildMessage(client, body.Message, body.Media)
	if err != nil {
		writeJSON(w, 500, map[string]interface{}{"success": false, "error": "Failed to build message: " + err.Error()})
		return
	}

	// whatsmeow's SendMessage blocks until the WhatsApp server ACKs the message,
	// so a nil error here IS the SERVER_ACK (no separate wait needed, unlike Baileys).
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	resp, err := client.SendMessage(ctx, jid, msg)
	if err != nil {
		// 463 = trusted-contact reach-out TIMELOCK. The recipient has no token
		// for us (no prior history) OR this number is currently restricted.
		// Retrying a 463 DEEPENS the timelock — so report it as a distinct,
		// explicitly NON-retryable failure (not "pending"), so the worker stops.
		if errors.Is(err, whatsmeow.ErrServerReturnedError) && strings.Contains(err.Error(), "463") {
			fmt.Printf("[Tenant %s] ⛔ 463 reach-out timelock sending to %s — NOT retrying\n", tid, number)
			writeJSON(w, 200, map[string]interface{}{
				"success": false, "code": 463, "timelocked": true, "retryable": false,
				"error": "Reach-out timelock (463): no trusted-contact token for this recipient (no prior 2-way history) or this number is currently restricted. Do NOT retry — message only contacts with history, and let a restricted number rest until the lock expires.",
			})
			return
		}
		writeJSON(w, 502, map[string]interface{}{
			"success": false, "pending": true,
			"error": "WhatsApp did not acknowledge the message — it may not have been delivered. The session may have dropped; reconnect and retry. (" + err.Error() + ")",
		})
		return
	}
	writeJSON(w, 200, map[string]interface{}{"success": true, "wamid": resp.ID, "ackStatus": 2})
}

func buildMessage(client *whatsmeow.Client, text string, media *struct {
	Data     string `json:"data"`
	Mimetype string `json:"mimetype"`
	Filename string `json:"filename"`
}) (*waE2E.Message, error) {
	if media == nil {
		return &waE2E.Message{Conversation: proto.String(text)}, nil
	}
	raw := media.Data
	if i := indexOf(raw, ","); i >= 0 && len(raw) > 5 && raw[:5] == "data:" {
		raw = raw[i+1:]
	}
	data, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		return nil, err
	}
	mime := media.Mimetype
	switch {
	case hasPrefix(mime, "image/"):
		up, err := client.Upload(context.Background(), data, whatsmeow.MediaImage)
		if err != nil {
			return nil, err
		}
		return &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			Caption: proto.String(text), Mimetype: proto.String(mime),
			URL: &up.URL, DirectPath: &up.DirectPath, MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: &up.FileLength,
		}}, nil
	case hasPrefix(mime, "video/"):
		up, err := client.Upload(context.Background(), data, whatsmeow.MediaVideo)
		if err != nil {
			return nil, err
		}
		return &waE2E.Message{VideoMessage: &waE2E.VideoMessage{
			Caption: proto.String(text), Mimetype: proto.String(mime),
			URL: &up.URL, DirectPath: &up.DirectPath, MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: &up.FileLength,
		}}, nil
	case hasPrefix(mime, "audio/"):
		up, err := client.Upload(context.Background(), data, whatsmeow.MediaAudio)
		if err != nil {
			return nil, err
		}
		return &waE2E.Message{AudioMessage: &waE2E.AudioMessage{
			Mimetype: proto.String(mime),
			URL: &up.URL, DirectPath: &up.DirectPath, MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: &up.FileLength,
		}}, nil
	default:
		up, err := client.Upload(context.Background(), data, whatsmeow.MediaDocument)
		if err != nil {
			return nil, err
		}
		name := media.Filename
		if name == "" {
			name = "file"
		}
		return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
			Caption: proto.String(text), Mimetype: proto.String(mime), FileName: proto.String(name),
			URL: &up.URL, DirectPath: &up.DirectPath, MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: &up.FileLength,
		}}, nil
	}
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
func hasPrefix(s, p string) bool { return len(s) >= len(p) && s[:len(p)] == p }

// ─── main ────────────────────────────────────────────────────────────────────
func main() {
	if err := os.MkdirAll(dataDir, 0755); err != nil {
		panic(err)
	}
	jidFile = filepath.Join(dataDir, "sessions.json")
	loadJIDs()

	dbPath := filepath.Join(dataDir, "whatsmeow.db")
	db, err := sql.Open("sqlite", "file:"+dbPath+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		panic(err)
	}
	db.SetMaxOpenConns(1) // sqlite: serialize writes
	container = sqlstore.NewWithDB(db, "sqlite3", waLog.Stdout("DB", "ERROR", true))
	if err := container.Upgrade(context.Background()); err != nil {
		panic(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/whatsapp/start", handleStart)
	mux.HandleFunc("GET /api/whatsapp/status/{tenantId}", handleStatus)
	mux.HandleFunc("POST /api/whatsapp/send", handleSend)
	mux.HandleFunc("POST /api/whatsapp/disconnect", handleDisconnect)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]interface{}{"ok": true, "engine": "whatsmeow"})
	})

	fmt.Printf("🚀 whatsmeow WhatsApp Engine running on port %s\n", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		panic(err)
	}
}
