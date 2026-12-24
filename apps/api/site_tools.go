// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"archive/zip"
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// =========================================================================
// 1. Per-site MultiPHP INI Editor (.user.ini + persisted config)
// =========================================================================

type phpINIConfig struct {
	DisplayErrors    bool   `json:"display_errors"`
	MaxInputVars     int    `json:"max_input_vars"`
	DateTimezone     string `json:"date_timezone"`
	ShortOpenTag     bool   `json:"short_open_tag"`
	AllowURLFopen    bool   `json:"allow_url_fopen"`
	CustomDirectives string `json:"custom_directives"`
}

func defaultPHPINI() phpINIConfig {
	return phpINIConfig{
		DisplayErrors: false,
		MaxInputVars:  3000,
		DateTimezone:  "UTC",
		ShortOpenTag:  false,
		AllowURLFopen: true,
	}
}

func (a *app) loadPHPINI(siteID string) phpINIConfig {
	cfg := defaultPHPINI()
	raw := a.store.Setting("site_php_ini:" + siteID)
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	return cfg
}

var safeINITimezone = regexp.MustCompile(`^[A-Za-z0-9_/+.-]{1,64}$`)
var safeINIKey = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9._]{0,63}$`)

// sanitizeCustomDirectives keeps only well-formed directives and drops ones
// that would let .user.ini override open_basedir/disable_functions/extension.
func sanitizeCustomDirectives(raw string) string {
	var kept []string
	for _, rawLine := range strings.Split(raw, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.TrimSpace(parts[0])
		v := strings.TrimSpace(parts[1])
		if !safeINIKey.MatchString(k) || strings.ContainsAny(v, "\r\n") {
			continue
		}
		// Never allow overriding open_basedir or disable_functions from .user.ini
		lk := strings.ToLower(k)
		if lk == "open_basedir" || lk == "disable_functions" || lk == "extension" || lk == "zend_extension" {
			continue
		}
		kept = append(kept, k+" = "+v)
	}
	return strings.Join(kept, "\n")
}

func renderUserINI(cfg phpINIConfig) string {
	boolVal := func(b bool) string {
		if b {
			return "On"
		}
		return "Off"
	}
	var b strings.Builder
	b.WriteString("; Managed by StackPanel MultiPHP INI Editor\n")
	b.WriteString("display_errors = " + boolVal(cfg.DisplayErrors) + "\n")
	b.WriteString(fmt.Sprintf("max_input_vars = %d\n", cfg.MaxInputVars))
	if cfg.DateTimezone != "" {
		b.WriteString("date.timezone = \"" + cfg.DateTimezone + "\"\n")
	}
	b.WriteString("short_open_tag = " + boolVal(cfg.ShortOpenTag) + "\n")
	b.WriteString("allow_url_fopen = " + boolVal(cfg.AllowURLFopen) + "\n")
	for _, line := range strings.Split(sanitizeCustomDirectives(cfg.CustomDirectives), "\n") {
		if line != "" {
			b.WriteString(line + "\n")
		}
	}
	return b.String()
}

func (a *app) handleGetPHPINI(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	cfg := a.loadPHPINI(site.ID)
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg, "preview": renderUserINI(cfg)})
}

func (a *app) handleSavePHPINI(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var cfg phpINIConfig
	if !decodeJSON(w, r, &cfg) {
		return
	}
	if cfg.MaxInputVars < 100 || cfg.MaxInputVars > 100000 {
		writeError(w, r, http.StatusBadRequest, "validation", "max_input_vars must be between 100 and 100000")
		return
	}
	cfg.DateTimezone = strings.TrimSpace(cfg.DateTimezone)
	if cfg.DateTimezone != "" && !safeINITimezone.MatchString(cfg.DateTimezone) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid timezone (example: UTC, Asia/Manila, America/New_York)")
		return
	}
	if len(cfg.CustomDirectives) > 8192 {
		writeError(w, r, http.StatusBadRequest, "validation", "Custom directives too large (max 8 KB)")
		return
	}
	cfg.CustomDirectives = sanitizeCustomDirectives(cfg.CustomDirectives)
	raw, _ := json.Marshal(cfg)
	a.store.SetSetting("site_php_ini:"+site.ID, string(raw))
	iniText := renderUserINI(cfg)
	if a.prov != nil {
		doc := a.prov.docRoot(site.Domain)
		if err := os.MkdirAll(doc, 0o755); err == nil {
			target := filepath.Join(doc, ".user.ini")
			if err := os.WriteFile(target, []byte(iniText), 0o644); err != nil {
				writeError(w, r, http.StatusBadGateway, "write_failed", err.Error())
				return
			}
			a.prov.chownWeb(target)
		}
	}
	a.recordAudit(actor, "website.php_ini.update", site.Domain, fmt.Sprintf("max_input_vars=%d tz=%s", cfg.MaxInputVars, cfg.DateTimezone), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": cfg, "preview": iniText})
}

// =========================================================================
// 2. Website Controls & Security
//    Directory Privacy, Custom Error Pages, IP Blocker, Hotlink, Autoindex,
//    Maintenance Mode
// =========================================================================

type dirPrivacyUser struct {
	Username string `json:"username"`
	Hash     string `json:"hash,omitempty"`
}

type dirPrivacyRule struct {
	ID    string           `json:"id"`
	Path  string           `json:"path"`  // relative path inside docroot, e.g. "admin"
	Label string           `json:"label"` // auth_basic realm
	Users []dirPrivacyUser `json:"users"`
}

type siteControls struct {
	DirectoryPrivacy []dirPrivacyRule  `json:"directory_privacy"`
	ErrorPages       map[string]string `json:"error_pages"` // "403", "404", "500", "503" -> HTML
	BlockedIPs       []string          `json:"blocked_ips"`
	HotlinkEnabled   bool              `json:"hotlink_enabled"`
	HotlinkAllowed   []string          `json:"hotlink_allowed"`
	HotlinkExts      string            `json:"hotlink_exts"`
	Autoindex        bool              `json:"autoindex"`
	MaintenanceMode  bool              `json:"maintenance_mode"`
	MaintenanceMsg   string            `json:"maintenance_msg"`
}

func defaultSiteControls() siteControls {
	return siteControls{
		DirectoryPrivacy: []dirPrivacyRule{},
		ErrorPages:       map[string]string{},
		BlockedIPs:       []string{},
		HotlinkAllowed:   []string{},
		HotlinkExts:      "jpg,jpeg,png,gif,webp,svg,mp4,pdf",
		MaintenanceMsg:   "We are currently performing scheduled maintenance. Please check back shortly.",
	}
}

func (a *app) loadSiteControls(siteID string) siteControls {
	c := defaultSiteControls()
	raw := a.store.Setting("site_controls:" + siteID)
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &c)
	}
	if c.DirectoryPrivacy == nil {
		c.DirectoryPrivacy = []dirPrivacyRule{}
	}
	if c.ErrorPages == nil {
		c.ErrorPages = map[string]string{}
	}
	if c.BlockedIPs == nil {
		c.BlockedIPs = []string{}
	}
	if c.HotlinkAllowed == nil {
		c.HotlinkAllowed = []string{}
	}
	if c.HotlinkExts == "" {
		c.HotlinkExts = "jpg,jpeg,png,gif,webp,svg,mp4,pdf"
	}
	return c
}

func (a *app) saveSiteControls(siteID string, c siteControls) {
	raw, _ := json.Marshal(c)
	a.store.SetSetting("site_controls:"+siteID, string(raw))
}

// htpasswdHash encodes password with bcrypt ($2a$), natively supported by Nginx auth_basic.
func htpasswdHash(password string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

var safeHtUser = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
var safeExtToken = regexp.MustCompile(`^[a-z0-9]{1,8}$`)

func validIPOrCIDR(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	if ip := net.ParseIP(s); ip != nil {
		return true
	}
	_, _, err := net.ParseCIDR(s)
	return err == nil
}

func sanitizeNginxQuote(s string) string {
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, `"`, "'")
	return strings.TrimSpace(s)
}

