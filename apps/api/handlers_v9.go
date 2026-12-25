// SPDX-License-Identifier: AGPL-3.0-only
package main

// v0.9.0 endpoints: mTLS admin, SSO ID-token verification, plugin
// signing/publishers, system versions/update-check/security, and
// encrypted config export/import. Register with
// a.registerV9(mux, auth, admin) from routes() in main.go.

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
)

func (a *app) registerV9(mux *http.ServeMux, auth, admin func(http.HandlerFunc) http.HandlerFunc) {
	// mTLS
	mux.HandleFunc("GET /api/v1/system/mtls", admin(a.handleMTLSStatus))
	mux.HandleFunc("POST /api/v1/system/mtls", admin(a.handleMTLSAction))
	// SSO JWKS
	mux.HandleFunc("POST /api/v1/sso/verify-id-token", admin(a.handleVerifyIDToken))
	// Plugin signing
	mux.HandleFunc("GET /api/v1/plugins/publishers", admin(a.handleListPublishers))
	mux.HandleFunc("POST /api/v1/plugins/publishers", admin(a.handleAddPublisher))
	mux.HandleFunc("DELETE /api/v1/plugins/publishers/{name}", admin(a.handleDeletePublisher))
	mux.HandleFunc("POST /api/v1/plugins/publishers/keypair", admin(a.handlePublisherKeypair))
	mux.HandleFunc("POST /api/v1/plugins/sign", admin(a.handleSignPlugin))
	mux.HandleFunc("POST /api/v1/plugins/verify", admin(a.handleVerifyPlugin))
	mux.HandleFunc("GET /api/v1/plugins/signing-settings", admin(a.handleGetSigningSettings))
	mux.HandleFunc("POST /api/v1/plugins/signing-settings", admin(a.handleSetSigningSettings))
	// Hardening / system
	mux.HandleFunc("GET /api/v1/system/store", admin(a.handleSystemStore))
	mux.HandleFunc("GET /api/v1/system/versions", auth(a.handleSystemVersions))
	mux.HandleFunc("GET /api/v1/system/update-check", admin(a.handleUpdateCheck))
	mux.HandleFunc("POST /api/v1/system/update-apply", admin(a.handleUpdateApply))
	mux.HandleFunc("GET /api/v1/system/update-log", admin(a.handleUpdateLog))
	mux.HandleFunc("GET /api/v1/system/security", auth(a.handleSystemSecurity))
	mux.HandleFunc("GET /api/v1/system/config/export", admin(a.handleConfigExport))
	mux.HandleFunc("POST /api/v1/system/config/import", admin(a.handleConfigImport))
}

// --- mTLS admin ---------------------------------------------------------------

func (a *app) mtlsStatus() map[string]any {
	cfg := mtlsConfigFromEnv()
	status := map[string]any{
		"enabled":            cfg.Enabled,
		"addr":               cfg.Addr,
		"cert_dir":           cfg.CertDir,
		"server_cert_path":   cfg.CertFile,
		"server_key_path":    cfg.KeyFile,
		"ca_cert_path":       cfg.CAFile,
		"allow_main_agent":   cfg.AllowMainAgent,
		"revoked_serials":    a.revokedSerials(),
		"ca_fingerprint":     a.store.Setting("mtls.ca_fingerprint_sha256"),
		"server_fingerprint": a.store.Setting("mtls.server_fingerprint_sha256"),
		"rotated_at":         a.store.Setting("mtls.rotated_at"),
		"note": "When enabled, agents must use the mTLS listener with a client certificate " +
			"(CN/SAN = server id or hostname, not revoked) plus their enrollment token. " +
			"Enable with STACK_MTLS_ENABLED=1 and restart the API.",
	}
	if _, source, err := a.mtlsCAPEM(cfg); err == nil {
		status["ca_source"] = source
	} else {
		status["ca_source"] = ""
		status["ca_error"] = err.Error()
	}
	if _, err := os.Stat(cfg.CertFile); err == nil {
		status["server_cert_present"] = true
	} else {
		status["server_cert_present"] = false
	}
	return status
}

func (a *app) handleMTLSStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": a.mtlsStatus()})
}

