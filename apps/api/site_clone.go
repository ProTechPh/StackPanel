// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// 1-Click Staging / Clone Site (Multi-Tenant: Super Admin, Reseller, Customer):
//   - POST /api/v1/websites/{id}/clone
//   - Clones website files into a new staging domain (e.g. staging.example.com),
//     provisions Nginx + PHP-FPM, optionally clones a MariaDB database, and
//     registers the new site in StackPanel under the same owner.

func (a *app) handleCloneWebsite(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	src, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}

	var body struct {
		TargetDomain string `json:"target_domain"`
		DatabaseID   string `json:"database_id"` // optional: clone this DB too
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	targetDomain := strings.ToLower(strings.TrimSpace(body.TargetDomain))
	if targetDomain == "" {
		targetDomain = "staging." + src.Domain
	}
	if !validDomain(targetDomain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid target staging domain: "+targetDomain)
		return
	}
	for _, existing := range a.store.Websites() {
		if strings.EqualFold(existing.Domain, targetDomain) {
			writeError(w, r, http.StatusConflict, "already_exists", targetDomain+" already exists in StackPanel")
			return
		}
	}

	// Enforce website quota for non-super-admin
	if actor.Role != RoleSuperAdmin && actor.PlanID != "" {
		if pl, ok := a.store.Plan(actor.PlanID); ok && pl.MaxWebsites > 0 {
			owned := 0
			for _, s := range a.store.Websites() {
				if s.OwnerID == actor.ID {
					owned++
				}
			}
			if owned >= pl.MaxWebsites {
				writeError(w, r, http.StatusForbidden, "quota_exceeded", fmt.Sprintf("Website limit reached (%d/%d). Upgrade your plan to create a staging clone.", owned, pl.MaxWebsites))
				return
			}
		}
	}

	phpVer := src.PHPVersion
	if phpVer == "" {
		phpVer = "8.3"
	}
	docRoot := "/var/www/" + targetDomain + "/public_html"
	if a.prov != nil {
		if err := a.prov.CreateWebsiteWithPHP(r.Context(), targetDomain, phpVer); err != nil {
			writeError(w, r, http.StatusInternalServerError, "provision_failed", "Failed to provision staging site: "+err.Error())
			return
		}
		docRoot = a.prov.docRoot(targetDomain)
		srcDoc := src.DocumentRoot
		if srcDoc == "" {
			srcDoc = a.prov.docRoot(src.Domain)
		}
		// Copy all files from source docroot to target docroot
		if st, err := os.Stat(srcDoc); err == nil && st.IsDir() {
			// Remove default starter index.html/index.php before copying real files
			_ = os.Remove(filepath.Join(docRoot, "index.html"))
			_ = os.Remove(filepath.Join(docRoot, "index.php"))
			cmd := exec.CommandContext(r.Context(), "cp", "-a", srcDoc+"/.", docRoot+"/")
			if out, err := cmd.CombinedOutput(); err != nil {
				writeError(w, r, http.StatusInternalServerError, "clone_failed", "Failed to copy website files: "+strings.TrimSpace(string(out)))
				return
			}
			_ = os.RemoveAll(filepath.Join(docRoot, ".stack-trash"))
			a.prov.chownWeb(docRoot)
		}
	}

	// Optional: clone selected MariaDB database
	clonedDBName := ""
	if dbID := strings.TrimSpace(body.DatabaseID); dbID != "" && a.prov != nil {
		if dbRes, found := a.store.Resource("databases", dbID); found && a.canAccessOwner(actor, dbRes.OrganizationID, dbRes.OwnerID) {
			srcDB := fieldStr(*dbRes, "name")
			if reAdoptDBName.MatchString(srcDB) {
				randBytes := make([]byte, 2)
				_, _ = rand.Read(randBytes)
				suffix := hex.EncodeToString(randBytes)
				base := srcDB
				if len(base) > 54 {
					base = base[:54]
				}
				newDB := base + "_stg_" + suffix

				mysqlBin := "/usr/bin/mariadb"
				if _, err := os.Stat(mysqlBin); err != nil {
					mysqlBin = "mysql"
				}
				dumpBin := "/usr/bin/mariadb-dump"
				if _, err := os.Stat(dumpBin); err != nil {
					dumpBin = "mysqldump"
				}
				if _, err := a.prov.run(r.Context(), "", mysqlBin, "-e", "CREATE DATABASE IF NOT EXISTS `"+newDB+"`;"); err == nil {
					dumpCmd := exec.CommandContext(r.Context(), dumpBin, "--single-transaction", "--quick", srcDB)
					loadCmd := exec.CommandContext(r.Context(), mysqlBin, newDB)
					if pr, perr := dumpCmd.StdoutPipe(); perr == nil {
						loadCmd.Stdin = pr
						if dumpCmd.Start() == nil && loadCmd.Start() == nil {
							dErr := dumpCmd.Wait()
							lErr := loadCmd.Wait()
							if dErr == nil && lErr == nil {
								clonedDBName = newDB
								a.store.CreateResource("databases", Resource{
									OrganizationID: src.OrganizationID,
									OwnerID:        src.OwnerID,
									Fields: map[string]any{
										"name":       newDB,
										"username":   fieldStr(*dbRes, "username"),
										"engine":     "mariadb",
										"host":       "localhost",
										"status":     "active",
										"privileges": []string{"ALL PRIVILEGES"},
										"note":       "Staging clone of " + srcDB,
									},
								})
							}
						}
					}
				}
			}
		}
	}

	web := a.store.CreateWebsite(Website{
		OrganizationID: src.OrganizationID,
		OwnerID:        src.OwnerID,
		Kind:           "staging",
		ParentID:       src.ID,
		ServerID:       src.ServerID,
		Domain:         targetDomain,
		DocumentRoot:   docRoot,
		PHPVersion:     phpVer,
		Status:         "active",
		WordPress:      src.WordPress,
	})
	web2, _ := a.store.UpdateWebsite(web.ID, map[string]any{"status": "active"})
	a.recordAudit(actor, "website.clone", targetDomain, "Cloned from "+src.Domain, clientIP(r))

	msg := fmt.Sprintf("Staging site %s created from %s!", targetDomain, src.Domain)
	if clonedDBName != "" {
		msg += fmt.Sprintf(" (Database cloned to %s)", clonedDBName)
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":              true,
		"message":         msg,
		"data":            web2,
		"cloned_database": clonedDBName,
	})
}
