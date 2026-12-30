// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// Self-hosted CrowdSec Shield + PHP Malware Scanner + Watchdog Admin API:
//   - GET  /api/v1/security/crowdsec/status
//   - POST /api/v1/security/crowdsec/ban
//   - POST /api/v1/security/crowdsec/unban
//   - POST /api/v1/security/crowdsec/malware-scan
//   - POST /api/v1/security/crowdsec/test-alert

type crowdsecDecisionView struct {
	ID        int64  `json:"id"`
	Value     string `json:"value"`
	Scope     string `json:"scope"`
	Type      string `json:"type"`
	Scenario  string `json:"scenario"`
	Origin    string `json:"origin"`
	Duration  string `json:"duration"`
	CreatedAt string `json:"created_at,omitempty"`
}

type crowdsecAlertView struct {
	ID             int64  `json:"id"`
	Scenario       string `json:"scenario"`
	SourceIP       string `json:"source_ip"`
	SourceCountry  string `json:"source_country,omitempty"`
	EventsCount    int    `json:"events_count"`
	DecisionsCount int    `json:"decisions_count"`
	CreatedAt      string `json:"created_at"`
}

type crowdsecBouncerView struct {
	Name      string `json:"name"`
	IPAddress string `json:"ip_address"`
	Valid     bool   `json:"valid"`
	LastPull  string `json:"last_pull"`
	Type      string `json:"type"`
	Version   string `json:"version"`
}

type crowdsecStatusResp struct {
	Installed          bool                   `json:"installed"`
	ServiceActive      bool                   `json:"service_active"`
	BouncerActive      bool                   `json:"bouncer_active"`
	ConsoleEnrolled    bool                   `json:"console_enrolled"`
	CommunityBansCount int                    `json:"community_bans_count"`
	LocalDecisions     []crowdsecDecisionView `json:"local_decisions"`
	Alerts             []crowdsecAlertView    `json:"alerts"`
	Bouncers           []crowdsecBouncerView  `json:"bouncers"`
	AcquisitionSummary string                 `json:"acquisition_summary"`
	MalwareReport      string                 `json:"malware_report"`
	MalwareClean       bool                   `json:"malware_clean"`
	WatchdogAlerts      []string               `json:"watchdog_alerts"`
	TelegramConfigured  bool                   `json:"telegram_configured"`
	TelegramChatID      string                 `json:"telegram_chat_id,omitempty"`
	TelegramTokenMasked string                 `json:"telegram_token_masked,omitempty"`
	ServerLabel         string                 `json:"server_label,omitempty"`
}

func runCmdTimeout(ctx context.Context, dur time.Duration, name string, args ...string) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, dur)
	defer cancel()
	return exec.CommandContext(cctx, name, args...).CombinedOutput()
}

func csServiceActive(name string) bool {
	out, err := exec.Command("systemctl", "is-active", name).Output()
	return err == nil && strings.TrimSpace(string(out)) == "active"
}

func isProtectedAdminIP(raw string) bool {
	s := strings.TrimSpace(raw)
	var ip net.IP
	if strings.Contains(s, "/") {
		parsedIP, _, err := net.ParseCIDR(s)
		if err != nil {
			return false
		}
		ip = parsedIP
	} else {
		ip = net.ParseIP(s)
	}
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return true
	}
	// Protect Tailscale CGNAT range 100.64.0.0/10
	_, tailscaleNet, _ := net.ParseCIDR("100.64.0.0/10")
	return tailscaleNet != nil && tailscaleNet.Contains(ip)
}

var csDurationRe = regexp.MustCompile(`^[0-9]+(m|h|d)$`)

