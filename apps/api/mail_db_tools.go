// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

// =========================================================================
// 1. Remote MariaDB / MySQL Access Hosts
// =========================================================================

func validRemoteDBHost(h string) bool {
	h = strings.TrimSpace(h)
	if h == "" || len(h) > 128 {
		return false
	}
	if h == "%" {
		return true
	}
	if validIPOrCIDR(h) {
		return true
	}
	// MariaDB wildcard IP like 203.0.113.%
	if strings.HasSuffix(h, ".%") {
		prefix := strings.TrimSuffix(h, ".%")
		parts := strings.Split(prefix, ".")
		if len(parts) >= 1 && len(parts) <= 3 {
			return true
		}
	}
	return validDomain(h)
}

func (a *app) handleListRemoteDBHosts(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	all := a.store.Resources("db_remote_hosts")
	out := make([]Resource, 0, len(all))
	for _, res := range all {
		if actor.Role == RoleSuperAdmin || res.OrganizationID == actor.OrganizationID {
			out = append(out, res)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleAddRemoteDBHost(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Host    string `json:"host"`
		Comment string `json:"comment"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	host := strings.TrimSpace(body.Host)
	if !validRemoteDBHost(host) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid IP, CIDR, hostname, or % wildcard (e.g. 203.0.113.10 or 203.0.113.%)")
		return
	}
	for _, existing := range a.store.Resources("db_remote_hosts") {
		if existing.OrganizationID == actor.OrganizationID && fieldStr(existing, "host") == host {
			writeError(w, r, http.StatusConflict, "conflict", "Host "+host+" is already allowed")
			return
		}
	}
	// On real servers, grant existing org DB users access from this host (best-effort)
	applied := false
	if a.prov != nil {
		if _, err := exec.LookPath("mariadb"); err == nil {
			for _, db := range a.store.Resources("databases") {
				if actor.Role != RoleSuperAdmin && db.OrganizationID != actor.OrganizationID {
					continue
				}
				dbName := fieldStr(db, "name")
				dbUser := fieldStr(db, "username")
				if validIdent(dbName) && validIdent(dbUser) {
					sqlStmt := fmt.Sprintf("GRANT ALL PRIVILEGES ON `%s`.* TO '%s'@'%s'; FLUSH PRIVILEGES;",
						dbName, dbUser, strings.ReplaceAll(host, "'", ""))
					cmd := exec.CommandContext(r.Context(), "mariadb", "-e", sqlStmt)
					if err := cmd.Run(); err == nil {
						applied = true
					}
				}
			}
		}
	}
	rec := a.store.CreateResource("db_remote_hosts", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"kind":    "db_remote_host",
			"name":    host,
			"status":  "active",
			"host":    host,
			"comment": strings.TrimSpace(body.Comment),
			"applied": applied,
		},
	})
	a.recordAudit(actor, "database.remote_host.add", host, body.Comment, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "data": rec})
}

func (a *app) handleDeleteRemoteDBHost(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	id := r.PathValue("id")
	rec, ok := a.store.Resource("db_remote_hosts", id)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Remote host not found")
		return
	}
	if actor.Role != RoleSuperAdmin && rec.OrganizationID != actor.OrganizationID {
		writeError(w, r, http.StatusForbidden, "forbidden", "Forbidden")
		return
	}
	host := fieldStr(*rec, "host")
	if a.prov != nil && host != "" {
		if _, err := exec.LookPath("mariadb"); err == nil {
			for _, db := range a.store.Resources("databases") {
				if actor.Role != RoleSuperAdmin && db.OrganizationID != actor.OrganizationID {
					continue
				}
				dbUser := fieldStr(db, "username")
				if validIdent(dbUser) {
					sqlStmt := fmt.Sprintf("DROP USER IF EXISTS '%s'@'%s'; FLUSH PRIVILEGES;",
						dbUser, strings.ReplaceAll(host, "'", ""))
					_ = exec.CommandContext(r.Context(), "mariadb", "-e", sqlStmt).Run()
				}
			}
		}
	}
	a.store.DeleteResource("db_remote_hosts", id)
	a.recordAudit(actor, "database.remote_host.delete", host, "", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// =========================================================================
// 2. Email Routing (Local vs Remote MX), Catch-All, Spam Filter, Delivery Log
// =========================================================================

type mailDomainRouting struct {
	Domain string `json:"domain"`
	Mode   string `json:"mode"` // "local" | "remote" | "auto"
}

type mailCatchAll struct {
	Domain      string `json:"domain"`
	Action      string `json:"action"` // "discard" | "fail" | "forward"
	ForwardTo   string `json:"forward_to"`
	FailMessage string `json:"fail_message"`
}

type mailSpamConfig struct {
	Enabled   bool     `json:"enabled"`
	Threshold int      `json:"threshold"` // 1..10 (default 5)
	Action    string   `json:"action"`    // "tag" | "junk" | "delete"
	Whitelist []string `json:"whitelist"`
	Blacklist []string `json:"blacklist"`
}

func (a *app) userOwnedDomains(actor *User) []string {
	seen := map[string]bool{}
	var out []string
	for _, w := range a.store.Websites() {
		if a.canAccessWebsite(actor, w) && !seen[w.Domain] {
			seen[w.Domain] = true
			out = append(out, w.Domain)
		}
	}
	for _, md := range a.store.Resources("mail_domains") {
		if actor.Role == RoleSuperAdmin || md.OrganizationID == actor.OrganizationID {
			d := strings.ToLower(strings.TrimSpace(fieldStr(md, "domain")))
			if d != "" && !seen[d] {
				seen[d] = true
				out = append(out, d)
			}
		}
	}
	return out
}

func (a *app) actorOwnsDomain(actor *User, domain string) bool {
	if actor.Role == RoleSuperAdmin {
		return true
	}
	domain = strings.ToLower(strings.TrimSpace(domain))
	for _, d := range a.userOwnedDomains(actor) {
		if strings.EqualFold(d, domain) {
			return true
		}
	}
	return false
}

func (a *app) handleGetMailRouting(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	domains := a.userOwnedDomains(actor)
	out := make([]mailDomainRouting, 0, len(domains))
	for _, d := range domains {
		mode := a.store.Setting("mail_routing:" + d)
		if mode == "" {
			mode = "local"
		}
		out = append(out, mailDomainRouting{Domain: d, Mode: mode})
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleSaveMailRouting(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body mailDomainRouting
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Domain = strings.ToLower(strings.TrimSpace(body.Domain))
	if !validDomain(body.Domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain")
		return
	}
	if !a.actorOwnsDomain(actor, body.Domain) {
		writeError(w, r, http.StatusForbidden, "forbidden", "You do not own this domain")
		return
	}
	if body.Mode != "local" && body.Mode != "remote" && body.Mode != "auto" {
		writeError(w, r, http.StatusBadRequest, "validation", "Mode must be local, remote, or auto")
		return
	}
	a.store.SetSetting("mail_routing:"+body.Domain, body.Mode)
	a.recordAudit(actor, "mail.routing.update", body.Domain, body.Mode, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": body})
}

func (a *app) handleGetMailCatchAll(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	domains := a.userOwnedDomains(actor)
	out := make([]mailCatchAll, 0, len(domains))
	for _, d := range domains {
		cfg := mailCatchAll{Domain: d, Action: "fail", FailMessage: "No such user here"}
		if raw := a.store.Setting("mail_catchall:" + d); raw != "" {
			_ = json.Unmarshal([]byte(raw), &cfg)
			cfg.Domain = d
		}
		out = append(out, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleSaveMailCatchAll(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body mailCatchAll
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Domain = strings.ToLower(strings.TrimSpace(body.Domain))
	if !validDomain(body.Domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain")
		return
	}
	if !a.actorOwnsDomain(actor, body.Domain) {
		writeError(w, r, http.StatusForbidden, "forbidden", "You do not own this domain")
		return
	}
	if body.Action != "discard" && body.Action != "fail" && body.Action != "forward" {
		writeError(w, r, http.StatusBadRequest, "validation", "Action must be discard, fail, or forward")
		return
	}
	body.ForwardTo = strings.TrimSpace(body.ForwardTo)
	if body.Action == "forward" && (!strings.Contains(body.ForwardTo, "@") || strings.ContainsAny(body.ForwardTo, " \r\n")) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid forward email address")
		return
	}
	raw, _ := json.Marshal(body)
	a.store.SetSetting("mail_catchall:"+body.Domain, string(raw))
	a.recordAudit(actor, "mail.catchall.update", body.Domain, body.Action+" "+body.ForwardTo, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": body})
}

func (a *app) loadMailSpam(orgID string) mailSpamConfig {
	cfg := mailSpamConfig{
		Enabled:   true,
		Threshold: 5,
		Action:    "junk",
		Whitelist: []string{},
		Blacklist: []string{},
	}
	if raw := a.store.Setting("mail_spam:" + orgID); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.Whitelist == nil {
		cfg.Whitelist = []string{}
	}
	if cfg.Blacklist == nil {
		cfg.Blacklist = []string{}
	}
	return cfg
}

func (a *app) handleGetMailSpam(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"data": a.loadMailSpam(actor.OrganizationID)})
}

func (a *app) handleSaveMailSpam(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body mailSpamConfig
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Threshold < 1 || body.Threshold > 10 {
		writeError(w, r, http.StatusBadRequest, "validation", "Spam score threshold must be between 1 and 10")
		return
	}
	if body.Action != "tag" && body.Action != "junk" && body.Action != "delete" {
		writeError(w, r, http.StatusBadRequest, "validation", "Action must be tag, junk, or delete")
		return
	}
	cleanList := func(in []string) []string {
		out := make([]string, 0, len(in))
		for _, v := range in {
			v = strings.TrimSpace(strings.ToLower(v))
			if v != "" && !strings.ContainsAny(v, " \r\n") {
				out = append(out, v)
			}
		}
		return out
	}
	body.Whitelist = cleanList(body.Whitelist)
	body.Blacklist = cleanList(body.Blacklist)
	raw, _ := json.Marshal(body)
	a.store.SetSetting("mail_spam:"+actor.OrganizationID, string(raw))
	a.recordAudit(actor, "mail.spam.update", actor.OrganizationID, fmt.Sprintf("enabled=%v threshold=%d action=%s", body.Enabled, body.Threshold, body.Action), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": body})
}

type mailDeliveryEntry struct {
	Time      string `json:"time"`
	Recipient string `json:"recipient"`
	Status    string `json:"status"` // delivered | deferred | bounced
	Detail    string `json:"detail"`
}

func parseMailDeliveryLog(r io.Reader, allowedDomains map[string]bool, isAdmin bool) []mailDeliveryEntry {
	var out []mailDeliveryEntry
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 512*1024)
	for sc.Scan() {
		line := sc.Text()
		if !strings.Contains(line, "to=<") || !strings.Contains(line, "status=") {
			continue
		}
		toStart := strings.Index(line, "to=<")
		toEnd := strings.Index(line[toStart+4:], ">")
		if toEnd < 0 {
			continue
		}
		rcpt := strings.ToLower(strings.TrimSpace(line[toStart+4 : toStart+4+toEnd]))
		if !isAdmin {
			at := strings.LastIndexByte(rcpt, '@')
			if at < 0 || !allowedDomains[rcpt[at+1:]] {
				continue
			}
		}
		stIdx := strings.Index(line, "status=")
		rest := line[stIdx+7:]
		status := "deferred"
		switch {
		case strings.HasPrefix(rest, "sent"):
			status = "delivered"
		case strings.HasPrefix(rest, "bounced"):
			status = "bounced"
		case strings.HasPrefix(rest, "deferred"):
			status = "deferred"
		}
		ts := ""
		if len(line) >= 15 {
			ts = line[:15]
		}
		detail := rest
		if len(detail) > 220 {
			detail = detail[:220] + "…"
		}
		out = append(out, mailDeliveryEntry{Time: ts, Recipient: rcpt, Status: status, Detail: detail})
		if len(out) > 100 {
			out = out[len(out)-100:]
		}
	}
	// newest first
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

func (a *app) handleMailDeliveryLog(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if a.prov == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": []mailDeliveryEntry{
			{Time: time.Now().UTC().Format("Jan 02 15:04:05"), Recipient: "hello@example.com", Status: "delivered", Detail: "sent (250 2.0.0 OK — demo mode sample)"},
			{Time: time.Now().UTC().Add(-12 * time.Minute).Format("Jan 02 15:04:05"), Recipient: "bounce@invalid.test", Status: "bounced", Detail: "bounced (550 5.1.1 User unknown — demo mode sample)"},
		}})
		return
	}
	allowed := map[string]bool{}
	for _, d := range a.userOwnedDomains(actor) {
		allowed[strings.ToLower(d)] = true
	}
	var f *os.File
	for _, candidate := range []string{"/var/log/mail.log", "/var/log/maillog"} {
		opened, err := os.Open(candidate)
		if err == nil {
			f = opened
			break
		}
	}
	if f == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": []mailDeliveryEntry{}})
		return
	}
	defer f.Close()
	if st, err := f.Stat(); err == nil && st.Size() > 2<<20 {
		_, _ = f.Seek(st.Size()-(2<<20), io.SeekStart)
	}
	entries := parseMailDeliveryLog(f, allowed, actor.Role == RoleSuperAdmin)
	if entries == nil {
		entries = []mailDeliveryEntry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": entries})
}
