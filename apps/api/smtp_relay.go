// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Outbound SMTP Relay (CGNAT-ready email delivery):
// Configures Postfix relayhost (ports 587/465/2525) for Brevo, Resend,
// Amazon SES, Mailgun, or Gmail App Passwords so PHP mail() and WordPress
// emails deliver to Gmail/Outlook inboxes even behind CGNAT.

const (
	settingSMTPRelayEnabled = "smtp_relay_enabled"
	settingSMTPRelayHost    = "smtp_relay_host"
	settingSMTPRelayPort    = "smtp_relay_port"
	settingSMTPRelayUser    = "smtp_relay_user"
	settingSMTPRelayPass    = "smtp_relay_pass"
	settingSMTPRelayFrom    = "smtp_relay_from"
)

type smtpRelayConfig struct {
	Enabled            bool   `json:"enabled"`
	Host               string `json:"host"`
	Port               int    `json:"port"`
	Username           string `json:"username"`
	PasswordConfigured bool   `json:"password_configured"`
	PasswordMasked     string `json:"password_masked"`
	FromAddress        string `json:"from_address"`
	ServerIP           string `json:"server_ip"`
	IsPrivateIP        bool   `json:"is_private_ip"`
	PostfixNote        string `json:"postfix_note,omitempty"`
}

func loadSMTPRelayConfig(store Store) smtpRelayConfig {
	host := strings.ToLower(strings.TrimSpace(store.Setting(settingSMTPRelayHost)))
	port := 587
	if raw := strings.TrimSpace(store.Setting(settingSMTPRelayPort)); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n < 65536 {
			port = n
		}
	}
	user := strings.TrimSpace(store.Setting(settingSMTPRelayUser))
	pass := strings.TrimSpace(store.Setting(settingSMTPRelayPass))
	from := strings.TrimSpace(store.Setting(settingSMTPRelayFrom))
	enabled := store.Setting(settingSMTPRelayEnabled) == "true" && host != ""
	serverIP := primaryServerIP(store)

	return smtpRelayConfig{
		Enabled:            enabled,
		Host:               host,
		Port:               port,
		Username:           user,
		PasswordConfigured: pass != "",
		PasswordMasked:     maskTunnelToken(pass),
		FromAddress:        from,
		ServerIP:           serverIP,
		IsPrivateIP:        isPrivateOrLocalIP(serverIP),
	}
}

func validSMTPRelayPort(p int) bool {
	return p == 25 || p == 465 || p == 587 || p == 2525
}

func applyPostfixRelay(enabled bool, host string, port int, user, pass string) string {
	postconf, err := exec.LookPath("postconf")
	if err != nil {
		return "Saved in StackPanel (Postfix not installed on this host — test email still works directly)."
	}
	if !enabled {
		_ = exec.Command(postconf, "-e", "relayhost =").Run()
		_ = exec.Command("systemctl", "reload", "postfix").Run()
		return "Postfix relayhost cleared."
	}

	relayVal := fmt.Sprintf("[%s]:%d", host, port)
	if user != "" && pass != "" {
		saslPath := "/etc/postfix/sasl_passwd"
		// Strip newlines to prevent config injection
		cleanUser := strings.ReplaceAll(strings.ReplaceAll(user, "\n", ""), "\r", "")
		cleanPass := strings.ReplaceAll(strings.ReplaceAll(pass, "\n", ""), "\r", "")
		line := fmt.Sprintf("%s %s:%s\n", relayVal, cleanUser, cleanPass)
		if err := os.WriteFile(saslPath, []byte(line), 0o600); err != nil {
			return "Saved in StackPanel, but could not write /etc/postfix/sasl_passwd: " + err.Error()
		}
		if postmap, err := exec.LookPath("postmap"); err == nil {
			_ = exec.Command(postmap, saslPath).Run()
			_ = os.Chmod(saslPath+".db", 0o600)
		}
		_ = exec.Command(postconf, "-e",
			"relayhost = "+relayVal,
			"smtp_sasl_auth_enable = yes",
			"smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd",
			"smtp_sasl_security_options = noanonymous",
			"smtp_tls_security_level = encrypt",
			"smtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt",
		).Run()
	} else {
		_ = exec.Command(postconf, "-e",
			"relayhost = "+relayVal,
			"smtp_tls_security_level = may",
		).Run()
	}
	_ = exec.Command("systemctl", "reload", "postfix").Run()
	return "Applied to Postfix (" + relayVal + ")."
}

func (a *app) handleGetSMTPRelay(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": loadSMTPRelayConfig(a.store)})
}

