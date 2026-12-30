// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// Hybrid Free Subdomain feature:
//   - Zero-config fallback: sslip.io or nip.io (<slug>.<ip-dashed>.sslip.io)
//   - Custom wildcard base domain (Vercel-style): <slug>.<base_domain>
// Includes reserved-slug protection, per-user quota tracking, and a
// cookie-isolation warning if the base domain shares a parent with panel_hostname.

const (
	settingFreeSubEnabled        = "free_subdomains_enabled"
	settingFreeSubProvider       = "free_subdomains_provider"
	settingFreeSubBaseDomain     = "free_subdomains_base_domain"
	settingFreeSubBaseDomains    = "free_subdomains_base_domains"
	settingFreeSubMaxPerUser     = "free_subdomains_max_per_user"
	settingFreeSubAllowCustomers = "free_subdomains_allow_customers"
	settingFreeSubReserved       = "free_subdomains_reserved"
)

var freeSubSlugRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$`)

var defaultReservedSlugs = map[string]bool{
	"admin": true, "panel": true, "api": true, "mail": true, "webmail": true,
	"www": true, "ftp": true, "ns1": true, "ns2": true, "cpanel": true,
	"whm": true, "root": true, "login": true, "auth": true, "sso": true,
	"status": true, "billing": true, "support": true, "security": true,
	"verify": true, "bank": true, "paypal": true, "google": true,
	"apple": true, "microsoft": true, "vercel": true, "localhost": true,
}

type freeSubdomainConfig struct {
	Enabled                bool     `json:"enabled"`
	Provider               string   `json:"provider"` // "sslip" | "nip" | "traefik" | "lvh" | "custom"
	BaseDomain             string   `json:"base_domain"`
	BaseDomains            []string `json:"base_domains"`
	Suffix                 string   `json:"suffix"`
	MaxPerUser             int      `json:"max_per_user"`
	AllowCustomers         bool     `json:"allow_customers"`
	Reserved               []string `json:"reserved"`
	ServerIP               string   `json:"server_ip"`
	IsPrivateIP            bool     `json:"is_private_ip"`
	UsedByUser             int      `json:"used_by_user"`
	AllowedForUser         bool     `json:"allowed_for_user"`
	CookieIsolationWarning string   `json:"cookie_isolation_warning,omitempty"`
}

func primaryServerIP(store Store) string {
	for _, s := range store.Servers() {
		ip := strings.TrimSpace(s.IP)
		if parsed := net.ParseIP(ip); parsed != nil {
			if v4 := parsed.To4(); v4 != nil {
				if ipOnLoopback(v4) {
					continue // e.g. the 10.255.255.254/32 alias on lo in WSL
				}
				return v4.String()
			}
			return parsed.String()
		}
	}
	if ip := primaryIP(); ip != "" {
		return ip
	}
	return "127.0.0.1"
}

// ipOnLoopback reports whether ip is assigned to a loopback interface,
// which makes it useless as a public server address.
func ipOnLoopback(ip net.IP) bool {
	ifaces, err := net.Interfaces()
	if err != nil {
		return false
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagLoopback == 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok && n.IP.Equal(ip) {
				return true
			}
		}
	}
	return false
}

func isPrivateOrLocalIP(ipStr string) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return true
	}
	return ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()
}

func ipToDashedLabel(ip string) string {
	ip = strings.TrimSpace(ip)
	if parsed := net.ParseIP(ip); parsed != nil {
		if v4 := parsed.To4(); v4 != nil {
			return strings.ReplaceAll(v4.String(), ".", "-")
		}
		return strings.ReplaceAll(parsed.String(), ":", "-")
	}
	return "127-0-0-1"
}

func parseReservedList(raw string) []string {
	var out []string
	seen := map[string]bool{}
	for _, part := range strings.Split(raw, ",") {
		s := strings.ToLower(strings.TrimSpace(part))
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func isReservedSlug(slug string, extra []string) bool {
	if defaultReservedSlugs[slug] {
		return true
	}
	for _, r := range extra {
		if r == slug {
			return true
		}
	}
	return false
}

func validFreeSubProvider(p string) bool {
	return p == "sslip" || p == "nip" || p == "traefik" || p == "lvh" || p == "custom"
}

func freeSubdomainSuffix(provider, baseDomain, serverIP string) string {
	switch provider {
	case "custom":
		return strings.ToLower(strings.TrimSpace(baseDomain))
	case "nip":
		return ipToDashedLabel(serverIP) + ".nip.io"
	case "traefik":
		return ipToDashedLabel(serverIP) + ".traefik.me"
	case "lvh":
		return "lvh.me"
	default:
		return ipToDashedLabel(serverIP) + ".sslip.io"
	}
}

func sharesDomainParent(a, b string) bool {
	a = strings.ToLower(strings.TrimSpace(strings.TrimSuffix(a, ".")))
	b = strings.ToLower(strings.TrimSpace(strings.TrimSuffix(b, ".")))
	if a == "" || b == "" {
		return false
	}
	return a == b || strings.HasSuffix(a, "."+b) || strings.HasSuffix(b, "."+a)
}

func parseBaseDomainList(raw string) []string {
	var out []string
	seen := map[string]bool{}
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == '\n' || r == '\r' || r == ';' || r == ' ' || r == '\t'
	}) {
		s := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(part, "*.")))
		if s == "" || seen[s] || !validDomain(s) {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	if out == nil {
		return []string{}
	}
	return out
}

func loadFreeSubdomainConfig(store Store, user *User) freeSubdomainConfig {
	enabled := store.Setting(settingFreeSubEnabled) != "false"
	provider := strings.ToLower(strings.TrimSpace(store.Setting(settingFreeSubProvider)))
	if !validFreeSubProvider(provider) {
		provider = "sslip"
	}
	baseDomains := parseBaseDomainList(store.Setting(settingFreeSubBaseDomains))
	baseDomain := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(store.Setting(settingFreeSubBaseDomain), "*.")))
	if validDomain(baseDomain) {
		found := false
		for _, d := range baseDomains {
			if d == baseDomain {
				found = true
				break
			}
		}
		if !found {
			baseDomains = append([]string{baseDomain}, baseDomains...)
		}
	} else if len(baseDomains) > 0 {
		baseDomain = baseDomains[0]
	} else {
		baseDomain = ""
	}
	if provider == "custom" && !validDomain(baseDomain) {
		provider = "sslip"
		baseDomain = ""
	}
	maxPerUser := 3
	if raw := strings.TrimSpace(store.Setting(settingFreeSubMaxPerUser)); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			maxPerUser = n
		}
	}
	allowCustomers := store.Setting(settingFreeSubAllowCustomers) != "false"
	reserved := parseReservedList(store.Setting(settingFreeSubReserved))
	serverIP := primaryServerIP(store)
	suffix := freeSubdomainSuffix(provider, baseDomain, serverIP)

	// Count used free subdomains across the active suffix AND all configured custom base domains
	checkSuffixes := []string{}
	if suffix != "" {
		checkSuffixes = append(checkSuffixes, "."+suffix)
	}
	if provider == "custom" {
		for _, d := range baseDomains {
			ds := "." + d
			dup := false
			for _, ex := range checkSuffixes {
				if ex == ds {
					dup = true
					break
				}
			}
			if !dup {
				checkSuffixes = append(checkSuffixes, ds)
			}
		}
	}
	used := 0
	if user != nil && len(checkSuffixes) > 0 {
		for _, w := range store.Websites() {
			if user.Role != RoleSuperAdmin && w.OwnerID != user.ID {
				continue
			}
			dom := strings.ToLower(w.Domain)
			for _, ds := range checkSuffixes {
				if strings.HasSuffix(dom, ds) {
					used++
					break
				}
			}
		}
	}

	allowed := enabled && suffix != ""
	if user != nil && user.Role != RoleSuperAdmin && !allowCustomers {
		allowed = false
	}

	var cookieWarn string
	if provider == "custom" && len(baseDomains) > 0 {
		panelHost := store.Setting("panel_hostname")
		for _, d := range baseDomains {
			if sharesDomainParent(panelHost, d) {
				cookieWarn = "Base domain (" + d + ") shares a parent with the panel hostname (" + panelHost + "). Use a separate domain for customer sites to prevent cross-subdomain cookie tossing."
				break
			}
		}
	}

	return freeSubdomainConfig{
		Enabled:                enabled,
		Provider:               provider,
		BaseDomain:             baseDomain,
		BaseDomains:            baseDomains,
		Suffix:                 suffix,
		MaxPerUser:             maxPerUser,
		AllowCustomers:         allowCustomers,
		Reserved:               reserved,
		ServerIP:               serverIP,
		IsPrivateIP:            provider == "lvh" || isPrivateOrLocalIP(serverIP),
		UsedByUser:             used,
		AllowedForUser:         allowed,
		CookieIsolationWarning: cookieWarn,
	}
}

func (a *app) handleGetFreeSubdomains(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r.Context())
	cfg := loadFreeSubdomainConfig(a.store, u)
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg})
}

func (a *app) handleUpdateFreeSubdomains(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled        *bool    `json:"enabled"`
		Provider       *string  `json:"provider"`
		BaseDomain     *string  `json:"base_domain"`
		BaseDomains    []string `json:"base_domains"`
		MaxPerUser     *int     `json:"max_per_user"`
		AllowCustomers *bool    `json:"allow_customers"`
		Reserved       []string `json:"reserved"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	cur := loadFreeSubdomainConfig(a.store, userFrom(r.Context()))
	provider := cur.Provider
	if body.Provider != nil {
		p := strings.ToLower(strings.TrimSpace(*body.Provider))
		if !validFreeSubProvider(p) {
			writeError(w, r, http.StatusBadRequest, "invalid_provider", "Provider must be sslip, nip, traefik, lvh, or custom")
			return
		}
		provider = p
	}
	baseDomains := cur.BaseDomains
	baseDomain := cur.BaseDomain
	if body.BaseDomains != nil {
		baseDomains = parseBaseDomainList(strings.Join(body.BaseDomains, ","))
		if len(baseDomains) > 0 {
			baseDomain = baseDomains[0]
		} else {
			baseDomain = ""
		}
	} else if body.BaseDomain != nil {
		parsed := parseBaseDomainList(*body.BaseDomain)
		if len(parsed) > 0 {
			baseDomains = parsed
			baseDomain = parsed[0]
		} else {
			baseDomains = []string{}
			baseDomain = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(*body.BaseDomain, "*.")))
		}
	}
	if provider == "custom" && !validDomain(baseDomain) {
		writeError(w, r, http.StatusBadRequest, "invalid_domain", "Enter at least one valid base domain (e.g. sites.yourdomain.com) when using a custom wildcard provider")
		return
	}
	if body.MaxPerUser != nil && (*body.MaxPerUser < 0 || *body.MaxPerUser > 1000) {
		writeError(w, r, http.StatusBadRequest, "invalid_quota", "max_per_user must be between 0 and 1000")
		return
	}

	if body.Enabled != nil {
		if *body.Enabled {
			a.store.SetSetting(settingFreeSubEnabled, "true")
		} else {
			a.store.SetSetting(settingFreeSubEnabled, "false")
		}
	}
	a.store.SetSetting(settingFreeSubProvider, provider)
	if body.BaseDomains != nil || body.BaseDomain != nil || provider == "custom" {
		a.store.SetSetting(settingFreeSubBaseDomain, baseDomain)
		a.store.SetSetting(settingFreeSubBaseDomains, strings.Join(baseDomains, ","))
	}
	if body.MaxPerUser != nil {
		a.store.SetSetting(settingFreeSubMaxPerUser, strconv.Itoa(*body.MaxPerUser))
	}
	if body.AllowCustomers != nil {
		if *body.AllowCustomers {
			a.store.SetSetting(settingFreeSubAllowCustomers, "true")
		} else {
			a.store.SetSetting(settingFreeSubAllowCustomers, "false")
		}
	}
	if body.Reserved != nil {
		cleaned := parseReservedList(strings.Join(body.Reserved, ","))
		a.store.SetSetting(settingFreeSubReserved, strings.Join(cleaned, ","))
	}

	cfg := loadFreeSubdomainConfig(a.store, userFrom(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg})
}

