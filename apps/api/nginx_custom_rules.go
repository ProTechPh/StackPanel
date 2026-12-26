// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Custom Nginx Rules Editor (Multi-Tenant):
//   - GET /api/v1/projects/{id}/nginx-rules
//   - PUT /api/v1/projects/{id}/nginx-rules
//   - Super Admin: Safe Presets + Full Raw Nginx Directives (with nginx -t
//     validation and automatic rollback on syntax error).
//   - Reseller & Customer: Safe Presets only (Dotfile protection, Security
//     Headers, CORS, Max Upload Size, SPA fallback, PHP /api/ router).

type nginxRulesPresets struct {
	BlockDotfiles   bool   `json:"block_dotfiles"`
	SecurityHeaders bool   `json:"security_headers"`
	CORSEnabled     bool   `json:"cors_enabled"`
	CORSOrigin      string `json:"cors_origin"`
	ClientMaxBodyMB int    `json:"client_max_body_mb"`
	SPAFallback     bool   `json:"spa_fallback"`
	APIPrefixPHP    bool   `json:"api_prefix_php"`
	GzipStatic      bool   `json:"gzip_static"`
}

type projectNginxRules struct {
	Presets  nginxRulesPresets `json:"presets"`
	RawNginx string            `json:"raw_nginx"`
}

func (a *app) loadProjectNginxRules(projectID string) projectNginxRules {
	var r projectNginxRules
	if raw := strings.TrimSpace(a.store.Setting("project_nginx_rules:" + projectID)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &r)
	}
	if r.Presets.CORSOrigin == "" {
		r.Presets.CORSOrigin = "*"
	}
	return r
}

func (a *app) saveProjectNginxRules(projectID string, rules projectNginxRules) {
	b, _ := json.Marshal(rules)
	a.store.SetSetting("project_nginx_rules:"+projectID, string(b))
}

func sanitizeCORSOrigin(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "*" {
		return "*"
	}
	if strings.ContainsAny(s, " \t\r\n;\"'") {
		return "*"
	}
	if !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
		return "*"
	}
	return s
}

func renderCustomNginxConf(rules projectNginxRules, kind string) string {
	var b strings.Builder
	b.WriteString("# Managed by StackPanel — Custom Nginx Rules & Presets\n")

	p := rules.Presets
	if p.ClientMaxBodyMB > 0 {
		mb := p.ClientMaxBodyMB
		if mb > 2048 {
			mb = 2048
		}
		b.WriteString(fmt.Sprintf("client_max_body_size %dM;\n", mb))
	}

	if p.BlockDotfiles {
		b.WriteString("location ~* /\\.(env|git|svn|hg|htaccess|htpasswd|DS_Store) { deny all; return 403; }\n")
		b.WriteString("location ~* \\.(sql|bak|backup|old|orig|swp|log|ini|conf)$ { deny all; return 403; }\n")
	}

	if p.SecurityHeaders {
		b.WriteString("add_header X-Frame-Options \"SAMEORIGIN\" always;\n")
		b.WriteString("add_header X-Content-Type-Options \"nosniff\" always;\n")
		b.WriteString("add_header Referrer-Policy \"strict-origin-when-cross-origin\" always;\n")
	}

	if p.CORSEnabled {
		origin := sanitizeCORSOrigin(p.CORSOrigin)
		b.WriteString(fmt.Sprintf("add_header Access-Control-Allow-Origin \"%s\" always;\n", origin))
		b.WriteString("add_header Access-Control-Allow-Methods \"GET, POST, PUT, PATCH, DELETE, OPTIONS\" always;\n")
		b.WriteString("add_header Access-Control-Allow-Headers \"Authorization, Content-Type, X-Requested-With\" always;\n")
	}

	if p.GzipStatic {
		b.WriteString("gzip on;\n")
		b.WriteString("gzip_vary on;\n")
		b.WriteString("gzip_min_length 1024;\n")
		b.WriteString("gzip_types text/plain text/css application/json application/javascript text/xml application/xml image/svg+xml;\n")
	}

	if p.APIPrefixPHP && kind == "php" {
		b.WriteString("location ^~ /api/ {\n")
		b.WriteString("    try_files $uri $uri/ /api/index.php?$query_string;\n")
		b.WriteString("}\n")
	}

	if p.SPAFallback && kind == "php" {
		b.WriteString("error_page 404 /index.html;\n")
	}

	if raw := strings.TrimSpace(rules.RawNginx); raw != "" {
		b.WriteString("\n# --- Custom Raw Directives (Super Admin) ---\n")
		b.WriteString(raw)
		b.WriteString("\n")
	}

	return b.String()
}

func (a *app) resolveProjectDirForNginx(kind string, sitePtr *Website, appPtr *Resource) string {
	if a.prov == nil {
		return ""
	}
	if kind == "php" && sitePtr != nil && sitePtr.Domain != "" {
		return a.prov.siteDir(sitePtr.Domain)
	}
	if kind == "app" && appPtr != nil {
		if slug := fieldStr(*appPtr, "slug"); slug != "" {
			return a.prov.appDir(slug)
		}
	}
	return ""
}

