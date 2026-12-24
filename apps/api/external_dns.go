// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// External DNS API Backend (Cloudflare DNS API + deSEC API):
// Lets StackPanel's DNS -> Zones & Records work publicly even when the
// server is behind CGNAT (no open port 53) by syncing zones and records
// over outbound HTTPS (port 443) to Cloudflare or deSEC.

const (
	settingExtDNSProvider  = "ext_dns_provider"   // "local" | "cloudflare" | "desec"
	settingExtDNSToken     = "ext_dns_token"
	settingExtDNSAccountID = "ext_dns_account_id" // optional Cloudflare Account ID for creating zones
)

type extDNSConfig struct {
	Provider        string   `json:"provider"`
	TokenConfigured bool     `json:"token_configured"`
	TokenMasked     string   `json:"token_masked"`
	AccountID       string   `json:"account_id"`
	Nameservers     []string `json:"nameservers"`
	DNSSECAuto      bool     `json:"dnssec_auto"`
}

func loadExtDNSConfig(store Store) extDNSConfig {
	p := strings.ToLower(strings.TrimSpace(store.Setting(settingExtDNSProvider)))
	if p != "cloudflare" && p != "desec" {
		p = "local"
	}
	tok := strings.TrimSpace(store.Setting(settingExtDNSToken))
	acct := strings.TrimSpace(store.Setting(settingExtDNSAccountID))
	var ns []string
	switch p {
	case "desec":
		ns = []string{"ns1.desec.io", "ns2.desec.org"}
	case "cloudflare":
		ns = []string{"Assigned per zone by Cloudflare"}
	default:
		ns = []string{"Local BIND9 (port 53)"}
	}
	return extDNSConfig{
		Provider:        p,
		TokenConfigured: tok != "",
		TokenMasked:     maskTunnelToken(tok),
		AccountID:       acct,
		Nameservers:     ns,
		DNSSECAuto:      p == "desec",
	}
}

func (a *app) handleGetDNSProvider(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": loadExtDNSConfig(a.store)})
}

