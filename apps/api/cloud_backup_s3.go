// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Off-Site Cloud Backups (Cloudflare R2 / AWS S3 / Backblaze B2 / S3-compatible):
//   - Multi-tenant: each Super Admin, Reseller, or Customer can configure their
//     own S3-compatible bucket (e.g. Cloudflare R2 Free 10GB).
//   - Pure Go stdlib AWS Signature V4 (UNSIGNED-PAYLOAD streaming) — zero extra
//     dependencies and low memory usage for large site + DB archives.
//   - Endpoints:
//       GET  /api/v1/backups/cloud/config
//       PUT  /api/v1/backups/cloud/config
//       POST /api/v1/backups/cloud/test
//       POST /api/v1/backups/cloud/upload-now

type cloudBackupConfig struct {
	Enabled         bool                `json:"enabled"`
	Provider        string              `json:"provider"` // r2 | s3 | b2 | custom
	Endpoint        string              `json:"endpoint"`
	Region          string              `json:"region"`
	Bucket          string              `json:"bucket"`
	Prefix          string              `json:"prefix"`
	AccessKeyID     string              `json:"access_key_id,omitempty"`
	SecretAccessKey string              `json:"secret_access_key,omitempty"`
	Schedule        string              `json:"schedule"` // off | daily | weekly
	IncludeDBs      bool                `json:"include_dbs"`
	LastUploadAt    string              `json:"last_upload_at,omitempty"`
	LastUploadKey   string              `json:"last_upload_key,omitempty"`
	LastUploadSize  int64               `json:"last_upload_size,omitempty"`
	LastError       string              `json:"last_error,omitempty"`
	History         []cloudBackupRecord `json:"history,omitempty"`
}

type cloudBackupRecord struct {
	UploadedAt string `json:"uploaded_at"`
	Key        string `json:"key"`
	Target     string `json:"target"`
	SizeBytes  int64  `json:"size_bytes"`
	Status     string `json:"status"` // ok | failed
	Error      string `json:"error,omitempty"`
}

type cloudBackupConfigView struct {
	Enabled          bool                `json:"enabled"`
	Provider         string              `json:"provider"`
	Endpoint         string              `json:"endpoint"`
	Region           string              `json:"region"`
	Bucket           string              `json:"bucket"`
	Prefix           string              `json:"prefix"`
	AccessKeySet     bool                `json:"access_key_set"`
	AccessKeyMasked  string              `json:"access_key_masked"`
	SecretKeySet     bool                `json:"secret_key_set"`
	SecretKeyMasked  string              `json:"secret_key_masked"`
	Schedule         string              `json:"schedule"`
	IncludeDBs       bool                `json:"include_dbs"`
	LastUploadAt     string              `json:"last_upload_at,omitempty"`
	LastUploadKey    string              `json:"last_upload_key,omitempty"`
	LastUploadSize   int64               `json:"last_upload_size,omitempty"`
	LastError        string              `json:"last_error,omitempty"`
	History          []cloudBackupRecord `json:"history"`
}

func (a *app) loadCloudBackupConfig(userID string) cloudBackupConfig {
	cfg := cloudBackupConfig{
		Provider:   "r2",
		Region:     "auto",
		Prefix:     "stackpanel",
		Schedule:   "off",
		IncludeDBs: true,
		History:    []cloudBackupRecord{},
	}
	if raw := strings.TrimSpace(a.store.Setting("cloud_backup_s3_" + userID)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.Provider == "" {
		cfg.Provider = "r2"
	}
	if cfg.Region == "" {
		cfg.Region = "auto"
	}
	if cfg.History == nil {
		cfg.History = []cloudBackupRecord{}
	}
	return cfg
}

func (a *app) saveCloudBackupConfig(userID string, cfg cloudBackupConfig) {
	if len(cfg.History) > 15 {
		cfg.History = cfg.History[len(cfg.History)-15:]
	}
	b, _ := json.Marshal(cfg)
	a.store.SetSetting("cloud_backup_s3_"+userID, string(b))
}

func cloudBackupToView(c cloudBackupConfig) cloudBackupConfigView {
	hist := c.History
	if hist == nil {
		hist = []cloudBackupRecord{}
	}
	return cloudBackupConfigView{
		Enabled:         c.Enabled,
		Provider:        c.Provider,
		Endpoint:        c.Endpoint,
		Region:          c.Region,
		Bucket:          c.Bucket,
		Prefix:          c.Prefix,
		AccessKeySet:    c.AccessKeyID != "",
		AccessKeyMasked: maskSecretPrefix(c.AccessKeyID),
		SecretKeySet:    c.SecretAccessKey != "",
		SecretKeyMasked: maskSecretPrefix(c.SecretAccessKey),
		Schedule:        c.Schedule,
		IncludeDBs:      c.IncludeDBs,
		LastUploadAt:    c.LastUploadAt,
		LastUploadKey:   c.LastUploadKey,
		LastUploadSize:  c.LastUploadSize,
		LastError:       c.LastError,
		History:         hist,
	}
}

func validS3Endpoint(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fmt.Errorf("endpoint URL is required (e.g. https://<account_id>.r2.cloudflarestorage.com)")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return fmt.Errorf("endpoint must be a valid https:// URL")
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return fmt.Errorf("private/localhost endpoints are not allowed")
	}
	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()) {
		return fmt.Errorf("private IP endpoints are not allowed")
	}
	return nil
}

