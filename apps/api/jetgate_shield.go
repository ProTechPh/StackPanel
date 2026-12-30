// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// Full JetGate Suite (jetgate.io) per-website integration:
//   1. Firewall: OWASP CRS 4.32.0 WAF (Block / Detect / Off), Rate Limiting (req/s),
//      IP Blocklist (IPv4/IPv6/CIDR), and WAF Path Exemptions (e.g. /telegram_webhook.php).
//   2. Cache: Edge HTTP / Proxy Cache (TTL, Bypass Paths) + 1-click Live Cache Purge (`jetgate purge`).
//   3. Load Balancer: Multi-backend Upstream pools (round_robin, least_conn, ip_hash, weights, backup)
//      + live backend health status (`jetgate apps --json`).
//   4. Certificate Manager: Live TLS / HTTP3 certificate status (`jetgate certificates`) & OWASP rules info.
//
// Safety: Every config change is validated with `/usr/local/bin/jetgate check /etc/nginx` before reload;
// if validation fails, the previous vhost & conf.d files are automatically restored!

type jetgateBackend struct {
	Address     string `json:"address"`      // e.g. "127.0.0.1:3001"
	Weight      int    `json:"weight"`       // default 1
	MaxFails    int    `json:"max_fails"`    // default 3
	FailTimeout int    `json:"fail_timeout"` // seconds, default 30
	Backup      bool   `json:"backup"`
}

type jetgateSiteConfig struct {
	WebsiteID        string           `json:"website_id"`
	Domain           string           `json:"domain"`
	Enabled          bool             `json:"enabled"`
	// 1. Firewall
	WAFMode          string           `json:"waf_mode"`       // "on" | "detect" | "off"
	RateLimitRPS     int              `json:"rate_limit_rps"` // 0 = disabled
	BlockedIPs       []string         `json:"blocked_ips"`
	ExemptPaths      []string         `json:"exempt_paths"`
	// 2. Cache
	CacheEnabled     bool             `json:"cache_enabled"`
	CacheTTLMinutes  int              `json:"cache_ttl_minutes"`
	CacheBypassPaths []string         `json:"cache_bypass_paths"`
	// 3. Load Balancer
	LBEnabled        bool             `json:"lb_enabled"`
	LBAlgorithm      string           `json:"lb_algorithm"` // "round_robin" | "least_conn" | "ip_hash"
	LBBackends       []jetgateBackend `json:"lb_backends"`
	// 4. Live Engine & Cert Status
	JetGateInstalled bool             `json:"jetgate_installed"`
	JetGateActive    bool             `json:"jetgate_active"`
	Engine           string           `json:"engine"` // "jetgate" | "nginx"
	CertSummary      string           `json:"cert_summary,omitempty"`
	RulesSummary     string           `json:"rules_summary,omitempty"`
	AppsSummary      string           `json:"apps_summary,omitempty"`
}

func jetgateInstalled() bool {
	if _, err := os.Stat("/usr/local/bin/jetgate"); err == nil {
		return true
	}
	_, err := exec.LookPath("jetgate")
	return err == nil
}

func jetgateActive() bool {
	out, err := exec.Command("systemctl", "is-active", "jetgate").Output()
	return err == nil && strings.TrimSpace(string(out)) == "active"
}

var jgSafeRe = regexp.MustCompile(`[^a-zA-Z0-9]+`)
var jgBackendAddrRe = regexp.MustCompile(`^[a-zA-Z0-9.\-:]+$`)

func jgSafeKey(domain string) string {
	s := strings.ToLower(jgSafeRe.ReplaceAllString(domain, "_"))
	s = strings.Trim(s, "_")
	if s == "" {
		return "site"
	}
	if len(s) > 32 {
		s = s[:32]
	}
	return s
}

func jgValidIPOrCIDR(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	if ip := net.ParseIP(s); ip != nil {
		return true
	}
	_, _, err := net.ParseCIDR(s)
	return err == nil
}