func (a *app) applySiteControlsToDisk(ctx context.Context, domain string, c siteControls) error {
	if a.prov == nil {
		return nil
	}
	siteDir := a.prov.siteDir(domain)
	doc := a.prov.docRoot(domain)
	if err := os.MkdirAll(siteDir, 0o755); err != nil {
		return err
	}
	errDir := filepath.Join(siteDir, "error-pages")
	authDir := filepath.Join(siteDir, "htpasswd")
	_ = os.MkdirAll(errDir, 0o755)
	_ = os.MkdirAll(authDir, 0o750)

	var conf strings.Builder
	conf.WriteString("# Managed by StackPanel — Website Controls & Security\n")

	// 1. Maintenance mode
	if c.MaintenanceMode {
		msg := strings.TrimSpace(c.MaintenanceMsg)
		if msg == "" {
			msg = "We are currently performing scheduled maintenance. Please check back shortly."
		}
		maintHTML := fmt.Sprintf(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Maintenance — %s</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#fafafa;color:#171717;padding:24px}.card{max-width:480px;background:#fff;border:1px solid #e5e5e5;border-radius:12px;padding:32px;text-align:center}h1{margin:0 0 12px;font-size:20px}p{margin:0;color:#666;line-height:1.6;font-size:14px}</style></head><body><div class="card"><h1>Maintenance in progress</h1><p>%s</p></div></body></html>`,
			htmlEscape(domain), htmlEscape(msg))
		_ = os.WriteFile(filepath.Join(errDir, "maintenance.html"), []byte(maintHTML), 0o644)
		conf.WriteString("error_page 503 /__stack_maintenance.html;\n")
		conf.WriteString(fmt.Sprintf("location = /__stack_maintenance.html { alias %s/maintenance.html; internal; }\n", errDir))
		conf.WriteString("if ($request_uri != /__stack_maintenance.html) { return 503; }\n")
	}

	// 2. IP Blocker
	for _, ip := range c.BlockedIPs {
		if validIPOrCIDR(ip) {
			conf.WriteString(fmt.Sprintf("deny %s;\n", strings.TrimSpace(ip)))
		}
	}

	// 3. Autoindex (directory listing)
	if c.Autoindex {
		conf.WriteString("autoindex on;\nautoindex_exact_size off;\nautoindex_localtime on;\n")
	} else {
		conf.WriteString("autoindex off;\n")
	}

	// 4. Custom Error Pages
	for _, code := range []string{"403", "404", "500", "503"} {
		html := strings.TrimSpace(c.ErrorPages[code])
		if html == "" || (code == "503" && c.MaintenanceMode) {
			continue
		}
		file := filepath.Join(errDir, code+".html")
		_ = os.WriteFile(file, []byte(html), 0o644)
		conf.WriteString(fmt.Sprintf("error_page %s /__stack_err_%s.html;\n", code, code))
		conf.WriteString(fmt.Sprintf("location = /__stack_err_%s.html { alias %s; internal; }\n", code, file))
	}

	// 5. Directory Privacy (auth_basic)
	for i, rule := range c.DirectoryPrivacy {
		rel := cleanRel(rule.Path)
		if rel == "" || strings.Contains(rel, "..") || len(rule.Users) == 0 {
			continue
		}
		var lines []string
		for _, u := range rule.Users {
			if safeHtUser.MatchString(u.Username) && u.Hash != "" {
				lines = append(lines, u.Username+":"+u.Hash)
			}
		}
		if len(lines) == 0 {
			continue
		}
		htFile := filepath.Join(authDir, fmt.Sprintf("rule-%d.htpasswd", i))
		_ = os.WriteFile(htFile, []byte(strings.Join(lines, "\n")+"\n"), 0o640)
		a.prov.chownWeb(htFile)
		label := sanitizeNginxQuote(rule.Label)
		if label == "" {
			label = "Protected Area"
		}
		conf.WriteString(fmt.Sprintf("location ^~ /%s {\n    auth_basic \"%s\";\n    auth_basic_user_file %s;\n    try_files $uri $uri/ /index.php?$query_string;\n}\n",
			rel, label, htFile))
	}

	// 6. Hotlink Protection
	if c.HotlinkEnabled {
		var exts []string
		for _, tok := range strings.Split(strings.ToLower(c.HotlinkExts), ",") {
			tok = strings.TrimSpace(strings.TrimPrefix(tok, "."))
			if safeExtToken.MatchString(tok) {
				exts = append(exts, tok)
			}
		}
		if len(exts) > 0 {
			refs := []string{"none", "blocked", "server_names", "*." + domain}
			for _, d := range c.HotlinkAllowed {
				d = strings.ToLower(strings.TrimSpace(d))
				if validDomain(d) {
					refs = append(refs, d, "*."+d)
				}
			}
			conf.WriteString(fmt.Sprintf("location ~* \\.(%s)$ {\n    valid_referers %s;\n    if ($invalid_referer) { return 403; }\n}\n",
				strings.Join(exts, "|"), strings.Join(refs, " ")))
		}
	}

	// Also sync WordPress .maintenance file if wp-config.php exists
	if _, err := os.Stat(filepath.Join(doc, "wp-config.php")); err == nil {
		wpMaint := filepath.Join(doc, ".maintenance")
		if c.MaintenanceMode {
			_ = os.WriteFile(wpMaint, []byte(fmt.Sprintf("<?php $upgrading = %d; ?>\n", time.Now().Unix())), 0o644)
			a.prov.chownWeb(wpMaint)
		} else {
			_ = os.Remove(wpMaint)
		}
	}

	extrasPath := filepath.Join(siteDir, "nginx-extras.conf")
	if err := os.WriteFile(extrasPath, []byte(conf.String()), 0o644); err != nil {
		return err
	}
	return a.prov.reloadNginx(ctx)
}

func htmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
	return r.Replace(s)
}

func sanitizeControlsForResponse(c siteControls) siteControls {
	out := c
	out.DirectoryPrivacy = make([]dirPrivacyRule, len(c.DirectoryPrivacy))
	for i, rule := range c.DirectoryPrivacy {
		cp := rule
		cp.Users = make([]dirPrivacyUser, len(rule.Users))
		for j, u := range rule.Users {
			cp.Users[j] = dirPrivacyUser{Username: u.Username} // never return hash
		}
		out.DirectoryPrivacy[i] = cp
	}
	return out
}

func (a *app) handleGetSiteControls(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	c := a.loadSiteControls(site.ID)
	writeJSON(w, http.StatusOK, map[string]any{"data": sanitizeControlsForResponse(c)})
}

func (a *app) handleSaveSiteControls(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		ErrorPages      map[string]string `json:"error_pages"`
		BlockedIPs      []string          `json:"blocked_ips"`
		HotlinkEnabled  bool              `json:"hotlink_enabled"`
		HotlinkAllowed  []string          `json:"hotlink_allowed"`
		HotlinkExts     string            `json:"hotlink_exts"`
		Autoindex       bool              `json:"autoindex"`
		MaintenanceMode bool              `json:"maintenance_mode"`
		MaintenanceMsg  string            `json:"maintenance_msg"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cur := a.loadSiteControls(site.ID)

	// Validate blocked IPs
	cleanIPs := make([]string, 0, len(body.BlockedIPs))
	for _, raw := range body.BlockedIPs {
		ip := strings.TrimSpace(raw)
		if ip == "" {
			continue
		}
		if !validIPOrCIDR(ip) {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid IP or CIDR: "+ip)
			return
		}
		cleanIPs = append(cleanIPs, ip)
	}
	cur.BlockedIPs = cleanIPs

	// Validate error pages
	cleanErr := map[string]string{}
	for _, code := range []string{"403", "404", "500", "503"} {
		if html := strings.TrimSpace(body.ErrorPages[code]); html != "" {
			if len(html) > 65536 {
				writeError(w, r, http.StatusBadRequest, "validation", "Error page "+code+" exceeds 64 KB")
				return
			}
			cleanErr[code] = html
		}
	}
	cur.ErrorPages = cleanErr

	// Validate hotlink allowed domains
	cleanAllowed := make([]string, 0, len(body.HotlinkAllowed))
	for _, raw := range body.HotlinkAllowed {
		d := strings.ToLower(strings.TrimSpace(raw))
		if d == "" {
			continue
		}
		if !validDomain(d) {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid allowed domain: "+d)
			return
		}
		cleanAllowed = append(cleanAllowed, d)
	}
	cur.HotlinkEnabled = body.HotlinkEnabled
	cur.HotlinkAllowed = cleanAllowed
	if strings.TrimSpace(body.HotlinkExts) != "" {
		cur.HotlinkExts = strings.TrimSpace(body.HotlinkExts)
	}
	cur.Autoindex = body.Autoindex
	cur.MaintenanceMode = body.MaintenanceMode
	if strings.TrimSpace(body.MaintenanceMsg) != "" {
		cur.MaintenanceMsg = strings.TrimSpace(body.MaintenanceMsg)
	}

	if err := a.applySiteControlsToDisk(r.Context(), site.Domain, cur); err != nil {
		writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
		return
	}
	a.saveSiteControls(site.ID, cur)
	a.recordAudit(actor, "website.controls.update", site.Domain,
		fmt.Sprintf("blocked_ips=%d hotlink=%v autoindex=%v maint=%v", len(cur.BlockedIPs), cur.HotlinkEnabled, cur.Autoindex, cur.MaintenanceMode), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": sanitizeControlsForResponse(cur)})
}

func (a *app) handleAddDirPrivacy(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Path     string `json:"path"`
		Label    string `json:"label"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	rel := cleanRel(body.Path)
	if rel == "" || strings.Contains(body.Path, "..") {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a relative folder path like admin or private")
		return
	}
	if !safeHtUser.MatchString(body.Username) {
		writeError(w, r, http.StatusBadRequest, "validation", "Username must be 1–64 letters, numbers, ., _, or -")
		return
	}
	if len(body.Password) < 4 {
		writeError(w, r, http.StatusBadRequest, "validation", "Password must be at least 4 characters")
		return
	}
	cur := a.loadSiteControls(site.ID)
	hash, err := htpasswdHash(body.Password)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "hash_failed", "Could not hash password")
		return
	}
	found := false
	for i := range cur.DirectoryPrivacy {
		if cur.DirectoryPrivacy[i].Path == rel {
			found = true
			if strings.TrimSpace(body.Label) != "" {
				cur.DirectoryPrivacy[i].Label = strings.TrimSpace(body.Label)
			}
			replaced := false
			for j := range cur.DirectoryPrivacy[i].Users {
				if cur.DirectoryPrivacy[i].Users[j].Username == body.Username {
					cur.DirectoryPrivacy[i].Users[j].Hash = hash
					replaced = true
				}
			}
			if !replaced {
				cur.DirectoryPrivacy[i].Users = append(cur.DirectoryPrivacy[i].Users, dirPrivacyUser{Username: body.Username, Hash: hash})
			}
			break
		}
	}
	if !found {
		label := strings.TrimSpace(body.Label)
		if label == "" {
			label = "Protected Area"
		}
		cur.DirectoryPrivacy = append(cur.DirectoryPrivacy, dirPrivacyRule{
			ID:    newID("dp"),
			Path:  rel,
			Label: label,
			Users: []dirPrivacyUser{{Username: body.Username, Hash: hash}},
		})
	}
	if err := a.applySiteControlsToDisk(r.Context(), site.Domain, cur); err != nil {
		writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
		return
	}
	a.saveSiteControls(site.ID, cur)
	a.recordAudit(actor, "website.dir_privacy.add", site.Domain, "/"+rel+" user="+body.Username, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "data": sanitizeControlsForResponse(cur)})
}

