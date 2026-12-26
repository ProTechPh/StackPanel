// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Cloudflare for SaaS (Custom Hostnames — 100 free custom domains per zone):
// Lets customers and resellers point their own custom domains via a single
// CNAME record to the host's Cloudflare Tunnel fallback origin, with
// automatic SSL — works 100% behind CGNAT with zero Cloudflare account
// required for the customer.

const (
	settingCFSaaSEnabled        = "cf_saas_enabled"
	settingCFSaaSZoneID         = "cf_saas_zone_id"
	settingCFSaaSAPIToken       = "cf_saas_api_token"
	settingCFSaaSFallbackOrigin = "cf_saas_fallback_origin"
)

type cfSaaSConfig struct {
	Enabled        bool   `json:"enabled"`
	ZoneID         string `json:"zone_id"`
	FallbackOrigin string `json:"fallback_origin"`
	TokenConfigured bool  `json:"token_configured"`
	TokenMasked    string `json:"token_masked"`
}

type cfCustomHostname struct {
	ID            string `json:"id"`
	Hostname      string `json:"hostname"`
	Status        string `json:"status"`
	SSLStatus     string `json:"ssl_status"`
	CNAMETarget   string `json:"cname_target"`
	VerifyTXTName string `json:"verify_txt_name,omitempty"`
	VerifyTXTVal  string `json:"verify_txt_value,omitempty"`
	SSLTXTName    string `json:"ssl_txt_name,omitempty"`
	SSLTXTVal     string `json:"ssl_txt_value,omitempty"`
	CreatedAt     string `json:"created_at,omitempty"`
}

func loadCFSaaSConfig(store Store) cfSaaSConfig {
	tok := strings.TrimSpace(store.Setting(settingCFSaaSAPIToken))
	zoneID := strings.TrimSpace(store.Setting(settingCFSaaSZoneID))
	fallback := strings.ToLower(strings.TrimSpace(store.Setting(settingCFSaaSFallbackOrigin)))
	enabled := store.Setting(settingCFSaaSEnabled) == "true" && zoneID != "" && tok != "" && fallback != ""
	return cfSaaSConfig{
		Enabled:         enabled,
		ZoneID:          zoneID,
		FallbackOrigin:  fallback,
		TokenConfigured: tok != "",
		TokenMasked:     maskTunnelToken(tok),
	}
}

func cfAPIRequest(ctx context.Context, method, path, token string, payload any) ([]byte, int, error) {
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://api.cloudflare.com/client/v4"+path, body)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return raw, resp.StatusCode, err
}

