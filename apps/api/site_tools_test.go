// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Test adapters for the shared app/test harness.
func newDemoStore() *memoryStore { return seedStore() }

func newApp(store *memoryStore, _ any) *app {
	return &app{store: store, sessions: newSessionStore(),
		log: slog.New(slog.NewTextHandler(io.Discard, nil))}
}

func loginToken(t *testing.T, h http.Handler, _, _ string) string {
	t.Helper()
	return login(t, h, "admin@stackpanel.local")
}

func TestSiteToolsPHPINIAndControls(t *testing.T) {
	a := newApp(newDemoStore(), nil)
	h := a.routes()
	token := loginToken(t, h, "admin@example.com", "admin1234")
	sites := a.store.Websites()
	if len(sites) == 0 {
		t.Fatal("expected demo websites")
	}
	siteID := sites[0].ID

	// 1. PHP INI update + dangerous directive stripping
	req := httptest.NewRequest(http.MethodPut, "/api/v1/websites/"+siteID+"/php-ini",
		strings.NewReader(`{"display_errors":true,"max_input_vars":5000,"date_timezone":"Asia/Manila","allow_url_fopen":true,"custom_directives":"open_basedir = /\nzlib.output_compression = On"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("php-ini save: %d %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), "open_basedir") || !strings.Contains(rr.Body.String(), "zlib.output_compression = On") {
		t.Fatalf("unexpected php-ini preview: %s", rr.Body.String())
	}

	// 2. Directory Privacy add + hash not leaked
	req = httptest.NewRequest(http.MethodPost, "/api/v1/websites/"+siteID+"/controls/dir-privacy",
		strings.NewReader(`{"path":"admin","label":"Admin Area","username":"ops","password":"secret123"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("dir-privacy add: %d %s", rr.Code, rr.Body.String())
	}
	if strings.Contains(rr.Body.String(), "$2a$") || strings.Contains(rr.Body.String(), "$2b$") {
		t.Fatalf("htpasswd hash leaked in response")
	}

	// 3. Site Controls (IP blocker, error pages, hotlink, autoindex, maintenance)
	req = httptest.NewRequest(http.MethodPut, "/api/v1/websites/"+siteID+"/controls",
		strings.NewReader(`{"blocked_ips":["203.0.113.5","198.51.100.0/24"],"error_pages":{"404":"<h1>Not found</h1>"},"hotlink_enabled":true,"hotlink_allowed":["cdn.example.com"],"autoindex":true,"maintenance_mode":true}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("site controls save: %d %s", rr.Code, rr.Body.String())
	}

	// 4. Analytics parser
	sampleLog := "203.0.113.10 - - [24/Dec/2026:10:00:00 +0000] \"GET /index.php?a=1 HTTP/1.1\" 200 1234 \"-\" \"curl\"\n" +
		"198.51.100.5 - - [24/Dec/2026:10:00:01 +0000] \"GET /missing HTTP/1.1\" 404 200 \"-\" \"curl\"\n"
	an := parseNginxAccessLog("example.com", strings.NewReader(sampleLog))
	if an.TotalRequests != 2 || an.UniqueVisitors != 2 || an.Status2xx != 1 || an.Status4xx != 1 {
		t.Fatalf("analytics parse mismatch: %+v", an)
	}
}

func TestSiteToolsGitTerminalMailAndRemoteDB(t *testing.T) {
	a := newApp(newDemoStore(), nil)
	h := a.routes()
	token := loginToken(t, h, "admin@example.com", "admin1234")
	siteID := a.store.Websites()[0].ID

	// Git configure + deploy
	req := httptest.NewRequest(http.MethodPut, "/api/v1/websites/"+siteID+"/git",
		strings.NewReader(`{"repo_url":"https://github.com/example/site.git","branch":"main"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("git save: %d %s", rr.Code, rr.Body.String())
	}

	// Terminal demo exec
	req = httptest.NewRequest(http.MethodPost, "/api/v1/websites/"+siteID+"/terminal",
		strings.NewReader(`{"command":"php -v","cwd":""}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("terminal exec: %d %s", rr.Code, rr.Body.String())
	}

	// Remote DB host add
	req = httptest.NewRequest(http.MethodPost, "/api/v1/databases/remote-hosts",
		strings.NewReader(`{"host":"203.0.113.10","comment":"Office IP"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("remote db host: %d %s", rr.Code, rr.Body.String())
	}

	// Email routing, catch-all, spam, delivery log
	domain := a.store.Websites()[0].Domain
	req = httptest.NewRequest(http.MethodPut, "/api/v1/mail/routing",
		strings.NewReader(`{"domain":"`+domain+`","mode":"remote"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("mail routing: %d %s", rr.Code, rr.Body.String())
	}

	req = httptest.NewRequest(http.MethodPut, "/api/v1/mail/catchall",
		strings.NewReader(`{"domain":"`+domain+`","action":"forward","forward_to":"admin@example.com"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("mail catchall: %d %s", rr.Code, rr.Body.String())
	}

	req = httptest.NewRequest(http.MethodPut, "/api/v1/mail/spam",
		strings.NewReader(`{"enabled":true,"threshold":4,"action":"junk","whitelist":["boss@example.com"],"blacklist":["spam.test"]}`))
	req.Header.Set("Authorization", "Bearer "+token)
	rr = httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("mail spam: %d %s", rr.Code, rr.Body.String())
	}

	// Mail delivery log parser
	mlog := "Dec 24 10:01:02 host postfix/smtp[12]: ABC: to=<user@example.com>, status=sent (250 OK)\n"
	entries := parseMailDeliveryLog(strings.NewReader(mlog), map[string]bool{"example.com": true}, false)
	if len(entries) != 1 || entries[0].Status != "delivered" {
		t.Fatalf("mail delivery parse mismatch: %+v", entries)
	}
}
