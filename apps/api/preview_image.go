// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"crypto/hmac"
	"crypto/tls"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const previewImageTTL = 15 * time.Minute

var (
	previewLocksMu sync.Mutex
	previewLocks   = map[string]*sync.Mutex{}

	reHTMLTitle = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reMetaDesc  = regexp.MustCompile(`(?is)<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']`)
	reMetaDesc2 = regexp.MustCompile(`(?is)<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']`)
	reOGTitle   = regexp.MustCompile(`(?is)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']`)
)

func previewLockFor(id string) *sync.Mutex {
	previewLocksMu.Lock()
	defer previewLocksMu.Unlock()
	m, ok := previewLocks[id]
	if !ok {
		m = &sync.Mutex{}
		previewLocks[id] = m
	}
	return m
}

func previewCacheDir() string {
	dir := "/var/lib/stackpanel/previews"
	if err := os.MkdirAll(dir, 0o755); err == nil {
		return dir
	}
	dir = filepath.Join(os.TempDir(), "stackpanel-previews")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

func safePreviewID(id string) string {
	var b strings.Builder
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "site"
	}
	return b.String()
}

func findHeadlessBrowser() (bin string, kind string) {
	// Check common Chrome/Chromium binaries first (including Playwright-installed Chromium).
	chromeCandidates := []string{
		"google-chrome-stable",
		"google-chrome",
		"chromium",
		"chromium-browser",
		"microsoft-edge",
		"brave-browser",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
		"/snap/bin/chromium",
	}
	// Also scan Playwright browser cache if present (e.g. /opt/stackpanel/browsers or /root/.cache/ms-playwright).
	for _, base := range []string{"/opt/stackpanel/browsers", "/root/.cache/ms-playwright"} {
		if matches, err := filepath.Glob(filepath.Join(base, "chromium-*", "chrome-linux", "chrome")); err == nil {
			chromeCandidates = append(chromeCandidates, matches...)
		}
		if matches, err := filepath.Glob(filepath.Join(base, "chromium_headless_shell-*", "chrome-linux", "headless_shell")); err == nil {
			chromeCandidates = append(chromeCandidates, matches...)
		}
	}
	for _, c := range chromeCandidates {
		if strings.HasPrefix(c, "/") {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return c, "chrome"
			}
			continue
		}
		if p, err := exec.LookPath(c); err == nil {
			return p, "chrome"
		}
	}
	if p, err := exec.LookPath("wkhtmltoimage"); err == nil {
		return p, "wkhtmltoimage"
	}
	return "", ""
}

func (a *app) handleAppPreviewImage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	res, ok := a.store.Resource("apps", id)
	if !ok {
		http.NotFound(w, r)
		return
	}
	domain := fieldStr(*res, "domain")
	ssl := fieldStr(*res, "ssl") == "true" || res.Fields["ssl"] == true
	meta := fieldStr(*res, "framework")
	if meta == "" {
		meta = fieldStr(*res, "runtime")
	}
	a.serveDomainPreviewImage(w, r, id, domain, ssl, meta)
}

func (a *app) handleWebsitePreviewImage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	web, ok := a.store.Website(id)
	if !ok {
		http.NotFound(w, r)
		return
	}
	meta := "PHP " + web.PHPVersion
	if web.WordPress {
		meta = "WordPress · " + meta
	}
	a.serveDomainPreviewImage(w, r, id, web.Domain, web.SSL, meta)
}

func (a *app) serveDomainPreviewImage(w http.ResponseWriter, r *http.Request, id, domain string, ssl bool, meta string) {
	if domain == "" {
		http.NotFound(w, r)
		return
	}
	want := previewTokenForApp(id, domain)
	got := r.PathValue("token")
	if !hmac.Equal([]byte(got), []byte(want)) {
		http.Error(w, "unauthorized preview", http.StatusUnauthorized)
		return
	}

	forceRefresh := r.URL.Query().Get("_r") != "" || r.URL.Query().Get("refresh") == "1"
	cacheFile := filepath.Join(previewCacheDir(), safePreviewID(id)+".png")

	// Fast path: serve fresh cached PNG without locking.
	if !forceRefresh {
		if st, err := os.Stat(cacheFile); err == nil && st.Size() > 100 && time.Since(st.ModTime()) < previewImageTTL {
			servePNGFile(w, cacheFile)
			return
		}
	}

	mu := previewLockFor(id)
	mu.Lock()
	defer mu.Unlock()

	// Double-check cache after acquiring per-project lock.
	if !forceRefresh {
		if st, err := os.Stat(cacheFile); err == nil && st.Size() > 100 && time.Since(st.ModTime()) < previewImageTTL {
			servePNGFile(w, cacheFile)
			return
		}
	}

	// Attempt real headless browser screenshot capture to PNG.
	if bin, kind := findHeadlessBrowser(); bin != "" {
		if err := captureDomainScreenshot(r.Context(), bin, kind, domain, ssl, cacheFile); err == nil {
			if st, serr := os.Stat(cacheFile); serr == nil && st.Size() > 100 {
				servePNGFile(w, cacheFile)
				return
			}
		}
	}

	// Fallback: static SVG snapshot card rendered from the site's local HTML metadata.
	svg := renderStaticPreviewSVG(r.Context(), domain, ssl, meta)
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=120")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(svg))
}

