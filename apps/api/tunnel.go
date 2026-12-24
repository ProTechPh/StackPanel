// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Cloudflare Tunnel (CGNAT Public Access):
// Exposes self-hosted servers behind CGNAT (PLDT/Converge/Globe/Starlink/WSL)
// to custom domains with free HTTPS via outbound cloudflared tunnels, plus
// a zero-account Quick Tunnel (*.trycloudflare.com) for instant previews.

const (
	settingCFTunnelToken  = "cf_tunnel_token"
	settingCFTunnelTarget = "cf_tunnel_target"
)

var (
	tryCloudflareRe = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)
	cfTokenSafeRe   = regexp.MustCompile(`^[A-Za-z0-9_\-=.+/]{20,1000}$`)
)

type tunnelRuntime struct {
	mu          sync.Mutex
	namedCmd    *exec.Cmd
	quickCmd    *exec.Cmd
	quickURL    string
	quickTarget string
	lastError   string
}

var cfTunnelState = &tunnelRuntime{}

type tunnelStatusResponse struct {
	Installed          bool   `json:"installed"`
	Version            string `json:"version"`
	ServiceActive      bool   `json:"service_active"`
	ServiceStatus      string `json:"service_status"`
	TokenConfigured    bool   `json:"token_configured"`
	TokenMasked        string `json:"token_masked"`
	QuickTunnelRunning bool   `json:"quick_tunnel_running"`
	QuickTunnelURL     string `json:"quick_tunnel_url"`
	TargetURL          string `json:"target_url"`
	ServerIP           string `json:"server_ip"`
	IsPrivateIP        bool   `json:"is_private_ip"`
	LastError          string `json:"last_error,omitempty"`
}

func maskTunnelToken(tok string) string {
	tok = strings.TrimSpace(tok)
	if tok == "" {
		return ""
	}
	if len(tok) <= 10 {
		return "••••••••"
	}
	return tok[:6] + "••••••••" + tok[len(tok)-4:]
}

func validLocalTargetURL(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "http://127.0.0.1:80", true
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return "", false
	}
	return u.String(), true
}

func cloudflaredBinary() (string, string) {
	bin, err := exec.LookPath("cloudflared")
	if err != nil {
		for _, candidate := range []string{"/usr/local/bin/cloudflared", "/usr/bin/cloudflared"} {
			if st, statErr := os.Stat(candidate); statErr == nil && !st.IsDir() {
				bin = candidate
				break
			}
		}
	}
	if bin == "" {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--version").CombinedOutput()
	if err != nil {
		return bin, "installed"
	}
	line := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	return bin, line
}

func systemdHasCloudflared() bool {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "systemctl", "is-active", "cloudflared").Output()
	return err == nil && strings.TrimSpace(string(out)) == "active"
}

func (tr *tunnelRuntime) stopNamedLocked() {
	if tr.namedCmd != nil && tr.namedCmd.Process != nil {
		_ = tr.namedCmd.Process.Kill()
		_, _ = tr.namedCmd.Process.Wait()
	}
	tr.namedCmd = nil
}

func (tr *tunnelRuntime) stopQuickLocked() {
	if tr.quickCmd != nil && tr.quickCmd.Process != nil {
		_ = tr.quickCmd.Process.Kill()
		_, _ = tr.quickCmd.Process.Wait()
	}
	tr.quickCmd = nil
	tr.quickURL = ""
	tr.quickTarget = ""
}

