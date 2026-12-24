// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCFSaaSAndExternalDNSConfigEndpoints(t *testing.T) {
	h := testApp(t)
	code, login := loginPw(t, h, "admin", DemoPassword)
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	tok, _ := login["token"].(string)

	// Save Cloudflare for SaaS config
	body, _ := json.Marshal(map[string]any{
		"enabled":         true,
		"zone_id":         "0123456789abcdef0123456789abcdef",
		"fallback_origin": "tunnel.myhost.app",
		"api_token":       "cf_test_token_1234567890abcdef",
	})
	req := httptest.NewRequest(http.MethodPut, "/api/v1/tunnel/saas/config", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT saas config: got %d (%s)", rec.Code, rec.Body.String())
	}

	// Save External DNS provider (deSEC)
	dnsBody, _ := json.Marshal(map[string]any{
		"provider":  "desec",
		"api_token": "desec_test_token_1234567890abcd",
	})
	req = httptest.NewRequest(http.MethodPut, "/api/v1/dns/provider", bytes.NewReader(dnsBody))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT dns provider: got %d (%s)", rec.Code, rec.Body.String())
	}
	var out struct {
		Data extDNSConfig `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode dns provider: %v", err)
	}
	if out.Data.Provider != "desec" || !out.Data.DNSSECAuto || !out.Data.TokenConfigured {
		t.Fatalf("unexpected dns provider config: %+v", out.Data)
	}
}