func (a *app) handleUpdateSMTPRelay(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled     *bool   `json:"enabled"`
		Host        *string `json:"host"`
		Port        *int    `json:"port"`
		Username    *string `json:"username"`
		Password    *string `json:"password"`
		FromAddress *string `json:"from_address"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	cur := loadSMTPRelayConfig(a.store)
	host := cur.Host
	if body.Host != nil {
		host = strings.ToLower(strings.TrimSpace(*body.Host))
		if host != "" && !validDomain(host) {
			writeError(w, r, http.StatusBadRequest, "invalid_host", "Enter a valid SMTP relay hostname (e.g. smtp-relay.brevo.com)")
			return
		}
	}
	port := cur.Port
	if body.Port != nil {
		if !validSMTPRelayPort(*body.Port) {
			writeError(w, r, http.StatusBadRequest, "invalid_port", "Port must be 587, 465, 2525, or 25")
			return
		}
		port = *body.Port
	}
	enabled := cur.Enabled
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	if enabled && host == "" {
		writeError(w, r, http.StatusBadRequest, "missing_host", "SMTP relay host is required when relay is enabled")
		return
	}
	from := cur.FromAddress
	if body.FromAddress != nil {
		from = strings.TrimSpace(*body.FromAddress)
		if from != "" {
			if _, err := mail.ParseAddress(from); err != nil {
				writeError(w, r, http.StatusBadRequest, "invalid_from", "Default From address must be a valid email (e.g. noreply@example.com)")
				return
			}
		}
	}

	if body.Enabled != nil {
		if enabled {
			a.store.SetSetting(settingSMTPRelayEnabled, "true")
		} else {
			a.store.SetSetting(settingSMTPRelayEnabled, "false")
		}
	}
	if body.Host != nil {
		a.store.SetSetting(settingSMTPRelayHost, host)
	}
	if body.Port != nil {
		a.store.SetSetting(settingSMTPRelayPort, strconv.Itoa(port))
	}
	if body.Username != nil {
		a.store.SetSetting(settingSMTPRelayUser, strings.TrimSpace(*body.Username))
	}
	if body.Password != nil && strings.TrimSpace(*body.Password) != "" {
		a.store.SetSetting(settingSMTPRelayPass, strings.TrimSpace(*body.Password))
	}
	if body.FromAddress != nil {
		a.store.SetSetting(settingSMTPRelayFrom, from)
	}

	out := loadSMTPRelayConfig(a.store)
	if !a.demo {
		pass := strings.TrimSpace(a.store.Setting(settingSMTPRelayPass))
		out.PostfixNote = applyPostfixRelay(out.Enabled, out.Host, out.Port, out.Username, pass)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleTestSMTPRelay(w http.ResponseWriter, r *http.Request) {
	var body struct {
		To string `json:"to"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	toAddr, err := mail.ParseAddress(strings.TrimSpace(body.To))
	if err != nil || strings.ContainsAny(toAddr.Address, "\r\n") {
		writeError(w, r, http.StatusBadRequest, "invalid_email", "Enter a valid recipient email address")
		return
	}
	cfg := loadSMTPRelayConfig(a.store)
	if !cfg.Enabled || cfg.Host == "" {
		writeError(w, r, http.StatusBadRequest, "relay_disabled", "Enable and save an SMTP relay host first")
		return
	}
	if a.demo {
		writeError(w, r, http.StatusForbidden, "demo_mode", "Demo mode cannot send live test emails")
		return
	}
	pass := strings.TrimSpace(a.store.Setting(settingSMTPRelayPass))
	from := "noreply@stackpanel.local"
	if parsedFrom, err := mail.ParseAddress(strings.TrimSpace(cfg.FromAddress)); err == nil && !strings.ContainsAny(parsedFrom.Address, "\r\n") {
		from = parsedFrom.Address
	} else if parsedUser, err := mail.ParseAddress(strings.TrimSpace(cfg.Username)); err == nil && !strings.ContainsAny(parsedUser.Address, "\r\n") {
		from = parsedUser.Address
	}

	// Build headers and body with fixed plain-text content. The recipient
	// address only goes into the SMTP envelope (RCPT TO); it is never
	// echoed into the message data, so header injection is impossible.
	cleanFrom := strings.NewReplacer("\r", "", "\n", "").Replace(from)
	msg := strings.Join([]string{
		"From: <" + cleanFrom + ">",
		"Subject: StackPanel SMTP Relay Test",
		"Date: " + time.Now().UTC().Format(time.RFC1123Z),
		"Content-Type: text/plain; charset=UTF-8",
		"",
		"Your StackPanel outbound SMTP relay is configured and working.",
		"",
	}, "\r\n")

	if err := sendViaSMTPRelay(cfg.Host, cfg.Port, cfg.Username, pass, cleanFrom, toAddr.Address, []byte(msg)); err != nil {
		writeError(w, r, http.StatusBadGateway, "smtp_test_failed", "SMTP test failed: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"sent": true,
			"to":   toAddr.Address,
			"host": cfg.Host,
			"port": cfg.Port,
		},
	})
}

func sendViaSMTPRelay(host string, port int, user, pass, from, to string, msg []byte) error {
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	tlsCfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	var c *smtp.Client
	if port == 465 {
		conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 12 * time.Second}, "tcp", addr, tlsCfg)
		if err != nil {
			return err
		}
		c, err = smtp.NewClient(conn, host)
		if err != nil {
			_ = conn.Close()
			return err
		}
	} else {
		conn, err := net.DialTimeout("tcp", addr, 12*time.Second)
		if err != nil {
			return err
		}
		c, err = smtp.NewClient(conn, host)
		if err != nil {
			_ = conn.Close()
			return err
		}
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(tlsCfg); err != nil {
				_ = c.Close()
				return err
			}
		}
	}
	defer c.Close()

	if user != "" && pass != "" {
		if err := c.Auth(smtp.PlainAuth("", user, pass, host)); err != nil {
			return err
		}
	}
	if err := c.Mail(from); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	wc, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write(msg); err != nil {
		_ = wc.Close()
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return c.Quit()
}
