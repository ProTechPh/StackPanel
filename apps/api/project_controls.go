// SPDX-License-Identifier: AGPL-3.0-only
package main

// Project management endpoints (for both Apps and PHP Websites):
//   1. 1-Click SSL / HTTPS for Apps: POST /api/v1/apps/{id}/ssl
//   2. Per-Project Routing & Firewall (Redirects + IP Blocklist):
//        PUT /api/v1/apps/{id}/routing
//   3. Per-Project HTTP Cron Jobs:
//        GET    /api/v1/projects/{id}/crons
//        POST   /api/v1/projects/{id}/crons
//        DELETE /api/v1/projects/{id}/crons/{cronId}
//        POST   /api/v1/projects/{id}/crons/{cronId}/run

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type projectRedirect struct {
	From string `json:"from"`
	To   string `json:"to"`
	Code int    `json:"code"` // 301 or 302
}

type projectCronJob struct {
	ID             string `json:"id"`
	Schedule       string `json:"schedule"` // 5-field cron: min hour dom mon dow
	Path           string `json:"path"`     // e.g. /api/cron/cleanup
	Method         string `json:"method"`   // GET or POST
	Enabled        bool   `json:"enabled"`
	LastRunAt      string `json:"last_run_at,omitempty"`
	LastStatus     int    `json:"last_status,omitempty"`
	LastDurationMs int64  `json:"last_duration_ms,omitempty"`
	LastError      string `json:"last_error,omitempty"`
}

var safeRedirectPathRe = regexp.MustCompile(`^/[A-Za-z0-9._~/%-]{0,200}$`)
var safeRelDirRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,120}$`)

func sanitizeRelativeDir(raw string) string {
	raw = strings.TrimSpace(raw)
	raw = strings.TrimPrefix(raw, "./")
	raw = strings.Trim(raw, "/")
	if raw == "" || raw == "." {
		return ""
	}
	if strings.Contains(raw, "..") || !safeRelDirRe.MatchString(raw) {
		return ""
	}
	return raw
}

func validateRedirects(in []projectRedirect) ([]projectRedirect, error) {
	if len(in) > 50 {
		return nil, fmt.Errorf("maximum 50 redirect rules per project")
	}
	out := make([]projectRedirect, 0, len(in))
	for _, r := range in {
		from := strings.TrimSpace(r.From)
		to := strings.TrimSpace(r.To)
		if from == "" && to == "" {
			continue
		}
		if !safeRedirectPathRe.MatchString(from) {
			return nil, fmt.Errorf("invalid redirect source path %q (must start with /)", from)
		}
		if !(strings.HasPrefix(to, "/") || strings.HasPrefix(to, "http://") || strings.HasPrefix(to, "https://")) ||
			strings.ContainsAny(to, " \t\r\n;\"'") {
			return nil, fmt.Errorf("invalid redirect destination %q", to)
		}
		code := r.Code
		if code != 301 && code != 302 {
			code = 301
		}
		out = append(out, projectRedirect{From: from, To: to, Code: code})
	}
	return out, nil
}

func redirectsFromField(v any) []projectRedirect {
	if v == nil {
		return nil
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var out []projectRedirect
	_ = json.Unmarshal(raw, &out)
	return out
}

const builtinAnalyticsNginxConf = `# Managed by StackPanel — Cloudflare Proxy & Tunnel (CGNAT) Real-IP + Country Analytics
set_real_ip_from 127.0.0.1;
set_real_ip_from ::1;
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
set_real_ip_from 103.22.200.0/22;
set_real_ip_from 103.31.4.0/22;
set_real_ip_from 141.101.64.0/18;
set_real_ip_from 108.162.192.0/18;
set_real_ip_from 190.93.240.0/20;
set_real_ip_from 188.114.96.0/20;
set_real_ip_from 197.234.240.0/22;
set_real_ip_from 198.41.128.0/17;
set_real_ip_from 162.158.0.0/15;
set_real_ip_from 104.16.0.0/13;
set_real_ip_from 104.24.0.0/14;
set_real_ip_from 172.64.0.0/13;
set_real_ip_from 131.0.72.0/22;
set_real_ip_from 2400:cb00::/32;
set_real_ip_from 2606:4700::/32;
set_real_ip_from 2803:f800::/32;
set_real_ip_from 2405:b500::/32;
set_real_ip_from 2405:8100::/32;
set_real_ip_from 2a06:98c0::/29;
set_real_ip_from 2c0f:f248::/32;
real_ip_header CF-Connecting-IP;
real_ip_recursive on;

