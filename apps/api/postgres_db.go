// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Native PostgreSQL Provisioning + Adminer Web Manager:
//   - Runs as OS user `postgres` via `runuser -u postgres -- psql/pg_dump`
//     (peer auth over local Unix socket — zero superuser password stored).
//   - Strict identifier validation via validIdent() prevents any SQL injection.
//   - Endpoint: GET /api/v1/databases/engines

func isPostgresEngine(engine string) bool {
	e := strings.ToLower(strings.TrimSpace(engine))
	return e == "postgresql" || e == "postgres"
}

func pgQuoteLiteral(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func pgQuoteIdent(ident string) string {
	return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"`
}

func pgAvailable() bool {
	if _, err := exec.LookPath("psql"); err != nil {
		return false
	}
	if _, err := os.Stat("/var/run/postgresql"); err == nil {
		return true
	}
	return false
}

func adminerInstalled() bool {
	st, err := os.Stat("/usr/share/adminer/index.php")
	return err == nil && !st.IsDir() && st.Size() > 1000
}

func runPostgresSQL(ctx context.Context, dbName, sql string) (string, error) {
	if _, err := exec.LookPath("psql"); err != nil {
		return "", fmt.Errorf("PostgreSQL (psql) is not installed on this server")
	}
	args := []string{"-u", "postgres", "--", "psql", "-v", "ON_ERROR_STOP=1", "-qAt"}
	if dbName != "" {
		args = append(args, "-d", dbName)
	}
	cmd := exec.CommandContext(ctx, "runuser", args...)
	cmd.Stdin = strings.NewReader(sql)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return "", fmt.Errorf("postgresql error: %s", msg)
	}
	return strings.TrimSpace(string(out)), nil
}

func pgCreateDatabase(ctx context.Context, dbName, username, password string) (string, error) {
	if !validIdent(dbName) || !validIdent(username) {
		return "", fmt.Errorf("invalid PostgreSQL database or role identifier")
	}
	if password == "" {
		password = randomPassword()
	}
	// Create role if not exists, else update password; then create database owned by role.
	roleSQL := fmt.Sprintf(`DO $$
BEGIN
   IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = %s) THEN
      CREATE ROLE %s WITH LOGIN PASSWORD %s;
   ELSE
      ALTER ROLE %s WITH LOGIN PASSWORD %s;
   END IF;
END
$$;`, pgQuoteLiteral(username), pgQuoteIdent(username), pgQuoteLiteral(password), pgQuoteIdent(username), pgQuoteLiteral(password))

	if _, err := runPostgresSQL(ctx, "postgres", roleSQL); err != nil {
		return "", err
	}
	// CREATE DATABASE cannot run inside a DO block/transaction
	createDBSQL := fmt.Sprintf("CREATE DATABASE %s OWNER %s ENCODING 'UTF8';", pgQuoteIdent(dbName), pgQuoteIdent(username))
	if _, err := runPostgresSQL(ctx, "postgres", createDBSQL); err != nil {
		return "", err
	}
	grantSQL := fmt.Sprintf("GRANT ALL PRIVILEGES ON DATABASE %s TO %s;", pgQuoteIdent(dbName), pgQuoteIdent(username))
	_, _ = runPostgresSQL(ctx, "postgres", grantSQL)
	// Grant schema public permissions (required on PostgreSQL 15+)
	_, _ = runPostgresSQL(ctx, dbName, fmt.Sprintf("GRANT ALL ON SCHEMA public TO %s;", pgQuoteIdent(username)))
	return password, nil
}

func pgChangePassword(ctx context.Context, username, password string) error {
	if !validIdent(username) {
		return fmt.Errorf("invalid PostgreSQL role identifier")
	}
	sql := fmt.Sprintf("ALTER ROLE %s WITH LOGIN PASSWORD %s;", pgQuoteIdent(username), pgQuoteLiteral(password))
	_, err := runPostgresSQL(ctx, "postgres", sql)
	return err
}

func pgDeleteDatabase(ctx context.Context, dbName, username string) error {
	if !validIdent(dbName) {
		return fmt.Errorf("invalid PostgreSQL database identifier")
	}
	// Terminate active sessions so DROP DATABASE succeeds cleanly.
	termSQL := fmt.Sprintf("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid();", pgQuoteLiteral(dbName))
	_, _ = runPostgresSQL(ctx, "postgres", termSQL)
	if _, err := runPostgresSQL(ctx, "postgres", fmt.Sprintf("DROP DATABASE IF EXISTS %s;", pgQuoteIdent(dbName))); err != nil {
		return err
	}
	if username != "" && validIdent(username) {
		_, _ = runPostgresSQL(ctx, "postgres", fmt.Sprintf("DROP ROLE IF EXISTS %s;", pgQuoteIdent(username)))
	}
	return nil
}

func (a *app) handleDatabaseEngines(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"mariadb":           true,
			"postgresql":        a.prov == nil || pgAvailable(),
			"adminer_installed": a.prov == nil || adminerInstalled(),
			"adminer_url":       "/adminer/",
		},
	})
}

const adminerSSODir = "/run/stackpanel-adminer-sso"

