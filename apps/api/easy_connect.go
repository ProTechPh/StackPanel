// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Easy Connect:
//   1. Auto-detects a customer's DNS provider (Cloudflare, GoDaddy, Namecheap,
//      Porkbun, Hostinger, deSEC, DigitalOcean, Route 53) via NS lookup and
//      checks _domainconnect availability + live CNAME/IP propagation.
//   2. For Cloudflare-hosted customer domains, performs 1-click auto-DNS
//      provisioning (CNAME + optional TXT verification) using a one-time
//      customer API token that is NEVER persisted to disk or store.

type easyConnectDetect struct {
	Domain                 string   `json:"domain"`
	RootDomain             string   `json:"root_domain"`
	Provider               string   `json:"provider"`
	ProviderName           string   `json:"provider_name"`
	AutoSupported          bool     `json:"auto_supported"`
	DomainConnectAvailable bool     `json:"domain_connect_available"`
	Nameservers            []string `json:"nameservers"`
	DashboardURL           string   `json:"dashboard_url,omitempty"`
	TokenURL               string   `json:"token_url,omitempty"`
	CNAMEResolved          string   `json:"cname_resolved,omitempty"`
	IPsResolved            []string `json:"ips_resolved"`
	ExpectedIP             string   `json:"expected_ip,omitempty"`
	Status                 string   `json:"status"` // valid | pending | proxy_detected | invalid
	ProxyDetected          bool     `json:"proxy_detected"`
	RecordType             string   `json:"record_type"`
	RecordName             string   `json:"record_name"`
	RecordValue            string   `json:"record_value,omitempty"`
	Message                string   `json:"message,omitempty"`
	SaaSEnabled            bool     `json:"saas_enabled,omitempty"`
	SaaSStatus             string   `json:"saas_status,omitempty"`
	SaaSSSLStatus          string   `json:"saas_ssl_status,omitempty"`
	VerifyTXTName          string   `json:"verify_txt_name,omitempty"`
	VerifyTXTVal           string   `json:"verify_txt_value,omitempty"`
	SSLTXTName             string   `json:"ssl_txt_name,omitempty"`
	SSLTXTVal              string   `json:"ssl_txt_value,omitempty"`
}

var cloudflareProxyCIDRs = func() []*net.IPNet {
	raw := []string{
		"173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
		"141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
		"197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
		"104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
	}
	var out []*net.IPNet
	for _, s := range raw {
		if _, n, err := net.ParseCIDR(s); err == nil {
			out = append(out, n)
		}
	}
	return out
}()

func isCloudflareProxyIP(ipStr string) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	for _, cidr := range cloudflareProxyCIDRs {
		if cidr.Contains(ip) {
			return true
		}
	}
	return false
}

func detectProviderFromNS(nsList []string) (id, name, dashURL, tokenURL string, auto bool) {
	for _, raw := range nsList {
		ns := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
		switch {
		case strings.HasSuffix(ns, ".ns.cloudflare.com"):
			return "cloudflare", "Cloudflare", "https://dash.cloudflare.com/", "https://dash.cloudflare.com/profile/api-tokens", true
		case strings.HasSuffix(ns, ".domaincontrol.com"):
			return "godaddy", "GoDaddy", "https://dcc.godaddy.com/control/dnsmanagement", "", false
		case strings.HasSuffix(ns, ".registrar-servers.com"):
			return "namecheap", "Namecheap", "https://ap.www.namecheap.com/domains/list/", "", false
		case strings.HasSuffix(ns, ".porkbun.com"):
			return "porkbun", "Porkbun", "https://porkbun.com/account/domainsSpeedy", "", false
		case strings.HasSuffix(ns, ".dns-parking.com"):
			return "hostinger", "Hostinger", "https://hpanel.hostinger.com/domains", "", false
		case strings.HasSuffix(ns, ".desec.io") || strings.HasSuffix(ns, ".desec.org"):
			return "desec", "deSEC", "https://desec.io/domains", "", false
		case strings.HasSuffix(ns, ".digitalocean.com"):
			return "digitalocean", "DigitalOcean", "https://cloud.digitalocean.com/networking/domains", "", false
		case strings.Contains(ns, ".awsdns-"):
			return "route53", "AWS Route 53", "https://console.aws.amazon.com/route53/v2/hostedzones", "", false
		}
	}
	return "unknown", "Custom DNS Provider", "", "", false
}