func (a *app) currentTunnelStatus() tunnelStatusResponse {
	bin, ver := cloudflaredBinary()
	tok := strings.TrimSpace(a.store.Setting(settingCFTunnelToken))
	target := strings.TrimSpace(a.store.Setting(settingCFTunnelTarget))
	if target == "" {
		target = "http://127.0.0.1:80"
	}
	serverIP := primaryServerIP(a.store)

	cfTunnelState.mu.Lock()
	namedRunning := cfTunnelState.namedCmd != nil && cfTunnelState.namedCmd.Process != nil
	quickRunning := cfTunnelState.quickCmd != nil && cfTunnelState.quickCmd.Process != nil
	quickURL := cfTunnelState.quickURL
	lastErr := cfTunnelState.lastError
	cfTunnelState.mu.Unlock()

	sysActive := systemdHasCloudflared()
	active := sysActive || namedRunning
	status := "stopped"
	if active {
		status = "connected"
	} else if quickRunning {
		status = "quick_tunnel"
	} else if bin == "" {
		status = "not_installed"
	}

	return tunnelStatusResponse{
		Installed:          bin != "",
		Version:            ver,
		ServiceActive:      active,
		ServiceStatus:      status,
		TokenConfigured:    tok != "",
		TokenMasked:        maskTunnelToken(tok),
		QuickTunnelRunning: quickRunning,
		QuickTunnelURL:     quickURL,
		TargetURL:          target,
		ServerIP:           serverIP,
		IsPrivateIP:        isPrivateOrLocalIP(serverIP),
		LastError:          lastErr,
	}
}

func (a *app) handleTunnelStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}

func (a *app) handleTunnelInstall(w http.ResponseWriter, r *http.Request) {
	if a.demo {
		writeError(w, r, http.StatusForbidden, "demo_mode", "Demo mode cannot install system packages")
		return
	}
	if bin, _ := cloudflaredBinary(); bin != "" {
		writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
		return
	}
	if runtime.GOOS != "linux" {
		writeError(w, r, http.StatusBadRequest, "unsupported_os", "Automatic cloudflared install is supported on Linux servers only")
		return
	}
	arch := "amd64"
	switch runtime.GOARCH {
	case "arm64":
		arch = "arm64"
	case "arm":
		arch = "arm"
	case "386":
		arch = "386"
	}
	dlURL := fmt.Sprintf("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-%s", arch)
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dlURL, nil)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "install_failed", err.Error())
		return
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "download_failed", "Could not download cloudflared: "+err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeError(w, r, http.StatusBadGateway, "download_failed", fmt.Sprintf("Cloudflare download returned HTTP %d", resp.StatusCode))
		return
	}
	tmpPath := "/usr/local/bin/cloudflared.tmp"
	dstPath := "/usr/local/bin/cloudflared"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "install_failed", "Could not write "+dstPath+": "+err.Error())
		return
	}
	if _, err := io.Copy(f, io.LimitReader(resp.Body, 128<<20)); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		writeError(w, r, http.StatusInternalServerError, "install_failed", "Download interrupted: "+err.Error())
		return
	}
	_ = f.Close()
	if err := os.Chmod(tmpPath, 0o755); err != nil {
		_ = os.Remove(tmpPath)
		writeError(w, r, http.StatusInternalServerError, "install_failed", err.Error())
		return
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		_ = os.Remove(tmpPath)
		writeError(w, r, http.StatusInternalServerError, "install_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}

func (a *app) handleTunnelConnect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	tok := strings.TrimSpace(body.Token)
	if tok == "" {
		tok = strings.TrimSpace(a.store.Setting(settingCFTunnelToken))
	}
	if !cfTokenSafeRe.MatchString(tok) {
		writeError(w, r, http.StatusBadRequest, "invalid_token", "Paste a valid Cloudflare Tunnel token from Zero Trust → Networks → Tunnels")
		return
	}
	a.store.SetSetting(settingCFTunnelToken, tok)

	if a.demo {
		writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
		return
	}
	bin, _ := cloudflaredBinary()
	if bin == "" {
		writeError(w, r, http.StatusBadRequest, "not_installed", "cloudflared is not installed yet — click Install cloudflared first")
		return
	}

	cfTunnelState.mu.Lock()
	cfTunnelState.stopQuickLocked()
	cfTunnelState.stopNamedLocked()
	cfTunnelState.lastError = ""
	cfTunnelState.mu.Unlock()

	// Prefer systemd service when available; otherwise run as a managed background process (WSL/containers).
	if _, err := os.Stat("/run/systemd/system"); err == nil {
		_ = exec.Command(bin, "service", "uninstall").Run()
		if out, err := exec.Command(bin, "service", "install", tok).CombinedOutput(); err == nil {
			_ = exec.Command("systemctl", "enable", "--now", "cloudflared").Run()
			writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
			return
		} else {
			cfTunnelState.mu.Lock()
			cfTunnelState.lastError = strings.TrimSpace(string(out))
			cfTunnelState.mu.Unlock()
		}
	}

	cmd := exec.Command(bin, "tunnel", "--no-autoupdate", "run", "--token", tok)
	if err := cmd.Start(); err != nil {
		writeError(w, r, http.StatusInternalServerError, "start_failed", "Failed to start cloudflared: "+err.Error())
		return
	}
	cfTunnelState.mu.Lock()
	cfTunnelState.namedCmd = cmd
	cfTunnelState.mu.Unlock()

	go func(c *exec.Cmd) {
		err := c.Wait()
		cfTunnelState.mu.Lock()
		if cfTunnelState.namedCmd == c {
			cfTunnelState.namedCmd = nil
			if err != nil {
				cfTunnelState.lastError = "Tunnel exited: " + err.Error()
			}
		}
		cfTunnelState.mu.Unlock()
	}(cmd)

	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}

func (a *app) handleTunnelDisconnect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ClearToken bool `json:"clear_token"`
	}
	_ = decodeJSON(w, r, &body)

	cfTunnelState.mu.Lock()
	cfTunnelState.stopNamedLocked()
	cfTunnelState.lastError = ""
	cfTunnelState.mu.Unlock()

	if !a.demo {
		if _, err := os.Stat("/run/systemd/system"); err == nil {
			_ = exec.Command("systemctl", "stop", "cloudflared").Run()
			if body.ClearToken {
				if bin, _ := cloudflaredBinary(); bin != "" {
					_ = exec.Command(bin, "service", "uninstall").Run()
				}
			}
		}
	}
	if body.ClearToken {
		a.store.SetSetting(settingCFTunnelToken, "")
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}

