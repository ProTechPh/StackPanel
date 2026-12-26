// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Telegram & Discord Alert Channels (Multi-Tenant: Super Admin, Reseller, Customer):
//   - Each account configures its own Telegram Bot Token + Chat ID and/or
//     Discord Webhook URL.
//   - Strict outbound allowlist: Telegram API (api.telegram.org) and Discord
//     Webhooks (discord.com/api/webhooks/) only — zero SSRF surface.
//   - Role-scoped triggers: billing/payments, support tickets, and site attack
//     spikes (with 15-minute per-domain cooldown to prevent spam).

type userAlertChannels struct {
	Enabled           bool   `json:"enabled"`
	TelegramBotToken  string `json:"telegram_bot_token,omitempty"`
	TelegramChatID    string `json:"telegram_chat_id"`
	DiscordWebhookURL string `json:"discord_webhook_url,omitempty"`
	NotifyAttacks     bool   `json:"notify_attacks"`
	NotifyBilling     bool   `json:"notify_billing"`
	NotifyTickets     bool   `json:"notify_tickets"`
	AttackCooldownMin int    `json:"attack_cooldown_min"`
}

type userAlertChannelsView struct {
	Enabled           bool   `json:"enabled"`
	TelegramSet       bool   `json:"telegram_set"`
	TelegramMasked    string `json:"telegram_masked"`
	TelegramChatID    string `json:"telegram_chat_id"`
	DiscordSet        bool   `json:"discord_set"`
	DiscordMasked     string `json:"discord_masked"`
	NotifyAttacks     bool   `json:"notify_attacks"`
	NotifyBilling     bool   `json:"notify_billing"`
	NotifyTickets     bool   `json:"notify_tickets"`
	AttackCooldownMin int    `json:"attack_cooldown_min"`
}

var (
	reTelegramToken  = regexp.MustCompile(`^[0-9]{5,16}:[A-Za-z0-9_-]{20,80}$`)
	reTelegramChatID = regexp.MustCompile(`^-?[0-9]{4,24}$|^@[A-Za-z0-9_]{4,64}$`)
	alertCooldownMu  sync.Mutex
	alertCooldowns   = map[string]time.Time{}
)

func validDiscordWebhookURL(u string) bool {
	u = strings.TrimSpace(u)
	if u == "" {
		return true
	}
	return (strings.HasPrefix(u, "https://discord.com/api/webhooks/") ||
		strings.HasPrefix(u, "https://discordapp.com/api/webhooks/")) &&
		!strings.ContainsAny(u, " \t\r\n")
}