// candidateParentDomains returns ["shop.client.com", "client.com"] for "shop.client.com".
func candidateParentDomains(domain string) []string {
	parts := strings.Split(strings.ToLower(strings.TrimSpace(domain)), ".")
	var out []string
	for i := 0; i <= len(parts)-2; i++ {
		out = append(out, strings.Join(parts[i:], "."))
	}
	return out
}

func (a *app) handleEasyConnectDetect(w http.ResponseWriter, r *http.Request) {
	domain := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("domain")))
	if !validDomain(domain) {
		writeError(w, r, http.StatusBadRequest, "invalid_domain", "Enter a valid domain name")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	resolver := &net.Resolver{}

	rootDomain := domain
	var nsHosts []string
	for _, cand := range candidateParentDomains(domain) {
		if recs, err := resolver.LookupNS(ctx, cand); err == nil && len(recs) > 0 {
			rootDomain = cand
			for _, rec := range recs {
				nsHosts = append(nsHosts, strings.TrimSuffix(rec.Host, "."))
			}
			break
		}
	}
	if nsHosts == nil {
		nsHosts = []string{}
	}

	dcAvailable := false
	if txts, err := resolver.LookupTXT(ctx, "_domainconnect."+rootDomain); err == nil && len(txts) > 0 {
		dcAvailable = true
	}

	cnameResolved := ""
	if cn, err := resolver.LookupCNAME(ctx, domain); err == nil {
		cn = strings.TrimSuffix(strings.ToLower(cn), ".")
		if cn != "" && cn != domain {
			cnameResolved = cn
		}
	}
	ips, _ := resolver.LookupHost(ctx, domain)
	if ips == nil {
		ips = []string{}
	}

	pID, pName, dashURL, tokenURL, auto := detectProviderFromNS(nsHosts)
	expectedIP := strings.TrimSpace(primaryServerIP(a.store))
	if alt := strings.TrimSpace(a.serverIPRC6()); alt != "" {
		if parsed := net.ParseIP(alt); parsed != nil && !ipOnLoopback(parsed) && (expectedIP == "" || expectedIP == "127.0.0.1") {
			expectedIP = alt
		}
	}

	// Build set of all valid non-loopback IPs belonging to this server.
	validIPs := map[string]bool{}
	if expectedIP != "" {
		validIPs[expectedIP] = true
	}
	if alt := strings.TrimSpace(a.serverIPRC6()); alt != "" {
		if parsed := net.ParseIP(alt); parsed != nil && !ipOnLoopback(parsed) {
			validIPs[alt] = true
		}
	}
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			if addrs, err := iface.Addrs(); err == nil {
				for _, addr := range addrs {
					if n, ok := addr.(*net.IPNet); ok && n.IP != nil && !n.IP.IsLoopback() {
						validIPs[n.IP.String()] = true
					}
				}
			}
		}
	}

	recordName := "@"
	if rootDomain != "" && domain != rootDomain && strings.HasSuffix(domain, "."+rootDomain) {
		recordName = strings.TrimSuffix(domain, "."+rootDomain)
	}

	matched := false
	proxyDetected := false
	for _, ip := range ips {
		if validIPs[ip] {
			matched = true
		}
		if isCloudflareProxyIP(ip) {
			proxyDetected = true
		}
	}

	status := "invalid"
	msg := ""
	recordType := "A"
	recordValue := expectedIP
	var saasEnabled bool
	var saasStatus, saasSSLStatus, verifyTXTName, verifyTXTVal, sslTXTName, sslTXTVal string

	saasCfg := loadCFSaaSConfig(a.store)
	ddnsHost := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(saasCfg.FallbackOrigin), "."))
	if !saasCfg.Enabled && ddnsHost != "" {
		recordType = "CNAME"
		recordValue = ddnsHost
		if ddnsIPs, err := net.DefaultResolver.LookupIPAddr(ctx, ddnsHost); err == nil {
			for _, dip := range ddnsIPs {
				if dip.IP != nil {
					validIPs[dip.IP.String()] = true
				}
			}
			for _, ip := range ips {
				if validIPs[ip] {
					matched = true
				}
			}
		}
		if cnameResolved == ddnsHost {
			matched = true
		}
	}
	if saasCfg.Enabled {
		saasEnabled = true
		recordType = "CNAME"
		recordValue = saasCfg.FallbackOrigin
		proxyDetected = false

		u := userFrom(r.Context())
		var ch *cfCustomHostname
		if a.userOwnsHostname(u, domain) {
			if ensured, err := a.ensureCFSaaSHostname(ctx, domain); err == nil && ensured != nil {
				ch = ensured
			}
		}
		if ch != nil {
			saasStatus = ch.Status
			saasSSLStatus = ch.SSLStatus
			verifyTXTName = ch.VerifyTXTName
			verifyTXTVal = ch.VerifyTXTVal
			sslTXTName = ch.SSLTXTName
			sslTXTVal = ch.SSLTXTVal
		}

		cnameMatches := cnameResolved == saasCfg.FallbackOrigin
		cfResolved := false
		for _, ip := range ips {
			if isCloudflareProxyIP(ip) {
				cfResolved = true
				break
			}
		}

		switch {
		case ch != nil && strings.EqualFold(ch.Status, "active") &&
			(ch.SSLStatus == "" || strings.EqualFold(ch.SSLStatus, "active")) &&
			(cnameMatches || cfResolved):
			status = "valid"
			msg = "Connected via Cloudflare Tunnel (" + saasCfg.FallbackOrigin + ") with active HTTPS."
		case ch != nil && (cnameMatches || cfResolved):
			status = "pending"
			msg = "DNS points to " + saasCfg.FallbackOrigin + " — waiting for Cloudflare verification (Hostname: " + ch.Status + ", SSL: " + ch.SSLStatus + "). Add any TXT record shown below, then refresh."
		case ch != nil:
			status = "invalid"
			msg = "Custom hostname registered (" + ch.Status + "). Add the CNAME record below (" + recordName + " → " + saasCfg.FallbackOrigin + ", DNS only) at your DNS provider."
		case cnameMatches || cfResolved:
			status = "pending"
			msg = "DNS points to " + saasCfg.FallbackOrigin + " — waiting for Cloudflare activation."
		default:
			status = "invalid"
			msg = "Add a CNAME record (" + recordName + " → " + saasCfg.FallbackOrigin + ", DNS only) at your DNS provider."
		}
	} else {
		targetLabel := expectedIP
		if ddnsHost != "" {
			targetLabel = ddnsHost
		}
		switch {
		case matched:
			status = "valid"
			if ddnsHost != "" {
				msg = "DNS CNAME points to this server (" + ddnsHost + ")."
			} else {
				msg = "DNS A record points directly to this server (" + expectedIP + ")."
			}
		case proxyDetected:
			status = "valid"
			proxyDetected = false
			msg = "Connected via Cloudflare Proxy (" + strings.Join(ips, ", ") + ") → " + targetLabel + "."
		case len(ips) == 0:
			status = "invalid"
			if ddnsHost != "" {
				msg = "No DNS record found for " + domain + ". Add a CNAME record pointing to " + ddnsHost + "."
			} else {
				msg = "No DNS A/AAAA record found for " + domain + ". Add an A record pointing to " + expectedIP + "."
			}
		default:
			status = "invalid"
			msg = "Resolves to " + strings.Join(ips, ", ") + " instead of " + targetLabel + "."
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data": easyConnectDetect{
			Domain:                 domain,
			RootDomain:             rootDomain,
			Provider:               pID,
			ProviderName:           pName,
			AutoSupported:          auto,
			DomainConnectAvailable: dcAvailable,
			Nameservers:            nsHosts,
			DashboardURL:           dashURL,
			TokenURL:               tokenURL,
			CNAMEResolved:          cnameResolved,
			IPsResolved:            ips,
			ExpectedIP:             expectedIP,
			Status:                 status,
			ProxyDetected:          proxyDetected,
			RecordType:             recordType,
			RecordName:             recordName,
			RecordValue:            recordValue,
			Message:                msg,
			SaaSEnabled:            saasEnabled,
			SaaSStatus:             saasStatus,
			SaaSSSLStatus:          saasSSLStatus,
			VerifyTXTName:          verifyTXTName,
			VerifyTXTVal:           verifyTXTVal,
			SSLTXTName:             sslTXTName,
			SSLTXTVal:              sslTXTVal,
		},
	})
}