func (a *app) handleCheckFreeSubdomain(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r.Context())
	cfg := loadFreeSubdomainConfig(a.store, u)
	slug := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("slug")))
	reqProvider := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("provider")))
	reqBase := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("base_domain")))
	suffix := cfg.Suffix
	if reqProvider != "" && validFreeSubProvider(reqProvider) {
		if reqProvider != "custom" || validDomain(cfg.BaseDomain) {
			suffix = freeSubdomainSuffix(reqProvider, cfg.BaseDomain, cfg.ServerIP)
		}
	}
	if reqBase != "" && (reqProvider == "custom" || (reqProvider == "" && cfg.Provider == "custom")) {
		for _, allowedDom := range cfg.BaseDomains {
			if allowedDom == reqBase {
				suffix = allowedDom
				break
			}
		}
	}
	if !cfg.AllowedForUser || suffix == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"available": false,
				"domain":    "",
				"reason":    "Free subdomains are disabled for your account",
			},
		})
		return
	}
	if !freeSubSlugRe.MatchString(slug) {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"available": false,
				"domain":    "",
				"reason":    "Use 3–63 lowercase letters, numbers, or hyphens (must start and end with a letter or number)",
			},
		})
		return
	}
	if isReservedSlug(slug, cfg.Reserved) {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"available": false,
				"domain":    slug + "." + suffix,
				"reason":    "This subdomain name is reserved",
			},
		})
		return
	}
	if u != nil {
		if err := a.quotaCheck(u.ID, "websites"); err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"data": map[string]any{
					"available": false,
					"domain":    slug + "." + suffix,
					"reason":    err.Error(),
				},
			})
			return
		}
	}
	if u != nil && u.Role != RoleSuperAdmin && cfg.MaxPerUser > 0 && cfg.UsedByUser >= cfg.MaxPerUser {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"available": false,
				"domain":    slug + "." + suffix,
				"reason":    "Free subdomain limit reached (" + strconv.Itoa(cfg.MaxPerUser) + " max)",
			},
		})
		return
	}
	full := slug + "." + suffix
	for _, site := range a.store.Websites() {
		if strings.EqualFold(site.Domain, full) {
			writeJSON(w, http.StatusOK, map[string]any{
				"data": map[string]any{
					"available": false,
					"domain":    full,
					"reason":    "Already in use by another website",
				},
			})
			return
		}
		for _, alias := range site.Aliases {
			if strings.EqualFold(alias, full) {
				writeJSON(w, http.StatusOK, map[string]any{
					"data": map[string]any{
						"available": false,
						"domain":    full,
						"reason":    "Already in use as a domain alias",
					},
				})
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"available": true,
			"domain":    full,
			"reason":    "",
		},
	})
}