func servePNGFile(w http.ResponseWriter, path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		http.Error(w, "preview unreadable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func captureDomainScreenshot(parent context.Context, bin, kind, domain string, ssl bool, outPath string) error {
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()

	targetScheme := "http"
	if ssl {
		targetScheme = "https"
	}
	targetURL := targetScheme + "://" + domain + "/"

	tmpFile := outPath + ".tmp.png"
	_ = os.Remove(tmpFile)
	defer os.Remove(tmpFile)

	var cmd *exec.Cmd
	if kind == "chrome" {
		userDataDir, err := os.MkdirTemp("", "sp-chrome-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(userDataDir)

		args := []string{
			"--headless=new",
			"--no-sandbox",
			"--disable-gpu",
			"--disable-dev-shm-usage",
			"--disable-software-rasterizer",
			"--hide-scrollbars",
			"--ignore-certificate-errors",
			"--window-size=1280,800",
			"--virtual-time-budget=3500",
			"--user-data-dir=" + userDataDir,
			"--host-resolver-rules=MAP " + domain + " 127.0.0.1,MAP www." + domain + " 127.0.0.1",
			"--screenshot=" + tmpFile,
			targetURL,
		}
		cmd = exec.CommandContext(ctx, bin, args...)
	} else {
		cmd = exec.CommandContext(ctx, bin,
			"--quiet", "--width", "1280", "--height", "800",
			"--crop-w", "1280", "--crop-h", "800",
			"--format", "png",
			targetURL, tmpFile,
		)
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%s failed: %w (%s)", kind, err, strings.TrimSpace(string(out)))
	}
	st, err := os.Stat(tmpFile)
	if err != nil || st.Size() < 100 {
		return fmt.Errorf("screenshot file empty")
	}
	_ = os.Chmod(tmpFile, 0o644)
	return os.Rename(tmpFile, outPath)
}

func fetchLocalPreviewMeta(ctx context.Context, domain string, ssl bool) (status int, title, desc string) {
	isSameSiteHost := func(h string) bool {
		h = strings.ToLower(strings.TrimSpace(h))
		if i := strings.IndexByte(h, ':'); i >= 0 {
			h = h[:i]
		}
		d := strings.ToLower(domain)
		return h == d || h == "www."+d || "www."+h == d
	}

	scheme, targetHost, curPath := "http", domain, "/"
	if ssl {
		scheme = "https"
	}
	var resp *http.Response
	var err error
	for hop := 0; hop < 4; hop++ {
		addr := "127.0.0.1:80"
		if scheme == "https" {
			addr = "127.0.0.1:443"
		}
		req, rerr := http.NewRequestWithContext(ctx, http.MethodGet, scheme+"://"+addr+curPath, nil)
		if rerr != nil {
			return 0, domain, ""
		}
		req.Host = targetHost
		req.Header.Set("Accept-Encoding", "identity")
		req.Header.Set("User-Agent", "StackPanel-Preview/1.0")
		tr := &http.Transport{}
		if scheme == "https" {
			tr.TLSClientConfig = &tls.Config{ServerName: targetHost, MinVersion: tls.VersionTLS12}
		}
		client := &http.Client{
			Timeout:   5 * time.Second,
			Transport: tr,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		resp, err = client.Do(req)
		if err != nil {
			if scheme == "https" && hop == 0 {
				scheme = "http"
				continue
			}
			return 0, domain, ""
		}
		if resp.StatusCode == http.StatusMovedPermanently ||
			resp.StatusCode == http.StatusFound ||
			resp.StatusCode == http.StatusTemporaryRedirect ||
			resp.StatusCode == http.StatusPermanentRedirect {
			loc := strings.TrimSpace(resp.Header.Get("Location"))
			if loc != "" {
				if strings.HasPrefix(loc, "/") && !strings.HasPrefix(loc, "//") {
					resp.Body.Close()
					curPath = loc
					continue
				}
				if u, perr := url.Parse(loc); perr == nil &&
					(u.Scheme == "http" || u.Scheme == "https") &&
					isSameSiteHost(u.Host) {
					resp.Body.Close()
					scheme = u.Scheme
					targetHost = u.Hostname()
					curPath = u.RequestURI()
					if curPath == "" {
						curPath = "/"
					}
					continue
				}
			}
		}
		break
	}
	if resp == nil {
		return 0, domain, ""
	}
	defer resp.Body.Close()
	status = resp.StatusCode
	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	body := string(bodyBytes)

	if m := reHTMLTitle.FindStringSubmatch(body); len(m) > 1 {
		title = cleanSVGText(html.UnescapeString(m[1]), 54)
	}
	if title == "" {
		if m := reOGTitle.FindStringSubmatch(body); len(m) > 1 {
			title = cleanSVGText(html.UnescapeString(m[1]), 54)
		}
	}
	if title == "" {
		title = domain
	}
	if m := reMetaDesc.FindStringSubmatch(body); len(m) > 1 {
		desc = cleanSVGText(html.UnescapeString(m[1]), 92)
	} else if m := reMetaDesc2.FindStringSubmatch(body); len(m) > 1 {
		desc = cleanSVGText(html.UnescapeString(m[1]), 92)
	}
	return status, title, desc
}

func cleanSVGText(s string, maxLen int) string {
	s = strings.Join(strings.Fields(s), " ")
	runes := []rune(s)
	if len(runes) > maxLen {
		return string(runes[:maxLen-1]) + "…"
	}
	return s
}

func renderStaticPreviewSVG(ctx context.Context, domain string, ssl bool, meta string) string {
	status, title, desc := fetchLocalPreviewMeta(ctx, domain, ssl)
	statusText := "ONLINE"
	statusColor := "#22c55e"
	if status >= 400 {
		statusText = fmt.Sprintf("HTTP %d", status)
		statusColor = "#f59e0b"
	} else if status >= 200 {
		statusText = fmt.Sprintf("HTTP %d OK", status)
	} else if status == 0 {
		statusText = "READY"
		statusColor = "#60a5fa"
	}
	proto := "http://"
	if ssl {
		proto = "https://"
	}
	if desc == "" {
		desc = "Static snapshot preview · " + meta
	}

	esc := html.EscapeString
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%%" stop-color="#0b0d12"/>
      <stop offset="55%%" stop-color="#111622"/>
      <stop offset="100%%" stop-color="#090a0f"/>
    </linearGradient>
    <radialGradient id="glow" cx="80%%" cy="20%%" r="60%%">
      <stop offset="0%%" stop-color="#3b82f6" stop-opacity="0.22"/>
      <stop offset="100%%" stop-color="#3b82f6" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="800" fill="url(#bg)"/>
  <rect width="1280" height="800" fill="url(#glow)"/>
  <rect x="64" y="56" width="1152" height="688" rx="18" fill="#0d1117" stroke="#242b38" stroke-width="2"/>
  <rect x="64" y="56" width="1152" height="62" rx="18" fill="#131924"/>
  <rect x="64" y="100" width="1152" height="18" fill="#131924"/>
  <line x1="64" y1="118" x2="1216" y2="118" stroke="#242b38" stroke-width="1.5"/>
  <circle cx="104" cy="87" r="7" fill="#ef4444" opacity="0.85"/>
  <circle cx="130" cy="87" r="7" fill="#f59e0b" opacity="0.85"/>
  <circle cx="156" cy="87" r="7" fill="#22c55e" opacity="0.85"/>
  <rect x="220" y="70" width="840" height="34" rx="10" fill="#0b0e14" stroke="#222936" stroke-width="1.5"/>
  <text x="640" y="92" text-anchor="middle" fill="#9ca3af" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="18">%s%s</text>
  <rect x="128" y="210" width="170" height="36" rx="18" fill="%s" fill-opacity="0.14" stroke="%s" stroke-opacity="0.5"/>
  <circle cx="152" cy="228" r="5" fill="%s"/>
  <text x="168" y="234" fill="%s" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="16" font-weight="700">%s</text>
  <text x="128" y="328" fill="#ffffff" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="52" font-weight="800">%s</text>
  <text x="128" y="388" fill="#94a3b8" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="24">%s</text>
  <rect x="128" y="458" width="1024" height="2" fill="#1e2633"/>
  <text x="128" y="518" fill="#64748b" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="20">HOST: %s</text>
  <text x="128" y="556" fill="#64748b" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="20">STACK: %s</text>
  <text x="128" y="672" fill="#475569" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="17">Static snapshot preview · Click refresh to recapture</text>
</svg>`,
		esc(proto), esc(domain),
		statusColor, statusColor, statusColor, statusColor, esc(statusText),
		esc(title), esc(desc),
		esc(domain), esc(meta),
	)
}