func (a *app) handleEasyConnectCloudflare(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Domain      string `json:"domain"`
		APIToken    string `json:"api_token"`
		CNAMETarget string `json:"cname_target"`
		TXTName     string `json:"txt_name"`
		TXTValue    string `json:"txt_value"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	domain := strings.ToLower(strings.TrimSpace(body.Domain))
	target := strings.ToLower(strings.TrimSpace(body.CNAMETarget))
	tok := strings.TrimSpace(body.APIToken)
	if !validDomain(domain) || !validDomain(target) {
		writeError(w, r, http.StatusBadRequest, "invalid_domain", "Valid domain and CNAME target are required")
		return
	}
	if !cfTokenSafeRe.MatchString(tok) {
		writeError(w, r, http.StatusBadRequest, "invalid_token", "Enter a valid Cloudflare API token with Zone:DNS:Edit permission")
		return
	}

	// Find the customer's Cloudflare zone by walking parent labels (never persists token).
	var cfZoneID, cfZoneName string
	for _, cand := range candidateParentDomains(domain) {
		raw, code, err := cfAPIRequest(r.Context(), http.MethodGet, "/zones?name="+cand, tok, nil)
		if err != nil {
			writeError(w, r, http.StatusBadGateway, "cf_unreachable", "Could not reach Cloudflare API: "+err.Error())
			return
		}
		if code == http.StatusUnauthorized || code == http.StatusForbidden {
			writeError(w, r, http.StatusUnauthorized, "cf_auth_failed", cfErrorMessage(raw, code))
			return
		}
		var env struct {
			Result []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"result"`
		}
		_ = json.Unmarshal(raw, &env)
		if len(env.Result) > 0 {
			cfZoneID = env.Result[0].ID
			cfZoneName = env.Result[0].Name
			break
		}
	}
	if cfZoneID == "" {
		writeError(w, r, http.StatusNotFound, "zone_not_found", "Domain zone not found in this Cloudflare account — check token permissions (Zone:DNS:Edit)")
		return
	}

	upsertRecord := func(rtype, name, content string, proxied bool) error {
		// Check for existing record of same type + name
		raw, code, err := cfAPIRequest(r.Context(), http.MethodGet,
			"/zones/"+cfZoneID+"/dns_records?type="+url.QueryEscape(rtype)+"&name="+url.QueryEscape(name), tok, nil)
		if err != nil {
			return err
		}
		var existing struct {
			Result []struct {
				ID string `json:"id"`
			} `json:"result"`
		}
		if code >= 200 && code < 300 {
			_ = json.Unmarshal(raw, &existing)
		}
		payload := map[string]any{
			"type":    rtype,
			"name":    name,
			"content": content,
			"ttl":     1,
		}
		if rtype == "CNAME" {
			payload["proxied"] = proxied
		}
		if len(existing.Result) > 0 {
			raw, code, err = cfAPIRequest(r.Context(), http.MethodPut, "/zones/"+cfZoneID+"/dns_records/"+existing.Result[0].ID, tok, payload)
		} else {
			raw, code, err = cfAPIRequest(r.Context(), http.MethodPost, "/zones/"+cfZoneID+"/dns_records", tok, payload)
		}
		if err != nil {
			return err
		}
		if code < 200 || code >= 300 {
			return &cfAPIErr{msg: cfErrorMessage(raw, code)}
		}
		return nil
	}

	created := 0
	if err := upsertRecord("CNAME", domain, target, true); err != nil {
		writeError(w, r, http.StatusBadGateway, "cf_dns_failed", "Failed to configure CNAME: "+err.Error())
		return
	}
	created++

	txtName := strings.TrimSpace(body.TXTName)
	txtVal := strings.TrimSpace(body.TXTValue)
	if txtName != "" && txtVal != "" {
		if err := upsertRecord("TXT", txtName, txtVal, false); err != nil {
			writeError(w, r, http.StatusBadGateway, "cf_dns_failed", "CNAME added, but TXT verification record failed: "+err.Error())
			return
		}
		created++
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"configured":      true,
			"zone":            cfZoneName,
			"records_written": created,
		},
	})
}

type cfAPIErr struct{ msg string }

func (e *cfAPIErr) Error() string { return e.msg }