func (a *app) handleDeleteDirPrivacy(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	ruleID := r.PathValue("ruleId")
	cur := a.loadSiteControls(site.ID)
	next := make([]dirPrivacyRule, 0, len(cur.DirectoryPrivacy))
	removed := false
	for _, rule := range cur.DirectoryPrivacy {
		if rule.ID == ruleID {
			removed = true
			continue
		}
		next = append(next, rule)
	}
	if !removed {
		writeError(w, r, http.StatusNotFound, "not_found", "Directory privacy rule not found")
		return
	}
	cur.DirectoryPrivacy = next
	if err := a.applySiteControlsToDisk(r.Context(), site.Domain, cur); err != nil {
		writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
		return
	}
	a.saveSiteControls(site.ID, cur)
	a.recordAudit(actor, "website.dir_privacy.delete", site.Domain, ruleID, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": sanitizeControlsForResponse(cur)})
}

func (a *app) handleToggleMaintenance(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Enabled bool   `json:"enabled"`
		Message string `json:"message"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cur := a.loadSiteControls(site.ID)
	cur.MaintenanceMode = body.Enabled
	if strings.TrimSpace(body.Message) != "" {
		cur.MaintenanceMsg = strings.TrimSpace(body.Message)
	}
	if err := a.applySiteControlsToDisk(r.Context(), site.Domain, cur); err != nil {
		writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
		return
	}
	a.saveSiteControls(site.ID, cur)
	a.recordAudit(actor, "website.maintenance.toggle", site.Domain, fmt.Sprintf("enabled=%v", body.Enabled), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "maintenance_mode": cur.MaintenanceMode, "maintenance_msg": cur.MaintenanceMsg})
}

// =========================================================================
// 3. Disk Usage Visualizer & Visitors / Traffic Analytics
// =========================================================================

type diskFolderEntry struct {
	Name  string  `json:"name"`
	Path  string  `json:"path"`
	Bytes int64   `json:"bytes"`
	Files int     `json:"files"`
	Pct   float64 `json:"pct"`
}

func (a *app) handleDiskUsageBreakdown(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	if a.prov == nil {
		demo := []diskFolderEntry{
			{Name: "public_html/wp-content/uploads", Path: "wp-content/uploads", Bytes: 28 * 1024 * 1024, Files: 142, Pct: 62.2},
			{Name: "public_html/wp-content/plugins", Path: "wp-content/plugins", Bytes: 9 * 1024 * 1024, Files: 410, Pct: 20.0},
			{Name: "public_html/wp-includes", Path: "wp-includes", Bytes: 5 * 1024 * 1024, Files: 320, Pct: 11.1},
			{Name: "logs", Path: "logs", Bytes: 2 * 1024 * 1024, Files: 4, Pct: 4.4},
			{Name: "(root files)", Path: "", Bytes: 1 * 1024 * 1024, Files: 12, Pct: 2.3},
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"domain": site.Domain, "total_bytes": int64(45 * 1024 * 1024), "total_files": 888, "folders": demo,
		}})
		return
	}

	doc := a.prov.docRoot(site.Domain)
	logsDir := filepath.Join(a.prov.siteDir(site.Domain), "logs")
	buckets := map[string]*diskFolderEntry{}
	var totalBytes int64
	totalFiles := 0

	addBucket := func(key, label string, sz int64) {
		b, ok := buckets[key]
		if !ok {
			b = &diskFolderEntry{Name: label, Path: key}
			buckets[key] = b
		}
		b.Bytes += sz
		b.Files++
		totalBytes += sz
		totalFiles++
	}

	_ = filepath.Walk(doc, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		rel, rErr := filepath.Rel(doc, p)
		if rErr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		parts := strings.Split(rel, "/")
		if len(parts) == 1 {
			addBucket("", "(public_html root files)", info.Size())
		} else {
			top := parts[0]
			addBucket(top, "public_html/"+top, info.Size())
		}
		return nil
	})

	_ = filepath.Walk(logsDir, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		addBucket("__logs", "Server Logs (access + error)", info.Size())
		return nil
	})

	folders := make([]diskFolderEntry, 0, len(buckets))
	for _, b := range buckets {
		if totalBytes > 0 {
			b.Pct = float64(int((float64(b.Bytes)/float64(totalBytes))*1000)) / 10.0
		}
		folders = append(folders, *b)
	}
	sort.Slice(folders, func(i, j int) bool { return folders[i].Bytes > folders[j].Bytes })

	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"domain": site.Domain, "total_bytes": totalBytes, "total_files": totalFiles, "folders": folders,
	}})
}

type analyticsHit struct {
	IP     string `json:"ip"`
	Time   string `json:"time"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Status int    `json:"status"`
	Bytes  int64  `json:"bytes"`
}

type analyticsBucket struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
}