func hmacSHA256(key []byte, data string) []byte {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write([]byte(data))
	return h.Sum(nil)
}

func sha256Hex(data string) string {
	sum := sha256.Sum256([]byte(data))
	return hex.EncodeToString(sum[:])
}

func uriEncodePath(p string) string {
	segs := strings.Split(p, "/")
	for i, s := range segs {
		segs[i] = url.PathEscape(s)
	}
	return strings.Join(segs, "/")
}

// s3PutObject streams a file/reader to any S3-compatible endpoint (Cloudflare R2,
// AWS S3, Backblaze B2, Wasabi) using AWS Signature V4 with UNSIGNED-PAYLOAD.
func s3PutObject(ctx context.Context, cfg cloudBackupConfig, objectKey string, body io.Reader, contentLength int64, contentType string) error {
	if err := validS3Endpoint(cfg.Endpoint); err != nil {
		return err
	}
	if strings.TrimSpace(cfg.Bucket) == "" || cfg.AccessKeyID == "" || cfg.SecretAccessKey == "" {
		return fmt.Errorf("bucket, access key ID, and secret access key are required")
	}
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"))
	if err != nil {
		return err
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "auto"
	}
	cleanKey := strings.TrimLeft(objectKey, "/")
	canonicalURI := "/" + uriEncodePath(strings.Trim(cfg.Bucket, "/")+"/"+cleanKey)
	targetURL := u.Scheme + "://" + u.Host + canonicalURI

	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	payloadHash := "UNSIGNED-PAYLOAD"

	canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n", u.Host, payloadHash, amzDate)
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	canonicalRequest := strings.Join([]string{
		http.MethodPut,
		canonicalURI,
		"",
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	}, "\n")

	credentialScope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		sha256Hex(canonicalRequest),
	}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+cfg.SecretAccessKey), dateStamp)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	authHeader := fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		cfg.AccessKeyID, credentialScope, signedHeaders, signature)

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, targetURL, body)
	if err != nil {
		return err
	}
	req.ContentLength = contentLength
	req.Header.Set("Host", u.Host)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)
	req.Header.Set("Authorization", authHeader)

	client := &http.Client{Timeout: 10 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("S3/R2 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func (a *app) handleGetCloudBackupConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg := a.loadCloudBackupConfig(actor.ID)
	writeJSON(w, http.StatusOK, map[string]any{"data": cloudBackupToView(cfg)})
}

func (a *app) handlePutCloudBackupConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cur := a.loadCloudBackupConfig(actor.ID)

	var body struct {
		Enabled         *bool   `json:"enabled"`
		Provider        *string `json:"provider"`
		Endpoint        *string `json:"endpoint"`
		Region          *string `json:"region"`
		Bucket          *string `json:"bucket"`
		Prefix          *string `json:"prefix"`
		AccessKeyID     *string `json:"access_key_id"`
		SecretAccessKey *string `json:"secret_access_key"`
		Schedule        *string `json:"schedule"`
		IncludeDBs      *bool   `json:"include_dbs"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Provider != nil {
		p := strings.ToLower(strings.TrimSpace(*body.Provider))
		if p == "r2" || p == "s3" || p == "b2" || p == "custom" {
			cur.Provider = p
		}
	}
	if body.Endpoint != nil {
		ep := strings.TrimSpace(*body.Endpoint)
		if ep != "" {
			if err := validS3Endpoint(ep); err != nil {
				writeError(w, r, http.StatusBadRequest, "validation", err.Error())
				return
			}
		}
		cur.Endpoint = ep
	}
	if body.Region != nil {
		reg := strings.TrimSpace(*body.Region)
		if reg == "" {
			reg = "auto"
		}
		cur.Region = reg
	}
	if body.Bucket != nil {
		cur.Bucket = strings.Trim(strings.TrimSpace(*body.Bucket), "/")
	}
	if body.Prefix != nil {
		cur.Prefix = strings.Trim(strings.TrimSpace(*body.Prefix), "/")
	}
	if body.AccessKeyID != nil && strings.TrimSpace(*body.AccessKeyID) != "" {
		cur.AccessKeyID = strings.TrimSpace(*body.AccessKeyID)
	}
	if body.SecretAccessKey != nil && strings.TrimSpace(*body.SecretAccessKey) != "" {
		cur.SecretAccessKey = strings.TrimSpace(*body.SecretAccessKey)
	}
	if body.Schedule != nil {
		s := strings.ToLower(strings.TrimSpace(*body.Schedule))
		if s == "off" || s == "daily" || s == "weekly" {
			cur.Schedule = s
		}
	}
	if body.IncludeDBs != nil {
		cur.IncludeDBs = *body.IncludeDBs
	}
	if body.Enabled != nil {
		cur.Enabled = *body.Enabled
	}

	a.saveCloudBackupConfig(actor.ID, cur)
	a.recordAudit(actor, "backups.cloud.config", cur.Bucket, "Updated off-site S3/R2 cloud backup settings", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Off-site cloud backup settings saved.",
		"data":    cloudBackupToView(cur),
	})
}

func (a *app) handleTestCloudBackup(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg := a.loadCloudBackupConfig(actor.ID)
	key := strings.Trim(cfg.Prefix, "/")
	if key != "" {
		key += "/"
	}
	key += ".stackpanel-connection-test.txt"
	payload := fmt.Sprintf("StackPanel R2/S3 Backup Test\nAccount: %s\nTime: %s\n", actor.Email, time.Now().UTC().Format(time.RFC3339))
	if err := s3PutObject(r.Context(), cfg, key, strings.NewReader(payload), int64(len(payload)), "text/plain"); err != nil {
		writeError(w, r, http.StatusBadGateway, "cloud_test_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Connected! Successfully uploaded test file to s3://%s/%s", cfg.Bucket, key),
	})
}

func (a *app) runCloudBackupForUser(ctx context.Context, actor *User, websiteID string) (cloudBackupRecord, error) {
	cfg := a.loadCloudBackupConfig(actor.ID)
	if cfg.Endpoint == "" || cfg.Bucket == "" || cfg.AccessKeyID == "" || cfg.SecretAccessKey == "" {
		return cloudBackupRecord{}, fmt.Errorf("configure your Cloudflare R2 / S3 credentials first")
	}
	if a.prov == nil {
		return cloudBackupRecord{}, fmt.Errorf("demo mode: live server required for off-site backup")
	}

	var targetSites []Website
	for _, s := range a.store.Websites() {
		if !a.canAccessWebsite(actor, s) || s.Domain == "" {
			continue
		}
		if websiteID != "" && s.ID != websiteID {
			continue
		}
		targetSites = append(targetSites, s)
	}
	if len(targetSites) == 0 {
		return cloudBackupRecord{}, fmt.Errorf("no accessible websites found to back up")
	}

	stageDir, err := os.MkdirTemp("", "sp-cloud-bkp-*")
	if err != nil {
		return cloudBackupRecord{}, err
	}
	defer os.RemoveAll(stageDir)

	// Optional MariaDB dumps of accessible databases
	if cfg.IncludeDBs {
		dumpBin := "/usr/bin/mariadb-dump"
		if _, err := os.Stat(dumpBin); err != nil {
			dumpBin = "mysqldump"
		}
		dbDir := filepath.Join(stageDir, "databases")
		_ = os.MkdirAll(dbDir, 0o700)
		for _, dbRes := range a.store.Resources("databases") {
			if !a.canAccessOwner(actor, dbRes.OrganizationID, dbRes.OwnerID) {
				continue
			}
			dbName := fieldStr(dbRes, "name")
			if !reAdoptDBName.MatchString(dbName) {
				continue
			}
			outSQL := filepath.Join(dbDir, dbName+".sql")
			f, err := os.Create(outSQL)
			if err != nil {
				continue
			}
			cmd := exec.CommandContext(ctx, dumpBin, "--single-transaction", "--quick", dbName)
			cmd.Stdout = f
			_ = cmd.Run()
			_ = f.Close()
		}
	}

	// Build tar.gz combining site directories + DB dumps
	archivePath := filepath.Join(stageDir, "backup.tar.gz")
	tarArgs := []string{"-czf", archivePath, "--exclude=logs", "--exclude=.stack-trash", "--exclude=node_modules"}
	targetLabel := "all-sites"
	if len(targetSites) == 1 {
		targetLabel = targetSites[0].Domain
	}
	for _, s := range targetSites {
		sd := a.prov.siteDir(s.Domain)
		if st, err := os.Stat(sd); err == nil && st.IsDir() {
			tarArgs = append(tarArgs, "-C", filepath.Dir(sd), filepath.Base(sd))
		}
	}
	if cfg.IncludeDBs {
		tarArgs = append(tarArgs, "-C", stageDir, "databases")
	}

	cmd := exec.CommandContext(ctx, "tar", tarArgs...)
	if out, err := cmd.CombinedOutput(); err != nil {
		return cloudBackupRecord{}, fmt.Errorf("tar archive failed: %s (%w)", strings.TrimSpace(string(out)), err)
	}

	st, err := os.Stat(archivePath)
	if err != nil {
		return cloudBackupRecord{}, err
	}
	f, err := os.Open(archivePath)
	if err != nil {
		return cloudBackupRecord{}, err
	}
	defer f.Close()

	stamp := time.Now().UTC().Format("2006-01-02_150405Z")
	safeLabel := strings.ReplaceAll(targetLabel, "/", "_")
	key := strings.Trim(cfg.Prefix, "/")
	if key != "" {
		key += "/"
	}
	key += fmt.Sprintf("%s_%s.tar.gz", safeLabel, stamp)

	rec := cloudBackupRecord{
		UploadedAt: time.Now().UTC().Format(time.RFC3339),
		Key:        key,
		Target:     targetLabel,
		SizeBytes:  st.Size(),
		Status:     "ok",
	}
	if err := s3PutObject(ctx, cfg, key, f, st.Size(), "application/gzip"); err != nil {
		rec.Status = "failed"
		rec.Error = err.Error()
		cfg.LastError = err.Error()
		cfg.History = append([]cloudBackupRecord{rec}, cfg.History...)
		a.saveCloudBackupConfig(actor.ID, cfg)
		return rec, err
	}

	cfg.LastUploadAt = rec.UploadedAt
	cfg.LastUploadKey = key
	cfg.LastUploadSize = st.Size()
	cfg.LastError = ""
	cfg.History = append([]cloudBackupRecord{rec}, cfg.History...)
	a.saveCloudBackupConfig(actor.ID, cfg)
	return rec, nil
}

func (a *app) handleCloudBackupUploadNow(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		WebsiteID string `json:"website_id"`
	}
	_ = decodeJSON(w, r, &body)

	rec, err := a.runCloudBackupForUser(r.Context(), actor, strings.TrimSpace(body.WebsiteID))
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "cloud_upload_failed", err.Error())
		return
	}
	a.recordAudit(actor, "backups.cloud.upload", rec.Key, fmt.Sprintf("Uploaded %d bytes", rec.SizeBytes), clientIP(r))
	cfg := a.loadCloudBackupConfig(actor.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Uploaded backup (%s, %.2f MB) to cloud bucket!", rec.Key, float64(rec.SizeBytes)/1024/1024),
		"record":  rec,
		"data":    cloudBackupToView(cfg),
	})
}

func (a *app) startCloudBackupScheduler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if a.prov == nil {
					continue
				}
				for _, u := range a.store.Users() {
					cfg := a.loadCloudBackupConfig(u.ID)
					if !cfg.Enabled || cfg.Schedule == "off" || cfg.Bucket == "" || cfg.Endpoint == "" {
						continue
					}
					interval := 24 * time.Hour
					if cfg.Schedule == "weekly" {
						interval = 7 * 24 * time.Hour
					}
					if cfg.LastUploadAt != "" {
						if prev, err := time.Parse(time.RFC3339, cfg.LastUploadAt); err == nil && time.Since(prev) < interval {
							continue
						}
					}
					_, _ = a.runCloudBackupForUser(ctx, u, "")
				}
			}
		}
	}()
}