func (a *app) handleCrowdSecStatus(w http.ResponseWriter, r *http.Request) {
	resp := crowdsecStatusResp{
		LocalDecisions: []crowdsecDecisionView{},
		Alerts:         []crowdsecAlertView{},
		Bouncers:       []crowdsecBouncerView{},
		WatchdogAlerts: []string{},
	}

	if _, err := exec.LookPath("cscli"); err == nil {
		resp.Installed = true
	}
	resp.ServiceActive = csServiceActive("crowdsec")
	resp.BouncerActive = csServiceActive("crowdsec-firewall-bouncer")

	if resp.Installed {
		// 1. Console status
		if out, err := runCmdTimeout(r.Context(), 5*time.Second, "cscli", "console", "status"); err == nil {
			low := strings.ToLower(string(out))
			if strings.Contains(low, "enrolled") && !strings.Contains(low, "not enrolled") {
				resp.ConsoleEnrolled = true
			}
		}

		// 2. Total active decisions (including CAPI community blocklist)
		if out, err := runCmdTimeout(r.Context(), 8*time.Second, "cscli", "decisions", "list", "-a", "-o", "raw"); err == nil {
			lines := strings.Split(strings.TrimSpace(string(out)), "\n")
			if len(lines) > 1 {
				resp.CommunityBansCount = len(lines) - 1
			}
		}

		// 3. Local & manual decisions (non-CAPI) for 1-click Unban
		if out, err := runCmdTimeout(r.Context(), 8*time.Second, "cscli", "decisions", "list", "-o", "json"); err == nil {
			var rawAlerts []struct {
				CreatedAt string `json:"created_at"`
				Decisions []struct {
					ID       int64  `json:"id"`
					Value    string `json:"value"`
					Scope    string `json:"scope"`
					Type     string `json:"type"`
					Scenario string `json:"scenario"`
					Origin   string `json:"origin"`
					Duration string `json:"duration"`
				} `json:"decisions"`
			}
			if json.Unmarshal(out, &rawAlerts) == nil {
				for _, al := range rawAlerts {
					for _, d := range al.Decisions {
						resp.LocalDecisions = append(resp.LocalDecisions, crowdsecDecisionView{
							ID:        d.ID,
							Value:     d.Value,
							Scope:     d.Scope,
							Type:      d.Type,
							Scenario:  d.Scenario,
							Origin:    d.Origin,
							Duration:  d.Duration,
							CreatedAt: al.CreatedAt,
						})
					}
				}
			}
		}

		// 4. Recent alerts (last 40)
		if out, err := runCmdTimeout(r.Context(), 8*time.Second, "cscli", "alerts", "list", "-l", "40", "-o", "json"); err == nil {
			var rawAlerts []struct {
				ID          int64  `json:"id"`
				Scenario    string `json:"scenario"`
				EventsCount int    `json:"events_count"`
				CreatedAt   string `json:"created_at"`
				Source      struct {
					IP string `json:"ip"`
					CN string `json:"cn"`
				} `json:"source"`
				Decisions []json.RawMessage `json:"decisions"`
			}
			if json.Unmarshal(out, &rawAlerts) == nil {
				for _, al := range rawAlerts {
					resp.Alerts = append(resp.Alerts, crowdsecAlertView{
						ID:             al.ID,
						Scenario:       al.Scenario,
						SourceIP:       al.Source.IP,
						SourceCountry:  al.Source.CN,
						EventsCount:    al.EventsCount,
						DecisionsCount: len(al.Decisions),
						CreatedAt:      al.CreatedAt,
					})
				}
			}
		}

		// 5. Bouncers
		if out, err := runCmdTimeout(r.Context(), 5*time.Second, "cscli", "bouncers", "list", "-o", "json"); err == nil {
			var rawBouncers []struct {
				Name      string `json:"name"`
				IPAddress string `json:"ip_address"`
				Revoked   bool   `json:"revoked"`
				LastPull  string `json:"last_pull"`
				Type      string `json:"type"`
				Version   string `json:"version"`
			}
			if json.Unmarshal(out, &rawBouncers) == nil {
				for _, b := range rawBouncers {
					resp.Bouncers = append(resp.Bouncers, crowdsecBouncerView{
						Name:      b.Name,
						IPAddress: b.IPAddress,
						Valid:     !b.Revoked && strings.TrimSpace(b.LastPull) != "",
						LastPull:  b.LastPull,
						Type:      b.Type,
						Version:   b.Version,
					})
				}
			}
		}

		// 6. Acquisition metrics
		if out, err := runCmdTimeout(r.Context(), 5*time.Second, "cscli", "metrics", "show", "acquisition"); err == nil {
			resp.AcquisitionSummary = strings.TrimSpace(string(out))
		}
	}

	// 7. Malware scan report
	if b, err := os.ReadFile("/var/log/stackpanel-security/malware-scan.log"); err == nil {
		txt := strings.TrimSpace(string(b))
		resp.MalwareReport = txt
		resp.MalwareClean = strings.Contains(txt, "CLEAN:")
	}

	// 8. Watchdog alerts (last 30 lines, newest first)
	if b, err := os.ReadFile("/var/log/stackpanel-security/alerts.log"); err == nil {
		lines := strings.Split(strings.TrimSpace(string(b)), "\n")
		start := 0
		if len(lines) > 30 {
			start = len(lines) - 30
		}
		for i := len(lines) - 1; i >= start; i-- {
			l := strings.TrimSpace(lines[i])
			if l != "" {
				resp.WatchdogAlerts = append(resp.WatchdogAlerts, l)
			}
		}
	}

	// 9. Telegram alert status (masked token + chat ID)
	tgTok, tgChat, tgLabel := readSecurityAlertEnv()
	resp.ServerLabel = tgLabel
	resp.TelegramChatID = tgChat
	if tgTok != "" && tgChat != "" {
		resp.TelegramConfigured = true
		if len(tgTok) > 10 {
			resp.TelegramTokenMasked = tgTok[:4] + "••••••" + tgTok[len(tgTok)-4:]
		} else {
			resp.TelegramTokenMasked = "••••••••"
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"data": resp})
}