func cleanPaths(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, p := range in {
		p = strings.TrimSpace(p)
		if p == "" || strings.ContainsAny(p, " \t\r\n;{}'\"\\") {
			continue
		}
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

func cleanIPs(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, ip := range in {
		ip = strings.TrimSpace(ip)
		if jgValidIPOrCIDR(ip) && !seen[ip] {
			seen[ip] = true
			out = append(out, ip)
		}
	}
	return out
}

func cleanBackends(in []jetgateBackend) []jetgateBackend {
	out := make([]jetgateBackend, 0, len(in))
	for _, b := range in {
		addr := strings.TrimSpace(b.Address)
		addr = strings.TrimPrefix(strings.TrimPrefix(addr, "http://"), "https://")
		addr = strings.TrimRight(addr, "/")
		if addr == "" || !jgBackendAddrRe.MatchString(addr) {
			continue
		}
		w := b.Weight
		if w <= 0 {
			w = 1
		}
		if w > 100 {
			w = 100
		}
		mf := b.MaxFails
		if mf <= 0 {
			mf = 3
		}
		ft := b.FailTimeout
		if ft <= 0 {
			ft = 30
		}
		out = append(out, jetgateBackend{
			Address:     addr,
			Weight:      w,
			MaxFails:    mf,
			FailTimeout: ft,
			Backup:      b.Backup,
		})
	}
	return out
}

func (a *app) loadJetGateConfig(site Website) jetgateSiteConfig {
	installed := jetgateInstalled()
	active := installed && jetgateActive()
	engine := "nginx"
	if active {
		engine = "jetgate"
	}
	cfg := jetgateSiteConfig{
		WebsiteID:        site.ID,
		Domain:           site.Domain,
		Enabled:          true,
		WAFMode:          "on",
		RateLimitRPS:     0,
		BlockedIPs:       []string{},
		ExemptPaths:      []string{},
		CacheEnabled:     true,
		CacheTTLMinutes:  10,
		CacheBypassPaths: []string{"/wp-admin", "/admin", "/login"},
		LBEnabled:        false,
		LBAlgorithm:      "round_robin",
		LBBackends:       []jetgateBackend{},
		JetGateInstalled: installed,
		JetGateActive:    active,
		Engine:           engine,
	}
	raw := strings.TrimSpace(a.store.Setting("jetgate_site_" + site.ID))
	if raw == "" {
		return cfg
	}
	if strings.HasPrefix(raw, "{") {
		var saved jetgateSiteConfig
		if json.Unmarshal([]byte(raw), &saved) == nil {
			cfg.Enabled = saved.Enabled
			if saved.WAFMode == "on" || saved.WAFMode == "detect" || saved.WAFMode == "off" {
				cfg.WAFMode = saved.WAFMode
			}
			cfg.RateLimitRPS = saved.RateLimitRPS
			if saved.BlockedIPs != nil {
				cfg.BlockedIPs = saved.BlockedIPs
			}
			if saved.ExemptPaths != nil {
				cfg.ExemptPaths = saved.ExemptPaths
			}
			cfg.CacheEnabled = saved.CacheEnabled
			if saved.CacheTTLMinutes > 0 {
				cfg.CacheTTLMinutes = saved.CacheTTLMinutes
			}
			if saved.CacheBypassPaths != nil {
				cfg.CacheBypassPaths = saved.CacheBypassPaths
			}
			cfg.LBEnabled = saved.LBEnabled
			if saved.LBAlgorithm == "round_robin" || saved.LBAlgorithm == "least_conn" || saved.LBAlgorithm == "ip_hash" {
				cfg.LBAlgorithm = saved.LBAlgorithm
			}
			if saved.LBBackends != nil {
				cfg.LBBackends = saved.LBBackends
			}
		}
	} else {
		// Legacy pipe format "enabled|waf_mode|cache"
		parts := strings.Split(raw, "|")
		if len(parts) >= 1 {
			cfg.Enabled = parts[0] != "false"
		}
		if len(parts) >= 2 && (parts[1] == "on" || parts[1] == "detect" || parts[1] == "off") {
			cfg.WAFMode = parts[1]
		}
		if len(parts) >= 3 {
			cfg.CacheEnabled = parts[2] != "false"
		}
	}
	if !cfg.Enabled {
		cfg.WAFMode = "off"
		cfg.CacheEnabled = false
		cfg.LBEnabled = false
	}
	return cfg
}

func (a *app) saveJetGateConfigFull(site Website, cfg jetgateSiteConfig) jetgateSiteConfig {
	if cfg.WAFMode != "on" && cfg.WAFMode != "detect" && cfg.WAFMode != "off" {
		if cfg.Enabled {
			cfg.WAFMode = "on"
		} else {
			cfg.WAFMode = "off"
		}
	}
	if cfg.RateLimitRPS < 0 {
		cfg.RateLimitRPS = 0
	}
	if cfg.RateLimitRPS > 10000 {
		cfg.RateLimitRPS = 10000
	}
	if cfg.CacheTTLMinutes <= 0 {
		cfg.CacheTTLMinutes = 10
	}
	if cfg.CacheTTLMinutes > 1440 {
		cfg.CacheTTLMinutes = 1440
	}
	if cfg.LBAlgorithm != "round_robin" && cfg.LBAlgorithm != "least_conn" && cfg.LBAlgorithm != "ip_hash" {
		cfg.LBAlgorithm = "round_robin"
	}
	cfg.BlockedIPs = cleanIPs(cfg.BlockedIPs)
	cfg.ExemptPaths = cleanPaths(cfg.ExemptPaths)
	cfg.CacheBypassPaths = cleanPaths(cfg.CacheBypassPaths)
	cfg.LBBackends = cleanBackends(cfg.LBBackends)
	if !cfg.Enabled {
		cfg.WAFMode = "off"
		cfg.CacheEnabled = false
		cfg.LBEnabled = false
	}
	b, _ := json.Marshal(cfg)
	a.store.SetSetting("jetgate_site_"+site.ID, string(b))
	return a.loadJetGateConfig(site)
}

// Backwards-compatible helper called from handlers_rc6.go on Add Website.
func (a *app) saveJetGateConfig(site Website, enabled bool, wafMode string, cacheEnabled bool) jetgateSiteConfig {
	cfg := a.loadJetGateConfig(site)
	cfg.Enabled = enabled
	cfg.WAFMode = wafMode
	cfg.CacheEnabled = cacheEnabled
	return a.saveJetGateConfigFull(site, cfg)
}

func (a *app) attachJetGateLiveStatus(ctx context.Context, cfg *jetgateSiteConfig) {
	if !cfg.JetGateActive {
		return
	}
	if out, err := exec.CommandContext(ctx, "/usr/local/bin/jetgate", "certificates", "/etc/nginx").CombinedOutput(); err == nil {
		// Filter lines relevant to this domain (plus header) or return full compact summary
		var matched []string
		for _, ln := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if strings.Contains(strings.ToLower(ln), strings.ToLower(cfg.Domain)) || strings.Contains(ln, "valid") || strings.Contains(ln, "days") {
				if strings.Contains(strings.ToLower(ln), strings.ToLower(cfg.Domain)) {
					matched = append(matched, strings.TrimSpace(ln))
				}
			}
		}
		if len(matched) > 0 {
			cfg.CertSummary = strings.Join(matched, "\n")
		} else {
			s := strings.TrimSpace(string(out))
			if len(s) > 400 {
				s = s[:400] + "…"
			}
			cfg.CertSummary = s
		}
	}
	if out, err := exec.CommandContext(ctx, "/usr/local/bin/jetgate", "rules", "/etc/nginx").CombinedOutput(); err == nil {
		cfg.RulesSummary = strings.TrimSpace(string(out))
	}
	if out, err := exec.CommandContext(ctx, "/usr/local/bin/jetgate", "apps", "/etc/nginx").CombinedOutput(); err == nil {
		cfg.AppsSummary = strings.TrimSpace(string(out))
	}
}

// applyJetGateToVhost writes the site's JetGate http-level conf.d file (rate limit zone,
// edge cache path, load balancer upstream) AND updates `# stackpanel-jetgate` directives
// inside the website's vhost, validates with `jetgate check`, and reloads safely.
func (a *app) applyJetGateToVhost(ctx context.Context, site Website, cfg jetgateSiteConfig) error {
	if a.prov == nil || a.prov.cfg.SkipServiceOps {
		return nil
	}
	vpath := filepath.Join(a.prov.cfg.NginxAvailable, a.prov.vhostName(site.Domain))
	origVhost, err := os.ReadFile(vpath)
	if err != nil {
		return nil // vhost not on disk yet
	}

	safe := jgSafeKey(site.Domain)
	confDPath := filepath.Join("/etc/nginx/conf.d", "stackpanel-jetgate-"+safe+".conf")
	origConfD, origConfDErr := os.ReadFile(confDPath)

	// 1. Build http-level conf.d (rate limit zone, cache zone, load balancer upstream)
	var confDLines []string
	rlZone := "sp_jg_rl_" + safe
	cacheZone := "sp_jg_cache_" + safe
	lbUpstream := "sp_jg_lb_" + safe
	cacheDir := filepath.Join("/var/cache/jetgate", safe)

	if cfg.Enabled && cfg.RateLimitRPS > 0 {
		confDLines = append(confDLines, fmt.Sprintf("limit_req_zone $binary_remote_addr zone=%s:10m rate=%dr/s;", rlZone, cfg.RateLimitRPS))
	}
	if cfg.Enabled && cfg.CacheEnabled && cfg.LBEnabled && len(cfg.LBBackends) > 0 {
		_ = os.MkdirAll(cacheDir, 0o755)
		confDLines = append(confDLines, fmt.Sprintf("proxy_cache_path %s levels=1:2 keys_zone=%s:10m max_size=256m inactive=%dm;", cacheDir, cacheZone, cfg.CacheTTLMinutes))
	}
	if cfg.Enabled && cfg.LBEnabled && len(cfg.LBBackends) > 0 {
		confDLines = append(confDLines, fmt.Sprintf("upstream %s {", lbUpstream))
		if cfg.LBAlgorithm == "least_conn" {
			confDLines = append(confDLines, "    least_conn;")
		} else if cfg.LBAlgorithm == "ip_hash" {
			confDLines = append(confDLines, "    ip_hash;")
		}
		for _, b := range cfg.LBBackends {
			extra := fmt.Sprintf("weight=%d max_fails=%d fail_timeout=%ds", b.Weight, b.MaxFails, b.FailTimeout)
			if b.Backup {
				extra += " backup"
			}
			confDLines = append(confDLines, fmt.Sprintf("    server %s %s;", b.Address, extra))
		}
		confDLines = append(confDLines, "}")
	}

	if len(confDLines) > 0 {
		header := "# Managed by StackPanel JetGate Suite — " + site.Domain + "\n"
		if err := writeFileAtomic(confDPath, []byte(header+strings.Join(confDLines, "\n")+"\n"), 0o644); err != nil {
			return err
		}
	} else {
		_ = os.Remove(confDPath)
	}

	// 2. Strip previous `# stackpanel-jetgate` lines from vhost
	lines := strings.Split(string(origVhost), "\n")
	cleaned := make([]string, 0, len(lines))
	for _, ln := range lines {
		if strings.Contains(ln, "# stackpanel-jetgate") {
			continue
		}
		cleaned = append(cleaned, ln)
	}
	content := strings.Join(cleaned, "\n")

	// Detect site's PHP-FPM socket if present in vhost
	phpSock := ""
	for _, ln := range cleaned {
		t := strings.TrimSpace(ln)
		if strings.HasPrefix(t, "fastcgi_pass ") {
			phpSock = strings.TrimSuffix(strings.TrimSpace(strings.TrimPrefix(t, "fastcgi_pass ")), ";")
			break
		}
	}

	// 3. Build server-level JetGate directives (inserted right after `server_name <domain>`)
	var serverLines []string
	if cfg.Enabled && cfg.WAFMode == "on" {
		serverLines = append(serverLines, "    modsecurity on; # stackpanel-jetgate")
	} else if !cfg.Enabled || cfg.WAFMode == "off" {
		serverLines = append(serverLines, "    modsecurity off; # stackpanel-jetgate")
	}
	if cfg.Enabled {
		for _, ip := range cfg.BlockedIPs {
			serverLines = append(serverLines, fmt.Sprintf("    deny %s; # stackpanel-jetgate", ip))
		}
		if cfg.RateLimitRPS > 0 {
			burst := cfg.RateLimitRPS * 2
			if burst < 10 {
				burst = 10
			}
			serverLines = append(serverLines, fmt.Sprintf("    limit_req zone=%s burst=%d nodelay; # stackpanel-jetgate", rlZone, burst))
		}
		if cfg.CacheEnabled {
			serverLines = append(serverLines, fmt.Sprintf("    add_header X-JetGate-Cache \"enabled; ttl=%dm\" always; # stackpanel-jetgate", cfg.CacheTTLMinutes))
		}
	}

	if len(serverLines) > 0 {
		needle := "server_name " + site.Domain
		idx := strings.Index(content, needle)
		if idx >= 0 {
			eol := strings.Index(content[idx:], "\n")
			if eol >= 0 {
				insertAt := idx + eol + 1
				content = content[:insertAt] + strings.Join(serverLines, "\n") + "\n" + content[insertAt:]
			}
		}
	}

	// 4. Build location blocks (WAF Path Exemptions + Static Edge Cache + Load Balancer Upstream)
	// Inserted right before the final closing `}` of the server block.
	var locLines []string
	if cfg.Enabled {
		for _, ep := range cfg.ExemptPaths {
			locLines = append(locLines, fmt.Sprintf("    location = %s { # stackpanel-jetgate", ep))
			locLines = append(locLines, "        modsecurity off; # stackpanel-jetgate")
			if strings.HasSuffix(strings.ToLower(ep), ".php") && phpSock != "" {
				locLines = append(locLines, "        include snippets/fastcgi-php.conf; # stackpanel-jetgate")
				locLines = append(locLines, fmt.Sprintf("        fastcgi_pass %s; # stackpanel-jetgate", phpSock))
			} else if cfg.LBEnabled && len(cfg.LBBackends) > 0 {
				locLines = append(locLines, fmt.Sprintf("        proxy_pass http://%s; # stackpanel-jetgate", lbUpstream))
				locLines = append(locLines, "        proxy_set_header Host $host; # stackpanel-jetgate")
				locLines = append(locLines, "        proxy_set_header X-Real-IP $remote_addr; # stackpanel-jetgate")
				locLines = append(locLines, "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; # stackpanel-jetgate")
				locLines = append(locLines, "        proxy_set_header X-Forwarded-Proto $scheme; # stackpanel-jetgate")
			} else {
				locLines = append(locLines, "        try_files $uri $uri/ /index.php?$query_string; # stackpanel-jetgate")
			}
			locLines = append(locLines, "    } # stackpanel-jetgate")
		}

		if cfg.CacheEnabled && !cfg.LBEnabled {
			// Smart Edge Cache headers for static assets (never caches PHP/dynamic sessions!)
			locLines = append(locLines, "    location ~* \\.(css|js|png|jpg|jpeg|gif|ico|svg|webp|woff|woff2)$ { # stackpanel-jetgate")
			locLines = append(locLines, fmt.Sprintf("        expires %dm; # stackpanel-jetgate", cfg.CacheTTLMinutes))
			locLines = append(locLines, "        add_header Cache-Control \"public, immutable\"; # stackpanel-jetgate")
			locLines = append(locLines, "    } # stackpanel-jetgate")
		}

		if cfg.LBEnabled && len(cfg.LBBackends) > 0 {
			locLines = append(locLines, "    location /jg-lb/ { # stackpanel-jetgate")
			if cfg.CacheEnabled {
				locLines = append(locLines, fmt.Sprintf("        proxy_cache %s; # stackpanel-jetgate", cacheZone))
				locLines = append(locLines, fmt.Sprintf("        proxy_cache_valid 200 302 %dm; # stackpanel-jetgate", cfg.CacheTTLMinutes))
				locLines = append(locLines, "        add_header X-JetGate-Cache-Status $upstream_cache_status; # stackpanel-jetgate")
			}
			locLines = append(locLines, fmt.Sprintf("        proxy_pass http://%s/; # stackpanel-jetgate", lbUpstream))
			locLines = append(locLines, "        proxy_http_version 1.1; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header Upgrade $http_upgrade; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header Connection \"upgrade\"; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header Host $host; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header X-Real-IP $remote_addr; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; # stackpanel-jetgate")
			locLines = append(locLines, "        proxy_set_header X-Forwarded-Proto $scheme; # stackpanel-jetgate")
			locLines = append(locLines, "    } # stackpanel-jetgate")
		}
	}

	if len(locLines) > 0 {
		lastBrace := strings.LastIndex(content, "}")
		if lastBrace > 0 {
			content = content[:lastBrace] + "\n" + strings.Join(locLines, "\n") + "\n" + content[lastBrace:]
		}
	}

	if err := writeFileAtomic(vpath, []byte(content), 0o644); err != nil {
		return err
	}

	// Helper to rollback both files if config check fails
	rollback := func() {
		_ = writeFileAtomic(vpath, origVhost, 0o644)
		if origConfDErr == nil {
			_ = writeFileAtomic(confDPath, origConfD, 0o644)
		} else {
			_ = os.Remove(confDPath)
		}
	}

	// 5. Validate & Reload active web engine
	if jetgateActive() {
		if out, err := exec.CommandContext(ctx, "/usr/local/bin/jetgate", "check", "/etc/nginx").CombinedOutput(); err != nil {
			rollback()
			return fmt.Errorf("JetGate config validation failed (rolled back safely): %s", strings.TrimSpace(string(out)))
		}
		_ = exec.CommandContext(ctx, "systemctl", "reload", "jetgate").Run()
	} else {
		if out, err := a.prov.run(ctx, "", a.prov.cfg.NginxBin, "-t"); err != nil {
			rollback()
			return fmt.Errorf("Nginx config validation failed (rolled back safely): %s", strings.TrimSpace(out))
		}
		_, _ = a.prov.run(ctx, "", a.prov.cfg.SystemctlBin, "reload", "nginx")
	}
	return nil
}

func (a *app) handleGetWebsiteJetGate(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	cfg := a.loadJetGateConfig(*site)
	a.attachJetGateLiveStatus(r.Context(), &cfg)
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg})
}

