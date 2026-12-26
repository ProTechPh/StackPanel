// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

// Website & App Uptime Monitor + Telegram/Discord Downtime & Recovery Alerts:
//   - Background worker checks all active websites & apps every 5 minutes.
//   - Stores rolling 48-check history per project in store (uptime_hist:<id>).
//   - Fires Telegram/Discord DOWN alert after 2 consecutive failures (with
//     persistent cooldown) and RECOVERY alert when the site comes back UP.
//   - Owner-scoped RBAC:
//       GET  /api/v1/uptime/summary
//       POST /api/v1/uptime/check-now

type uptimeSample struct {
	CheckedAt  string `json:"checked_at"`
	Up         bool   `json:"up"`
	StatusCode int    `json:"status_code"`
	LatencyMs  int64  `json:"latency_ms"`
	Error      string `json:"error,omitempty"`
}

type uptimeState struct {
	ProjectID           string         `json:"project_id"`
	Domain              string         `json:"domain"`
	Kind                string         `json:"kind"` // php | app
	Status              string         `json:"status"` // up | down | unknown
	UptimePct           float64        `json:"uptime_pct"`
	AvgLatencyMs        int64          `json:"avg_latency_ms"`
	LastStatusCode      int            `json:"last_status_code"`
	LastLatencyMs       int64          `json:"last_latency_ms"`
	LastError           string         `json:"last_error,omitempty"`
	LastCheckedAt       string         `json:"last_checked_at,omitempty"`
	ConsecutiveFailures int            `json:"consecutive_failures"`
	AlertedDown         bool           `json:"alerted_down"`
	History             []uptimeSample `json:"history"`
}

var uptimeMu sync.Mutex

func (a *app) loadUptimeState(projectID, domain, kind string) uptimeState {
	st := uptimeState{
		ProjectID: projectID,
		Domain:    domain,
		Kind:      kind,
		Status:    "unknown",
		UptimePct: 100,
		History:   []uptimeSample{},
	}
	if raw := strings.TrimSpace(a.store.Setting("uptime_hist:" + projectID)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &st)
	}
	st.ProjectID = projectID
	st.Domain = domain
	st.Kind = kind
	if st.History == nil {
		st.History = []uptimeSample{}
	}
	return st
}

func (a *app) saveUptimeState(st uptimeState) {
	b, _ := json.Marshal(st)
	a.store.SetSetting("uptime_hist:"+st.ProjectID, string(b))
}

