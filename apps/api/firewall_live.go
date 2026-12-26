// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Live Top Attacker IPs + 1-Click Block & "Under Attack Mode" (Multi-Tenant):
//   - GET  /api/v1/projects/{id}/top-ips
//   - POST /api/v1/projects/{id}/quick-firewall
// Owner-scoped RBAC: Super Admin sees all, Reseller sees own + customers',
// Customer sees only their own websites & apps.

type topIPEntry struct {
	IP         string `json:"ip"`
	Country    string `json:"country,omitempty"`
	Hits       int    `json:"hits"`
	Hits403    int    `json:"hits_403"`
	Hits429    int    `json:"hits_429"`
	Hits404    int    `json:"hits_404"`
	Hits5xx    int    `json:"hits_5xx"`
	TopPath    string `json:"top_path,omitempty"`
	UserAgent  string `json:"user_agent,omitempty"`
	LastSeen   string `json:"last_seen,omitempty"`
	Blocked    bool   `json:"blocked"`
	Suspicious bool   `json:"suspicious"`
	Reason     string `json:"reason,omitempty"`
}

var (
	nginxLineRe = regexp.MustCompile(`^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([^"]*)"\s+(\d{3})\s+\S+(?:\s+"[^"]*"\s+"([^"]*)")?(?:\s+"([^"]*)")?`)
	botUAList   = []string{
		"python-requests", "curl/", "wget/", "sqlmap", "nikto", "nmap",
		"masscan", "zgrab", "gobuster", "dirbuster", "ffuf", "nuclei",
		"go-http-client", "scrapy", "libwww-perl", "acunetix", "wpscan",
	}
)

func isSuspiciousUA(ua string) string {
	low := strings.ToLower(ua)
	for _, pat := range botUAList {
		if strings.Contains(low, pat) {
			return pat
		}
	}
	return ""
}

func (a *app) resolveProjectTargetForActor(w http.ResponseWriter, r *http.Request, projectID string) (
	kind string, domain string, logPath string, blockedIPs []string, rateLimit string, sitePtr *Website, appPtr *Resource, ok bool,
) {
	actor := userFrom(r.Context())
	if res, found := a.store.Resource("apps", projectID); found {
		if !a.canAccessOwner(actor, res.OrganizationID, res.OwnerID) {
			writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
			return "", "", "", nil, "", nil, nil, false
		}
		slug := fieldStr(*res, "slug")
		dom := fieldStr(*res, "domain")
		lp := ""
		if a.prov != nil && slug != "" {
			lp = filepath.Join(a.prov.appDir(slug), "logs", "access.log")
		}
		return "app", dom, lp, fieldStrSlice(*res, "blocked_ips"), normalizeRateLimitProfile(fieldStr(*res, "rate_limit")), nil, res, true
	}
	if site, found := a.store.Website(projectID); found {
		if !a.canAccessWebsite(actor, *site) {
			writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
			return "", "", "", nil, "", nil, nil, false
		}
		ctrl := a.loadSiteControls(site.ID)
		lp := ""
		if a.prov != nil && site.Domain != "" {
			lp = filepath.Join(a.prov.siteDir(site.Domain), "logs", "access.log")
		}
		return "php", site.Domain, lp, ctrl.BlockedIPs, normalizeRateLimitProfile(ctrl.RateLimit), site, nil, true
	}
	writeError(w, r, http.StatusNotFound, "not_found", "Project not found")
	return "", "", "", nil, "", nil, nil, false
}

