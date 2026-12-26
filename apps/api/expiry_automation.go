// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Auto-Expiry Reminder & Auto-Suspend (Super Admin & Reseller):
//   - GET  /api/v1/billing/expiry-automation
//   - PUT  /api/v1/billing/expiry-automation
//   - POST /api/v1/billing/expiry-automation/run-now
//   - Hourly background worker sends 7d / 3d / 1d Telegram & Discord expiry
//     reminders (once per milestone per renewal cycle) and optionally suspends
//     accounts past grace_days (automatically reactivated upon payment).

type expiryAutomationConfig struct {
	RemindersEnabled   bool `json:"reminders_enabled"`
	AutoSuspendEnabled bool `json:"auto_suspend_enabled"`
	GraceDays          int  `json:"grace_days"`
}

type expiringAccountRow struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Email          string `json:"email"`
	Role           string `json:"role"`
	Plan           string `json:"plan"`
	Status         string `json:"status"`
	ExpiresAt      string `json:"expires_at"`
	DaysLeft       int    `json:"days_left"`
	LastRemindedAt string `json:"last_reminded_at,omitempty"`
}

func expiryProviderKey(actor *User) string {
	if actor != nil && actor.Role == RoleReseller {
		return actor.ID
	}
	return "platform"
}

func (a *app) loadExpiryAutomationConfig(providerKey string) expiryAutomationConfig {
	cfg := expiryAutomationConfig{
		RemindersEnabled:   true,
		AutoSuspendEnabled: false,
		GraceDays:          3,
	}
	if raw := strings.TrimSpace(a.store.Setting("expiry_auto_" + providerKey)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.GraceDays < 0 || cfg.GraceDays > 30 {
		cfg.GraceDays = 3
	}
	return cfg
}

func (a *app) saveExpiryAutomationConfig(providerKey string, cfg expiryAutomationConfig) {
	b, _ := json.Marshal(cfg)
	a.store.SetSetting("expiry_auto_"+providerKey, string(b))
}

func (a *app) managedUsersForProvider(providerKey string) []*User {
	var out []*User
	for _, u := range a.store.Users() {
		if u.Role == RoleSuperAdmin {
			continue
		}
		if providerKey == "platform" {
			if u.ParentID == "" || u.Role == RoleReseller {
				out = append(out, u)
			}
		} else if u.ParentID == providerKey {
			out = append(out, u)
		}
	}
	return out
}

func (a *app) listExpiringAccounts(providerKey string) []expiringAccountRow {
	now := time.Now().UTC()
	rows := []expiringAccountRow{}
	for _, u := range a.managedUsersForProvider(providerKey) {
		if strings.TrimSpace(u.ExpiresAt) == "" {
			continue
		}
		exp, err := time.Parse(time.RFC3339, u.ExpiresAt)
		if err != nil {
			continue
		}
		daysLeft := int(math.Ceil(exp.Sub(now).Hours() / 24.0))
		if daysLeft > 30 {
			continue
		}
		planName := u.PlanID
		if p, ok := a.store.Plan(u.PlanID); ok && p.Name != "" {
			planName = p.Name
		}
		status := "active"
		if strings.EqualFold(u.Status, "suspended") {
			status = "suspended"
		} else if daysLeft <= 0 {
			status = "overdue"
		} else if daysLeft <= 7 {
			status = "due_soon"
		}
		rows = append(rows, expiringAccountRow{
			ID:             u.ID,
			Name:           u.Name,
			Email:          u.Email,
			Role:           string(u.Role),
			Plan:           planName,
			Status:         status,
			ExpiresAt:      u.ExpiresAt,
			DaysLeft:       daysLeft,
			LastRemindedAt: a.store.Setting("expiry_reminded_at_" + u.ID),
		})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].DaysLeft < rows[j].DaysLeft })
	return rows
}

