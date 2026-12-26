// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"net/http"
	"sort"
	"strings"
)

// Unified Role-Scoped Activity & Login Audit Log (Admin, Reseller, Customer):
//   - GET /api/v1/account/activity?q=&category=all|logins|security|billing|sites
//   - Merges login_history + audit_logs strictly scoped by RBAC:
//       * Customer: own events only
//       * Reseller: own + managed customers' events
//       * Super Admin: all platform events

type activityLogEntry struct {
	ID       string `json:"id"`
	Category string `json:"category"` // logins | security | billing | sites | system
	Action   string `json:"action"`
	Target   string `json:"target,omitempty"`
	Detail   string `json:"detail,omitempty"`
	Email    string `json:"email,omitempty"`
	IP       string `json:"ip,omitempty"`
	Success  bool   `json:"success"`
	At       string `json:"at"`
}

func categorizeAuditAction(action string) string {
	low := strings.ToLower(action)
	switch {
	case strings.Contains(low, "login") || strings.Contains(low, "auth") || strings.Contains(low, "2fa") || strings.Contains(low, "password"):
		return "logins"
	case strings.Contains(low, "firewall") || strings.Contains(low, "security") || strings.Contains(low, "ssl") || strings.Contains(low, "alert"):
		return "security"
	case strings.Contains(low, "billing") || strings.Contains(low, "paymongo") || strings.Contains(low, "promo") || strings.Contains(low, "invoice") || strings.Contains(low, "plan"):
		return "billing"
	case strings.Contains(low, "website") || strings.Contains(low, "app") || strings.Contains(low, "project") || strings.Contains(low, "database") || strings.Contains(low, "file") || strings.Contains(low, "backup"):
		return "sites"
	default:
		return "system"
	}
}

func (a *app) handleGetAccountActivity(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	allowedOwners := map[string]bool{actor.ID: true}
	if actor.Role == RoleReseller {
		for _, u := range a.store.Users() {
			if u.ParentID == actor.ID {
				allowedOwners[u.ID] = true
			}
		}
	}

	canSee := func(ownerID string) bool {
		if actor.Role == RoleSuperAdmin {
			return true
		}
		return ownerID != "" && allowedOwners[ownerID]
	}

	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	catFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("category")))
	if catFilter == "" {
		catFilter = "all"
	}

	entries := make([]activityLogEntry, 0, 128)

	// 1. Login History
	for _, res := range a.store.Resources("login_history") {
		if !canSee(res.OwnerID) {
			continue
		}
		okLogin, _ := res.Fields["success"].(bool)
		action := "auth.login.success"
		if !okLogin {
			action = "auth.login.failed"
		}
		at := fieldStr(res, "at")
		if at == "" {
			at = res.CreatedAt.UTC().Format("2006-01-02T15:04:05Z")
		}
		entries = append(entries, activityLogEntry{
			ID:       res.ID,
			Category: "logins",
			Action:   action,
			Target:   fieldStr(res, "email"),
			Detail:   fieldStr(res, "detail"),
			Email:    fieldStr(res, "email"),
			IP:       fieldStr(res, "ip"),
			Success:  okLogin,
			At:       at,
		})
	}

	// 2. Audit Logs
	for _, res := range a.store.Resources("audit_logs") {
		if !canSee(res.OwnerID) {
			continue
		}
		action := fieldStr(res, "action")
		at := fieldStr(res, "at")
		if at == "" {
			at = res.CreatedAt.UTC().Format("2006-01-02T15:04:05Z")
		}
		entries = append(entries, activityLogEntry{
			ID:       res.ID,
			Category: categorizeAuditAction(action),
			Action:   action,
			Target:   fieldStr(res, "target"),
			Detail:   fieldStr(res, "detail"),
			Email:    fieldStr(res, "email"),
			IP:       fieldStr(res, "ip"),
			Success:  true,
			At:       at,
		})
	}

	// Filter by category and search query
	filtered := make([]activityLogEntry, 0, len(entries))
	for _, e := range entries {
		if catFilter != "all" && e.Category != catFilter {
			continue
		}
		if q != "" {
			hay := strings.ToLower(e.Action + " " + e.Target + " " + e.Detail + " " + e.Email + " " + e.IP)
			if !strings.Contains(hay, q) {
				continue
			}
		}
		filtered = append(filtered, e)
	}

	sort.Slice(filtered, func(i, j int) bool { return filtered[i].At > filtered[j].At })
	if len(filtered) > 150 {
		filtered = filtered[:150]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data":  filtered,
		"total": len(filtered),
	})
}