func (a *app) handleUpdateDNSProvider(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Provider  *string `json:"provider"`
		APIToken  *string `json:"api_token"`
		AccountID *string `json:"account_id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Provider != nil {
		p := strings.ToLower(strings.TrimSpace(*body.Provider))
		if p != "local" && p != "cloudflare" && p != "desec" {
			writeError(w, r, http.StatusBadRequest, "invalid_provider", "Provider must be local, cloudflare, or desec")
			return
		}
		a.store.SetSetting(settingExtDNSProvider, p)
	}
	if body.APIToken != nil {
		t := strings.TrimSpace(*body.APIToken)
		if t != "" {
			if !cfTokenSafeRe.MatchString(t) {
				writeError(w, r, http.StatusBadRequest, "invalid_token", "Invalid DNS provider API token")
				return
			}
			a.store.SetSetting(settingExtDNSToken, t)
		}
	}
	if body.AccountID != nil {
		a.store.SetSetting(settingExtDNSAccountID, strings.TrimSpace(*body.AccountID))
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": loadExtDNSConfig(a.store)})
}

func desecRequest(ctx context.Context, method, path, token string, payload any) ([]byte, int, error) {
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://desec.io/api/v1"+path, body)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Token "+token)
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

func (a *app) handleSyncZoneExternal(w http.ResponseWriter, r *http.Request) {
	cfg := loadExtDNSConfig(a.store)
	if cfg.Provider == "local" {
		writeError(w, r, http.StatusBadRequest, "local_dns", "Select Cloudflare or deSEC as the DNS provider first")
		return
	}
	tok := strings.TrimSpace(a.store.Setting(settingExtDNSToken))
	if tok == "" {
		writeError(w, r, http.StatusBadRequest, "missing_token", "Configure the external DNS API token first")
		return
	}

	zoneID := strings.TrimSpace(r.PathValue("id"))
	zone, ok := a.store.Resource("dns_zones", zoneID)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "DNS zone not found")
		return
	}
	u := userFrom(r.Context())
	if u != nil && u.Role != RoleSuperAdmin {
		if zone.OrganizationID != u.OrganizationID || (u.Role == RoleCustomer && zone.OwnerID != "" && zone.OwnerID != u.ID) {
			writeError(w, r, http.StatusForbidden, "forbidden", "Cannot sync another account's DNS zone")
			return
		}
	}
	domain := strings.ToLower(strings.TrimSpace(anyStr(zone.Fields["domain"])))
	if !validDomain(domain) {
		writeError(w, r, http.StatusBadRequest, "invalid_domain", "Zone has no valid domain")
		return
	}

	// Collect all records belonging to this zone
	var recs []Resource
	for _, rec := range a.store.Resources("dns_records") {
		if anyStr(rec.Fields["zone_id"]) == zone.ID || strings.EqualFold(anyStr(rec.Fields["domain"]), domain) {
			recs = append(recs, rec)
		}
	}

	if cfg.Provider == "desec" {
		synced, nameservers, err := syncZoneToDeSEC(r.Context(), domain, recs, tok)
		if err != nil {
			writeError(w, r, http.StatusBadGateway, "desec_error", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"provider":    "desec",
				"domain":      domain,
				"synced":      synced,
				"nameservers": nameservers,
			},
		})
		return
	}

	synced, nameservers, err := syncZoneToCloudflare(r.Context(), domain, recs, tok, cfg.AccountID)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "cloudflare_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"provider":    "cloudflare",
			"domain":      domain,
			"synced":      synced,
			"nameservers": nameservers,
		},
	})
}

func syncZoneToDeSEC(ctx context.Context, domain string, recs []Resource, token string) (int, []string, error) {
	// Ensure domain exists in deSEC (201 created or 400 already exists)
	raw, code, err := desecRequest(ctx, http.MethodPost, "/domains/", token, map[string]any{"name": domain})
	if err != nil {
		return 0, nil, fmt.Errorf("deSEC unreachable: %w", err)
	}
	if code != http.StatusCreated && code != http.StatusOK && code != http.StatusBadRequest {
		return 0, nil, fmt.Errorf("deSEC domain create failed (HTTP %d): %s", code, strings.TrimSpace(string(raw)))
	}

	// Group records into deSEC RRsets (subname + type)
	type rrKey struct{ subname, rtype string }
	grouped := map[rrKey][]string{}
	for _, rec := range recs {
		rtype := strings.ToUpper(strings.TrimSpace(anyStr(rec.Fields["type"])))
		val := strings.TrimSpace(anyStr(rec.Fields["value"]))
		if val == "" {
			val = strings.TrimSpace(anyStr(rec.Fields["content"]))
		}
		if rtype == "" || val == "" || rtype == "SOA" || rtype == "NS" {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(anyStr(rec.Fields["name"])))
		sub := ""
		if name != "" && name != "@" && name != domain {
			sub = strings.TrimSuffix(strings.TrimSuffix(name, "."+domain), ".")
		}
		if rtype == "TXT" && !strings.HasPrefix(val, "\"") {
			val = `"` + strings.ReplaceAll(val, `"`, `\"`) + `"`
		}
		if (rtype == "CNAME" || rtype == "MX") && !strings.HasSuffix(val, ".") {
			val += "."
		}
		k := rrKey{sub, rtype}
		grouped[k] = append(grouped[k], val)
	}

	if len(grouped) > 0 {
		rrsets := make([]map[string]any, 0, len(grouped))
		for k, vals := range grouped {
			rrsets = append(rrsets, map[string]any{
				"subname": k.subname,
				"type":    k.rtype,
				"ttl":     3600,
				"records": vals,
			})
		}
		raw, code, err = desecRequest(ctx, http.MethodPut, "/domains/"+domain+"/rrsets/", token, rrsets)
		if err != nil {
			return 0, nil, fmt.Errorf("deSEC sync failed: %w", err)
		}
		if code < 200 || code >= 300 {
			return 0, nil, fmt.Errorf("deSEC RRset sync failed (HTTP %d): %s", code, strings.TrimSpace(string(raw)))
		}
	}
	return len(grouped), []string{"ns1.desec.io", "ns2.desec.org"}, nil
}

func syncZoneToCloudflare(ctx context.Context, domain string, recs []Resource, token, accountID string) (int, []string, error) {
	// Look up zone in Cloudflare
	raw, code, err := cfAPIRequest(ctx, http.MethodGet, "/zones?name="+domain, token, nil)
	if err != nil {
		return 0, nil, fmt.Errorf("Cloudflare unreachable: %w", err)
	}
	if code < 200 || code >= 300 {
		return 0, nil, fmt.Errorf("%s", cfErrorMessage(raw, code))
	}
	var listEnv struct {
		Result []struct {
			ID          string   `json:"id"`
			NameServers []string `json:"name_servers"`
		} `json:"result"`
	}
	_ = json.Unmarshal(raw, &listEnv)

	var cfZoneID string
	var nameservers []string
	if len(listEnv.Result) > 0 {
		cfZoneID = listEnv.Result[0].ID
		nameservers = listEnv.Result[0].NameServers
	} else {
		payload := map[string]any{"name": domain, "type": "full"}
		if accountID != "" {
			payload["account"] = map[string]any{"id": accountID}
		}
		raw, code, err = cfAPIRequest(ctx, http.MethodPost, "/zones", token, payload)
		if err != nil {
			return 0, nil, fmt.Errorf("Cloudflare zone create failed: %w", err)
		}
		if code < 200 || code >= 300 {
			return 0, nil, fmt.Errorf("%s", cfErrorMessage(raw, code))
		}
		var createEnv struct {
			Result struct {
				ID          string   `json:"id"`
				NameServers []string `json:"name_servers"`
			} `json:"result"`
		}
		_ = json.Unmarshal(raw, &createEnv)
		cfZoneID = createEnv.Result.ID
		nameservers = createEnv.Result.NameServers
	}

	synced := 0
	for _, rec := range recs {
		rtype := strings.ToUpper(strings.TrimSpace(anyStr(rec.Fields["type"])))
		val := strings.TrimSpace(anyStr(rec.Fields["value"]))
		if val == "" {
			val = strings.TrimSpace(anyStr(rec.Fields["content"]))
		}
		if rtype == "" || val == "" || rtype == "SOA" || rtype == "NS" {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(anyStr(rec.Fields["name"])))
		if name == "" || name == "@" {
			name = domain
		} else if !strings.HasSuffix(name, domain) {
			name = strings.TrimSuffix(name, ".") + "." + domain
		}
		payload := map[string]any{
			"type":    rtype,
			"name":    name,
			"content": val,
			"ttl":     1,
		}
		// Upsert: update existing record if same type+name exists, otherwise create.
		exRaw, exCode, exErr := cfAPIRequest(ctx, http.MethodGet,
			"/zones/"+cfZoneID+"/dns_records?type="+url.QueryEscape(rtype)+"&name="+url.QueryEscape(name), token, nil)
		var exEnv struct {
			Result []struct {
				ID string `json:"id"`
			} `json:"result"`
		}
		if exErr == nil && exCode >= 200 && exCode < 300 {
			_ = json.Unmarshal(exRaw, &exEnv)
		}
		var rCode int
		var rErr error
		if len(exEnv.Result) > 0 {
			_, rCode, rErr = cfAPIRequest(ctx, http.MethodPut, "/zones/"+cfZoneID+"/dns_records/"+exEnv.Result[0].ID, token, payload)
		} else {
			_, rCode, rErr = cfAPIRequest(ctx, http.MethodPost, "/zones/"+cfZoneID+"/dns_records", token, payload)
		}
		if rErr == nil && rCode >= 200 && rCode < 300 {
			synced++
		}
	}
	return synced, nameservers, nil
}
