// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTunnelTokenMaskAndTargetValidation(t *testing.T) {
	if got := maskTunnelToken(""); got != "" {
		t.Fatalf("empty token masked as %q", got)
	}
	if got := maskTunnelToken("sample-tunnel-placeholder-123456"); got != "sample••••••••3456" {
		t.Fatalf("unexpected mask: %q", got)
	}
	if u, ok := validLocalTargetURL(""); !ok || u != "http://127.0.0.1:80" {
		t.Fatalf("empty target default failed: %q %v", u, ok)
	}
	if _, ok := validLocalTargetURL("http://127.0.0.1:8080"); !ok {
		t.Fatal("expected local port target to be valid")
	}
	if _, ok := validLocalTargetURL("https://evil.example.com"); ok {
		t.Fatal("non-local target must be rejected")
	}
}

func TestTunnelStatusAndInvalidToken(t *testing.T) {
	h := testApp(t)
	code, login := loginPw(t, h, "admin", DemoPassword)
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	tok, _ := login["token"].(string)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/tunnel/status", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/tunnel/status: got %d (%s)", rec.Code, rec.Body.String())
	}

	// Reject malformed / shell-injection token
	bad, _ := json.Marshal(map[string]any{"token": "bad; rm -rf /"})
	req = httptest.NewRequest(http.MethodPost, "/api/v1/tunnel/connect", bytes.NewReader(bad))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("malformed token: got %d, want 400", rec.Code)
	}
}