func (a *app) handleCrowdSecBan(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		IP       string `json:"ip"`
		Duration string `json:"duration"`
		Reason   string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json", "Invalid JSON payload")
		return
	}
	target := strings.TrimSpace(body.IP)
	if !jgValidIPOrCIDR(target) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid IPv4, IPv6, or CIDR range (e.g. 203.0.113.5 or 203.0.113.0/24)")
		return
	}
	if isProtectedAdminIP(target) {
		writeError(w, r, http.StatusBadRequest, "protected_ip", "Refusing to ban loopback, private LAN, or Tailscale IP to prevent admin lockout")
		return
	}
	dur := strings.TrimSpace(body.Duration)
	if dur == "" {
		dur = "24h"
	}
	if !csDurationRe.MatchString(dur) {
		writeError(w, r, http.StatusBadRequest, "validation", "Duration must look like 1h, 24h, 7d, or 30d")
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if reason == "" {
		reason = "Manual ban via StackPanel Admin"
	}
	if len(reason) > 120 {
		reason = reason[:120]
	}

	flag := "--ip"
	if strings.Contains(target, "/") {
		flag = "--range"
	}
	out, err := runCmdTimeout(r.Context(), 10*time.Second, "cscli", "decisions", "add", flag, target, "--duration", dur, "--reason", reason)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "crowdsec_error", fmt.Sprintf("Failed to add ban: %s", strings.TrimSpace(string(out))))
		return
	}
	a.recordAudit(actor, "crowdsec.ban", target, fmt.Sprintf("Banned %s for %s (%s)", target, dur, reason), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"banned":   target,
		"duration": dur,
		"reason":   reason,
		"output":   strings.TrimSpace(string(out)),
	}})
}