func scanTopIPsFromLog(logPath string, blockedSet map[string]bool, window time.Duration) (entries []topIPEntry, totalReqs int, uniqueIPs int) {
	if logPath == "" {
		return []topIPEntry{}, 0, 0
	}
	f, err := os.Open(logPath)
	if err != nil {
		return []topIPEntry{}, 0, 0
	}
	defer f.Close()

	// Read at most the trailing 2 MB so huge logs never stall the API.
	const maxTailBytes = 2 * 1024 * 1024
	if st, err := f.Stat(); err == nil && st.Size() > maxTailBytes {
		_, _ = f.Seek(st.Size()-maxTailBytes, io.SeekStart)
	}

	cutoff := time.Now().Add(-window)
	type ipAgg struct {
		ip       string
		country  string
		hits     int
		h403     int
		h429     int
		h404     int
		h5xx     int
		paths    map[string]int
		ua       string
		lastSeen time.Time
	}
	byIP := map[string]*ipAgg{}

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 512*1024)
	for sc.Scan() {
		line := sc.Text()
		m := nginxLineRe.FindStringSubmatch(line)
		if len(m) < 5 {
			continue
		}
		ip := m[1]
		if ip == "" || ip == "-" {
			continue
		}
		ts, err := time.Parse("02/Jan/2006:15:04:05 -0700", m[2])
		if err != nil || ts.Before(cutoff) {
			continue
		}
		reqLine := m[3]
		status, _ := strconv.Atoi(m[4])
		ua := ""
		if len(m) > 5 {
			ua = m[5]
		}
		country := ""
		if len(m) > 6 && m[6] != "-" && m[6] != "" && len(m[6]) <= 4 {
			country = m[6]
		}

		path := "/"
		if parts := strings.Fields(reqLine); len(parts) >= 2 {
			path = parts[1]
			if qi := strings.IndexByte(path, '?'); qi >= 0 {
				path = path[:qi]
			}
			if len(path) > 80 {
				path = path[:80] + "…"
			}
		}

		totalReqs++
		ag, ok := byIP[ip]
		if !ok {
			ag = &ipAgg{ip: ip, paths: map[string]int{}}
			byIP[ip] = ag
		}
		ag.hits++
		switch {
		case status == 403:
			ag.h403++
		case status == 429:
			ag.h429++
		case status == 404:
			ag.h404++
		case status >= 500:
			ag.h5xx++
		}
		if len(ag.paths) < 32 || ag.paths[path] > 0 {
			ag.paths[path]++
		}
		if ua != "" && ua != "-" {
			if len(ua) > 90 {
				ua = ua[:90] + "…"
			}
			ag.ua = ua
		}
		if country != "" {
			ag.country = country
		}
		if ts.After(ag.lastSeen) {
			ag.lastSeen = ts
		}
	}

	uniqueIPs = len(byIP)
	out := make([]topIPEntry, 0, len(byIP))
	for _, ag := range byIP {
		topPath := "/"
		topPathHits := 0
		for p, cnt := range ag.paths {
			if cnt > topPathHits {
				topPathHits = cnt
				topPath = p
			}
		}
		suspicious := false
		var reasons []string
		if ag.hits >= 120 {
			suspicious = true
			reasons = append(reasons, fmt.Sprintf("%d reqs", ag.hits))
		}
		if ag.h429 >= 5 {
			suspicious = true
			reasons = append(reasons, fmt.Sprintf("%d rate-limited", ag.h429))
		}
		if ag.h403 >= 10 {
			suspicious = true
			reasons = append(reasons, fmt.Sprintf("%d forbidden", ag.h403))
		}
		if ag.h404 >= 25 {
			suspicious = true
			reasons = append(reasons, fmt.Sprintf("%d 404 probes", ag.h404))
		}
		if bot := isSuspiciousUA(ag.ua); bot != "" {
			suspicious = true
			reasons = append(reasons, "bot/script: "+bot)
		}

		out = append(out, topIPEntry{
			IP:         ag.ip,
			Country:    ag.country,
			Hits:       ag.hits,
			Hits403:    ag.h403,
			Hits429:    ag.h429,
			Hits404:    ag.h404,
			Hits5xx:    ag.h5xx,
			TopPath:    topPath,
			UserAgent:  ag.ua,
			LastSeen:   ag.lastSeen.UTC().Format(time.RFC3339),
			Blocked:    blockedSet[ag.ip],
			Suspicious: suspicious,
			Reason:     strings.Join(reasons, " · "),
		})
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Suspicious != out[j].Suspicious {
			return out[i].Suspicious
		}
		if out[i].Hits != out[j].Hits {
			return out[i].Hits > out[j].Hits
		}
		return out[i].IP < out[j].IP
	})
	if len(out) > 25 {
		out = out[:25]
	}
	return out, totalReqs, uniqueIPs
}

func (a *app) handleProjectTopIPs(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	kind, domain, logPath, blockedIPs, rateLimit, _, _, ok := a.resolveProjectTargetForActor(w, r, projectID)
	if !ok {
		return
	}
	blockedSet := map[string]bool{}
	for _, ip := range blockedIPs {
		blockedSet[strings.TrimSpace(ip)] = true
	}

	windowMins := 15
	entries, totalReqs, uniqueIPs := scanTopIPsFromLog(logPath, blockedSet, 15*time.Minute)
	if len(entries) == 0 {
		windowMins = 60
		entries, totalReqs, uniqueIPs = scanTopIPsFromLog(logPath, blockedSet, 60*time.Minute)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"project_id":        projectID,
			"kind":              kind,
			"domain":            domain,
			"rate_limit":        rateLimit,
			"under_attack_mode": rateLimit == "strict",
			"blocked_ips":       blockedIPs,
			"window_minutes":    windowMins,
			"total_requests":    totalReqs,
			"unique_ips":        uniqueIPs,
			"top_ips":           entries,
			"checked_at":        time.Now().UTC().Format(time.RFC3339),
		},
	})
}