type websiteAnalytics struct {
	Domain         string            `json:"domain"`
	TotalRequests  int               `json:"total_requests"`
	UniqueVisitors int               `json:"unique_visitors"`
	TotalBytes     int64             `json:"total_bytes"`
	Status2xx      int               `json:"status_2xx"`
	Status3xx      int               `json:"status_3xx"`
	Status4xx      int               `json:"status_4xx"`
	Status5xx      int               `json:"status_5xx"`
	TopPaths       []analyticsBucket `json:"top_paths"`
	TopIPs         []analyticsBucket `json:"top_ips"`
	Recent         []analyticsHit    `json:"recent"`
}

var nginxCombinedRe = regexp.MustCompile(`^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) (\d+)`)

func parseNginxAccessLog(domain string, r io.Reader) websiteAnalytics {
	out := websiteAnalytics{
		Domain:   domain,
		TopPaths: []analyticsBucket{},
		TopIPs:   []analyticsBucket{},
		Recent:   []analyticsHit{},
	}
	ipCounts := map[string]int{}
	pathCounts := map[string]int{}
	var recent []analyticsHit

	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 512*1024)
	for sc.Scan() {
		m := nginxCombinedRe.FindStringSubmatch(sc.Text())
		if len(m) < 7 {
			continue
		}
		ip := m[1]
		ts := m[2]
		method := m[3]
		reqPath := m[4]
		if q := strings.IndexByte(reqPath, '?'); q >= 0 {
			reqPath = reqPath[:q]
		}
		status, _ := strconv.Atoi(m[5])
		nbytes, _ := strconv.ParseInt(m[6], 10, 64)

		out.TotalRequests++
		out.TotalBytes += nbytes
		ipCounts[ip]++
		pathCounts[reqPath]++
		switch {
		case status >= 200 && status < 300:
			out.Status2xx++
		case status >= 300 && status < 400:
			out.Status3xx++
		case status >= 400 && status < 500:
			out.Status4xx++
		case status >= 500:
			out.Status5xx++
		}
		recent = append(recent, analyticsHit{IP: ip, Time: ts, Method: method, Path: reqPath, Status: status, Bytes: nbytes})
		if len(recent) > 40 {
			recent = recent[len(recent)-40:]
		}
	}
	out.UniqueVisitors = len(ipCounts)
	out.TopPaths = topBuckets(pathCounts, 10)
	out.TopIPs = topBuckets(ipCounts, 10)
	// Reverse recent so newest first
	for i := len(recent) - 1; i >= 0; i-- {
		out.Recent = append(out.Recent, recent[i])
	}
	return out
}

func topBuckets(m map[string]int, limit int) []analyticsBucket {
	list := make([]analyticsBucket, 0, len(m))
	for k, v := range m {
		list = append(list, analyticsBucket{Key: k, Count: v})
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Count == list[j].Count {
			return list[i].Key < list[j].Key
		}
		return list[i].Count > list[j].Count
	})
	if len(list) > limit {
		list = list[:limit]
	}
	return list
}

func (a *app) handleWebsiteAnalytics(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	if a.prov == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": websiteAnalytics{
			Domain: site.Domain, TotalRequests: 1284, UniqueVisitors: 312, TotalBytes: 42 * 1024 * 1024,
			Status2xx: 1180, Status3xx: 64, Status4xx: 36, Status5xx: 4,
			TopPaths: []analyticsBucket{{Key: "/", Count: 610}, {Key: "/about", Count: 190}, {Key: "/assets/app.css", Count: 155}},
			TopIPs:   []analyticsBucket{{Key: "203.0.113.10", Count: 84}, {Key: "198.51.100.42", Count: 51}},
			Recent:   []analyticsHit{{IP: "203.0.113.10", Time: time.Now().UTC().Format("02/Jan/2006:15:04:05 +0000"), Method: "GET", Path: "/", Status: 200, Bytes: 4820}},
		}})
		return
	}
	logPath := filepath.Join(a.prov.siteDir(site.Domain), "logs", "access.log")
	f, err := os.Open(logPath)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": websiteAnalytics{
			Domain: site.Domain, TopPaths: []analyticsBucket{}, TopIPs: []analyticsBucket{}, Recent: []analyticsHit{},
		}})
		return
	}
	defer f.Close()
	// Read at most last 4 MiB for snappy response
	if st, err := f.Stat(); err == nil && st.Size() > 4<<20 {
		_, _ = f.Seek(st.Size()-(4<<20), io.SeekStart)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": parseNginxAccessLog(site.Domain, f)})
}

