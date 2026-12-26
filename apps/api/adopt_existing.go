// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// 1-Click Adopt Existing Site & DB (Super Admin Only):
//   - GET  /api/v1/admin/adopt/scan       — scans /var/www/* and MariaDB for
//                                           sites & databases not yet registered
//                                           in StackPanel.
//   - POST /api/v1/admin/adopt/site       — registers an existing site on disk
//                                           into StackPanel & assigns an owner
//                                           without modifying/wiping files.
//   - POST /api/v1/admin/adopt/database   — registers an existing MariaDB DB
//                                           into StackPanel & assigns an owner
//                                           without dropping/resetting data.

type unmanagedSiteCandidate struct {
	Domain        string `json:"domain"`
	Path          string `json:"path"`
	DocumentRoot  string `json:"document_root"`
	HasNginxVhost bool   `json:"has_nginx_vhost"`
	HasSSL        bool   `json:"has_ssl"`
	PHPVersion    string `json:"php_version"`
	IsWordPress   bool   `json:"is_wordpress"`
}

type unmanagedDBCandidate struct {
	Name        string  `json:"name"`
	Engine      string  `json:"engine"`
	TablesCount int     `json:"tables_count"`
	SizeMB      float64 `json:"size_mb"`
}

var (
	reAdoptDBName = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
	reVhostPHPFPM = regexp.MustCompile(`php([0-9]+\.[0-9]+)-fpm\.sock`)
	skipWebDirs   = map[string]bool{
		"html": true, "default": true, "acme": true, ".well-known": true,
		"stackpanel": true, "stackpanel-apps": true, "cgi-bin": true,
	}
	skipSysDBs = map[string]bool{
		"information_schema": true, "mysql": true, "performance_schema": true,
		"sys": true, "roundcube": true, "phpmyadmin": true, "test": true,
	}
)

func (a *app) scanUnmanagedSites() []unmanagedSiteCandidate {
	out := []unmanagedSiteCandidate{}
	if a.prov == nil {
		return out
	}
	managed := map[string]bool{}
	for _, w := range a.store.Websites() {
		managed[strings.ToLower(strings.TrimSpace(w.Domain))] = true
	}
	for _, ar := range a.store.Resources("apps") {
		if d := strings.ToLower(strings.TrimSpace(fieldStr(ar, "domain"))); d != "" {
			managed[d] = true
		}
		if slug := strings.ToLower(strings.TrimSpace(fieldStr(ar, "slug"))); slug != "" {
			managed[slug] = true
		}
	}

	webRoot := a.prov.cfg.WebRoot
	if webRoot == "" {
		webRoot = "/var/www"
	}
	entries, err := os.ReadDir(webRoot)
	if err != nil {
		return out
	}

	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(e.Name()))
		if name == "" || strings.HasPrefix(name, ".") || skipWebDirs[name] || managed[name] {
			continue
		}
		if !validDomain(name) {
			continue
		}
		full := filepath.Join(webRoot, e.Name())
		doc := full
		for _, sub := range []string{"public_html", "public", "htdocs", "www"} {
			if st, err := os.Stat(filepath.Join(full, sub)); err == nil && st.IsDir() {
				doc = filepath.Join(full, sub)
				break
			}
		}

		hasVhost := false
		hasSSL := false
		phpVer := "8.3"
		for _, vname := range []string{a.prov.vhostName(name), name, name + ".conf"} {
			vp := filepath.Join(a.prov.cfg.NginxAvailable, vname)
			if raw, err := os.ReadFile(vp); err == nil {
				hasVhost = true
				s := string(raw)
				if strings.Contains(s, "ssl_certificate") || strings.Contains(s, "listen 443") {
					hasSSL = true
				}
				if m := reVhostPHPFPM.FindStringSubmatch(s); len(m) == 2 {
					phpVer = m[1]
				}
				break
			}
		}
		_, wpErr := os.Stat(filepath.Join(doc, "wp-config.php"))
		out = append(out, unmanagedSiteCandidate{
			Domain:        name,
			Path:          full,
			DocumentRoot:  doc,
			HasNginxVhost: hasVhost,
			HasSSL:        hasSSL,
			PHPVersion:    phpVer,
			IsWordPress:   wpErr == nil,
		})
	}

	sort.Slice(out, func(i, j int) bool { return out[i].Domain < out[j].Domain })
	return out
}

func (a *app) scanUnmanagedDBs(ctx context.Context) []unmanagedDBCandidate {
	out := []unmanagedDBCandidate{}
	if a.prov == nil {
		return out
	}
	managed := map[string]bool{}
	for _, r := range a.store.Resources("databases") {
		if n := strings.ToLower(strings.TrimSpace(fieldStr(r, "name"))); n != "" {
			managed[n] = true
		}
	}

	mysqlBin := a.prov.cfg.MysqlBin
	if _, err := os.Stat("/usr/bin/mariadb"); err == nil {
		mysqlBin = "/usr/bin/mariadb"
	} else if mysqlBin == "" {
		mysqlBin = "mysql"
	}
	q := `SELECT s.SCHEMA_NAME, COUNT(t.TABLE_NAME), COALESCE(ROUND(SUM(t.DATA_LENGTH + t.INDEX_LENGTH)/1024/1024, 2), 0)
FROM information_schema.SCHEMATA s
LEFT JOIN information_schema.TABLES t ON s.SCHEMA_NAME = t.TABLE_SCHEMA
GROUP BY s.SCHEMA_NAME
ORDER BY s.SCHEMA_NAME;`
	raw, err := a.prov.run(ctx, "", mysqlBin, "-NBe", q)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Split(strings.TrimSpace(line), "\t")
		if len(fields) < 3 || fields[0] == "" {
			continue
		}
		name := fields[0]
		if !reAdoptDBName.MatchString(name) {
			continue
		}
		low := strings.ToLower(name)
		if skipSysDBs[low] || managed[low] {
			continue
		}
		tables := 0
		sizeMB := 0.0
		if len(fields) >= 2 {
			tables, _ = strconv.Atoi(fields[1])
		}
		if len(fields) >= 3 {
			sizeMB, _ = strconv.ParseFloat(fields[2], 64)
		}
		out = append(out, unmanagedDBCandidate{
			Name:        name,
			Engine:      "mariadb",
			TablesCount: tables,
			SizeMB:      sizeMB,
		})
	}
	return out
}

