// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"net/http"
	"testing"
)

func TestWebsiteQuotaBlocksAllBypassPaths(t *testing.T) {
	h := testApp(t)
	admin := login(t, h, "admin@stackpanel.local")

	// Create a customer on the 1-website Starter plan.
	code, out := do(t, h, "POST", "/api/v1/accounts", admin,
		`{"name":"Quota User","email":"quota@example.com","password":"Customer!123","role":"customer","plan_id":"plan_starter"}`)
	if code != http.StatusCreated {
		t.Fatalf("create customer: got %d (%v)", code, out)
	}
	_, loginOut := loginPw(t, h, "quota@example.com", "Customer!123")
	custTok := loginOut["token"].(string)

	// 1st website succeeds.
	code, out = do(t, h, "POST", "/api/v1/websites", custTok, `{"domain":"first.example.com"}`)
	if code != http.StatusCreated {
		t.Fatalf("1st website: got %d (%v)", code, out)
	}
	siteID := out["data"].(map[string]any)["id"].(string)

	// 2nd primary website must be blocked (403 quota_exceeded).
	code, out = do(t, h, "POST", "/api/v1/websites", custTok, `{"domain":"second.example.com"}`)
	if code != http.StatusForbidden {
		t.Fatalf("2nd primary website should be blocked (403), got %d (%v)", code, out)
	}

	// Addon domain must also be blocked (403 quota_exceeded).
	code, out = do(t, h, "POST", "/api/v1/domains", custTok, `{"domain":"addon.example.com","kind":"addon"}`)
	if code != http.StatusForbidden {
		t.Fatalf("addon domain should be blocked (403), got %d (%v)", code, out)
	}

	// Subdomain (which creates its own web root + vhost) must also be blocked (403).
	code, out = do(t, h, "POST", "/api/v1/websites/"+siteID+"/subdomains", custTok, `{"subdomain":"blog"}`)
	if code != http.StatusForbidden {
		t.Fatalf("subdomain should be blocked (403) when at website quota, got %d (%v)", code, out)
	}

	// Free subdomain availability check must also report unavailable once plan quota is full.
	code, out = do(t, h, "GET", "/api/v1/domains/free-subdomains/check?slug=another-site", custTok, "")
	if code != http.StatusOK {
		t.Fatalf("free subdomain check: got %d", code)
	}
	data := out["data"].(map[string]any)
	if avail, _ := data["available"].(bool); avail {
		t.Fatalf("free subdomain check should report available=false when website quota is full: %v", data)
	}
}