func (a *app) handleQuickTunnelStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TargetURL string `json:"target_url"`
	}
	_ = decodeJSON(w, r, &body)
	target, ok := validLocalTargetURL(body.TargetURL)
	if !ok {
		writeError(w, r, http.StatusBadRequest, "invalid_target", "Target URL must be a local http://127.0.0.1:<port> or http://localhost:<port> address")
		return
	}
	a.store.SetSetting(settingCFTunnelTarget, target)

	if a.demo {
		writeError(w, r, http.StatusForbidden, "demo_mode", "Demo mode cannot start a live tunnel")
		return
	}
	bin, _ := cloudflaredBinary()
	if bin == "" {
		writeError(w, r, http.StatusBadRequest, "not_installed", "cloudflared is not installed yet — click Install cloudflared first")
		return
	}

	cfTunnelState.mu.Lock()
	cfTunnelState.stopQuickLocked()
	cfTunnelState.lastError = ""
	cfTunnelState.mu.Unlock()

	cmd := exec.Command(bin, "tunnel", "--no-autoupdate", "--url", target)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "start_failed", err.Error())
		return
	}
	if err := cmd.Start(); err != nil {
		writeError(w, r, http.StatusInternalServerError, "start_failed", "Failed to start quick tunnel: "+err.Error())
		return
	}

	cfTunnelState.mu.Lock()
	cfTunnelState.quickCmd = cmd
	cfTunnelState.quickTarget = target
	cfTunnelState.mu.Unlock()

	foundCh := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			line := sc.Text()
			if m := tryCloudflareRe.FindString(line); m != "" {
				cfTunnelState.mu.Lock()
				if cfTunnelState.quickCmd == cmd {
					cfTunnelState.quickURL = m
				}
				cfTunnelState.mu.Unlock()
				select {
				case foundCh <- m:
				default:
				}
			}
		}
	}()

	go func(c *exec.Cmd) {
		_ = c.Wait()
		cfTunnelState.mu.Lock()
		if cfTunnelState.quickCmd == c {
			cfTunnelState.quickCmd = nil
			cfTunnelState.quickURL = ""
		}
		cfTunnelState.mu.Unlock()
	}(cmd)

	select {
	case <-foundCh:
	case <-time.After(15 * time.Second):
	case <-r.Context().Done():
	}

	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}

func (a *app) handleQuickTunnelStop(w http.ResponseWriter, r *http.Request) {
	cfTunnelState.mu.Lock()
	cfTunnelState.stopQuickLocked()
	cfTunnelState.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"data": a.currentTunnelStatus()})
}