func (a *app) handleMTLSAction(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action   string `json:"action"` // revoke | unrevoke | rotate
		Serial   string `json:"serial"`
		Hostname string `json:"hostname"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	actor := userFrom(r.Context())
	switch body.Action {
	case "revoke", "unrevoke":
		serial := strings.TrimSpace(body.Serial)
		if serial == "" {
			writeError(w, r, http.StatusBadRequest, "validation", "serial is required")
			return
		}
		if _, err := strconv.ParseInt(serial, 10, 64); err != nil {
			// Serials can exceed int64; accept any all-digit string.
			for _, ch := range serial {
				if ch < '0' || ch > '9' {
					writeError(w, r, http.StatusBadRequest, "validation",
						"serial must be the decimal certificate serial (as returned when the certificate was issued)")
					return
				}
			}
		}
		list := a.setSerialRevoked(serial, body.Action == "revoke")
		a.recordAudit(actor, "mtls."+body.Action, serial, "agent certificate serial "+body.Action, clientIP(r))
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"revoked_serials": list,
		}, "message": "Serial " + serial + " " + body.Action + "d. Takes effect on the next agent connection."})
	case "rotate":
		cfg := mtlsConfigFromEnv()
		result, err := a.rotateMTLSCerts(cfg.CertDir, strings.TrimSpace(body.Hostname))
		if err != nil {
			writeError(w, r, http.StatusInternalServerError, "mtls_rotate_failed", err.Error())
			return
		}
		a.recordAudit(actor, "mtls.rotate", cfg.CertDir, "new CA + server certificate generated", clientIP(r))
		writeJSON(w, http.StatusOK, map[string]any{"data": result})
	default:
		writeError(w, r, http.StatusBadRequest, "validation",
			`action must be "revoke", "unrevoke" or "rotate"`)
	}
}

// --- SSO JWKS -----------------------------------------------------------------

func (a *app) handleVerifyIDToken(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDToken  string `json:"id_token"`
		Issuer   string `json:"issuer"`
		ClientID string `json:"client_id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.IDToken) == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "id_token is required")
		return
	}
	issuer := body.Issuer
	if issuer == "" {
		issuer = a.store.Setting("sso.issuer")
	}
	clientID := body.ClientID
	if clientID == "" {
		clientID = a.store.Setting("sso.client_id")
	}
	claims, err := a.v9state().jwks.verifyIDToken(r.Context(), issuer, clientID, strings.TrimSpace(body.IDToken))
	if err != nil {
		writeError(w, r, http.StatusUnauthorized, "id_token_invalid", err.Error())
		return
	}
	a.recordAudit(userFrom(r.Context()), "sso.verify_id_token", claims.Subject,
		"ID token verified via JWKS", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"valid": true, "iss": claims.Issuer, "sub": claims.Subject,
		"aud": claims.Audience, "email": claims.Email,
		"email_verified": claims.EmailVerified,
		"exp":            claims.ExpiresAt, "iat": claims.IssuedAt,
	}, "message": "ID token signature (RS256/JWKS), expiry, issuer and audience verified."})
}

// --- plugin signing -----------------------------------------------------------

func (a *app) handleListPublishers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"data":           a.pluginPublishers(),
		"require_signed": a.pluginsRequireSigned(),
	})
}

func (a *app) handleAddPublisher(w http.ResponseWriter, r *http.Request) {
	var body pluginPublisher
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if !publisherNameRe.MatchString(body.Name) {
		writeError(w, r, http.StatusBadRequest, "validation",
			"name must be lowercase letters, numbers, dashes or underscores (2-64 chars)")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(body.PublicKey))
	if err != nil || len(raw) != ed25519.PublicKeySize {
		writeError(w, r, http.StatusBadRequest, "validation",
			"public_key must be base64 of a 32-byte ed25519 public key")
		return
	}
	list := a.pluginPublishers()
	for i, p := range list {
		if p.Name == body.Name {
			list[i].PublicKey = base64.StdEncoding.EncodeToString(raw)
			a.savePluginPublishers(list)
			a.recordAudit(userFrom(r.Context()), "plugins.publisher.update", body.Name, "", clientIP(r))
			writeJSON(w, http.StatusOK, map[string]any{"data": list[i],
				"message": "Publisher key updated. Plugins signed with the old key will no longer verify."})
			return
		}
	}
	pub := pluginPublisher{Name: body.Name, PublicKey: base64.StdEncoding.EncodeToString(raw),
		CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	list = append(list, pub)
	a.savePluginPublishers(list)
	a.recordAudit(userFrom(r.Context()), "plugins.publisher.add", body.Name, "", clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"data": pub})
}