// =========================================================================
// 4. Customer Git Version Control + Auto-Deploy Webhook
// =========================================================================

type siteGitConfig struct {
	SiteID       string `json:"site_id"`
	Domain       string `json:"domain"`
	RepoURL      string `json:"repo_url"`
	Branch       string `json:"branch"`
	Subfolder    string `json:"subfolder"`
	WebhookToken string `json:"webhook_token"`
	LastDeployAt string `json:"last_deploy_at,omitempty"`
	LastStatus   string `json:"last_status,omitempty"`
	LastOutput   string `json:"last_output,omitempty"`
}

var safeGitBranch = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,80}$`)

func validGitRepoURL(u string) bool {
	u = strings.TrimSpace(u)
	if u == "" || len(u) > 512 || strings.ContainsAny(u, " \t\r\n;|&$`'\"") {
		return false
	}
	return strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "git@")
}

func randomHexToken(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (a *app) loadSiteGit(siteID string) (siteGitConfig, bool) {
	raw := a.store.Setting("site_git:" + siteID)
	if raw == "" {
		return siteGitConfig{}, false
	}
	var cfg siteGitConfig
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return siteGitConfig{}, false
	}
	return cfg, true
}

func (a *app) saveSiteGit(siteID string, cfg siteGitConfig) {
	raw, _ := json.Marshal(cfg)
	a.store.SetSetting("site_git:"+siteID, string(raw))
}

