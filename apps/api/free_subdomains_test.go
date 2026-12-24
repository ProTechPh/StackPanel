// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFreeSubdomainsDefaultsAndCustomProvider(t *testing.T) {
	store := seedStore()
	adminUser, ok := store.UserByEmail("admin@stackpanel.local")
	if !ok {
		t.Fatal("missing seed admin user")
	}

	// Default zero-config provider is sslip.io
	cfg := loadFreeSubdomainConfig(store, adminUser)
	if !cfg.Enabled {
		t.Fatal("expected free subdomains enabled by default")
	}
	if cfg.Provider != "sslip" {
		t.Fatalf("provider = %q, want sslip", cfg.Provider)
	}
	if cfg.Suffix == "" {
		t.Fatal("expected non-empty sslip suffix")
	}

	// traefik.me and lvh.me providers
	store.SetSetting(settingFreeSubProvider, "traefik")
	cfg = loadFreeSubdomainConfig(store, adminUser)
	if cfg.Provider != "traefik" || cfg.Suffix == "" {
		t.Fatalf("traefik provider failed: %+v", cfg)
	}
	store.SetSetting(settingFreeSubProvider, "lvh")
	cfg = loadFreeSubdomainConfig(store, adminUser)
	if cfg.Provider != "lvh" || cfg.Suffix != "lvh.me" || !cfg.IsPrivateIP {
		t.Fatalf("lvh provider failed: %+v", cfg)
	}

	// Cookie-isolation warning triggers when base_domain shares parent with panel_hostname
	store.SetSetting("panel_hostname", "panel.example.com")
	store.SetSetting(settingFreeSubProvider, "custom")
	store.SetSetting(settingFreeSubBaseDomain, "sites.example.com")
	cfg = loadFreeSubdomainConfig(store, adminUser)
	if cfg.Suffix != "sites.example.com" {
		t.Fatalf("suffix = %q, want sites.example.com", cfg.Suffix)
	}
	if cfg.CookieIsolationWarning != "" {
		t.Fatalf("unrelated sibling subdomains should not warn, got %q", cfg.CookieIsolationWarning)
	}

	store.SetSetting(settingFreeSubBaseDomain, "example.com")
	cfg = loadFreeSubdomainConfig(store, adminUser)
	if cfg.CookieIsolationWarning == "" {
		t.Fatal("expected cookie isolation warning when base_domain is parent of panel_hostname")
	}
}

func TestFreeSubdomainsEndpoints(t *testing.T) {
	h := testApp(t)
	code, login := loginPw(t, h, "admin", DemoPassword)
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	tok, _ := login["token"].(string)

	// Update to custom wildcard domain
	body, _ := json.Marshal(map[string]any{
		"enabled":         true,
		"provider":        "custom",
		"base_domain":     "sites.myhost.app",
		"max_per_user":    2,
		"allow_customers": true,
		"reserved":        []string{"vip", "internal"},
	})
	req := httptest.NewRequest(http.MethodPut, "/api/v1/domains/free-subdomains", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT free-subdomains: got %d (%s)", rec.Code, rec.Body.String())
	}

	// Reserved slug is blocked
	req = httptest.NewRequest(http.MethodGet, "/api/v1/domains/free-subdomains/check?slug=admin", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET check reserved: got %d", rec.Code)
	}
	var out struct {
		Data struct {
			Available bool   `json:"available"`
			Domain    string `json:"domain"`
			Reason    string `json:"reason"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode check: %v", err)
	}
	if out.Data.Available {
		t.Fatal("reserved slug 'admin' must not be available")
	}

	// Valid slug is available
	req = httptest.NewRequest(http.MethodGet, "/api/v1/domains/free-subdomains/check?slug=my-cool-app", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode check: %v", err)
	}
	if !out.Data.Available || out.Data.Domain != "my-cool-app.sites.myhost.app" {
		t.Fatalf("expected my-cool-app.sites.myhost.app available, got %+v", out.Data)
	}
}