func (a *app) handleDeletePublisher(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	list := a.pluginPublishers()
	out := []pluginPublisher{}
	found := false
	for _, p := range list {
		if p.Name == name {
			found = true
			continue
		}
		out = append(out, p)
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Publisher not found")
		return
	}
	a.savePluginPublishers(out)
	a.recordAudit(userFrom(r.Context()), "plugins.publisher.delete", name, "", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true,
		"message": "Publisher " + name + " removed. Their plugins can no longer be installed."})
}

// handlePublisherKeypair generates a fresh ed25519 keypair. The private
// key is returned ONCE and never stored. With a name, the public key is
// also registered as a publisher.
func (a *app) handlePublisherKeypair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	_ = decodeJSON(w, r, &body)
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "keypair_failed", err.Error())
		return
	}
	data := map[string]any{
		"public_key":  base64.StdEncoding.EncodeToString(pub),
		"private_key": base64.StdEncoding.EncodeToString(priv),
		"warning":     "Save the private key now — it is shown once and never stored by the panel. Anyone with it can sign plugins as this publisher.",
	}
	if name := strings.TrimSpace(body.Name); name != "" {
		if !publisherNameRe.MatchString(name) {
			writeError(w, r, http.StatusBadRequest, "validation", "name is not a valid publisher name")
			return
		}
		list := a.pluginPublishers()
		replaced := false
		for i, p := range list {
			if p.Name == name {
				list[i].PublicKey = data["public_key"].(string)
				replaced = true
			}
		}
		if !replaced {
			list = append(list, pluginPublisher{Name: name,
				PublicKey: data["public_key"].(string),
				CreatedAt: time.Now().UTC().Format(time.RFC3339)})
		}
		a.savePluginPublishers(list)
		data["publisher"] = name
		data["registered"] = true
	}
	a.recordAudit(userFrom(r.Context()), "plugins.publisher.keypair", body.Name,
		"keypair generated (private key shown once, not stored)", clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"data": data})
}

// handleSignPlugin signs a manifest with a private key supplied in the
// request body (admin auth, TLS in production). The key is used once
// and never stored or logged.
func (a *app) handleSignPlugin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Manifest   pluginSignFields `json:"manifest"`
		PrivateKey string           `json:"private_key"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	priv, err := parseEd25519PrivateKey(body.PrivateKey)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	sig, err := signPluginManifest(body.Manifest, priv)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"signature": sig,
		"canonical": string(canonicalPluginManifest(body.Manifest)),
	}, "message": "Put this signature in the plugin manifest's signature field. The private key was not stored."})
}

func (a *app) handleVerifyPlugin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Manifest  pluginManifest `json:"manifest"`
		Signature string         `json:"signature"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	m := body.Manifest
	if body.Signature != "" {
		m.Signature = body.Signature
	}
	publisher, warning, block := a.checkPluginInstallSignature(m)
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"valid": publisher != "", "publisher": publisher,
		"warning": warning, "error": block,
		"require_signed": a.pluginsRequireSigned(),
	}})
}

func (a *app) handleGetSigningSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"require_signed": a.pluginsRequireSigned(),
		"publishers":     a.pluginPublishers(),
		"note": "When require_signed is on, unsigned plugins are refused at install. " +
			"A present-but-invalid signature is always refused.",
	}})
}