func (a *app) handleGetSiteGit(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	cfg, exists := a.loadSiteGit(site.ID)
	if !exists {
		writeJSON(w, http.StatusOK, map[string]any{"data": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg})
}

func (a *app) handleSaveSiteGit(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		RepoURL   string `json:"repo_url"`
		Branch    string `json:"branch"`
		Subfolder string `json:"subfolder"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if !validGitRepoURL(body.RepoURL) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid https:// or git@ repository URL")
		return
	}
	branch := strings.TrimSpace(body.Branch)
	if branch == "" {
		branch = "main"
	}
	if !safeGitBranch.MatchString(branch) || strings.Contains(branch, "..") {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid branch name")
		return
	}
	sub := cleanRel(body.Subfolder)
	if strings.Contains(body.Subfolder, "..") {
		writeError(w, r, http.StatusBadRequest, "validation", "Subfolder must stay inside public_html")
		return
	}
	existing, exists := a.loadSiteGit(site.ID)
	token := existing.WebhookToken
	if !exists || token == "" {
		token = randomHexToken(20)
	}
	cfg := siteGitConfig{
		SiteID:       site.ID,
		Domain:       site.Domain,
		RepoURL:      strings.TrimSpace(body.RepoURL),
		Branch:       branch,
		Subfolder:    sub,
		WebhookToken: token,
		LastDeployAt: existing.LastDeployAt,
		LastStatus:   existing.LastStatus,
		LastOutput:   existing.LastOutput,
	}
	a.saveSiteGit(site.ID, cfg)
	a.store.SetSetting("git_webhook:"+token, site.ID)
	a.recordAudit(actor, "website.git.configure", site.Domain, cfg.RepoURL+"@"+cfg.Branch, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": cfg})
}

func (a *app) handleDeleteSiteGit(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	if cfg, exists := a.loadSiteGit(site.ID); exists && cfg.WebhookToken != "" {
		a.store.SetSetting("git_webhook:"+cfg.WebhookToken, "")
	}
	a.store.SetSetting("site_git:"+site.ID, "")
	a.recordAudit(actor, "website.git.disconnect", site.Domain, "", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *app) runSiteGitDeploy(ctx context.Context, site Website, cfg siteGitConfig) (siteGitConfig, error) {
	cfg.LastDeployAt = time.Now().UTC().Format(time.RFC3339)
	if a.prov == nil {
		cfg.LastStatus = "succeeded"
		cfg.LastOutput = fmt.Sprintf("[demo mode] Simulated git pull %s (%s)", cfg.RepoURL, cfg.Branch)
		a.saveSiteGit(site.ID, cfg)
		return cfg, nil
	}
	targetDir := a.prov.docRoot(site.Domain)
	if cfg.Subfolder != "" {
		var err error
		targetDir, err = a.prov.resolveInDocRoot(site.Domain, cfg.Subfolder)
		if err != nil {
			cfg.LastStatus = "failed"
			cfg.LastOutput = err.Error()
			a.saveSiteGit(site.ID, cfg)
			return cfg, err
		}
		_ = os.MkdirAll(targetDir, 0o755)
	}
	runCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()

	var cmd *exec.Cmd
	if _, err := os.Stat(filepath.Join(targetDir, ".git")); err == nil {
		cmd = exec.CommandContext(runCtx, "git", "-C", targetDir, "pull", "--ff-only", "origin", cfg.Branch)
	} else {
		cmd = exec.CommandContext(runCtx, "git", "clone", "--depth", "1", "--branch", cfg.Branch, cfg.RepoURL, targetDir)
	}
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	outStr := strings.TrimSpace(string(out))
	if len(outStr) > 8192 {
		outStr = outStr[len(outStr)-8192:]
	}
	if err != nil {
		cfg.LastStatus = "failed"
		cfg.LastOutput = outStr
		if cfg.LastOutput == "" {
			cfg.LastOutput = err.Error()
		}
		a.saveSiteGit(site.ID, cfg)
		return cfg, fmt.Errorf("git deploy failed: %s", cfg.LastOutput)
	}
	a.prov.chownWeb(targetDir)
	cfg.LastStatus = "succeeded"
	if outStr == "" {
		outStr = "Already up to date."
	}
	cfg.LastOutput = outStr
	a.saveSiteGit(site.ID, cfg)
	return cfg, nil
}

func (a *app) handleDeploySiteGit(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	cfg, exists := a.loadSiteGit(site.ID)
	if !exists {
		writeError(w, r, http.StatusNotFound, "not_found", "Connect a Git repository first")
		return
	}
	updated, err := a.runSiteGitDeploy(r.Context(), *site, cfg)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error(), "data": updated})
		return
	}
	a.recordAudit(actor, "website.git.deploy", site.Domain, updated.Branch, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": updated})
}

func (a *app) handleGitWebhook(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(r.PathValue("token"))
	if len(token) < 16 {
		writeError(w, r, http.StatusNotFound, "not_found", "Unknown webhook")
		return
	}
	siteID := a.store.Setting("git_webhook:" + token)
	if siteID == "" {
		writeError(w, r, http.StatusNotFound, "not_found", "Unknown webhook")
		return
	}
	site, ok := a.store.Website(siteID)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Website not found")
		return
	}
	cfg, exists := a.loadSiteGit(site.ID)
	if !exists || subtle.ConstantTimeCompare([]byte(cfg.WebhookToken), []byte(token)) != 1 {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Invalid webhook token")
		return
	}
	updated, err := a.runSiteGitDeploy(r.Context(), *site, cfg)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error(), "data": updated})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": updated})
}

// =========================================================================
// 5. In-Browser Terminal / Command Runner (jailed to site docroot)
// =========================================================================

var terminalAllowedBinaries = map[string]string{
	"ls":       "ls",
	"pwd":      "pwd",
	"php":      "php",
	"composer": "composer",
	"wp":       "wp",
	"npm":      "npm",
	"npx":      "npx",
	"node":     "node",
	"git":      "git",
	"cat":      "cat",
	"head":     "head",
	"tail":     "tail",
	"find":     "find",
	"wc":       "wc",
	"du":       "du",
	"stat":     "stat",
	"mkdir":    "mkdir",
	"touch":    "touch",
	"cp":       "cp",
	"mv":       "mv",
	"echo":     "echo",
	"whoami":   "whoami",
	"date":     "date",
}

func (a *app) handleSiteTerminal(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Command string `json:"command"`
		Cwd     string `json:"cwd"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cmdline := strings.TrimSpace(body.Command)
	if cmdline == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "Command is required")
		return
	}
	if len(cmdline) > 1024 {
		writeError(w, r, http.StatusBadRequest, "validation", "Command too long")
		return
	}
	cwdRel := cleanRel(body.Cwd)
	if strings.Contains(body.Cwd, "..") {
		cwdRel = ""
	}

	// Built-in `cd` handling to track relative working directory safely
	if cmdline == "cd" || strings.HasPrefix(cmdline, "cd ") {
		arg := strings.TrimSpace(strings.TrimPrefix(cmdline, "cd"))
		nextRel := ""
		if arg == "" || arg == "~" || arg == "/" {
			nextRel = ""
		} else {
			joined := filepath.ToSlash(filepath.Clean(joinRel(cwdRel, arg)))
			if joined == "." || joined == "/" {
				nextRel = ""
			} else if strings.HasPrefix(joined, "..") {
				writeError(w, r, http.StatusBadRequest, "validation", "Cannot cd outside website public_html")
				return
			} else {
				nextRel = joined
			}
		}
		if a.prov != nil {
			target, err := a.prov.resolveInDocRoot(site.Domain, nextRel)
			if err != nil {
				writeError(w, r, http.StatusBadRequest, "validation", "Directory not found")
				return
			}
			if st, err := os.Stat(target); err != nil || !st.IsDir() {
				writeError(w, r, http.StatusBadRequest, "validation", "Not a directory: "+arg)
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"cwd": nextRel, "exit_code": 0, "output": "",
		}})
		return
	}

	// Security: allow only static allowlisted dev-tool binaries with no shell
	// chaining or metacharacters. Never invoke /bin/sh -c on user input.
	if strings.ContainsAny(cmdline, ";|&`$><\r\n") {
		writeError(w, r, http.StatusForbidden, "forbidden", "Shell chaining and redirection are not allowed. Run a single command like 'php -v', 'composer install', or 'git status'.")
		return
	}
	fields := strings.Fields(cmdline)
	if len(fields) == 0 {
		writeError(w, r, http.StatusBadRequest, "validation", "Command is required")
		return
	}
	binName, allowed := terminalAllowedBinaries[fields[0]]
	if !allowed {
		writeError(w, r, http.StatusForbidden, "forbidden", fmt.Sprintf("Command %q is not allowed. Allowed: php, composer, wp, node, npm, npx, git, ls, cat, head, tail, du, find, mkdir, cp, mv.", fields[0]))
		return
	}
	if actor.Role != RoleSuperAdmin {
		for _, arg := range fields[1:] {
			if strings.Contains(arg, "..") || strings.HasPrefix(arg, "/etc") || strings.HasPrefix(arg, "/root") || strings.HasPrefix(arg, "/var/lib") {
				writeError(w, r, http.StatusForbidden, "forbidden", "Path outside website root is not allowed")
				return
			}
		}
	}

	if a.prov == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"cwd": cwdRel, "exit_code": 0,
			"output": fmt.Sprintf("[demo mode] $ %s\n(Executed in %s/public_html/%s)", cmdline, site.Domain, cwdRel),
		}})
		return
	}

	workDir, err := a.prov.resolveInDocRoot(site.Domain, cwdRel)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	runCtx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	// Resolve binary path from the static allowlist name only (never user input).
	binPath, lookErr := exec.LookPath(binName)
	if lookErr != nil {
		writeError(w, r, http.StatusBadRequest, "not_found", fmt.Sprintf("Command %q is not installed on this server", binName))
		return
	}
	cmd := exec.CommandContext(runCtx, binPath, fields[1:]...)
	cmd.Dir = workDir
	out, runErr := cmd.CombinedOutput()
	if len(out) > 65536 {
		out = append(out[:65536], []byte("\n... (output truncated at 64 KB)")...)
	}
	exitCode := 0
	if runErr != nil {
		if ee, ok := runErr.(*exec.ExitError); ok {
			exitCode = ee.ExitCode()
		} else {
			exitCode = 1
			if len(out) == 0 {
				out = []byte(runErr.Error())
			}
		}
	}
	a.recordAudit(actor, "website.terminal.exec", site.Domain, cmdline, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"cwd": cwdRel, "exit_code": exitCode, "output": string(out),
	}})
}