func (a *app) loadUserAlertChannels(userID string) userAlertChannels {
	cfg := userAlertChannels{
		NotifyAttacks:     true,
		NotifyBilling:     true,
		NotifyTickets:     true,
		AttackCooldownMin: 60,
	}
	if raw := strings.TrimSpace(a.store.Setting("alert_channel_" + userID)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.AttackCooldownMin < 15 || cfg.AttackCooldownMin > 1440 {
		cfg.AttackCooldownMin = 60
	}
	return cfg
}

func alertChannelsToView(c userAlertChannels) userAlertChannelsView {
	cd := c.AttackCooldownMin
	if cd < 15 || cd > 1440 {
		cd = 60
	}
	return userAlertChannelsView{
		Enabled:           c.Enabled,
		TelegramSet:       c.TelegramBotToken != "" && c.TelegramChatID != "",
		TelegramMasked:    maskSecretPrefix(c.TelegramBotToken),
		TelegramChatID:    c.TelegramChatID,
		DiscordSet:        c.DiscordWebhookURL != "",
		DiscordMasked:     maskSecretPrefix(c.DiscordWebhookURL),
		NotifyAttacks:     c.NotifyAttacks,
		NotifyBilling:     c.NotifyBilling,
		NotifyTickets:     c.NotifyTickets,
		AttackCooldownMin: cd,
	}
}

func (a *app) handleGetAlertChannels(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg := a.loadUserAlertChannels(actor.ID)
	writeJSON(w, http.StatusOK, map[string]any{"data": alertChannelsToView(cfg)})
}

func (a *app) handlePutAlertChannels(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cur := a.loadUserAlertChannels(actor.ID)

	var body struct {
		Enabled           *bool   `json:"enabled"`
		TelegramBotToken  *string `json:"telegram_bot_token"`
		TelegramChatID    *string `json:"telegram_chat_id"`
		ClearTelegram     bool    `json:"clear_telegram"`
		DiscordWebhookURL *string `json:"discord_webhook_url"`
		ClearDiscord      bool    `json:"clear_discord"`
		NotifyAttacks     *bool   `json:"notify_attacks"`
		NotifyBilling     *bool   `json:"notify_billing"`
		NotifyTickets     *bool   `json:"notify_tickets"`
		AttackCooldownMin *int    `json:"attack_cooldown_min"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.ClearTelegram {
		cur.TelegramBotToken = ""
		cur.TelegramChatID = ""
	}
	if body.TelegramBotToken != nil {
		tok := strings.TrimSpace(*body.TelegramBotToken)
		if tok != "" {
			if !reTelegramToken.MatchString(tok) {
				writeError(w, r, http.StatusBadRequest, "validation", "Invalid Telegram Bot Token format (expected 123456789:ABC...)")
				return
			}
			cur.TelegramBotToken = tok
		}
	}
	if body.TelegramChatID != nil {
		cid := strings.TrimSpace(*body.TelegramChatID)
		if cid != "" && !reTelegramChatID.MatchString(cid) {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid Telegram Chat ID (numeric ID like 123456789 or -100...)")
			return
		}
		cur.TelegramChatID = cid
	}
	if body.ClearDiscord {
		cur.DiscordWebhookURL = ""
	}
	if body.DiscordWebhookURL != nil {
		u := strings.TrimSpace(*body.DiscordWebhookURL)
		if u != "" {
			if !validDiscordWebhookURL(u) {
				writeError(w, r, http.StatusBadRequest, "validation", "Discord webhook URL must start with https://discord.com/api/webhooks/")
				return
			}
			cur.DiscordWebhookURL = u
		}
	}
	if body.Enabled != nil {
		cur.Enabled = *body.Enabled
	}
	if body.NotifyAttacks != nil {
		cur.NotifyAttacks = *body.NotifyAttacks
	}
	if body.NotifyBilling != nil {
		cur.NotifyBilling = *body.NotifyBilling
	}
	if body.NotifyTickets != nil {
		cur.NotifyTickets = *body.NotifyTickets
	}
	if body.AttackCooldownMin != nil {
		cd := *body.AttackCooldownMin
		if cd < 15 {
			cd = 15
		} else if cd > 1440 {
			cd = 1440
		}
		cur.AttackCooldownMin = cd
	}

	b, _ := json.Marshal(cur)
	a.store.SetSetting("alert_channel_"+actor.ID, string(b))
	a.recordAudit(actor, "alerts.channels.update", actor.ID, "Updated Telegram/Discord alert channels", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data":    alertChannelsToView(cur),
		"message": "Alert channel settings saved.",
	})
}

func sendTelegramMessage(ctx context.Context, botToken, chatID, text string) error {
	payload, _ := json.Marshal(map[string]any{
		"chat_id":                  chatID,
		"text":                     text,
		"disable_web_page_preview": true,
	})
	url := "https://api.telegram.org/bot" + botToken + "/sendMessage"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("Telegram HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func sendDiscordMessage(ctx context.Context, webhookURL, title, body string) error {
	payload, _ := json.Marshal(map[string]any{
		"username": appName() + " Alerts",
		"content":  "**" + title + "**\n" + body,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, webhookURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("Discord HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func (a *app) handleTestAlertChannels(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg := a.loadUserAlertChannels(actor.ID)
	hasTG := cfg.TelegramBotToken != "" && cfg.TelegramChatID != ""
	hasDC := cfg.DiscordWebhookURL != ""
	if !hasTG && !hasDC {
		writeError(w, r, http.StatusBadRequest, "no_channel", "Save a Telegram Bot Token + Chat ID or Discord Webhook URL first")
		return
	}
	title := appName() + " Test Alert"
	body := fmt.Sprintf("Account: %s (%s)\nRole: %s\nTime: %s\nYour alert channel is connected and working!",
		actor.Name, actor.Email, actor.Role, time.Now().UTC().Format("2006-01-02 15:04 UTC"))

	results := []string{}
	errs := []string{}
	if hasTG {
		if err := sendTelegramMessage(r.Context(), cfg.TelegramBotToken, cfg.TelegramChatID, title+"\n\n"+body); err != nil {
			errs = append(errs, "Telegram: "+err.Error())
		} else {
			results = append(results, "Telegram sent")
		}
	}
	if hasDC {
		if err := sendDiscordMessage(r.Context(), cfg.DiscordWebhookURL, title, body); err != nil {
			errs = append(errs, "Discord: "+err.Error())
		} else {
			results = append(results, "Discord sent")
		}
	}
	if len(errs) > 0 && len(results) == 0 {
		writeError(w, r, http.StatusBadGateway, "delivery_failed", strings.Join(errs, "; "))
		return
	}
	msg := strings.Join(results, " & ") + "!"
	if len(errs) > 0 {
		msg += " (Partial error: " + strings.Join(errs, "; ") + ")"
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": msg})
}

// notifyUserChannelsAsync dispatches a Telegram/Discord notification to a
// specific user if they enabled that category. Never blocks the HTTP handler.
func (a *app) notifyUserChannelsAsync(userID, category, title, body string) {
	if userID == "" {
		return
	}
	cfg := a.loadUserAlertChannels(userID)
	if !cfg.Enabled {
		return
	}
	switch category {
	case "attacks":
		if !cfg.NotifyAttacks {
			return
		}
		cd := time.Duration(cfg.AttackCooldownMin) * time.Minute
		if cd < 15*time.Minute {
			cd = 60 * time.Minute
		}
		if !a.allowPersistentAlertCooldown("attack:"+userID+":"+title, cd) {
			return
		}
	case "billing":
		if !cfg.NotifyBilling {
			return
		}
	case "tickets":
		if !cfg.NotifyTickets {
			return
		}
	}
	hasTG := cfg.TelegramBotToken != "" && cfg.TelegramChatID != ""
	hasDC := cfg.DiscordWebhookURL != ""
	if !hasTG && !hasDC {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		if hasTG {
			_ = sendTelegramMessage(ctx, cfg.TelegramBotToken, cfg.TelegramChatID, title+"\n\n"+body)
		}
		if hasDC {
			_ = sendDiscordMessage(ctx, cfg.DiscordWebhookURL, title, body)
		}
	}()
}

// notifyAdminsAsync sends an alert to all super_admin accounts that enabled the category.
func (a *app) notifyAdminsAsync(category, title, body string) {
	for _, u := range a.store.Users() {
		if u.Role == RoleSuperAdmin {
			a.notifyUserChannelsAsync(u.ID, category, title, body)
		}
	}
}

// notifyProviderAsync sends an alert to the reseller (if providerID != "") or super admins.
func (a *app) notifyProviderAsync(providerID, category, title, body string) {
	if providerID != "" {
		a.notifyUserChannelsAsync(providerID, category, title, body)
		return
	}
	a.notifyAdminsAsync(category, title, body)
}

func (a *app) allowPersistentAlertCooldown(key string, ttl time.Duration) bool {
	alertCooldownMu.Lock()
	defer alertCooldownMu.Unlock()
	now := time.Now().UTC()
	if prev, ok := alertCooldowns[key]; ok && now.Sub(prev) < ttl {
		return false
	}
	storeKey := "alert_cd_" + key
	if raw := strings.TrimSpace(a.store.Setting(storeKey)); raw != "" {
		if prev, err := time.Parse(time.RFC3339, raw); err == nil && now.Sub(prev) < ttl {
			alertCooldowns[key] = prev
			return false
		}
	}
	alertCooldowns[key] = now
	a.store.SetSetting(storeKey, now.Format(time.RFC3339))
	return true
}

func allowAlertCooldown(key string, ttl time.Duration) bool {
	alertCooldownMu.Lock()
	defer alertCooldownMu.Unlock()
	now := time.Now()
	if prev, ok := alertCooldowns[key]; ok && now.Sub(prev) < ttl {
		return false
	}
	alertCooldowns[key] = now
	return true
}