log_format stackpanel_combined '$remote_addr - $remote_user [$time_local] '
    '"$request" $status $body_bytes_sent '
    '"$http_referer" "$http_user_agent" "$http_cf_ipcountry"';
`

const builtinDDoSNginxConf = `# Managed by StackPanel — Layer-7 DDoS, Rate Limiting & Slowloris Defense
limit_req_zone $binary_remote_addr zone=sp_req_relaxed:10m rate=50r/s;
limit_req_zone $binary_remote_addr zone=sp_req_normal:10m rate=20r/s;
limit_req_zone $binary_remote_addr zone=sp_req_strict:10m rate=5r/s;
limit_conn_zone $binary_remote_addr zone=sp_conn:10m;
limit_req_status 429;
limit_conn_status 429;

client_body_timeout 15s;
client_header_timeout 15s;
send_timeout 15s;
`

// ensureNginxBuiltinConfs automatically writes StackPanel's built-in Nginx
// analytics (Cloudflare Real-IP + CF-IPCountry) and Layer-7 DDoS rate-limit
// configs on startup so install.sh does not need to manage them.
func (a *app) ensureNginxBuiltinConfs(ctx context.Context) {
	if a.prov == nil || a.prov.cfg.SkipServiceOps {
		return
	}
	confDir := "/etc/nginx/conf.d"
	if st, err := os.Stat(confDir); err != nil || !st.IsDir() {
		return
	}
	changed := false
	files := map[string]string{
		filepath.Join(confDir, "stackpanel-analytics.conf"): builtinAnalyticsNginxConf,
		filepath.Join(confDir, "stackpanel-ddos.conf"):      builtinDDoSNginxConf,
	}
	for path, want := range files {
		cur, err := os.ReadFile(path)
		if err == nil && string(cur) == want {
			continue
		}
		if err := os.WriteFile(path, []byte(want), 0o644); err == nil {
			_ = os.Chmod(path, 0o644)
			changed = true
		}
	}
	if changed {
		_ = a.prov.reloadNginx(ctx)
	}
}

func (a *app) registerProjectControlRoutes(mux *http.ServeMux, auth func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("POST /api/v1/apps/{id}/ssl", auth(a.handleIssueAppSSL))
	mux.HandleFunc("PUT /api/v1/apps/{id}/routing", auth(a.handleSaveAppRouting))
	mux.HandleFunc("GET /api/v1/security/attack-status", auth(a.handleAttackStatus))
	mux.HandleFunc("GET /api/v1/projects/{id}/top-ips", auth(a.handleProjectTopIPs))
	mux.HandleFunc("POST /api/v1/projects/{id}/quick-firewall", auth(a.handleProjectQuickFirewall))
	mux.HandleFunc("GET /api/v1/projects/{id}/nginx-rules", auth(a.handleGetProjectNginxRules))
	mux.HandleFunc("PUT /api/v1/projects/{id}/nginx-rules", auth(a.handlePutProjectNginxRules))
	mux.HandleFunc("GET /api/v1/projects/{id}/security-scan", auth(a.handleGetProjectSecurityScan))
	mux.HandleFunc("POST /api/v1/projects/{id}/security-scan", auth(a.handleRunProjectSecurityScan))
	mux.HandleFunc("POST /api/v1/websites/{id}/staging-clone", auth(a.handleCloneWebsite))
	mux.HandleFunc("GET /api/v1/projects/{id}/crons", auth(a.handleListProjectCrons))
	mux.HandleFunc("POST /api/v1/projects/{id}/crons", auth(a.handleCreateProjectCron))
	mux.HandleFunc("DELETE /api/v1/projects/{id}/crons/{cronId}", auth(a.handleDeleteProjectCron))
	mux.HandleFunc("POST /api/v1/projects/{id}/crons/{cronId}/run", auth(a.handleRunProjectCron))
}

// --- 1. 1-Click SSL / HTTPS for Apps -----------------------------------------

func (a *app) handleIssueAppSSL(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	res, ok := a.resourceForActor(w, r, "apps", r.PathValue("id"))
	if !ok {
		return
	}
	var body struct {
		Email  string `json:"email"`
		Domain string `json:"domain"`
	}
	_ = decodeJSON(w, r, &body)
	domain := strings.ToLower(strings.TrimSpace(body.Domain))
	if domain == "" {
		domain = fieldStr(*res, "domain")
	}
	if !validDomain(domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain for SSL certificate")
		return
	}
	email := strings.TrimSpace(body.Email)
	if email == "" {
		email = "admin@" + domain
	}
	if a.prov == nil {
		updated, _ := a.store.UpdateResource("apps", res.ID, map[string]any{"ssl": true})
		writeJSON(w, http.StatusOK, map[string]any{
			"data":    publicAppResource(*updated),
			"message": "Demo mode: SSL marked active for " + domain,
		})
		return
	}
	out, err := a.prov.IssueSSL(r.Context(), domain, email)
	if err != nil {
		a.job(res.OrganizationID, "app.ssl", domain, "failed", err.Error())
		writeError(w, r, http.StatusBadGateway, "ssl_failed", err.Error())
		return
	}
	updated, _ := a.store.UpdateResource("apps", res.ID, map[string]any{"ssl": true})
	a.job(res.OrganizationID, "app.ssl", domain, "succeeded", "Let's Encrypt SSL issued")
	a.recordAudit(actor, "app.ssl.issue", domain, "ok", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data":    publicAppResource(*updated),
		"output":  out,
		"message": "SSL certificate issued for " + domain,
	})
}

// --- 2. Per-App Routing (Redirects) & Firewall (Blocked IPs) -----------------

func (a *app) handleSaveAppRouting(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	res, ok := a.resourceForActor(w, r, "apps", r.PathValue("id"))
	if !ok {
		return
	}
	var body struct {
		Redirects  []projectRedirect `json:"redirects"`
		BlockedIPs []string          `json:"blocked_ips"`
		RateLimit  string            `json:"rate_limit"` // off | relaxed | normal | strict
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	rateLimit := normalizeRateLimitProfile(body.RateLimit)
	redirects, err := validateRedirects(body.Redirects)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	var cleanIPs []string
	seenIP := map[string]bool{}
	for _, raw := range body.BlockedIPs {
		ip := strings.TrimSpace(raw)
		if ip == "" || seenIP[ip] {
			continue
		}
		if !validIPOrCIDR(ip) {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid IP or CIDR: "+ip)
			return
		}
		seenIP[ip] = true
		cleanIPs = append(cleanIPs, ip)
	}
	if a.prov != nil {
		env, _ := decryptAppEnv(*res)
		spec := appSpecFromFields(
			fieldStr(*res, "slug"),
			fieldStr(*res, "name"),
			fieldStr(*res, "domain"),
			fieldStr(*res, "runtime"),
			int(fieldInt(*res, "port")),
			fieldStr(*res, "start_preset"),
			env,
		)
		spec.ExtraDomains = fieldStrSlice(*res, "extra_domains")
		spec.OutputDir = fieldStr(*res, "output_dir")
		spec.RootDir = fieldStr(*res, "root_dir")
		spec.MaintenanceMode, _ = res.Fields["maintenance_mode"].(bool)
		spec.MaintenanceMsg = fieldStr(*res, "maintenance_msg")
		spec.Redirects = redirects
		spec.BlockedIPs = cleanIPs
		spec.RateLimit = rateLimit
		spec.CPUPercent = int(fieldInt(*res, "cpu_percent"))
		spec.MemoryMB = int(fieldInt(*res, "memory_mb"))
		spec.TasksMax = int(fieldInt(*res, "tasks_max"))
		if err := a.prov.ProvisionApp(r.Context(), spec); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
	}
	updated, _ := a.store.UpdateResource("apps", res.ID, map[string]any{
		"redirects":   redirects,
		"blocked_ips": cleanIPs,
		"rate_limit":  rateLimit,
	})
	a.recordAudit(actor, "app.routing.update", fieldStr(*res, "domain"),
		fmt.Sprintf("redirects=%d blocked_ips=%d rate_limit=%s", len(redirects), len(cleanIPs), rateLimit), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": publicAppResource(*updated)})
}

func normalizeRateLimitProfile(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "relaxed", "normal", "strict":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "off"
	}
}

func nginxRateLimitSnippet(profile string) string {
	if _, err := os.Stat("/etc/nginx/conf.d/stackpanel-ddos.conf"); err != nil {
		return ""
	}
	switch normalizeRateLimitProfile(profile) {
	case "relaxed":
		return "\n    limit_req zone=sp_req_relaxed burst=80 nodelay;\n    limit_conn sp_conn 60;"
	case "normal":
		return "\n    limit_req zone=sp_req_normal burst=40 nodelay;\n    limit_conn sp_conn 30;"
	case "strict":
		return "\n    limit_req zone=sp_req_strict burst=10 nodelay;\n    limit_conn sp_conn 15;"
	default:
		return ""
	}
}

type attackAlert struct {
	ProjectID       string `json:"project_id"`
	Domain          string `json:"domain"`
	Kind            string `json:"kind"` // app | php
	Severity        string `json:"severity"` // high | medium
	Requests5m      int    `json:"requests_5m"`
	Blocked429      int    `json:"blocked_429"`
	Blocked403      int    `json:"blocked_403"`
	Errors5xx       int    `json:"errors_5xx"`
	TopAttackerIP   string `json:"top_attacker_ip,omitempty"`
	TopAttackerHits int    `json:"top_attacker_hits,omitempty"`
	Reason          string `json:"reason"`
}

func scanLogForAttack(logPath, projectID, domain, kind string) *attackAlert {
	f, err := os.Open(logPath)
	if err != nil {
		return nil
	}
	defer f.Close()
	if st, err := f.Stat(); err == nil && st.Size() > 512*1024 {
		_, _ = f.Seek(st.Size()-512*1024, io.SeekStart)
	}
	cutoff := time.Now().UTC().Add(-5 * time.Minute)
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 32*1024), 256*1024)
	reqs, c429, c403, c5xx := 0, 0, 0, 0
	ipHits := map[string]int{}
	for sc.Scan() {
		m := nginxCombinedRe.FindStringSubmatch(sc.Text())
		if len(m) < 7 {
			continue
		}
		t, err := time.Parse("02/Jan/2006:15:04:05 -0700", m[2])
		if err != nil || t.Before(cutoff) {
			continue
		}
		ip := m[1]
		status, _ := strconv.Atoi(m[5])
		reqs++
		ipHits[ip]++
		switch {
		case status == 429:
			c429++
		case status == 403:
			c403++
		case status >= 500:
			c5xx++
		}
	}
	topIP, topHits := "", 0
	for ip, n := range ipHits {
		if n > topHits {
			topIP, topHits = ip, n
		}
	}
	severity, reason := "", ""
	switch {
	case c429 >= 10:
		severity = "high"
		reason = fmt.Sprintf("Rate limiter blocked %d flood requests (HTTP 429) in the last 5 minutes", c429)
	case topHits >= 200:
		severity = "high"
		reason = fmt.Sprintf("Single IP (%s) sent %d requests in 5 minutes", topIP, topHits)
	case reqs >= 1500:
		severity = "high"
		reason = fmt.Sprintf("High traffic spike: %d requests in the last 5 minutes", reqs)
	case c403 >= 25:
		severity = "medium"
		reason = fmt.Sprintf("%d blocked/forbidden requests (HTTP 403) in 5 minutes (possible scanner/probe)", c403)
	}
	if reason == "" {
		return nil
	}
	return &attackAlert{
		ProjectID:       projectID,
		Domain:          domain,
		Kind:            kind,
		Severity:        severity,
		Requests5m:      reqs,
		Blocked429:      c429,
		Blocked403:      c403,
		Errors5xx:       c5xx,
		TopAttackerIP:   topIP,
		TopAttackerHits: topHits,
		Reason:          reason,
	}
}

func (a *app) dispatchAttackAlert(ownerID string, al attackAlert) {
	if !a.allowPersistentAlertCooldown("attack_domain:"+al.Domain, 15*time.Minute) {
		return
	}
	title := fmt.Sprintf("Attack / Traffic Spike Detected: %s", al.Domain)
	body := fmt.Sprintf(
		"Severity: %s\nReason: %s\nRequests (5m): %d | 429: %d | 403: %d | 5xx: %d\nTop IP: %s (%d hits)",
		strings.ToUpper(al.Severity), al.Reason, al.Requests5m, al.Blocked429, al.Blocked403, al.Errors5xx, al.TopAttackerIP, al.TopAttackerHits,
	)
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

// handleAttackStatus scans the last 5 minutes of Nginx access logs for all
// websites & apps accessible to the current user (owner-scoped RBAC).
func (a *app) handleAttackStatus(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	alerts := []attackAlert{}
	if a.prov != nil {
		for _, site := range a.store.Websites() {
			if !a.canAccessWebsite(actor, site) || site.Domain == "" {
				continue
			}
			logPath := filepath.Join(a.prov.siteDir(site.Domain), "logs", "access.log")
			if al := scanLogForAttack(logPath, site.ID, site.Domain, "php"); al != nil {
				alerts = append(alerts, *al)
				a.dispatchAttackAlert(site.OwnerID, *al)
			}
		}
		for _, appRes := range a.store.Resources("apps") {
			if !a.canAccessOwner(actor, appRes.OrganizationID, appRes.OwnerID) {
				continue
			}
			slug := fieldStr(appRes, "slug")
			domain := fieldStr(appRes, "domain")
			if slug == "" || domain == "" {
				continue
			}
			logPath := filepath.Join(a.prov.appDir(slug), "logs", "access.log")
			if al := scanLogForAttack(logPath, appRes.ID, domain, "app"); al != nil {
				alerts = append(alerts, *al)
				a.dispatchAttackAlert(appRes.OwnerID, *al)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"under_attack": len(alerts) > 0,
			"alerts":       alerts,
			"checked_at":   time.Now().UTC().Format(time.RFC3339),
		},
	})
}

// --- 3. Project Cron Jobs (Vercel Crons — Apps & PHP Websites) ---------------

func (a *app) resolveProjectDomainForActor(w http.ResponseWriter, r *http.Request, projectID string) (string, bool) {
	actor := userFrom(r.Context())
	if res, ok := a.store.Resource("apps", projectID); ok {
		if !a.canAccessOwner(actor, res.OrganizationID, res.OwnerID) {
			writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
			return "", false
		}
		return fieldStr(*res, "domain"), true
	}
	if site, ok := a.store.Website(projectID); ok {
		if !a.canAccessWebsite(actor, *site) {
			writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
			return "", false
		}
		return site.Domain, true
	}
	writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
	return "", false
}

func (a *app) loadProjectCrons(projectID string) []projectCronJob {
	raw := a.store.Setting("project_crons:" + projectID)
	if raw == "" {
		return []projectCronJob{}
	}
	var out []projectCronJob
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []projectCronJob{}
	}
	return out
}

func (a *app) saveProjectCrons(projectID string, jobs []projectCronJob) {
	raw, _ := json.Marshal(jobs)
	a.store.SetSetting("project_crons:"+projectID, string(raw))
}

func validProjectCronExpr(expr string) bool {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return false
	}
	re := regexp.MustCompile(`^[0-9*/,-]+$`)
	for _, f := range fields {
		if !re.MatchString(f) {
			return false
		}
	}
	return true
}

func cronFieldMatches(field string, val int) bool {
	if field == "*" {
		return true
	}
	for _, part := range strings.Split(field, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if strings.HasPrefix(part, "*/") {
			step, err := strconv.Atoi(strings.TrimPrefix(part, "*/"))
			if err == nil && step > 0 && val%step == 0 {
				return true
			}
			continue
		}
		if strings.Contains(part, "-") {
			bounds := strings.SplitN(part, "-", 2)
			lo, e1 := strconv.Atoi(bounds[0])
			hi, e2 := strconv.Atoi(bounds[1])
			if e1 == nil && e2 == nil && val >= lo && val <= hi {
				return true
			}
			continue
		}
		if n, err := strconv.Atoi(part); err == nil && n == val {
			return true
		}
	}
	return false
}

func cronMatchesTime(expr string, now time.Time) bool {
	f := strings.Fields(expr)
	if len(f) != 5 {
		return false
	}
	return cronFieldMatches(f[0], now.Minute()) &&
		cronFieldMatches(f[1], now.Hour()) &&
		cronFieldMatches(f[2], now.Day()) &&
		cronFieldMatches(f[3], int(now.Month())) &&
		cronFieldMatches(f[4], int(now.Weekday()))
}

func executeProjectCronHTTP(ctx context.Context, domain string, job *projectCronJob) {
	start := time.Now()
	method := job.Method
	if method != http.MethodPost {
		method = http.MethodGet
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, method, "http://127.0.0.1:80"+job.Path, nil)
	if err != nil {
		job.LastRunAt = time.Now().UTC().Format(time.RFC3339)
		job.LastStatus = 0
		job.LastDurationMs = time.Since(start).Milliseconds()
		job.LastError = err.Error()
		return
	}
	req.Host = domain
	req.Header.Set("User-Agent", "StackPanel-Cron/1.0")
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	job.LastRunAt = time.Now().UTC().Format(time.RFC3339)
	job.LastDurationMs = time.Since(start).Milliseconds()
	if err != nil {
		job.LastStatus = 0
		job.LastError = err.Error()
		return
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	job.LastStatus = resp.StatusCode
	if resp.StatusCode >= 400 {
		job.LastError = fmt.Sprintf("HTTP %d", resp.StatusCode)
	} else {
		job.LastError = ""
	}
}

func (a *app) handleListProjectCrons(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	if _, ok := a.resolveProjectDomainForActor(w, r, projectID); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": a.loadProjectCrons(projectID)})
}

func (a *app) handleCreateProjectCron(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	projectID := r.PathValue("id")
	domain, ok := a.resolveProjectDomainForActor(w, r, projectID)
	if !ok {
		return
	}
	var body struct {
		Schedule string `json:"schedule"`
		Path     string `json:"path"`
		Method   string `json:"method"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sched := strings.TrimSpace(body.Schedule)
	path := strings.TrimSpace(body.Path)
	method := strings.ToUpper(strings.TrimSpace(body.Method))
	if method == "" {
		method = http.MethodGet
	}
	if method != http.MethodGet && method != http.MethodPost {
		writeError(w, r, http.StatusBadRequest, "validation", "method must be GET or POST")
		return
	}
	if !validProjectCronExpr(sched) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid 5-field cron schedule (e.g. 0 * * * *)")
		return
	}
	if !safeRedirectPathRe.MatchString(path) {
		writeError(w, r, http.StatusBadRequest, "validation", "Path must start with / (e.g. /api/cron/sync)")
		return
	}
	jobs := a.loadProjectCrons(projectID)
	if len(jobs) >= 20 {
		writeError(w, r, http.StatusBadRequest, "limit", "Maximum 20 cron jobs per project")
		return
	}
	job := projectCronJob{
		ID:       "pcron_" + randomTokenHex(6),
		Schedule: sched,
		Path:     path,
		Method:   method,
		Enabled:  true,
	}
	jobs = append(jobs, job)
	a.saveProjectCrons(projectID, jobs)
	a.recordAudit(actor, "project.cron.create", domain, sched+" "+method+" "+path, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"data": job})
}