func anyStr(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func parseCFCustomHostname(raw map[string]any, fallback string) cfCustomHostname {
	h := cfCustomHostname{
		ID:          anyStr(raw["id"]),
		Hostname:    anyStr(raw["hostname"]),
		Status:      anyStr(raw["status"]),
		CNAMETarget: fallback,
		CreatedAt:   anyStr(raw["created_at"]),
	}
	if ov, ok := raw["ownership_verification"].(map[string]any); ok {
		h.VerifyTXTName = anyStr(ov["name"])
		h.VerifyTXTVal = anyStr(ov["value"])
	}
	if ssl, ok := raw["ssl"].(map[string]any); ok {
		h.SSLStatus = anyStr(ssl["status"])
		if recs, ok := ssl["validation_records"].([]any); ok && len(recs) > 0 {
			if rec, ok := recs[0].(map[string]any); ok {
				h.SSLTXTName = anyStr(rec["txt_name"])
				h.SSLTXTVal = anyStr(rec["txt_value"])
			}
		}
	}
	return h
}

func cfErrorMessage(raw []byte, code int) string {
	var parsed struct {
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if json.Unmarshal(raw, &parsed) == nil && len(parsed.Errors) > 0 && parsed.Errors[0].Message != "" {
		return parsed.Errors[0].Message
	}
	return fmt.Sprintf("Cloudflare API returned HTTP %d", code)
}

func (a *app) handleGetCFSaaSConfig(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": loadCFSaaSConfig(a.store)})
}

func (a *app) handleUpdateCFSaaSConfig(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled        *bool   `json:"enabled"`
		ZoneID         *string `json:"zone_id"`
		APIToken       *string `json:"api_token"`
		FallbackOrigin *string `json:"fallback_origin"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.ZoneID != nil {
		z := strings.TrimSpace(*body.ZoneID)
		if z != "" && !cfTokenSafeRe.MatchString(z) {
			writeError(w, r, http.StatusBadRequest, "invalid_zone_id", "Invalid Cloudflare Zone ID format")
			return
		}
		a.store.SetSetting(settingCFSaaSZoneID, z)
	}
	if body.FallbackOrigin != nil {
		f := strings.ToLower(strings.TrimSpace(*body.FallbackOrigin))
		if f != "" && !validDomain(f) {
			writeError(w, r, http.StatusBadRequest, "invalid_fallback", "Fallback origin must be a valid hostname (e.g. tunnel.yourdomain.com)")
			return
		}
		a.store.SetSetting(settingCFSaaSFallbackOrigin, f)
	}
	if body.APIToken != nil {
		t := strings.TrimSpace(*body.APIToken)
		if t != "" {
			if !cfTokenSafeRe.MatchString(t) {
				writeError(w, r, http.StatusBadRequest, "invalid_token", "Invalid Cloudflare API token")
				return
			}
			a.store.SetSetting(settingCFSaaSAPIToken, t)
		}
	}
	if body.Enabled != nil {
		if *body.Enabled {
			a.store.SetSetting(settingCFSaaSEnabled, "true")
		} else {
			a.store.SetSetting(settingCFSaaSEnabled, "false")
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": loadCFSaaSConfig(a.store)})
}

func (a *app) userOwnsHostname(u *User, hostname string) bool {
	if u == nil || u.Role == RoleSuperAdmin {
		return true
	}
	h := strings.ToLower(strings.TrimSpace(hostname))
	for _, site := range a.store.Websites() {
		if !a.canAccessWebsite(u, site) {
			continue
		}
		if strings.EqualFold(site.Domain, h) || strings.EqualFold("www."+site.Domain, h) {
			return true
		}
		for _, al := range site.Aliases {
			if strings.EqualFold(al, h) {
				return true
			}
		}
	}
	for _, appRes := range a.store.Resources("apps") {
		if !a.canAccessOwner(u, appRes.OrganizationID, appRes.OwnerID) {
			continue
		}
		d := strings.ToLower(strings.TrimSpace(fieldStr(appRes, "domain")))
		if d != "" && (d == h || "www."+d == h) {
			return true
		}
		if extras, ok := appRes.Fields["extra_domains"].([]any); ok {
			for _, ex := range extras {
				if s, ok := ex.(string); ok && strings.EqualFold(strings.TrimSpace(s), h) {
					return true
				}
			}
		}
	}
	return false
}

// ensureCFSaaSHostname looks up host in Cloudflare for SaaS Custom Hostnames
// and creates it automatically if not yet registered.
func (a *app) ensureCFSaaSHostname(ctx context.Context, host string) (*cfCustomHostname, error) {
	cfg := loadCFSaaSConfig(a.store)
	if !cfg.Enabled {
		return nil, nil
	}
	host = strings.ToLower(strings.TrimSpace(host))
	if !validDomain(host) {
		return nil, fmt.Errorf("invalid domain")
	}
	tok := strings.TrimSpace(a.store.Setting(settingCFSaaSAPIToken))
	// 1. Check if already registered.
	raw, code, err := cfAPIRequest(ctx, http.MethodGet,
		"/zones/"+cfg.ZoneID+"/custom_hostnames?hostname="+host, tok, nil)
	if err == nil && code >= 200 && code < 300 {
		var env struct {
			Result []map[string]any `json:"result"`
		}
		if json.Unmarshal(raw, &env) == nil {
			for _, row := range env.Result {
				if strings.EqualFold(anyStr(row["hostname"]), host) {
					h := parseCFCustomHostname(row, cfg.FallbackOrigin)
					return &h, nil
				}
			}
		}
	}
	// 2. Auto-register in Cloudflare for SaaS.
	payload := map[string]any{
		"hostname": host,
		"ssl": map[string]any{
			"method": "txt",
			"type":   "dv",
		},
	}
	raw, code, err = cfAPIRequest(ctx, http.MethodPost, "/zones/"+cfg.ZoneID+"/custom_hostnames", tok, payload)
	if err != nil {
		return nil, err
	}
	if code < 200 || code >= 300 {
		return nil, fmt.Errorf("%s", cfErrorMessage(raw, code))
	}
	var env struct {
		Result map[string]any `json:"result"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, err
	}
	h := parseCFCustomHostname(env.Result, cfg.FallbackOrigin)
	return &h, nil
}

func (a *app) handleListCFSaaSHostnames(w http.ResponseWriter, r *http.Request) {
	cfg := loadCFSaaSConfig(a.store)
	if !cfg.Enabled {
		writeJSON(w, http.StatusOK, map[string]any{"data": []cfCustomHostname{}, "config": cfg})
		return
	}
	tok := strings.TrimSpace(a.store.Setting(settingCFSaaSAPIToken))
	raw, code, err := cfAPIRequest(r.Context(), http.MethodGet, "/zones/"+cfg.ZoneID+"/custom_hostnames?per_page=100", tok, nil)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "cf_unreachable", "Could not reach Cloudflare API: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "cf_error", cfErrorMessage(raw, code))
		return
	}
	var env struct {
		Result []map[string]any `json:"result"`
	}
	_ = json.Unmarshal(raw, &env)

	u := userFrom(r.Context())
	items := make([]cfCustomHostname, 0, len(env.Result))
	for _, row := range env.Result {
		h := parseCFCustomHostname(row, cfg.FallbackOrigin)
		if !a.userOwnsHostname(u, h.Hostname) {
			continue
		}
		items = append(items, h)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": items, "config": cfg})
}

func (a *app) handleCreateCFSaaSHostname(w http.ResponseWriter, r *http.Request) {
	cfg := loadCFSaaSConfig(a.store)
	if !cfg.Enabled {
		writeError(w, r, http.StatusBadRequest, "saas_disabled", "Cloudflare for SaaS is not configured by the administrator yet")
		return
	}
	var body struct {
		Hostname string `json:"hostname"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	host := strings.ToLower(strings.TrimSpace(body.Hostname))
	if !validDomain(host) {
		writeError(w, r, http.StatusBadRequest, "invalid_domain", "Enter a valid custom domain (e.g. shop.client.com)")
		return
	}
	u := userFrom(r.Context())
	if !a.userOwnsHostname(u, host) {
		writeError(w, r, http.StatusForbidden, "forbidden", "Create a website or alias for "+host+" in your account before registering it as a custom hostname")
		return
	}
	tok := strings.TrimSpace(a.store.Setting(settingCFSaaSAPIToken))
	payload := map[string]any{
		"hostname": host,
		"ssl": map[string]any{
			"method": "txt",
			"type":   "dv",
		},
	}
	raw, code, err := cfAPIRequest(r.Context(), http.MethodPost, "/zones/"+cfg.ZoneID+"/custom_hostnames", tok, payload)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "cf_unreachable", "Could not reach Cloudflare API: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "cf_error", cfErrorMessage(raw, code))
		return
	}
	var env struct {
		Result map[string]any `json:"result"`
	}
	_ = json.Unmarshal(raw, &env)
	writeJSON(w, http.StatusCreated, map[string]any{"data": parseCFCustomHostname(env.Result, cfg.FallbackOrigin)})
}

func (a *app) handleDeleteCFSaaSHostname(w http.ResponseWriter, r *http.Request) {
	cfg := loadCFSaaSConfig(a.store)
	if !cfg.Enabled {
		writeError(w, r, http.StatusBadRequest, "saas_disabled", "Cloudflare for SaaS is not configured")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" || strings.ContainsAny(id, "/\\ ?#&") {
		writeError(w, r, http.StatusBadRequest, "invalid_id", "Invalid custom hostname ID")
		return
	}
	tok := strings.TrimSpace(a.store.Setting(settingCFSaaSAPIToken))
	u := userFrom(r.Context())
	if u != nil && u.Role != RoleSuperAdmin {
		getRaw, getCode, getErr := cfAPIRequest(r.Context(), http.MethodGet, "/zones/"+cfg.ZoneID+"/custom_hostnames/"+id, tok, nil)
		if getErr != nil || getCode < 200 || getCode >= 300 {
			writeError(w, r, http.StatusNotFound, "not_found", "Custom hostname not found")
			return
		}
		var getEnv struct {
			Result map[string]any `json:"result"`
		}
		_ = json.Unmarshal(getRaw, &getEnv)
		if !a.userOwnsHostname(u, anyStr(getEnv.Result["hostname"])) {
			writeError(w, r, http.StatusForbidden, "forbidden", "Cannot remove another account's custom hostname")
			return
		}
	}
	raw, code, err := cfAPIRequest(r.Context(), http.MethodDelete, "/zones/"+cfg.ZoneID+"/custom_hostnames/"+id, tok, nil)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "cf_unreachable", "Could not reach Cloudflare API: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "cf_error", cfErrorMessage(raw, code))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"deleted": id}})
}