// handleAdminerToken creates a short-lived PostgreSQL SSO role (2h TTL) and a
// one-time 60-second token file consumed by /usr/share/adminer/sso.php so users
// get 1-click auto-login into Adminer just like phpMyAdmin — without storing
// or altering their real database password.
func (a *app) handleAdminerToken(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	rec, ok := a.databaseForActor(w, r)
	if !ok {
		return
	}
	dbName := fieldStr(*rec, "name")
	ownerUser := fieldStr(*rec, "username")
	if !validIdent(dbName) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid database name")
		return
	}
	if !isPostgresEngine(fieldStr(*rec, "engine")) {
		writeError(w, r, http.StatusBadRequest, "validation", "Use phpMyAdmin for MariaDB databases")
		return
	}
	if a.prov == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{"url": "/adminer/?pgsql=127.0.0.1&db=" + dbName, "demo": true},
		})
		return
	}
	if !adminerInstalled() {
		writeError(w, r, http.StatusServiceUnavailable, "adminer_unavailable", "Adminer is not installed on this server")
		return
	}

	// Generate short-lived SSO role + one-time password + one-time token
	rb := make([]byte, 16)
	_, _ = rand.Read(rb)
	token := hex.EncodeToString(rb)
	ssoRole := "sp_sso_" + token[:10]
	ssoPass := randomPassword()
	validUntil := time.Now().UTC().Add(2 * time.Hour).Format("2006-01-02 15:04:05+00")

	// Create temporary login role with membership in the DB owner's role (full access to that DB only)
	createSQL := fmt.Sprintf("CREATE ROLE %s WITH LOGIN PASSWORD %s VALID UNTIL %s;",
		pgQuoteIdent(ssoRole), pgQuoteLiteral(ssoPass), pgQuoteLiteral(validUntil))
	if _, err := runPostgresSQL(r.Context(), "postgres", createSQL); err != nil {
		writeError(w, r, http.StatusBadGateway, "sso_failed", "Failed to create temporary PostgreSQL SSO session: "+err.Error())
		return
	}
	if ownerUser != "" && validIdent(ownerUser) {
		_, _ = runPostgresSQL(r.Context(), "postgres", fmt.Sprintf("GRANT %s TO %s;", pgQuoteIdent(ownerUser), pgQuoteIdent(ssoRole)))
	}
	_, _ = runPostgresSQL(r.Context(), "postgres", fmt.Sprintf("GRANT ALL PRIVILEGES ON DATABASE %s TO %s;", pgQuoteIdent(dbName), pgQuoteIdent(ssoRole)))
	_, _ = runPostgresSQL(r.Context(), dbName, fmt.Sprintf("GRANT ALL ON SCHEMA public TO %s; GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO %s; GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO %s;",
		pgQuoteIdent(ssoRole), pgQuoteIdent(ssoRole), pgQuoteIdent(ssoRole)))

	// Write one-time token file readable by PHP-FPM (www-data) — explicit Chmod overrides UMask=0077
	_ = os.MkdirAll(adminerSSODir, 0o750)
	_ = os.Chmod(adminerSSODir, 0o750)
	if grp, err := user.LookupGroup("www-data"); err == nil {
		if gid, err := strconv.Atoi(grp.Gid); err == nil {
			_ = os.Chown(adminerSSODir, 0, gid)
		}
	}
	payload, _ := json.Marshal(map[string]any{
		"driver":   "pgsql",
		"server":   "127.0.0.1",
		"username": ssoRole,
		"password": ssoPass,
		"db":       dbName,
		"exp":      time.Now().UTC().Add(60 * time.Second).Unix(),
	})
	tokPath := filepath.Join(adminerSSODir, token+".json")
	if err := os.WriteFile(tokPath, payload, 0o640); err != nil {
		writeError(w, r, http.StatusInternalServerError, "sso_failed", err.Error())
		return
	}
	_ = os.Chmod(tokPath, 0o640)
	if grp, err := user.LookupGroup("www-data"); err == nil {
		if gid, err := strconv.Atoi(grp.Gid); err == nil {
			_ = os.Chown(tokPath, 0, gid)
		}
	}

	// Best-effort cleanup of expired token files older than 5 minutes & expired sp_sso_* PG roles
	if entries, err := os.ReadDir(adminerSSODir); err == nil {
		cutoff := time.Now().Add(-5 * time.Minute)
		for _, e := range entries {
			if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
				_ = os.Remove(filepath.Join(adminerSSODir, e.Name()))
			}
		}
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cleanupSQL := `DO $$ DECLARE r RECORD; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'sp_sso_%' AND rolvaliduntil < now() LOOP EXECUTE format('DROP ROLE IF EXISTS %I', r.rolname); END LOOP; END $$;`
		_, _ = runPostgresSQL(ctx, "postgres", cleanupSQL)
	}()

	a.recordAudit(actor, "database.adminer.sso", dbName, "Issued one-time Adminer SSO login link", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"url":        "/adminer/sso.php?token=" + token,
			"expires_at": time.Now().UTC().Add(60 * time.Second).Format(time.RFC3339),
		},
	})
}