func (a *app) handleAdoptScan(w http.ResponseWriter, r *http.Request) {
	sites := a.scanUnmanagedSites()
	dbs := a.scanUnmanagedDBs(r.Context())

	type acctOpt struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Email string `json:"email"`
		Role  string `json:"role"`
	}
	accts := []acctOpt{}
	for _, u := range a.store.Users() {
		accts = append(accts, acctOpt{ID: u.ID, Name: u.Name, Email: u.Email, Role: string(u.Role)})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"sites":     sites,
			"databases": dbs,
			"accounts":  accts,
		},
	})
}

func (a *app) resolveAdoptOwner(actor *User, ownerID string) (string, string) {
	ownerID = strings.TrimSpace(ownerID)
	if ownerID != "" {
		if u, ok := a.store.UserByID(ownerID); ok {
			org := u.OrganizationID
			if org == "" {
				org = actor.OrganizationID
			}
			return org, u.ID
		}
	}
	return actor.OrganizationID, actor.ID
}

func (a *app) handleAdoptSite(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Domain     string `json:"domain"`
		OwnerID    string `json:"owner_id"`
		PHPVersion string `json:"php_version"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	domain := strings.ToLower(strings.TrimSpace(body.Domain))
	if !validDomain(domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain name")
		return
	}
	for _, existing := range a.store.Websites() {
		if strings.EqualFold(existing.Domain, domain) {
			writeError(w, r, http.StatusConflict, "already_exists", domain+" is already managed by StackPanel")
			return
		}
	}

	var match *unmanagedSiteCandidate
	for _, cand := range a.scanUnmanagedSites() {
		if strings.EqualFold(cand.Domain, domain) {
			c := cand
			match = &c
			break
		}
	}
	if match == nil {
		writeError(w, r, http.StatusNotFound, "not_found", "Unmanaged directory for "+domain+" not found under /var/www")
		return
	}

	phpVer := strings.TrimSpace(body.PHPVersion)
	if phpVer == "" {
		phpVer = match.PHPVersion
	}
	orgID, ownerID := a.resolveAdoptOwner(actor, body.OwnerID)
	serverID := ""
	if srvs := a.store.Servers(); len(srvs) > 0 {
		serverID = srvs[0].ID
	}

	web := a.store.CreateWebsite(Website{
		OrganizationID: orgID,
		OwnerID:        ownerID,
		Kind:           "primary",
		ServerID:       serverID,
		Domain:         domain,
		DocumentRoot:   match.DocumentRoot,
		PHPVersion:     phpVer,
		Status:         "active",
		SSL:            match.HasSSL,
		WordPress:      match.IsWordPress,
	})
	web2, _ := a.store.UpdateWebsite(web.ID, map[string]any{"status": "active"})
	a.recordAudit(actor, "admin.adopt.site", domain, "Adopted existing site for owner "+ownerID, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"data":    web2,
		"message": fmt.Sprintf("Adopted %s into StackPanel (files & config untouched)!", domain),
	})
}

func (a *app) handleAdoptDatabase(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Name    string `json:"name"`
		OwnerID string `json:"owner_id"`
		DBUser  string `json:"db_user"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	name := strings.TrimSpace(body.Name)
	if !reAdoptDBName.MatchString(name) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid database name")
		return
	}
	for _, existing := range a.store.Resources("databases") {
		if strings.EqualFold(fieldStr(existing, "name"), name) {
			writeError(w, r, http.StatusConflict, "already_exists", name+" is already managed by StackPanel")
			return
		}
	}

	found := false
	for _, cand := range a.scanUnmanagedDBs(r.Context()) {
		if cand.Name == name {
			found = true
			break
		}
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Unmanaged MariaDB database "+name+" not found")
		return
	}

	dbUser := strings.TrimSpace(body.DBUser)
	if dbUser == "" {
		dbUser = name
	}
	orgID, ownerID := a.resolveAdoptOwner(actor, body.OwnerID)
	rec := a.store.CreateResource("databases", Resource{
		OrganizationID: orgID,
		OwnerID:        ownerID,
		Fields: map[string]any{
			"name":       name,
			"username":   dbUser,
			"engine":     "mariadb",
			"host":       "localhost",
			"status":     "active",
			"privileges": []string{"ALL PRIVILEGES"},
			"note":       "Adopted existing MariaDB database (credentials untouched).",
		},
	})
	a.recordAudit(actor, "admin.adopt.database", name, "Adopted existing database for owner "+ownerID, clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"data":    publicResource(rec),
		"message": fmt.Sprintf("Adopted database %s into StackPanel (data untouched)!", name),
	})
}