func (a *app) handleCrowdSecUnban(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		IP string `json:"ip"`
		ID int64  `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json", "Invalid JSON payload")
		return
	}
	var args []string
	targetLabel := ""
	if body.ID > 0 {
		args = []string{"decisions", "delete", "--id", fmt.Sprintf("%d", body.ID)}
		targetLabel = fmt.Sprintf("id:%d", body.ID)
	} else {
		target := strings.TrimSpace(body.IP)
		if !jgValidIPOrCIDR(target) {
			writeError(w, r, http.StatusBadRequest, "validation", "Provide a valid IP/CIDR or decision ID to unban")
			return
		}
		flag := "--ip"
		if strings.Contains(target, "/") {
			flag = "--range"
		}
		args = []string{"decisions", "delete", flag, target}
		targetLabel = target
	}

	out, err := runCmdTimeout(r.Context(), 10*time.Second, "cscli", args...)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "crowdsec_error", fmt.Sprintf("Failed to unban: %s", strings.TrimSpace(string(out))))
		return
	}
	a.recordAudit(actor, "crowdsec.unban", targetLabel, "Unbanned via StackPanel Admin", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"unbanned": targetLabel,
		"output":   strings.TrimSpace(string(out)),
	}})
}

func (a *app) handleCrowdSecMalwareScan(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	out, err := runCmdTimeout(r.Context(), 60*time.Second, "/usr/local/sbin/stackpanel-malware-scan.sh", "/var/www")
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "scan_error", fmt.Sprintf("Malware scan failed: %s", strings.TrimSpace(string(out))))
		return
	}
	report := ""
	if b, err := os.ReadFile("/var/log/stackpanel-security/malware-scan.log"); err == nil {
		report = strings.TrimSpace(string(b))
	}
	a.recordAudit(actor, "security.malware_scan", "/var/www", strings.TrimSpace(string(out)), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"summary": strings.TrimSpace(string(out)),
		"report":  report,
		"clean":   strings.Contains(report, "CLEAN:"),
	}})
}

func (a *app) handleCrowdSecTestAlert(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	out, err := runCmdTimeout(r.Context(), 15*time.Second, "/usr/local/sbin/stackpanel-security-notify.sh", "OK", "StackPanel Security Test Alert", "Test alert triggered from StackPanel Admin Security Shield.")
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "alert_error", fmt.Sprintf("Alert dispatch failed: %s", strings.TrimSpace(string(out))))
		return
	}
	a.recordAudit(actor, "security.test_alert", "telegram", "Dispatched security test alert", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"sent": true}})
}

func readSecurityAlertEnv() (token, chatID, label string) {
	b, err := os.ReadFile("/etc/stackpanel/security-alerts.env")
	if err != nil {
		return "", "", "StackPanel"
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"`)
		switch strings.TrimSpace(k) {
		case "TELEGRAM_BOT_TOKEN":
			token = v
		case "TELEGRAM_CHAT_ID":
			chatID = v
		case "SERVER_LABEL":
			label = v
		}
	}
	if label == "" {
		label = "StackPanel"
	}
	return token, chatID, label
}

var tgSafeValRe = regexp.MustCompile(`[\r\n"$` + "`" + `\\]`)

func (a *app) handleCrowdSecTelegramConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		BotToken    string `json:"bot_token"`
		ChatID      string `json:"chat_id"`
		ServerLabel string `json:"server_label"`
		Clear       bool   `json:"clear"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json", "Invalid JSON payload")
		return
	}

	curTok, curChat, curLabel := readSecurityAlertEnv()
	tok := strings.TrimSpace(body.BotToken)
	chat := strings.TrimSpace(body.ChatID)
	label := strings.TrimSpace(body.ServerLabel)

	if body.Clear {
		tok = ""
		chat = ""
	} else {
		if tok == "" {
			tok = curTok
		}
		if chat == "" {
			chat = curChat
		}
	}
	if label == "" {
		label = curLabel
	}

	// Sanitize against shell metacharacters since file is sourced by bash notify script
	tok = tgSafeValRe.ReplaceAllString(tok, "")
	chat = tgSafeValRe.ReplaceAllString(chat, "")
	label = tgSafeValRe.ReplaceAllString(label, "")

	if !body.Clear && (tok == "" || chat == "") {
		writeError(w, r, http.StatusBadRequest, "validation", "Both Telegram Bot Token and Chat ID are required")
		return
	}

	if err := os.MkdirAll("/etc/stackpanel", 0o750); err != nil {
		writeError(w, r, http.StatusInternalServerError, "io_error", "Failed to create /etc/stackpanel")
		return
	}

	content := fmt.Sprintf(`# StackPanel Security Alerts Configuration (managed via StackPanel Admin UI)
TELEGRAM_BOT_TOKEN="%s"
TELEGRAM_CHAT_ID="%s"
SERVER_LABEL="%s"
CPU_ALERT_LOAD="6.0"
RAM_ALERT_PCT="88"
DISK_ALERT_PCT="85"
`, tok, chat, label)

	tmp := "/etc/stackpanel/security-alerts.env.tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o600); err != nil {
		writeError(w, r, http.StatusInternalServerError, "io_error", "Failed to write security-alerts.env")
		return
	}
	if err := os.Rename(tmp, "/etc/stackpanel/security-alerts.env"); err != nil {
		_ = os.Remove(tmp)
		writeError(w, r, http.StatusInternalServerError, "io_error", "Failed to save security-alerts.env")
		return
	}

	actionMsg := "Updated Telegram security alert settings"
	if body.Clear {
		actionMsg = "Cleared Telegram security alert settings"
	}
	a.recordAudit(actor, "security.telegram_config", "telegram", actionMsg, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"configured": tok != "" && chat != "",
		"chat_id":    chat,
	}})
}