func (a *app) handleSetSigningSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RequireSigned *bool `json:"require_signed"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.RequireSigned == nil {
		writeError(w, r, http.StatusBadRequest, "validation", "require_signed (true/false) is required")
		return
	}
	a.store.SetSetting(settingPluginRequireSign, fmt.Sprint(*body.RequireSigned))
	a.recordAudit(userFrom(r.Context()), "plugins.require_signed", "",
		"require_signed="+fmt.Sprint(*body.RequireSigned), clientIP(r))
	a.handleGetSigningSettings(w, r)
}

// --- versions / update check / security ---------------------------------------

func (a *app) handleSystemVersions(w http.ResponseWriter, r *http.Request) {
	deps := []map[string]string{}
	mainModule := ""
	if info, ok := debug.ReadBuildInfo(); ok {
		mainModule = info.Main.Path + " " + info.Main.Version
		for _, d := range info.Deps {
			if d == nil {
				continue
			}
			v := d.Version
			if d.Replace != nil {
				v = d.Replace.Version + " (replaced)"
			}
			deps = append(deps, map[string]string{"path": d.Path, "version": v})
		}
	}
	sort.Slice(deps, func(i, j int) bool { return deps[i]["path"] < deps[j]["path"] })
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"app_name":      appName(),
		"panel_version": version,
		"go_version":    runtime.Version(),
		"os":            runtime.GOOS,
		"arch":          runtime.GOARCH,
		"main_module":   mainModule,
		"store":         storeKindV9(a.demo),
		"mtls_enabled":  mtlsConfigFromEnv().Enabled,
		"dependencies":  deps,
	}})
}

// compareVersions compares dotted numeric versions: -1, 0 or 1.
func compareVersions(a, b string) int {
	pa := strings.Split(strings.TrimPrefix(strings.TrimSpace(a), "v"), ".")
	pb := strings.Split(strings.TrimPrefix(strings.TrimSpace(b), "v"), ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var na, nb int
		if i < len(pa) {
			na, _ = strconv.Atoi(strings.SplitN(pa[i], "-", 2)[0])
		}
		if i < len(pb) {
			nb, _ = strconv.Atoi(strings.SplitN(pb[i], "-", 2)[0])
		}
		if na != nb {
			if na < nb {
				return -1
			}
			return 1
		}
	}
	return 0
}

type updateManifest struct {
	Version     string
	URL         string
	Notes       string
	DownloadURL string
	AssetName   string
}

func fetchUpdateManifest(ctx context.Context, updateURL string) (*updateManifest, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, updateURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "StackPanel/"+version)
	req.Header.Set("Accept", "application/json")
	resp, err := externalHTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Cannot fetch STACK_UPDATE_URL: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("STACK_UPDATE_URL returned %d", resp.StatusCode)
	}
	var doc struct {
		Version     string `json:"version"`
		TagName     string `json:"tag_name"`
		URL         string `json:"url"`
		HTMLURL     string `json:"html_url"`
		Notes       string `json:"notes"`
		Body        string `json:"body"`
		DownloadURL string `json:"download_url"`
		Assets      []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return nil, fmt.Errorf("STACK_UPDATE_URL did not return valid JSON")
	}
	ver := strings.TrimSpace(doc.Version)
	if ver == "" && doc.TagName != "" {
		ver = strings.TrimPrefix(strings.TrimSpace(doc.TagName), "v")
	}
	if ver == "" {
		return nil, fmt.Errorf(`STACK_UPDATE_URL did not return JSON with a "version" field`)
	}
	pageURL := strings.TrimSpace(doc.HTMLURL)
	if pageURL == "" {
		pageURL = strings.TrimSpace(doc.URL)
	}
	notes := strings.TrimSpace(doc.Notes)
	if notes == "" {
		notes = strings.TrimSpace(doc.Body)
	}
	dlURL := strings.TrimSpace(doc.DownloadURL)
	assetName := ""
	if dlURL == "" {
		for _, a := range doc.Assets {
			n := strings.ToLower(a.Name)
			if strings.HasSuffix(n, "-node.zip") && a.BrowserDownloadURL != "" {
				dlURL = a.BrowserDownloadURL
				assetName = a.Name
				break
			}
		}
		if dlURL == "" {
			for _, a := range doc.Assets {
				if strings.HasSuffix(strings.ToLower(a.Name), ".zip") && a.BrowserDownloadURL != "" {
					dlURL = a.BrowserDownloadURL
					assetName = a.Name
					break
				}
			}
		}
	}
	if assetName == "" && dlURL != "" {
		assetName = filepath.Base(dlURL)
	}
	return &updateManifest{
		Version: ver, URL: pageURL, Notes: notes,
		DownloadURL: dlURL, AssetName: assetName,
	}, nil
}

// handleUpdateCheck is manual only: it fetches STACK_UPDATE_URL (JSON
// {version, url, notes} or GitHub Releases latest) when configured and
// reports whether a newer version exists.
func (a *app) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	updateURL := strings.TrimSpace(getenv("STACK_UPDATE_URL"))
	if updateURL == "" {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"configured": false, "current_version": version,
			"note": "Update check is not configured. Set STACK_UPDATE_URL to a JSON document " +
				`{"version":"x.y.z","url":"...","notes":"..."} to enable manual checks. ` +
				"StackPanel never auto-updates.",
		}})
		return
	}
	if !issuerURLAllowed(updateURL) {
		writeError(w, r, http.StatusBadRequest, "validation",
			"STACK_UPDATE_URL must be https (http only for loopback)")
		return
	}
	doc, err := fetchUpdateManifest(r.Context(), updateURL)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "update_check_failed", err.Error())
		return
	}
	cmd := ""
	if doc.DownloadURL != "" && doc.AssetName != "" {
		cmd = fmt.Sprintf("curl -fsSLO %s && sudo bash scripts/update.sh %s", doc.DownloadURL, doc.AssetName)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"configured": true, "current_version": version,
		"latest_version": doc.Version, "url": doc.URL, "notes": doc.Notes,
		"download_url": doc.DownloadURL, "asset_name": doc.AssetName,
		"update_command":   cmd,
		"update_available": compareVersions(doc.Version, version) > 0,
		"note":             "Manual check only — click Update now or run the server-side command below.",
	}})
}

const panelUpdateLogPath = "/var/log/stackpanel-update.log"

func (a *app) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	if a.prov == nil {
		writeError(w, r, http.StatusServiceUnavailable, "demo_mode", "1-click panel update requires a live server install")
		return
	}
	updateURL := strings.TrimSpace(getenv("STACK_UPDATE_URL"))
	if updateURL == "" || !issuerURLAllowed(updateURL) {
		writeError(w, r, http.StatusBadRequest, "validation", "STACK_UPDATE_URL is not configured")
		return
	}
	doc, err := fetchUpdateManifest(r.Context(), updateURL)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "update_check_failed", err.Error())
		return
	}
	if doc.DownloadURL == "" || !strings.HasPrefix(doc.DownloadURL, "https://") {
		writeError(w, r, http.StatusBadRequest, "no_release_asset", "No downloadable HTTPS .zip release asset found for v"+doc.Version)
		return
	}
	stamp := time.Now().UTC().Format("20060102-150405")
	backupPath := "/root/stackpanel-before-update-" + stamp + ".tgz"
	_ = os.WriteFile(panelUpdateLogPath, []byte(fmt.Sprintf("[%s] Starting StackPanel update to v%s...\n", stamp, doc.Version)), 0o644)

	dlURL := doc.DownloadURL
	targetVer := doc.Version
	go func() {
		logf := func(msg string) {
			f, err := os.OpenFile(panelUpdateLogPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
			if err == nil {
				_, _ = f.WriteString(msg + "\n")
				_ = f.Close()
			}
		}
		logf("1/4 Creating backup: " + backupPath)
		backupArgs := []string{"-czf", backupPath}
		for _, p := range []string{"/var/lib/stackpanel", "/etc/stackpanel", "/opt/stackpanel"} {
			if _, err := os.Stat(p); err == nil {
				backupArgs = append(backupArgs, p)
			}
		}
		if out, err := exec.Command("tar", backupArgs...).CombinedOutput(); err != nil {
			logf("ERROR: Backup failed: " + err.Error() + " " + string(out))
			return
		}
		logf("2/4 Downloading release package: " + dlURL)
		zipPath := filepath.Join(os.TempDir(), "stackpanel-update-"+stamp+".zip")
		defer func() { _ = os.Remove(zipPath) }()
		req, err := http.NewRequest(http.MethodGet, dlURL, nil)
		if err != nil {
			logf("ERROR: " + err.Error())
			return
		}
		req.Header.Set("User-Agent", "StackPanel/"+version)
		resp, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
		if err != nil || resp.StatusCode >= 300 {
			logf("ERROR: Download failed")
			return
		}
		zf, err := os.Create(zipPath)
		if err != nil {
			_ = resp.Body.Close()
			logf("ERROR: " + err.Error())
			return
		}
		_, copyErr := io.Copy(zf, resp.Body)
		_ = resp.Body.Close()
		_ = zf.Close()
		if copyErr != nil {
			logf("ERROR: Write zip failed: " + copyErr.Error())
			return
		}
		logf("3/4 Extracting & verifying package...")
		tmpDir, err := os.MkdirTemp("", "sp-upd-*")
		if err != nil {
			logf("ERROR: " + err.Error())
			return
		}
		defer func() { _ = os.RemoveAll(tmpDir) }()
		if out, err := exec.Command("unzip", "-q", zipPath, "-d", tmpDir).CombinedOutput(); err != nil {
			logf("ERROR: unzip failed: " + err.Error() + " " + string(out))
			return
		}
		installDir := tmpDir
		if _, err := os.Stat(filepath.Join(tmpDir, "install.sh")); err != nil {
			if entries, _ := os.ReadDir(tmpDir); len(entries) == 1 && entries[0].IsDir() {
				installDir = filepath.Join(tmpDir, entries[0].Name())
			}
		}
		if _, err := os.Stat(filepath.Join(installDir, "SHA256SUMS")); err == nil {
			c := exec.Command("sha256sum", "-c", "SHA256SUMS")
			c.Dir = installDir
			if out, err := c.CombinedOutput(); err != nil {
				logf("ERROR: SHA256 verification failed: " + string(out))
				return
			}
			logf("SHA256SUMS verified OK.")
		}
		logf("4/4 Running install.sh --non-interactive (service will restart)...")
		ic := exec.Command("bash", "install.sh", "--non-interactive")
		ic.Dir = installDir
		out, err := ic.CombinedOutput()
		logf(tailText(string(out), 4000))
		if err != nil {
			logf("ERROR: install.sh failed: " + err.Error())
			return
		}
		logf("DONE: StackPanel updated to v" + targetVer + " successfully!")
	}()

	writeJSON(w, http.StatusAccepted, map[string]any{
		"data": map[string]any{
			"status":      "started",
			"version":     doc.Version,
			"backup_path": backupPath,
			"log_path":    panelUpdateLogPath,
		},
		"message": "Update to v" + doc.Version + " started in background (backup: " + backupPath + ").",
	})
}

func (a *app) handleUpdateLog(w http.ResponseWriter, r *http.Request) {
	b, err := os.ReadFile(panelUpdateLogPath)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"log": ""}})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"log": tailText(string(b), 8000)}})
}

func (a *app) handleSystemSecurity(w http.ResponseWriter, r *http.Request) {
	limiter := a.v9state().limiter
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"rate_limit": map[string]any{
			"login_per_minute_per_ip": limiter.loginMax,
			"api_per_minute_per_ip":   limiter.apiMax,
			"trust_proxy":             envBool("STACK_TRUST_PROXY"),
			"env":                     "STACK_RATE_LOGIN_PER_MIN / STACK_RATE_API_PER_MIN (0 disables)",
		},
		"security_headers": []string{
			"Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options",
			"Referrer-Policy", "Permissions-Policy", "Cross-Origin-Opener-Policy",
			"Strict-Transport-Security (verified panel HTTPS hostname only; never on self-signed/IP fallback)",
		},
		"csrf": "The API uses Authorization: Bearer tokens, which browsers do not attach " +
			"ambiently, so bearer requests are CSRF-safe. Mutating requests that carry " +
			"cookies without a bearer token must send X-Requested-With.",
		"mtls_enabled":           mtlsConfigFromEnv().Enabled,
		"store":                  storeKindV9(a.demo),
		"plugins_require_signed": a.pluginsRequireSigned(),
	}})
}

// --- config export / import ---------------------------------------------------
//
// Scope (settings only — no users, websites, sessions or other data):
// branding.*, sso.* (including the encrypted client secret), plugins.*
// (publishers + require_signed), notify_*, billing_*, ai.* (including
// the encrypted API key), panel_hostname, web_server, webmail.domain,
// mail.rate_per_hour, mtls.revoked_serials. The agent CA private key
// (mtls_ca_key_encrypted) is NEVER exported. The whole document is
// AES-256-GCM encrypted with a key derived from the admin-supplied
// passphrase (Argon2id), so secrets inside stay protected at rest.

var configExportPrefixes = []string{
	"branding.", "sso.", "plugins.", "notify_", "billing_", "ai.",
}
var configExportExact = map[string]bool{
	"panel_hostname": true, "web_server": true, "webmail.domain": true,
	"mail.rate_per_hour": true, "mtls.revoked_serials": true,
}

func configKeyInScope(key string) bool {
	if key == settingCAKey || key == settingCACert || strings.HasPrefix(key, "config.backup") {
		return false
	}
	if configExportExact[key] {
		return true
	}
	for _, p := range configExportPrefixes {
		if strings.HasPrefix(key, p) {
			return true
		}
	}
	return false
}

func (a *app) exportableSettings() map[string]string {
	out := map[string]string{}
	for k, v := range a.store.Settings() {
		if configKeyInScope(k) {
			out[k] = v
		}
	}
	return out
}

type configEnvelope struct {
	Format       string `json:"format"`
	ExportedAt   string `json:"exported_at"`
	PanelVersion string `json:"panel_version"`
	KDF          string `json:"kdf"`
	Salt         string `json:"salt"`
	Nonce        string `json:"nonce"`
	Ciphertext   string `json:"ciphertext"`
}

const configExportFormat = "stackpanel-config-export-v1"

func encryptConfigExport(settings map[string]string, passphrase string) (*configEnvelope, error) {
	plain, err := json.Marshal(map[string]any{
		"format": configExportFormat, "settings": settings,
	})
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key := argon2.IDKey([]byte(passphrase), salt, 3, 64*1024, 2, 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return &configEnvelope{
		Format: configExportFormat, ExportedAt: time.Now().UTC().Format(time.RFC3339),
		PanelVersion: version, KDF: "argon2id t=3 m=64MiB p=2",
		Salt:       base64.StdEncoding.EncodeToString(salt),
		Nonce:      base64.StdEncoding.EncodeToString(nonce),
		Ciphertext: base64.StdEncoding.EncodeToString(gcm.Seal(nil, nonce, plain, nil)),
	}, nil
}

func decryptConfigExport(env *configEnvelope, passphrase string) (map[string]string, error) {
	if env.Format != configExportFormat {
		return nil, fmt.Errorf("not a %s document", configExportFormat)
	}
	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil {
		return nil, fmt.Errorf("export salt is corrupt")
	}
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil {
		return nil, fmt.Errorf("export nonce is corrupt")
	}
	ciphertext, err := base64.StdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		return nil, fmt.Errorf("export ciphertext is corrupt")
	}
	key := argon2.IDKey([]byte(passphrase), salt, 3, 64*1024, 2, 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return nil, fmt.Errorf("cannot decrypt export (wrong passphrase or corrupted file)")
	}
	var doc struct {
		Format   string            `json:"format"`
		Settings map[string]string `json:"settings"`
	}
	if json.Unmarshal(plain, &doc) != nil || doc.Format != configExportFormat || doc.Settings == nil {
		return nil, fmt.Errorf("decrypted export is not a valid config document")
	}
	return doc.Settings, nil
}

func exportPassphrase(w http.ResponseWriter, r *http.Request) (string, bool) {
	pass := r.Header.Get("X-Export-Passphrase")
	if len(pass) < 12 {
		writeError(w, r, http.StatusBadRequest, "validation",
			"Send an X-Export-Passphrase header of at least 12 characters. "+
				"The export is AES-256-GCM encrypted with it; without it the file is useless, and it cannot be recovered.")
		return "", false
	}
	return pass, true
}

func (a *app) handleConfigExport(w http.ResponseWriter, r *http.Request) {
	pass, ok := exportPassphrase(w, r)
	if !ok {
		return
	}
	env, err := encryptConfigExport(a.exportableSettings(), pass)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "export_failed", err.Error())
		return
	}
	a.recordAudit(userFrom(r.Context()), "system.config.export", "",
		"encrypted config export (settings scope only, no sessions)", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data": env,
		"scope": "settings only: branding.*, sso.*, plugins.* (publishers/require_signed), " +
			"notify_*, billing_*, ai.*, panel_hostname, web_server, webmail.domain, " +
			"mail.rate_per_hour, mtls.revoked_serials. Excludes users, websites, sessions " +
			"and the agent CA private key.",
		"message": "Save the data object as a .json file. Import needs the same passphrase.",
	})
}

func (a *app) handleConfigImport(w http.ResponseWriter, r *http.Request) {
	pass, ok := exportPassphrase(w, r)
	if !ok {
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4<<20))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_request", "Cannot read request body")
		return
	}
	// Accept the bare envelope or the export response shape {data: envelope}.
	var env configEnvelope
	if json.Unmarshal(raw, &env) != nil || env.Format == "" {
		var wrapped struct {
			Data configEnvelope `json:"data"`
		}
		if json.Unmarshal(raw, &wrapped) != nil || wrapped.Data.Format == "" {
			writeError(w, r, http.StatusBadRequest, "validation",
				"Body must be a config export envelope (or the export response containing it under data)")
			return
		}
		env = wrapped.Data
	}
	settings, err := decryptConfigExport(&env, pass)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "import_failed", err.Error())
		return
	}
	// Validate scope before touching anything.
	skipped := []string{}
	for k := range settings {
		if !configKeyInScope(k) {
			skipped = append(skipped, k)
			delete(settings, k)
		}
	}
	sort.Strings(skipped)
	// Back up the current in-scope settings first (encrypted with the
	// same passphrase, kept in settings under config.backup.last).
	backup, err := encryptConfigExport(a.exportableSettings(), pass)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "import_failed", err.Error())
		return
	}
	backupRaw, _ := json.Marshal(backup)
	a.store.SetSetting("config.backup.last", string(backupRaw))
	a.store.SetSetting("config.backup.at", time.Now().UTC().Format(time.RFC3339))
	// Replace: clear in-scope keys absent from the import, then apply.
	for k := range a.exportableSettings() {
		if _, keep := settings[k]; !keep {
			a.store.SetSetting(k, "")
		}
	}
	keys := make([]string, 0, len(settings))
	for k := range settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		a.store.SetSetting(k, settings[k])
	}
	a.recordAudit(userFrom(r.Context()), "system.config.import", "",
		fmt.Sprintf("imported %d settings, skipped %d out-of-scope, backup in config.backup.last",
			len(keys), len(skipped)), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"imported_keys": keys,
		"skipped_keys":  skipped,
		"backup":        "Previous in-scope settings saved encrypted in setting config.backup.last (same passphrase).",
	}, "message": "Config imported. Branding/SSO/plugin-publisher settings now match the export."})
}

// handleSystemStore reports the active persistence backend without ever
// returning the DATABASE_URL (it contains a password).
func (a *app) handleSystemStore(w http.ResponseWriter, r *http.Request) {
	kind := storeKindV9(a.demo)
	backend := "json"
	migrations := []string{}
	note := "JSON file store (default). Set DATABASE_URL or install with --with-postgres to use PostgreSQL; switching is server-side and needs a restart."
	if kind == "postgres" {
		backend = "postgres"
		migrations = []string{"0002_stackpanel_state_jsonb"}
		note = "PostgreSQL JSONB state store v1 (single-writer). Back up with pg_dump; see docs/POSTGRES-STORE.md."
	} else if a.demo {
		backend = "demo"
		note = "Demo seed in memory; nothing is persisted."
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"backend":                 backend,
		"database_url_configured": strings.TrimSpace(getenv("DATABASE_URL")) != "",
		"migrations_applied":      migrations,
		"note":                    note,
	}})
}