func (a *app) handleGetProjectNginxRules(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	projectID := r.PathValue("id")
	kind, domain, _, _, _, sitePtr, appPtr, ok := a.resolveProjectTargetForActor(w, r, projectID)
	if !ok {
		return
	}

	rules := a.loadProjectNginxRules(projectID)
	canEditRaw := actor.Role == RoleSuperAdmin
	if !canEditRaw {
		rules.RawNginx = ""
	}

	extraFiles := []string{}
	if dir := a.resolveProjectDirForNginx(kind, sitePtr, appPtr); dir != "" && canEditRaw {
		if matches, err := filepath.Glob(filepath.Join(dir, "nginx-extras*.conf")); err == nil {
			for _, m := range matches {
				base := filepath.Base(m)
				if base != "nginx-extras.conf" && base != "nginx-extras-custom.conf" {
					extraFiles = append(extraFiles, base)
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"project_id":   projectID,
			"kind":         kind,
			"domain":       domain,
			"presets":      rules.Presets,
			"raw_nginx":    rules.RawNginx,
			"can_edit_raw": canEditRaw,
			"extra_files":  extraFiles,
		},
	})
}

func (a *app) handlePutProjectNginxRules(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	projectID := r.PathValue("id")
	kind, domain, _, _, _, sitePtr, appPtr, ok := a.resolveProjectTargetForActor(w, r, projectID)
	if !ok {
		return
	}

	var body struct {
		Presets  nginxRulesPresets `json:"presets"`
		RawNginx *string           `json:"raw_nginx"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	cur := a.loadProjectNginxRules(projectID)
	next := projectNginxRules{
		Presets:  body.Presets,
		RawNginx: cur.RawNginx,
	}
	next.Presets.CORSOrigin = sanitizeCORSOrigin(next.Presets.CORSOrigin)
	if next.Presets.ClientMaxBodyMB < 0 {
		next.Presets.ClientMaxBodyMB = 0
	}
	if next.Presets.ClientMaxBodyMB > 2048 {
		next.Presets.ClientMaxBodyMB = 2048
	}

	if body.RawNginx != nil {
		if actor.Role != RoleSuperAdmin {
			writeError(w, r, http.StatusForbidden, "forbidden", "Only Super Admin can edit raw Nginx directives.")
			return
		}
		if len(*body.RawNginx) > 32768 {
			writeError(w, r, http.StatusBadRequest, "validation", "Raw Nginx config exceeds 32 KB limit.")
			return
		}
		next.RawNginx = strings.ReplaceAll(*body.RawNginx, "\r\n", "\n")
	}

	if dir := a.resolveProjectDirForNginx(kind, sitePtr, appPtr); dir != "" {
		_ = os.MkdirAll(dir, 0o755)
		customPath := filepath.Join(dir, "nginx-extras-custom.conf")
		prevBytes, hadPrev := func() ([]byte, bool) {
			b, err := os.ReadFile(customPath)
			return b, err == nil
		}()

		rendered := renderCustomNginxConf(next, kind)
		if err := os.WriteFile(customPath, []byte(rendered), 0o644); err != nil {
			writeError(w, r, http.StatusInternalServerError, "write_failed", err.Error())
			return
		}
		_ = os.Chmod(customPath, 0o644)

		// Ensure vhost includes nginx-extras*.conf
		if kind == "php" && sitePtr != nil {
			vhostPath := filepath.Join(a.prov.cfg.NginxAvailable, a.prov.vhostName(domain))
			if rawVhost, err := os.ReadFile(vhostPath); err == nil {
				vs := string(rawVhost)
				if !strings.Contains(vs, "nginx-extras") {
					incLine := fmt.Sprintf("    include %s/nginx-extras*.conf;\n", dir)
					if idx := strings.Index(vs, "location / {"); idx >= 0 {
						vs = vs[:idx] + incLine + "\n    " + vs[idx:]
						_ = os.WriteFile(vhostPath, []byte(vs), 0o644)
					}
				}
			}
		}

		// Validate via nginx -t & reload — auto-rollback on ANY error!
		if err := a.prov.reloadNginx(r.Context()); err != nil {
			if hadPrev {
				_ = os.WriteFile(customPath, prevBytes, 0o644)
			} else {
				_ = os.Remove(customPath)
			}
			writeError(w, r, http.StatusBadRequest, "nginx_syntax_error",
				"Nginx validation failed — changes were automatically rolled back: "+err.Error())
			return
		}
	}

	a.saveProjectNginxRules(projectID, next)
	a.recordAudit(actor, "project.nginx_rules.update", domain,
		fmt.Sprintf("dotfiles=%v sec_hdr=%v cors=%v max_mb=%d raw=%dB",
			next.Presets.BlockDotfiles, next.Presets.SecurityHeaders, next.Presets.CORSEnabled, next.Presets.ClientMaxBodyMB, len(next.RawNginx)),
		clientIP(r))

	respRaw := next.RawNginx
	if actor.Role != RoleSuperAdmin {
		respRaw = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Nginx rules validated (nginx -t passed) and applied to " + domain + "!",
		"data": map[string]any{
			"presets":      next.Presets,
			"raw_nginx":    respRaw,
			"can_edit_raw": actor.Role == RoleSuperAdmin,
		},
	})
}
