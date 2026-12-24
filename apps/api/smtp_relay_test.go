// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSMTPRelayConfigEndpoints(t *testing.T) {
	h := testApp(t)
	code, login := loginPw(t, h, "admin", DemoPassword)
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	tok, _ := login["token"].(string)

	// Invalid port rejected
	bad, _ := json.Marshal(map[string]any{
		"enabled": true,
		"host":    "smtp-relay.brevo.com",
		"port":    9999,
	})
	req := httptest.NewRequest(http.MethodPut, "/api/v1/mail/relay", bytes.NewReader(bad))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid port: got %d, want 400", rec.Code)
	}

	// Valid Brevo relay saved and password is masked on GET
	good, _ := json.Marshal(map[string]any{
		"enabled":      true,
		"host":         "smtp-relay.brevo.com",
		"port":         587,
		"username":     "user@example.com",
		"password":     "unit-test-placeholder-value",
		"from_address": "noreply@example.com",
	})
	req = httptest.NewRequest(http.MethodPut, "/api/v1/mail/relay", bytes.NewReader(good))
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/v1/mail/relay: got %d (%s)", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/v1/mail/relay", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/mail/relay: got %d", rec.Code)
	}
	var out struct {
		Data smtpRelayConfig `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode relay: %v", err)
	}
	if !out.Data.Enabled || out.Data.Host != "smtp-relay.brevo.com" || out.Data.Port != 587 || !out.Data.PasswordConfigured {
		t.Fatalf("unexpected relay config: %+v", out.Data)
	}
}