func probeDomainHTTP(ctx context.Context, domain string, preferSSL bool) uptimeSample {
	client := &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // monitor reachability even on self-signed/origin certs
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}

	schemes := []string{"https", "http"}
	if !preferSSL {
		schemes = []string{"http", "https"}
	}

	var lastErr error
	for _, scheme := range schemes {
		u := scheme + "://" + domain + "/"
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("User-Agent", "StackPanel-UptimeMonitor/1.0")
		t0 := time.Now()
		resp, err := client.Do(req)
		lat := time.Since(t0).Milliseconds()
		if err != nil {
			lastErr = err
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		up := resp.StatusCode >= 100 && resp.StatusCode < 500
		errStr := ""
		if !up {
			errStr = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return uptimeSample{
			CheckedAt:  time.Now().UTC().Format(time.RFC3339),
			Up:         up,
			StatusCode: resp.StatusCode,
			LatencyMs:  lat,
			Error:      errStr,
		}
	}

	errMsg := "connection failed"
	if lastErr != nil {
		errMsg = lastErr.Error()
		if len(errMsg) > 140 {
			errMsg = errMsg[:140] + "…"
		}
	}
	return uptimeSample{
		CheckedAt:  time.Now().UTC().Format(time.RFC3339),
		Up:         false,
		StatusCode: 0,
		LatencyMs:  0,
		Error:      errMsg,
	}
}

func (a *app) checkAndRecordProjectUptime(ctx context.Context, projectID, domain, kind, ownerID string, preferSSL bool) uptimeState {
	sample := probeDomainHTTP(ctx, domain, preferSSL)

	uptimeMu.Lock()
	st := a.loadUptimeState(projectID, domain, kind)
	st.History = append(st.History, sample)
	if len(st.History) > 48 {
		st.History = st.History[len(st.History)-48:]
	}
	st.LastCheckedAt = sample.CheckedAt
	st.LastStatusCode = sample.StatusCode
	st.LastLatencyMs = sample.LatencyMs
	st.LastError = sample.Error

	upCount := 0
	var latSum int64
	latCount := int64(0)
	for _, h := range st.History {
		if h.Up {
			upCount++
		}
		if h.LatencyMs > 0 {
			latSum += h.LatencyMs
			latCount++
		}
	}
	if len(st.History) > 0 {
		st.UptimePct = float64(upCount) * 100.0 / float64(len(st.History))
	}
	if latCount > 0 {
		st.AvgLatencyMs = latSum / latCount
	}

	sendDownAlert := false
	sendRecoveryAlert := false
	if sample.Up {
		st.Status = "up"
		if st.AlertedDown {
			sendRecoveryAlert = true
		}
		st.ConsecutiveFailures = 0
		st.AlertedDown = false
	} else {
		st.Status = "down"
		st.ConsecutiveFailures++
		if st.ConsecutiveFailures >= 2 && !st.AlertedDown {
			st.AlertedDown = true
			sendDownAlert = true
		}
	}
	a.saveUptimeState(st)
	uptimeMu.Unlock()

	if sendDownAlert {
		a.dispatchUptimeAlert(ownerID, domain, false, sample)
	} else if sendRecoveryAlert {
		a.dispatchUptimeAlert(ownerID, domain, true, sample)
	}
	return st
}

func (a *app) dispatchUptimeAlert(ownerID, domain string, recovered bool, sample uptimeSample) {
	title := fmt.Sprintf("Website DOWN: %s", domain)
	body := fmt.Sprintf("Status: DOWN (%s)\nChecked: %s\nPlease check Nginx/PHP/App logs in StackPanel.", sample.Error, sample.CheckedAt)
	if recovered {
		title = fmt.Sprintf("Website RECOVERED: %s", domain)
		body = fmt.Sprintf("Status: BACK ONLINE (HTTP %d, %dms)\nChecked: %s", sample.StatusCode, sample.LatencyMs, sample.CheckedAt)
	}
	notified := map[string]bool{}
	if ownerID != "" {
		notified[ownerID] = true
		a.notifyUserChannelsAsync(ownerID, "attacks", title, body)
		if owner, ok := a.store.UserByID(ownerID); ok && owner.ParentID != "" && !notified[owner.ParentID] {
			notified[owner.ParentID] = true
			a.notifyUserChannelsAsync(owner.ParentID, "attacks", title, body)
		}
	}
	for _, u := range a.store.Users() {
		if u.Role == RoleSuperAdmin && !notified[u.ID] {
			notified[u.ID] = true
			a.notifyUserChannelsAsync(u.ID, "attacks", title, body)
		}
	}
}

func (a *app) runUptimeSweep(ctx context.Context) {
	if a.prov == nil {
		return
	}
	for _, site := range a.store.Websites() {
		if site.Domain == "" || strings.EqualFold(site.Status, "suspended") {
			continue
		}
		_ = a.checkAndRecordProjectUptime(ctx, site.ID, site.Domain, "php", site.OwnerID, true)
	}
	for _, appRes := range a.store.Resources("apps") {
		domain := fieldStr(appRes, "domain")
		if domain == "" || strings.EqualFold(fieldStr(appRes, "status"), "suspended") {
			continue
		}
		_ = a.checkAndRecordProjectUptime(ctx, appRes.ID, domain, "app", appRes.OwnerID, true)
	}
}

func (a *app) startUptimeMonitor(ctx context.Context) {
	go func() {
		// Wait 20s after boot so Nginx/network are settled, then sweep every 5 minutes.
		select {
		case <-ctx.Done():
			return
		case <-time.After(20 * time.Second):
		}
		a.runUptimeSweep(ctx)
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				a.runUptimeSweep(ctx)
			}
		}
	}()
}

func (a *app) handleUptimeSummary(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	items := []uptimeState{}
	for _, site := range a.store.Websites() {
		if !a.canAccessWebsite(actor, site) || site.Domain == "" {
			continue
		}
		items = append(items, a.loadUptimeState(site.ID, site.Domain, "php"))
	}
	for _, appRes := range a.store.Resources("apps") {
		if !a.canAccessOwner(actor, appRes.OrganizationID, appRes.OwnerID) {
			continue
		}
		domain := fieldStr(appRes, "domain")
		if domain == "" {
			continue
		}
		items = append(items, a.loadUptimeState(appRes.ID, domain, "app"))
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Domain < items[j].Domain })
	writeJSON(w, http.StatusOK, map[string]any{"data": items})
}

func (a *app) handleUptimeCheckNow(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		ProjectID string `json:"project_id"`
	}
	_ = decodeJSON(w, r, &body)
	targetID := strings.TrimSpace(body.ProjectID)

	items := []uptimeState{}
	for _, site := range a.store.Websites() {
		if !a.canAccessWebsite(actor, site) || site.Domain == "" {
			continue
		}
		if targetID != "" && site.ID != targetID {
			continue
		}
		items = append(items, a.checkAndRecordProjectUptime(r.Context(), site.ID, site.Domain, "php", site.OwnerID, true))
	}
	for _, appRes := range a.store.Resources("apps") {
		if !a.canAccessOwner(actor, appRes.OrganizationID, appRes.OwnerID) {
			continue
		}
		domain := fieldStr(appRes, "domain")
		if domain == "" {
			continue
		}
		if targetID != "" && appRes.ID != targetID {
			continue
		}
		items = append(items, a.checkAndRecordProjectUptime(r.Context(), appRes.ID, domain, "app", appRes.OwnerID, true))
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Domain < items[j].Domain })
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Checked %d site(s) live.", len(items)),
		"data":    items,
	})
}