// =========================================================================
// 6. File Manager: Stream-download Folder as .zip
// =========================================================================

func (a *app) handleDownloadFolderZip(w http.ResponseWriter, r *http.Request) {
	web, ok := a.fileWebsite(w, r)
	if !ok {
		return
	}
	rel := cleanRel(r.URL.Query().Get("path"))
	if strings.Contains(r.URL.Query().Get("path"), "..") {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid path")
		return
	}
	if a.prov == nil {
		writeError(w, r, http.StatusServiceUnavailable, "demo_mode", "Folder zip download requires a real server install")
		return
	}
	abs, err := a.prov.resolveInDocRoot(web.Domain, rel)
	if err != nil {
		writeFileOpError(w, r, err)
		return
	}
	st, err := os.Lstat(abs)
	if err != nil || st.Mode()&os.ModeSymlink != 0 || !st.IsDir() {
		writeError(w, r, http.StatusBadRequest, "validation", "Target is not a folder")
		return
	}
	zipName := web.Domain + ".zip"
	if rel != "" {
		zipName = filepath.Base(rel) + ".zip"
	}
	zipName = strings.NewReplacer(`"`, "", "\r", "", "\n", "").Replace(zipName)

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, zipName))
	zw := zip.NewWriter(w)
	defer zw.Close()

	entries := 0
	var totalBytes int64
	_ = filepath.Walk(abs, func(p string, info os.FileInfo, walkErr error) error {
		if walkErr != nil || p == abs || info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		if entries >= fileOpMaxEntries || totalBytes >= fileOpMaxTotalBytes {
			return filepath.SkipAll
		}
		innerRel, err := filepath.Rel(abs, p)
		if err != nil {
			return nil
		}
		innerRel = filepath.ToSlash(innerRel)
		if innerRel == ".stack-trash" || strings.HasPrefix(innerRel, ".stack-trash/") {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		entries++
		if info.IsDir() {
			_, _ = zw.Create(innerRel + "/")
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return nil
		}
		hdr.Name = innerRel
		hdr.Method = zip.Deflate
		fw, err := zw.CreateHeader(hdr)
		if err != nil {
			return nil
		}
		f, err := os.Open(p)
		if err != nil {
			return nil
		}
		n, _ := io.Copy(fw, io.LimitReader(f, fileOpMaxTotalBytes-totalBytes))
		_ = f.Close()
		totalBytes += n
		return nil
	})
}

// =========================================================================
// 7. WordPress / Website Staging Clone (one-click staging.<domain>)
// =========================================================================

func (a *app) handleCreateStagingSite(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	src, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Subdomain string `json:"subdomain"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	prefix := strings.ToLower(strings.TrimSpace(body.Subdomain))
	if prefix == "" {
		prefix = "staging"
	}
	if !regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$`).MatchString(prefix) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid staging prefix (letters, numbers, hyphen)")
		return
	}
	targetDomain := prefix + "." + src.Domain
	if !validDomain(targetDomain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid staging domain: "+targetDomain)
		return
	}
	for _, existing := range a.store.Websites() {
		if strings.EqualFold(existing.Domain, targetDomain) {
			writeError(w, r, http.StatusConflict, "conflict", "Staging site "+targetDomain+" already exists")
			return
		}
	}
	if err := a.quotaCheck(src.OwnerID, "websites"); err != nil {
		writeError(w, r, http.StatusForbidden, "quota_exceeded", err.Error())
		return
	}
	if a.prov != nil {
		opts := a.siteOpts(*src, false)
		opts.Aliases = nil
		if err := a.prov.ApplySite(r.Context(), targetDomain, opts); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
		// Copy docroot files from source to staging
		srcDoc := a.prov.docRoot(src.Domain)
		dstDoc := a.prov.docRoot(targetDomain)
		_ = copyDirTree(srcDoc, dstDoc)
		a.prov.chownWeb(dstDoc)
	}
	created := a.store.CreateWebsite(Website{
		OrganizationID: src.OrganizationID,
		OwnerID:        src.OwnerID,
		ServerID:       src.ServerID,
		Domain:         targetDomain,
		Kind:           "subdomain",
		ParentID:       src.ID,
		PHPVersion:     src.PHPVersion,
		Status:         "active",
	})
	a.recordAudit(actor, "website.staging.create", targetDomain, "from="+src.Domain, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "data": created})
}

func copyDirTree(src, dst string) error {
	return filepath.Walk(src, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		rel, err := filepath.Rel(src, p)
		if err != nil || rel == "." {
			return nil
		}
		if rel == ".stack-trash" || strings.HasPrefix(rel, ".stack-trash"+string(filepath.Separator)) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, info.Mode().Perm())
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		in, err := os.Open(p)
		if err != nil {
			return nil
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm())
		if err != nil {
			return nil
		}
		_, _ = io.Copy(out, in)
		return out.Close()
	})
}