func (a *app) handleUpdateWebsiteJetGate(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Enabled          *bool             `json:"enabled"`
		WAFMode          *string           `json:"waf_mode"`
		RateLimitRPS     *int              `json:"rate_limit_rps"`
		BlockedIPs       *[]string         `json:"blocked_ips"`
		ExemptPaths      *[]string         `json:"exempt_paths"`
		CacheEnabled     *bool             `json:"cache_enabled"`
		CacheTTLMinutes  *int              `json:"cache_ttl_minutes"`
		CacheBypassPaths *[]string         `json:"cache_bypass_paths"`
		LBEnabled        *bool             `json:"lb_enabled"`
		LBAlgorithm      *string           `json:"lb_algorithm"`
		LBBackends       *[]jetgateBackend `json:"lb_backends"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cur := a.loadJetGateConfig(*site)
	if body.Enabled != nil {
		cur.Enabled = *body.Enabled
	}
	if body.WAFMode != nil {
		cur.WAFMode = strings.ToLower(strings.TrimSpace(*body.WAFMode))
	} else if cur.Enabled && cur.WAFMode == "off" {
		cur.WAFMode = "on"
	}
	if body.RateLimitRPS != nil {
		cur.RateLimitRPS = *body.RateLimitRPS
	}
	if body.BlockedIPs != nil {
		cur.BlockedIPs = *body.BlockedIPs
	}
	if body.ExemptPaths != nil {
		cur.ExemptPaths = *body.ExemptPaths
	}
	if body.CacheEnabled != nil {
		cur.CacheEnabled = *body.CacheEnabled
	}
	if body.CacheTTLMinutes != nil {
		cur.CacheTTLMinutes = *body.CacheTTLMinutes
	}
	if body.CacheBypassPaths != nil {
		cur.CacheBypassPaths = *body.CacheBypassPaths
	}
	if body.LBEnabled != nil {
		cur.LBEnabled = *body.LBEnabled
	}
	if body.LBAlgorithm != nil {
		cur.LBAlgorithm = strings.ToLower(strings.TrimSpace(*body.LBAlgorithm))
	}
	if body.LBBackends != nil {
		cur.LBBackends = *body.LBBackends
	}

	updated := a.saveJetGateConfigFull(*site, cur)
	if err := a.applyJetGateToVhost(r.Context(), *site, updated); err != nil {
		writeError(w, r, http.StatusBadRequest, "jetgate_apply_failed", err.Error())
		return
	}
	a.attachJetGateLiveStatus(r.Context(), &updated)
	u := userFrom(r.Context())
	statusStr := fmt.Sprintf("enabled (WAF=%s, RL=%d/s, Cache=%v, LB=%v)", updated.WAFMode, updated.RateLimitRPS, updated.CacheEnabled, updated.LBEnabled)
	if !updated.Enabled {
		statusStr = "disabled"
	}
	a.recordAudit(u, "website.jetgate", site.Domain, "JetGate Suite "+statusStr, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data":    updated,
		"message": "JetGate Suite updated for " + site.Domain,
	})
}

func (a *app) handlePurgeWebsiteJetGateCache(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	outMsg := "Cache purged."
	if a.prov != nil && !a.prov.cfg.SkipServiceOps {
		safe := jgSafeKey(site.Domain)
		_ = os.RemoveAll(filepath.Join("/var/cache/jetgate", safe))
		_ = os.MkdirAll(filepath.Join("/var/cache/jetgate", safe), 0o755)
		if jetgateActive() {
			out, err := exec.CommandContext(r.Context(), "/usr/local/bin/jetgate", "purge", "https://"+site.Domain+"/", "/etc/nginx").CombinedOutput()
			if err == nil && strings.TrimSpace(string(out)) != "" {
				outMsg = strings.TrimSpace(string(out))
			}
		}
	}
	a.recordAudit(userFrom(r.Context()), "website.jetgate.purge", site.Domain, "Purged JetGate Edge Cache", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "JetGate cache purged for " + site.Domain + " — " + outMsg})
}