func (a *app) runExpiryAutomationForProvider(ctx context.Context, providerKey string) (reminded int, suspended int) {
	cfg := a.loadExpiryAutomationConfig(providerKey)
	now := time.Now().UTC()
	graceDur := time.Duration(cfg.GraceDays) * 24 * time.Hour

	for _, u := range a.managedUsersForProvider(providerKey) {
		if strings.TrimSpace(u.ExpiresAt) == "" {
			continue
		}
		exp, err := time.Parse(time.RFC3339, u.ExpiresAt)
		if err != nil {
			continue
		}
		daysLeft := int(math.Ceil(exp.Sub(now).Hours() / 24.0))
		planName := u.PlanID
		if p, ok := a.store.Plan(u.PlanID); ok && p.Name != "" {
			planName = p.Name
		}

		// 1. Expiry Reminders at 7d, 3d, 1d, and overdue (0d)
		if cfg.RemindersEnabled && !strings.EqualFold(u.Status, "suspended") && daysLeft <= 7 {
			milestone := ""
			switch {
			case daysLeft <= 0:
				milestone = "overdue"
			case daysLeft <= 1:
				milestone = "1d"
			case daysLeft <= 3:
				milestone = "3d"
			case daysLeft <= 7:
				milestone = "7d"
			}
			dedupKey := "expiry_sent_" + u.ID + "_" + exp.Format("20060102") + "_" + milestone
			if milestone != "" && a.store.Setting(dedupKey) == "" {
				a.store.SetSetting(dedupKey, now.Format(time.RFC3339))
				a.store.SetSetting("expiry_reminded_at_"+u.ID, now.Format(time.RFC3339))
				reminded++

				title := fmt.Sprintf("Hosting Renewal Reminder (%s): %s", strings.ToUpper(milestone), u.Name)
				body := fmt.Sprintf("Account: %s (%s)\nPlan: %s\nExpires: %s (%d day(s) left)\nRenew anytime in Billing & Payments to avoid interruption.",
					u.Name, u.Email, planName, exp.Format("2006-01-02"), daysLeft)
				if daysLeft <= 0 {
					title = fmt.Sprintf("Hosting Plan Overdue: %s", u.Name)
					body = fmt.Sprintf("Account: %s (%s)\nPlan: %s\nExpired: %s (Grace period: %d days)\nPlease renew in Billing & Payments.",
						u.Name, u.Email, planName, exp.Format("2006-01-02"), cfg.GraceDays)
				}
				// Notify customer + their provider/admin
				a.notifyUserChannelsAsync(u.ID, "billing", title, body)
				if providerKey == "platform" {
					a.notifyAdminsAsync("billing", title, body)
				} else {
					a.notifyUserChannelsAsync(providerKey, "billing", title, body)
				}
			}
		}

		// 2. Auto-Suspend if enabled and past grace period
		if cfg.AutoSuspendEnabled && !strings.EqualFold(u.Status, "suspended") && now.Sub(exp) > graceDur {
			affected := map[string]bool{u.ID: true}
			if u.Role == RoleReseller {
				for _, child := range a.store.Users() {
					if child.ParentID == u.ID {
						affected[child.ID] = true
					}
				}
			}
			a.store.UpdateUser(u.ID, map[string]any{"status": "suspended"})
			a.suspendAccountResources(ctx, affected, true)
			suspended++

			title := fmt.Sprintf("Account Auto-Suspended (Overdue): %s", u.Name)
			body := fmt.Sprintf("Account: %s (%s)\nPlan: %s\nExpired: %s (past %d-day grace period)\nSites paused until renewal is paid in Billing & Payments.",
				u.Name, u.Email, planName, exp.Format("2006-01-02"), cfg.GraceDays)
			a.notifyUserChannelsAsync(u.ID, "billing", title, body)
			if providerKey == "platform" {
				a.notifyAdminsAsync("billing", title, body)
			} else {
				a.notifyUserChannelsAsync(providerKey, "billing", title, body)
			}
		}
	}
	return reminded, suspended
}

func (a *app) startExpiryAutomationLoop(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_, _ = a.runExpiryAutomationForProvider(ctx, "platform")
				for _, u := range a.store.Users() {
					if u.Role == RoleReseller {
						_, _ = a.runExpiryAutomationForProvider(ctx, u.ID)
					}
				}
			}
		}
	}()
}

func (a *app) handleGetExpiryAutomation(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := expiryProviderKey(actor)
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"config":   a.loadExpiryAutomationConfig(pkey),
			"accounts": a.listExpiringAccounts(pkey),
		},
	})
}

func (a *app) handlePutExpiryAutomation(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := expiryProviderKey(actor)
	var body struct {
		RemindersEnabled   *bool `json:"reminders_enabled"`
		AutoSuspendEnabled *bool `json:"auto_suspend_enabled"`
		GraceDays          *int  `json:"grace_days"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cfg := a.loadExpiryAutomationConfig(pkey)
	if body.RemindersEnabled != nil {
		cfg.RemindersEnabled = *body.RemindersEnabled
	}
	if body.AutoSuspendEnabled != nil {
		cfg.AutoSuspendEnabled = *body.AutoSuspendEnabled
	}
	if body.GraceDays != nil {
		g := *body.GraceDays
		if g < 0 {
			g = 0
		} else if g > 30 {
			g = 30
		}
		cfg.GraceDays = g
	}
	a.saveExpiryAutomationConfig(pkey, cfg)
	a.recordAudit(actor, "billing.expiry_automation.update", pkey,
		fmt.Sprintf("reminders=%v auto_suspend=%v grace=%dd", cfg.RemindersEnabled, cfg.AutoSuspendEnabled, cfg.GraceDays), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Expiry reminder & auto-suspend settings saved.",
		"data": map[string]any{
			"config":   cfg,
			"accounts": a.listExpiringAccounts(pkey),
		},
	})
}

func (a *app) handleRunExpiryAutomationNow(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := expiryProviderKey(actor)
	reminded, suspended := a.runExpiryAutomationForProvider(r.Context(), pkey)
	a.recordAudit(actor, "billing.expiry_automation.run", pkey,
		fmt.Sprintf("reminded=%d suspended=%d", reminded, suspended), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Expiry check complete: %d reminder(s) sent, %d overdue account(s) auto-suspended.", reminded, suspended),
		"data": map[string]any{
			"config":   a.loadExpiryAutomationConfig(pkey),
			"accounts": a.listExpiringAccounts(pkey),
		},
	})
}