func (a *app) handleProjectQuickFirewall(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	projectID := r.PathValue("id")
	kind, domain, _, blockedIPs, rateLimit, sitePtr, appPtr, ok := a.resolveProjectTargetForActor(w, r, projectID)
	if !ok {
		return
	}

	var body struct {
		Action  string `json:"action"` // block_ip | unblock_ip | under_attack
		IP      string `json:"ip"`
		Enabled bool   `json:"enabled"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	msg := ""
	switch strings.ToLower(strings.TrimSpace(body.Action)) {
	case "block_ip":
		ip := strings.TrimSpace(body.IP)
		if !validIPOrCIDR(ip) {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid IP or CIDR address")
			return
		}
		if ip == "127.0.0.1" || ip == "::1" {
			writeError(w, r, http.StatusBadRequest, "validation", "Cannot block loopback address")
			return
		}
		exists := false
		for _, cur := range blockedIPs {
			if strings.TrimSpace(cur) == ip {
				exists = true
				break
			}
		}
		if !exists {
			blockedIPs = append(blockedIPs, ip)
		}
		msg = fmt.Sprintf("Blocked %s on %s (HTTP 403 applied).", ip, domain)
	case "unblock_ip":
		ip := strings.TrimSpace(body.IP)
		next := make([]string, 0, len(blockedIPs))
		for _, cur := range blockedIPs {
			if strings.TrimSpace(cur) != ip {
				next = append(next, cur)
			}
		}
		blockedIPs = next
		msg = fmt.Sprintf("Unblocked %s on %s.", ip, domain)
	case "under_attack":
		if body.Enabled {
			rateLimit = "strict"
			msg = fmt.Sprintf("Under Attack Mode ENABLED on %s (5 req/s strict limit active).", domain)
		} else {
			rateLimit = "normal"
			msg = fmt.Sprintf("Under Attack Mode disabled on %s (restored to Normal 20 req/s).", domain)
		}
	default:
		writeError(w, r, http.StatusBadRequest, "validation", "Unknown firewall action (use block_ip, unblock_ip, or under_attack)")
		return
	}

	if kind == "php" && sitePtr != nil {
		ctrl := a.loadSiteControls(sitePtr.ID)
		ctrl.BlockedIPs = blockedIPs
		ctrl.RateLimit = rateLimit
		if err := a.applySiteControlsToDisk(r.Context(), sitePtr.Domain, ctrl); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
		a.saveSiteControls(sitePtr.ID, ctrl)
	} else if kind == "app" && appPtr != nil {
		if a.prov != nil {
			env, _ := decryptAppEnv(*appPtr)
			spec := appSpecFromFields(
				fieldStr(*appPtr, "slug"),
				fieldStr(*appPtr, "name"),
				fieldStr(*appPtr, "domain"),
				fieldStr(*appPtr, "runtime"),
				int(fieldInt(*appPtr, "port")),
				fieldStr(*appPtr, "start_preset"),
				env,
			)
			spec.ExtraDomains = fieldStrSlice(*appPtr, "extra_domains")
			spec.OutputDir = fieldStr(*appPtr, "output_dir")
			spec.RootDir = fieldStr(*appPtr, "root_dir")
			spec.MaintenanceMode, _ = appPtr.Fields["maintenance_mode"].(bool)
			spec.MaintenanceMsg = fieldStr(*appPtr, "maintenance_msg")
			spec.Redirects = redirectsFromField(appPtr.Fields["redirects"])
			spec.BlockedIPs = blockedIPs
			spec.RateLimit = rateLimit
			spec.CPUPercent = int(fieldInt(*appPtr, "cpu_percent"))
			spec.MemoryMB = int(fieldInt(*appPtr, "memory_mb"))
			spec.TasksMax = int(fieldInt(*appPtr, "tasks_max"))
			if err := a.prov.ProvisionApp(r.Context(), spec); err != nil {
				writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
				return
			}
		}
		_, _ = a.store.UpdateResource("apps", appPtr.ID, map[string]any{
			"blocked_ips": blockedIPs,
			"rate_limit":  rateLimit,
		})
	}

	a.recordAudit(actor, "firewall.quick."+body.Action, domain, msg, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": msg,
		"data": map[string]any{
			"rate_limit":        rateLimit,
			"under_attack_mode": rateLimit == "strict",
			"blocked_ips":       blockedIPs,
		},
	})
}