func (a *app) handleDeleteProjectCron(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	cronID := r.PathValue("cronId")
	if _, ok := a.resolveProjectDomainForActor(w, r, projectID); !ok {
		return
	}
	jobs := a.loadProjectCrons(projectID)
	next := make([]projectCronJob, 0, len(jobs))
	found := false
	for _, j := range jobs {
		if j.ID == cronID {
			found = true
			continue
		}
		next = append(next, j)
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Cron job not found")
		return
	}
	a.saveProjectCrons(projectID, next)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *app) handleRunProjectCron(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	cronID := r.PathValue("cronId")
	domain, ok := a.resolveProjectDomainForActor(w, r, projectID)
	if !ok {
		return
	}
	jobs := a.loadProjectCrons(projectID)
	idx := -1
	for i := range jobs {
		if jobs[i].ID == cronID {
			idx = i
			break
		}
	}
	if idx < 0 {
		writeError(w, r, http.StatusNotFound, "not_found", "Cron job not found")
		return
	}
	executeProjectCronHTTP(r.Context(), domain, &jobs[idx])
	a.saveProjectCrons(projectID, jobs)
	writeJSON(w, http.StatusOK, map[string]any{"data": jobs[idx]})
}

// runDueProjectCrons is called every minute from the background ticker in main.go.
func (a *app) runDueProjectCrons(ctx context.Context) {
	now := time.Now()
	runFor := func(projectID, domain string) {
		if domain == "" {
			return
		}
		jobs := a.loadProjectCrons(projectID)
		changed := false
		for i := range jobs {
			if jobs[i].Enabled && cronMatchesTime(jobs[i].Schedule, now) {
				executeProjectCronHTTP(ctx, domain, &jobs[i])
				changed = true
			}
		}
		if changed {
			a.saveProjectCrons(projectID, jobs)
		}
	}
	for _, appRes := range a.store.Resources("apps") {
		runFor(appRes.ID, fieldStr(appRes, "domain"))
	}
	for _, site := range a.store.Websites() {
		runFor(site.ID, site.Domain)
	}
}
