// SPDX-License-Identifier: AGPL-3.0-only
package main

// v0.5.0 provisioning: Docker (via docker CLI arg arrays, never a shell),
// app-marketplace recipes (download + extract + DB + config), local
// sendmail notification. All binaries env-configurable for stubbed tests.

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// --- Docker ---

func dockerBin() string { return envOr("STACK_DOCKER_BIN", "docker") }

// dockerAvailable reports whether the docker CLI exists and the daemon
// answers. The error is user-facing and honest.
func dockerAvailable(ctx context.Context) error {
	bin := dockerBin()
	if _, err := exec.LookPath(bin); err != nil {
		return fmt.Errorf("Docker is not installed on this server. Re-run the installer with --with-docker (installs docker.io), then retry")
	}
	p := &Provisioner{cfg: provConfigFromEnv()}
	if _, err := p.run(ctx, "", bin, "version", "--format", "{{.Server.Version}}"); err != nil {
		return fmt.Errorf("Docker CLI found but the daemon is not reachable (is the docker service running?): %v", err)
	}
	return nil
}

var (
	dockerNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
	// Repository must be lowercase (Docker rejects uppercase repos);
	// the tag may contain uppercase. An optional registry host may
	// carry a port: localhost:5000/myimage:latest, ghcr.io/o/i:1.
	dockerImageRe = regexp.MustCompile(`^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]{1,5})?(/[a-z0-9]+([._/-][a-z0-9]+)*)?(:[a-zA-Z0-9._-]{1,128})?(@sha256:[a-f0-9]{64})?$`)
	envKeyRe      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// validDockerImage validates an image reference without lowercasing
// it first (the old ToLower check let NGINX:ALPINE through, which
// Docker then rejected at run time with a confusing error).
func validDockerImage(image string) bool {
	if image == "" || strings.HasPrefix(image, "-") || !dockerImageRe.MatchString(image) {
		return false
	}
	// A colon in the first component of a multi-component reference
	// is a registry port and must be in range.
	if i := strings.Index(image, "/"); i > 0 {
		if j := strings.Index(image[:i], ":"); j >= 0 {
			port, err := strconv.Atoi(image[j+1 : i])
			if err != nil || port < 1 || port > 65535 {
				return false
			}
		}
	}
	return true
}

// validateContainerSpec rejects anything that could smuggle docker flags:
// no privileged, no host network, no volume mounts, no extra args. Ports
// are host:container numeric pairs; env is KEY=value with a strict key.
func validateContainerSpec(name, image, restart string, ports []string, env map[string]string) error {
	if !dockerNameRe.MatchString(name) {
		return fmt.Errorf("container name must be letters/numbers/._- and start alphanumeric")
	}
	if !validDockerImage(image) {
		return fmt.Errorf("image must look like name, name:tag or registry[:port]/name:tag (repository lowercase)")
	}
	switch restart {
	case "", "no", "always", "unless-stopped", "on-failure":
	default:
		return fmt.Errorf("restart policy must be no, always, unless-stopped or on-failure")
	}
	for _, p := range ports {
		parts := strings.Split(p, ":")
		// v0.7.0: also allow localhost-bound 127.0.0.1:host:container (Ghost).
		if len(parts) == 3 && parts[0] == "127.0.0.1" {
			parts = parts[1:]
		}
		if len(parts) != 2 {
			return fmt.Errorf("port mapping %q must be host:container (example 8081:80) or 127.0.0.1:host:container", p)
		}
		for _, n := range parts {
			v, err := strconv.Atoi(n)
			if err != nil || v < 1 || v > 65535 {
				return fmt.Errorf("port mapping %q has an invalid port", p)
			}
		}
	}
	for k, v := range env {
		if !envKeyRe.MatchString(k) {
			return fmt.Errorf("environment key %q is invalid", k)
		}
		if strings.ContainsAny(v, "\n\r\x00") {
			return fmt.Errorf("environment value for %s contains control characters", k)
		}
	}
	return nil
}

// dockerRunArgs builds the exact arg array for `docker run -d`. Pure and
// unit-tested: privileged/host-network/volume flags can never appear.
func dockerRunArgs(name, image, restart string, ports []string, env map[string]string) []string {
	if restart == "" {
		restart = "unless-stopped"
	}
	args := []string{"run", "-d", "--name", name, "--restart", restart,
		"--security-opt", "no-new-privileges", "--cap-drop", "ALL",
		"--label", "stackpanel.managed=true"}
	for _, p := range ports {
		args = append(args, "-p", p)
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	for i := 0; i < len(keys); i++ {
		for j := i + 1; j < len(keys); j++ {
			if keys[j] < keys[i] {
				keys[i], keys[j] = keys[j], keys[i]
			}
		}
	}
	for _, k := range keys {
		args = append(args, "-e", k+"="+env[k])
	}
	return append(args, image)
}

type DockerContainer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Image   string `json:"image"`
	Status  string `json:"status"`
	State   string `json:"state"`
	Ports   string `json:"ports"`
	Managed bool   `json:"managed"`
	// rc2 stack/stats enrichment (docker_stacks_rc2.go). Omitted
	// when Docker does not report them.
	ComposeProject string            `json:"compose_project,omitempty"`
	ComposeService string            `json:"compose_service,omitempty"`
	Labels         map[string]string `json:"labels,omitempty"`
	CPUPercent     *float64          `json:"cpu_percent,omitempty"`
	MemoryMB       *float64          `json:"memory_mb,omitempty"`
	DiskMB         *float64          `json:"disk_mb,omitempty"`
	Network        string            `json:"network,omitempty"`
	IP             string            `json:"ip,omitempty"`
}

func parseDockerPS(out string) []DockerContainer {
	var list []DockerContainer
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		f := strings.Split(line, "\t")
		for len(f) < 8 {
			f = append(f, "")
		}
		labels := parseDockerLabels(f[6])
		c := DockerContainer{
			ID: f[0], Name: strings.TrimPrefix(f[1], "/"), Image: f[2],
			Status: f[3], State: f[4], Ports: f[5],
			Managed: labels["stackpanel.managed"] == "true" ||
				labels["velopanel.managed"] == "true",
			ComposeProject: labels["com.docker.compose.project"],
			ComposeService: labels["com.docker.compose.service"],
			Labels:         labels,
		}
		// Size column: "12MB (virtual 142MB)" — report virtual size.
		size := f[7]
		if i := strings.Index(size, "(virtual "); i >= 0 {
			size = strings.TrimSuffix(strings.TrimSpace(size[i+len("(virtual "):]), ")")
		}
		if v, ok := parseDockerSizeMB(size); ok {
			c.DiskMB = &v
		}
		list = append(list, c)
	}
	if list == nil {
		list = []DockerContainer{}
	}
	return list
}

func (p *Provisioner) DockerList(ctx context.Context) (containers []DockerContainer, images, volumes []map[string]any, err error) {
	if err := dockerAvailable(ctx); err != nil {
		return nil, nil, nil, err
	}
	out, err := p.run(ctx, "", dockerBin(), "ps", "-a", "--size", "--format",
		"{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.State}}\t{{.Ports}}\t{{.Labels}}\t{{.Size}}")
	if err != nil {
		return nil, nil, nil, err
	}
	containers = parseDockerPS(out)
	p.enrichContainers(ctx, containers)
	images = []map[string]any{}
	if out, e := p.run(ctx, "", dockerBin(), "images", "--format", "{{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.Size}}"); e == nil {
		for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
			f := strings.Split(line, "\t")
			if len(f) >= 4 && f[0] != "" {
				images = append(images, map[string]any{"repository": f[0], "tag": f[1], "id": f[2], "size": f[3]})
			}
		}
	}
	volumes = []map[string]any{}
	if out, e := p.run(ctx, "", dockerBin(), "volume", "ls", "--format", "{{.Name}}\t{{.Driver}}"); e == nil {
		for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
			f := strings.Split(line, "\t")
			if len(f) >= 2 && f[0] != "" {
				volumes = append(volumes, map[string]any{"name": f[0], "driver": f[1]})
			}
		}
	}
	return containers, images, volumes, nil
}

func (p *Provisioner) DockerCreate(ctx context.Context, name, image, restart string, ports []string, env map[string]string) (string, error) {
	if err := validateContainerSpec(name, image, restart, ports, env); err != nil {
		return "", err
	}
	if err := dockerAvailable(ctx); err != nil {
		return "", err
	}
	out, err := p.run(ctx, "", dockerBin(), dockerRunArgs(name, image, restart, ports, env)...)
	return strings.TrimSpace(out), err
}

func (p *Provisioner) DockerAction(ctx context.Context, id, action string) (string, error) {
	if !dockerNameRe.MatchString(id) {
		return "", fmt.Errorf("invalid container id/name")
	}
	switch action {
	case "start", "stop", "restart":
	default:
		return "", fmt.Errorf("unsupported container action %q", action)
	}
	if err := dockerAvailable(ctx); err != nil {
		return "", err
	}
	return p.run(ctx, "", dockerBin(), action, id)
}

func (p *Provisioner) DockerRemove(ctx context.Context, id string, force bool) (string, error) {
	if !dockerNameRe.MatchString(id) {
		return "", fmt.Errorf("invalid container id/name")
	}
	if err := dockerAvailable(ctx); err != nil {
		return "", err
	}
	args := []string{"rm"}
	if force {
		args = append(args, "-f")
	}
	return p.run(ctx, "", dockerBin(), append(args, id)...)
}

func (p *Provisioner) DockerLogs(ctx context.Context, id string, tail int) (string, error) {
	if !dockerNameRe.MatchString(id) {
		return "", fmt.Errorf("invalid container id/name")
	}
	if tail <= 0 || tail > 1000 {
		tail = 200
	}
	if err := dockerAvailable(ctx); err != nil {
		return "", err
	}
	return p.run(ctx, "", dockerBin(), "logs", "--tail", strconv.Itoa(tail), id)
}

// --- Marketplace recipes ---

type AppRecipe struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Category    string `json:"category"`
	Description string `json:"description"`
	Status      string `json:"status"` // ready, coming
	NeedsDB     bool   `json:"needs_database"`
	URL         string `json:"-"` // download URL (env-overridable per app)
	StripPrefix string `json:"-"`
}

func appCatalog() []AppRecipe {
	return []AppRecipe{
		{ID: "wordpress", Name: "WordPress", Category: "CMS", Status: "ready", NeedsDB: true,
			Description: "The world's most popular CMS. One-click with WP-CLI admin creation."},
		{ID: "panel-template", Name: "Panel Template", Category: "Templates", Status: "ready", NeedsDB: true,
			Description: "Pre-built PHP + MySQL Panel template — extracts files, creates MariaDB database, imports SQL schema, and auto-configures .env & PHP/Database.php.",
			URL:         envOr("STACK_PANEL_TEMPLATE_ZIP", "/opt/stackpanel/templates/panel-template/PANEL.zip")},
		{ID: "joomla", Name: "Joomla", Category: "CMS", Status: "ready", NeedsDB: true,
			Description: "Joomla CMS — files + database + configuration.php written for you; finish the web installer to create the admin.",
			URL:         envOr("STACK_JOOMLA_URL", "https://downloads.joomla.org/cms/joomla5/5-2-3/Joomla_5-2-3-Stable-Full_Package.zip?format=zip")},
		{ID: "matomo", Name: "Matomo", Category: "Analytics", Status: "ready", NeedsDB: true,
			Description: "Privacy-friendly web analytics. Files + database created; finish setup in the browser wizard.",
			URL:         envOr("STACK_MATOMO_URL", "https://builds.matomo.org/matomo.zip"), StripPrefix: "matomo/"},
		{ID: "drupal", Name: "Drupal", Category: "CMS", Status: "ready", NeedsDB: true,
			Description: "Drupal CMS — official tarball + MariaDB + settings.php database block written; finish the web installer to create the admin. Needs PHP extensions (gd, mbstring, xml, curl) from the installer.",
			URL:         envOr("STACK_DRUPAL_URL", "https://www.drupal.org/download-latest/tar.gz")},
		{ID: "nextcloud", Name: "Nextcloud", Category: "Files", Status: "ready", NeedsDB: true,
			Description: "Nextcloud files — official zip + MariaDB + config.php (trusted domain + data dir); finish admin creation in the browser. Needs PHP modules (gd, intl, zip, mbstring) and more RAM than a blog.",
			URL:         envOr("STACK_NEXTCLOUD_URL", "https://download.nextcloud.com/server/releases/latest.zip"), StripPrefix: "nextcloud/"},
		{ID: "ghost", Name: "Ghost", Category: "Blog", Status: "ready", NeedsDB: false,
			Description: "Ghost blog via Docker (requires install.sh --with-docker): official ghost image bound to localhost, nginx reverse proxy for the domain. Data lives in the container volume — back it up via Docker page."},
		{ID: "prestashop", Name: "PrestaShop", Category: "E-commerce", Status: "ready", NeedsDB: true,
			Description: "PrestaShop e-commerce — official release zip + nested prestashop.zip extracted automatically + MariaDB created; finish the store wizard in your browser.",
			URL:         envOr("STACK_PRESTASHOP_URL", "https://github.com/PrestaShop/PrestaShop/releases/download/8.2.0/prestashop_8.2.0.zip")},
		{ID: "opencart", Name: "OpenCart", Category: "E-commerce", Status: "ready", NeedsDB: true,
			Description: "OpenCart store — official release zip (upload/ contents) + MariaDB + config.php/admin/config.php created from the dist templates; finish the web installer to create the store admin, then delete install/ and move system/storage outside the web root as OpenCart asks. Needs PHP mysqli, gd, curl, zip, mbstring, xml.",
			URL:         envOr("STACK_OPENCART_URL", "https://github.com/opencart/opencart/releases/download/4.1.0.4/opencart-4.1.0.4.zip"), StripPrefix: "upload/"},
		{ID: "moodle", Name: "Moodle", Category: "Education", Status: "ready", NeedsDB: true,
			Description: "Moodle LMS — official release tarball + MariaDB + moodledata directory outside public_html + config.php + .user.ini (max_input_vars=5000); finish admin setup in your browser.",
			URL:         envOr("STACK_MOODLE_URL", "https://packaging.moodle.org/stable405/moodle-latest-405.tgz")},
		{ID: "mediawiki", Name: "MediaWiki", Category: "Wiki", Status: "ready", NeedsDB: true,
			Description: "MediaWiki — official tarball + MariaDB created; finish the web installer (/mw-config/) with the database credentials shown once here — it generates LocalSettings.php (the panel deliberately does not pre-write it, a partial LocalSettings breaks the installer). Needs PHP 8.3+, intl, mbstring, xml, curl.",
			URL:         envOr("STACK_MEDIAWIKI_URL", "https://releases.wikimedia.org/mediawiki/1.47/mediawiki-1.47.0.tar.gz")},
		{ID: "grav", Name: "Grav", Category: "CMS", Status: "ready", NeedsDB: false,
			Description: "Grav flat-file CMS with Admin plugin — zero database required; open your site to create your admin account.",
			URL:         envOr("STACK_GRAV_URL", "https://getgrav.org/download/core/grav-admin/latest"), StripPrefix: "grav-admin/"},
		{ID: "classicpress", Name: "ClassicPress", Category: "CMS", Status: "ready", NeedsDB: true,
			Description: "ClassicPress lightweight CMS (WordPress fork without Gutenberg) — official release + MariaDB + wp-config.php written for you.",
			URL:         envOr("STACK_CLASSICPRESS_URL", "https://github.com/ClassicPress/ClassicPress-release/releases/latest/download/ClassicPress-release-2.3.1.zip"), StripPrefix: "ClassicPress-release-2.3.1/"},
		{ID: "wintercms", Name: "Winter CMS", Category: "CMS", Status: "ready", NeedsDB: true,
			Description: "Winter CMS (Laravel-based PHP CMS) — official release + MariaDB created; run the web installer to finish setup.",
			URL:         envOr("STACK_WINTERCMS_URL", "https://github.com/wintercms/winter/archive/refs/heads/develop.zip"), StripPrefix: "winter-develop/"},
		{ID: "phpbb", Name: "phpBB", Category: "Forum", Status: "ready", NeedsDB: true,
			Description: "phpBB community forum — official release zip + MariaDB created; open /install/ with the database credentials shown once here.",
			URL:         envOr("STACK_PHPBB_URL", "https://download.phpbb.com/pub/release/3.3/3.3.14/phpBB-3.3.14.zip"), StripPrefix: "phpBB3/"},
		{ID: "mybb", Name: "MyBB", Category: "Forum", Status: "ready", NeedsDB: true,
			Description: "MyBB lightweight forum — official release (Upload/ contents) + MariaDB created; open /install/ to finish setup.",
			URL:         envOr("STACK_MYBB_URL", "https://github.com/mybb/mybb/releases/download/mybb_1838/mybb_1838.zip"), StripPrefix: "Upload/"},
		{ID: "dokuwiki", Name: "DokuWiki", Category: "Wiki", Status: "ready", NeedsDB: false,
			Description: "DokuWiki flat-file wiki & documentation — zero database required; open /install.php to set your wiki name and admin.",
			URL:         envOr("STACK_DOKUWIKI_URL", "https://download.dokuwiki.org/src/dokuwiki/dokuwiki-stable.tgz")},
		{ID: "osticket", Name: "osTicket", Category: "Support", Status: "ready", NeedsDB: true,
			Description: "osTicket support helpdesk & ticketing — official release (upload/ contents) + MariaDB + ost-config.php prepared; open /setup/.",
			URL:         envOr("STACK_OSTICKET_URL", "https://github.com/osTicket/osTicket/releases/download/v1.18.1/osTicket-v1.18.1.zip"), StripPrefix: "upload/"},
		{ID: "dolibarr", Name: "Dolibarr", Category: "ERP / CRM", Status: "ready", NeedsDB: true,
			Description: "Dolibarr all-in-one ERP & CRM (invoicing, inventory, HR) — official htdocs/ + documents dir outside public_html + MariaDB.",
			URL:         envOr("STACK_DOLIBARR_URL", "https://github.com/Dolibarr/dolibarr/archive/refs/tags/20.0.3.zip"), StripPrefix: "dolibarr-20.0.3/htdocs/"},
		{ID: "suitecrm", Name: "SuiteCRM", Category: "CRM", Status: "ready", NeedsDB: true,
			Description: "SuiteCRM enterprise open-source CRM — official release + MariaDB created; finish setup via the web installer.",
			URL:         envOr("STACK_SUITECRM_URL", "https://github.com/salesagility/SuiteCRM/releases/download/v7.14.6/SuiteCRM-7.14.6.zip"), StripPrefix: "SuiteCRM-7.14.6/"},
		{ID: "limesurvey", Name: "LimeSurvey", Category: "Forms", Status: "ready", NeedsDB: true,
			Description: "LimeSurvey self-hosted online surveys & forms — official release + MariaDB created; open /admin to launch the installer.",
			URL:         envOr("STACK_LIMESURVEY_URL", "https://github.com/LimeSurvey/LimeSurvey/archive/refs/tags/6.8.2+241203.zip"), StripPrefix: "LimeSurvey-6.8.2-241203/"},
		{ID: "piwigo", Name: "Piwigo", Category: "Media", Status: "ready", NeedsDB: true,
			Description: "Piwigo photo gallery & media library — official release + MariaDB created; open your site to finish the 1-step installer.",
			URL:         envOr("STACK_PIWIGO_URL", "https://piwigo.org/download/dlcounter.php?code=latest"), StripPrefix: "piwigo/"},
		{ID: "yourls", Name: "YOURLS", Category: "Utilities", Status: "ready", NeedsDB: true,
			Description: "YOURLS self-hosted URL shortener — official release + MariaDB + user/config.php pre-configured; open /admin/ to finish.",
			URL:         envOr("STACK_YOURLS_URL", "https://github.com/YOURLS/YOURLS/archive/refs/tags/1.9.2.zip"), StripPrefix: "YOURLS-1.9.2/"},
	}
}

func recipeByID(id string) (AppRecipe, bool) {
	for _, r := range appCatalog() {
		if r.ID == id {
			return r, true
		}
	}
	return AppRecipe{}, false
}

// extractZipInto extracts a zip into dest, zip-slip safe, optionally
// stripping one top-level prefix (e.g. matomo/).
func extractZipInto(zipPath, dest, stripPrefix string) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer r.Close()
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	cleanDest := filepath.Clean(dest)
	extracted := 0
	for _, f := range r.File {
		name := f.Name
		if stripPrefix != "" {
			if strings.HasPrefix(name, stripPrefix) {
				name = strings.TrimPrefix(name, stripPrefix)
			} else if i := strings.Index(name, "/"+stripPrefix); i >= 0 {
				// Some release zips nest the tree: opencart-x.y/upload/...
				name = name[i+len(stripPrefix)+1:]
			} else {
				continue
			}
		}
		if name == "" {
			continue
		}
		target := filepath.Join(cleanDest, name)
		if target != cleanDest && !strings.HasPrefix(target, cleanDest+string(os.PathSeparator)) {
			continue // zip-slip entry: skip it, never write outside docroot
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		n, err := io.Copy(out, io.LimitReader(rc, (512<<20)+1))
		out.Close()
		rc.Close()
		if err != nil {
			return err
		}
		if n > 512<<20 {
			return fmt.Errorf("archive file %s exceeds 512MiB limit", f.Name)
		}
		extracted++
	}
	if extracted == 0 {
		return fmt.Errorf("archive contained no files matching prefix %q — download layout changed, nothing installed", stripPrefix)
	}
	return nil
}

// extractTarGzInto extracts a .tar.gz into dest, stripping the first path
// component (drupal-x.y.z/), zip-slip safe, size-capped per file.
func extractTarGzInto(tarPath, dest string) error {
	f, err := os.Open(tarPath)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	cleanDest := filepath.Clean(dest)
	extracted := 0
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		parts := strings.SplitN(strings.TrimPrefix(hdr.Name, "./"), "/", 2)
		if len(parts) < 2 || parts[1] == "" {
			continue
		}
		target := filepath.Join(cleanDest, parts[1])
		if target != cleanDest && !strings.HasPrefix(target, cleanDest+string(os.PathSeparator)) {
			continue
		}
		if hdr.Typeflag == tar.TypeDir {
			_ = os.MkdirAll(target, 0o755)
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			return err
		}
		n, err := io.Copy(out, io.LimitReader(tr, (512<<20)+1))
		out.Close()
		if err != nil {
			return err
		}
		if n > 512<<20 {
			return fmt.Errorf("archive file %s exceeds 512MiB limit", hdr.Name)
		}
		extracted++
	}
	if extracted == 0 {
		return fmt.Errorf("archive contained no files — download layout changed, nothing installed")
	}
	return nil
}

func phpEsc(s string) string { return strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `'`, `\'`) }

// joomlaConfig renders configuration.php with the created DB credentials.
func joomlaConfig(dbName, dbUser, dbPass, siteName string) string {
	esc := func(s string) string { return strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `'`, `\'`) }
	return fmt.Sprintf(`<?php
class JConfig {
	public $sitename = '%s';
	public $dbtype = 'mysqli';
	public $host = 'localhost';
	public $user = '%s';
	public $password = '%s';
	public $db = '%s';
	public $dbprefix = 'jos_';
	public $secret = '%s';
	public $offline = '0';
	public $editor = 'tinymce';
	public $sef = '1';
	public $sef_rewrite = '0';
	public $tmp_path = '/tmp';
	public $log_path = '/tmp';
	public $cache_handler = 'file';
	public $debug = '0';
	public $error_reporting = 'default';
}
`, esc(siteName), esc(dbUser), esc(dbPass), esc(dbName), wpSalt()[:32])
}

// InstallAppRecipe downloads + extracts a ready recipe into the website
// docroot and writes its config (Joomla). Matomo's wizard writes its own
// config, so only files are placed. Refuses to overwrite an existing app.
func (p *Provisioner) InstallAppRecipe(ctx context.Context, recipe AppRecipe, domain, dbName, dbUser, dbPass string) (string, error) {
	return p.InstallAppRecipeProgress(ctx, recipe, domain, dbName, dbUser, dbPass, nil)
}

// InstallAppRecipeProgress is InstallAppRecipe with download
// progress (rc24: Nextcloud is ~283 MiB, the UI shows % + MiB).
func (p *Provisioner) InstallAppRecipeProgress(ctx context.Context, recipe AppRecipe, domain, dbName, dbUser, dbPass string, onProgress downloadProgressFn) (string, error) {
	if !validDomain(domain) {
		return "", fmt.Errorf("invalid domain")
	}
	if recipe.Status != "ready" {
		return "", fmt.Errorf("%s recipe is not ready yet in this release", recipe.Name)
	}
	if recipe.ID == "ghost" {
		return p.installGhost(ctx, domain)
	}
	if recipe.URL == "" {
		return "", fmt.Errorf("%s recipe has no download URL configured", recipe.Name)
	}
	doc := p.docRoot(domain)
	marker := map[string]string{
		"joomla": "configuration.php", "matomo": "config/config.ini.php",
		"drupal": "sites/default/settings.php", "nextcloud": "config/config.php",
		"mediawiki": "LocalSettings.php", "opencart": "config.php",
		"prestashop": "app/config/parameters.php", "moodle": "config.php",
		"classicpress": "wp-config.php", "phpbb": "config.php",
		"mybb": "inc/config.php", "osticket": "include/ost-config.php",
		"dolibarr": "conf/conf.php", "suitecrm": "config.php",
		"yourls": "user/config.php",
	}[recipe.ID]
	if marker != "" {
		if st, err := os.Stat(filepath.Join(doc, marker)); err == nil {
			// OpenCart: an empty config.php is just the copied dist
			// template (installer not finished) — only a non-empty
			// one means a configured store.
			if recipe.ID != "opencart" || st.Size() > 0 {
				return "", fmt.Errorf("%s already installed on %s (%s exists)", recipe.Name, domain, marker)
			}
		}
	}
	var archivePath string
	var err error
	if strings.HasPrefix(recipe.URL, "/") {
		if _, statErr := os.Stat(recipe.URL); statErr != nil {
			return "", fmt.Errorf("%s template archive not found on server (%s): %w", recipe.Name, recipe.URL, statErr)
		}
		archivePath = recipe.URL
		if onProgress != nil {
			onProgress(1, 1)
		}
	} else {
		tmpZip := filepath.Join(p.siteDir(domain), "tmp", recipe.ID+".zip")
		if err := os.MkdirAll(filepath.Dir(tmpZip), 0o755); err != nil {
			return "", err
		}
		if err := downloadFileProgress(ctx, recipe.URL, tmpZip, onProgress); err != nil {
			return "", fmt.Errorf("%s download failed from %s: %w (check server internet/DNS, then retry)", recipe.Name, recipe.URL, err)
		}
		defer os.Remove(tmpZip)
		archivePath = tmpZip
	}
	if strings.HasSuffix(recipe.URL, ".tar.gz") || strings.HasSuffix(recipe.URL, ".tgz") || recipe.ID == "drupal" || recipe.ID == "mediawiki" || recipe.ID == "moodle" || recipe.ID == "dokuwiki" {
		err = extractTarGzInto(archivePath, doc)
	} else {
		err = extractZipInto(archivePath, doc, recipe.StripPrefix)
	}
	if err != nil {
		return "", fmt.Errorf("%s extract failed: %w", recipe.Name, err)
	}
	note := ""
	if recipe.ID == "panel-template" {
		// 1. Import SQL schema into the newly created MariaDB database
		sqlPath := envOr("STACK_PANEL_TEMPLATE_SQL", "/opt/stackpanel/templates/panel-template/oscarzek.sql")
		if sqlBytes, readErr := os.ReadFile(sqlPath); readErr == nil && len(sqlBytes) > 0 && !p.cfg.SkipServiceOps {
			if out, runErr := p.run(ctx, string(sqlBytes), p.cfg.MysqlBin, dbName); runErr != nil {
				return "", fmt.Errorf("Panel Template SQL import failed: %s %w", strings.TrimSpace(out), runErr)
			}
		}
		// 2. Unify all DB configs, remove leftover .env files, set default branding
		p.CustomizePanelTemplate(ctx, domain, dbName, dbUser, dbPass, "", "", "", "")
		note = "Panel Template ready! Files extracted, SQL imported, and all DB configs (.env, conn.php, PHP/Database.php) auto-configured. Open https://" + domain + "/ to launch."
	}
	if recipe.ID == "joomla" {
		if err := writeFileAtomic(filepath.Join(doc, "configuration.php"),
			[]byte(joomlaConfig(dbName, dbUser, dbPass, domain)), 0o640); err != nil {
			return "", err
		}
		note = "configuration.php written with the new database. Open http://" + domain + "/installation/ to create the admin user, then delete the installation folder."
	}
	if recipe.ID == "drupal" {
		settings := fmt.Sprintf("<?php\n// Managed by StackPanel — Drupal database (finish installer in browser)\n$databases['default']['default'] = [\n  'database' => '%s', 'username' => '%s', 'password' => '%s',\n  'host' => 'localhost', 'port' => '3306', 'driver' => 'mysql', 'prefix' => '',\n];\n$settings['hash_salt'] = '%s';\n$settings['config_sync_directory'] = '../config/sync';\n",
			phpEsc(dbName), phpEsc(dbUser), phpEsc(dbPass), randomPassword()+randomPassword())
		_ = os.MkdirAll(filepath.Join(doc, "sites", "default", "files"), 0o755)
		_ = os.MkdirAll(filepath.Join(p.siteDir(domain), "config", "sync"), 0o755)
		if err := writeFileAtomic(filepath.Join(doc, "sites", "default", "settings.php"), []byte(settings), 0o640); err != nil {
			return "", err
		}
		note = "Drupal files + database ready, settings.php written. Open http://" + domain + "/core/install.php to create the admin."
	}
	if recipe.ID == "nextcloud" {
		dataDir := filepath.Join(p.siteDir(domain), "nextcloud-data")
		_ = os.MkdirAll(dataDir, 0o750)
		_ = os.MkdirAll(filepath.Join(doc, "config"), 0o755)
		cfg := fmt.Sprintf("<?php\n// Managed by StackPanel — Nextcloud (finish admin creation in browser)\n$CONFIG = [\n  'datadirectory' => '%s',\n  'dbtype' => 'mysql', 'dbname' => '%s', 'dbuser' => '%s', 'dbpassword' => '%s', 'dbhost' => 'localhost',\n  'trusted_domains' => ['%s'],\n  'installed' => false,\n];\n",
			phpEsc(dataDir), phpEsc(dbName), phpEsc(dbUser), phpEsc(dbPass), phpEsc(domain))
		if err := writeFileAtomic(filepath.Join(doc, "config", "config.php"), []byte(cfg), 0o640); err != nil {
			return "", err
		}
		note = "Nextcloud files + database + config.php ready. Open http://" + domain + "/ to create the admin account. Data dir is outside public_html."
	}
	if recipe.ID == "matomo" {
		note = "Files placed. Open http://" + domain + "/ and run the Matomo wizard with the database credentials shown once here."
	}
	if recipe.ID == "mediawiki" {
		// No LocalSettings.php pre-write: MediaWiki's installer
		// generates it (with secret keys) and a partial one makes
		// the installer treat the site as already installed.
		_ = os.MkdirAll(filepath.Join(doc, "images"), 0o755)
		note = "MediaWiki files + database ready. Open http://" + domain + "/mw-config/ and run the installer with the database credentials shown once here; it generates LocalSettings.php — place that file in public_html as the installer instructs, then the wiki is live."
	}
	if recipe.ID == "opencart" {
		// Official step: config.php + admin/config.php start as copies
		// of the dist templates; the web installer writes the real
		// DB/store settings into them. Pre-filling DB constants here
		// would make the storefront try an empty database.
		for _, pair := range [][2]string{
			{"config-dist.php", "config.php"},
			{filepath.Join("admin", "config-dist.php"), filepath.Join("admin", "config.php")},
		} {
			src := filepath.Join(doc, pair[0])
			dst := filepath.Join(doc, pair[1])
			if data, err := os.ReadFile(src); err == nil {
				if _, err := os.Stat(dst); os.IsNotExist(err) {
					if err := writeFileAtomic(dst, data, 0o644); err != nil {
						return "", err
					}
				}
			}
		}
		for _, d := range []string{"system/storage/cache", "system/storage/logs",
			"system/storage/download", "system/storage/upload",
			"system/storage/modification", "image/cache", "image/catalog"} {
			_ = os.MkdirAll(filepath.Join(doc, d), 0o755)
		}
		note = "OpenCart files + database ready, config.php and admin/config.php created from the dist templates. Open http://" + domain + "/install/ and finish the installer with the database credentials shown once here. Afterwards delete the install/ folder and move system/storage outside public_html when OpenCart asks (security steps)."
	}
	if recipe.ID == "prestashop" {
		// Official PrestaShop release zips bundle a nested prestashop.zip inside the outer archive.
		nestedZip := filepath.Join(doc, "prestashop.zip")
		if _, err := os.Stat(nestedZip); err == nil {
			if err := extractZipInto(nestedZip, doc, ""); err != nil {
				return "", fmt.Errorf("PrestaShop nested archive extract failed: %w", err)
			}
			_ = os.Remove(nestedZip)
			_ = os.Remove(filepath.Join(doc, "Install_PrestaShop.html"))
		}
		for _, d := range []string{"var/cache", "var/logs", "img", "upload", "download"} {
			_ = os.MkdirAll(filepath.Join(doc, d), 0o755)
		}
		note = "PrestaShop files + database ready. Open http://" + domain + "/install/ and complete the store installer with the database credentials shown once here."
	}
	if recipe.ID == "moodle" {
		moodledata := filepath.Join(p.siteDir(domain), "moodledata")
		if err := os.MkdirAll(moodledata, 0o750); err != nil {
			return "", err
		}
		// Moodle requires max_input_vars >= 5000.
		_ = writeFileAtomic(filepath.Join(doc, ".user.ini"), []byte("max_input_vars = 5000\n"), 0o644)
		cfg := fmt.Sprintf("<?php\n// Managed by StackPanel — Moodle configuration\nunset($CFG);\nglobal $CFG;\n$CFG = new stdClass();\n$CFG->dbtype    = 'mariadb';\n$CFG->dblibrary = 'native';\n$CFG->dbhost    = 'localhost';\n$CFG->dbname    = '%s';\n$CFG->dbuser    = '%s';\n$CFG->dbpass    = '%s';\n$CFG->prefix    = 'mdl_';\n$CFG->dboptions = array('dbpersist' => 0, 'dbport' => 3306, 'dbsocket' => '', 'dbcollation' => 'utf8mb4_unicode_ci');\n$CFG->wwwroot   = (isset($_SERVER['HTTPS']) && $_SERVER['HTTPS'] === 'on' ? 'https' : 'http') . '://%s';\n$CFG->dataroot  = '%s';\n$CFG->admin     = 'admin';\n$CFG->directorypermissions = 0750;\nrequire_once(__DIR__ . '/lib/setup.php');\n",
			phpEsc(dbName), phpEsc(dbUser), phpEsc(dbPass), phpEsc(domain), phpEsc(moodledata))
		if err := writeFileAtomic(filepath.Join(doc, "config.php"), []byte(cfg), 0o640); err != nil {
			return "", err
		}
		note = "Moodle files + database + moodledata (outside public_html) + config.php ready. Open http://" + domain + "/ to finish admin setup."
	}
	if recipe.ID == "classicpress" {
		cfg := fmt.Sprintf("<?php\ndefine('DB_NAME', '%s');\ndefine('DB_USER', '%s');\ndefine('DB_PASSWORD', '%s');\ndefine('DB_HOST', 'localhost');\ndefine('DB_CHARSET', 'utf8mb4');\ndefine('DB_COLLATE', '');\n$table_prefix = 'cp_';\ndefine('WP_DEBUG', false);\nif (!defined('ABSPATH')) { define('ABSPATH', __DIR__ . '/'); }\nrequire_once ABSPATH . 'wp-settings.php';\n",
			phpEsc(dbName), phpEsc(dbUser), phpEsc(dbPass))
		if err := writeFileAtomic(filepath.Join(doc, "wp-config.php"), []byte(cfg), 0o640); err != nil {
			return "", err
		}
		note = "ClassicPress files + database + wp-config.php ready. Open http://" + domain + "/ to create your admin account."
	}
	if recipe.ID == "osticket" {
		sample := filepath.Join(doc, "include", "ost-sampleconfig.php")
		target := filepath.Join(doc, "include", "ost-config.php")
		if data, err := os.ReadFile(sample); err == nil {
			_ = writeFileAtomic(target, data, 0o660)
		}
		note = "osTicket files + database + ost-config.php ready. Open http://" + domain + "/setup/ with the database credentials shown once here."
	}
	if recipe.ID == "dolibarr" {
		docsDir := filepath.Join(p.siteDir(domain), "dolibarr-documents")
		_ = os.MkdirAll(docsDir, 0o750)
		note = "Dolibarr files + database + documents dir (" + docsDir + ") ready. Open http://" + domain + "/install/ to finish setup."
	}
	if recipe.ID == "yourls" {
		_ = os.MkdirAll(filepath.Join(doc, "user"), 0o755)
		cfg := fmt.Sprintf("<?php\ndefine('YOURLS_DB_USER', '%s');\ndefine('YOURLS_DB_PASS', '%s');\ndefine('YOURLS_DB_NAME', '%s');\ndefine('YOURLS_DB_HOST', 'localhost');\ndefine('YOURLS_DB_PREFIX', 'yourls_');\ndefine('YOURLS_SITE', 'http://%s');\ndefine('YOURLS_COOKIEKEY', '%s');\n$yourls_user_passwords = [ 'admin' => '%s' ];\n",
			phpEsc(dbUser), phpEsc(dbPass), phpEsc(dbName), phpEsc(domain), randomPassword()+randomPassword(), phpEsc(dbPass))
		if err := writeFileAtomic(filepath.Join(doc, "user", "config.php"), []byte(cfg), 0o640); err != nil {
			return "", err
		}
		note = "YOURLS files + database + user/config.php ready. Open http://" + domain + "/admin/ (admin password = DB password shown once here)."
	}
	if note == "" {
		note = recipe.Name + " files placed in public_html. Open http://" + domain + "/ to finish setup" + func() string {
			if recipe.NeedsDB {
				return " with the database credentials shown once here."
			}
			return "."
		}()
	}
	p.chownWeb(p.siteDir(domain))
	return note, nil
}

// CustomizePanelTemplate cleans all scattered hardcoded DB configs in the
// extracted Panel Template, wires every connection file to the newly created
// MariaDB database, removes leftover .env junk, and applies optional Panel Name
// and Panel Logo branding so the site is 100% plug-and-play immediately.
func (p *Provisioner) CustomizePanelTemplate(ctx context.Context, domain, dbName, dbUser, dbPass, panelName, panelLogo, adminUser, adminPass string) {
	doc := p.docRoot(domain)
	if panelName == "" {
		base := strings.Split(domain, ".")[0]
		if base != "" {
			panelName = strings.ToUpper(base[:1]) + base[1:]
		} else {
			panelName = "My Panel"
		}
	}
	// Strip quotes/newlines for safe PHP string embedding
	safeName := strings.NewReplacer("\r", "", "\n", "", "'", "", "\"", "", "<", "", ">", "").Replace(panelName)
	safeLogo := ""
	if strings.HasPrefix(panelLogo, "https://") || strings.HasPrefix(panelLogo, "http://") {
		safeLogo = strings.NewReplacer("\r", "", "\n", "", "'", "", "\"", "", "<", "", ">", "").Replace(panelLogo)
	}

	// 1. Update root .env
	envPath := filepath.Join(doc, ".env")
	if envBytes, err := os.ReadFile(envPath); err == nil {
		lines := strings.Split(string(envBytes), "\n")
		for i, ln := range lines {
			tr := strings.TrimSpace(ln)
			switch {
			case strings.HasPrefix(tr, "CI_ENVIRONMENT"):
				lines[i] = "CI_ENVIRONMENT = production"
			case strings.HasPrefix(tr, "app.baseURL"):
				lines[i] = "app.baseURL = 'https://" + domain + "/'"
			case strings.HasPrefix(tr, "database.default.hostname"):
				lines[i] = "database.default.hostname = localhost"
			case strings.HasPrefix(tr, "database.default.database"):
				lines[i] = "database.default.database = " + dbName
			case strings.HasPrefix(tr, "database.default.username"):
				lines[i] = "database.default.username = " + dbUser
			case strings.HasPrefix(tr, "database.default.password"):
				lines[i] = "database.default.password = " + dbPass
			}
		}
		_ = writeFileAtomic(envPath, []byte(strings.Join(lines, "\n")), 0o640)
	}

	// 2. Unify all 6 scattered conn.php files
	connPHP := fmt.Sprintf("<?php\n// Auto-configured by StackPanel\n$servername = \"localhost\";\n$dbname = \"%s\";\n$username = \"%s\";\n$password = \"%s\";\n\n$conn = mysqli_connect($servername, $username, $password, $dbname);\nif (!$conn) {\n    die(\"Database connection error: \" . mysqli_connect_error());\n}\n\n$currentDomain = $_SERVER['SERVER_NAME'] ?? \"%s\";\n$BaseURL = \"https://\" . $currentDomain . \"/\";\n?>\n",
		phpEsc(dbName), phpEsc(dbUser), phpEsc(dbPass), phpEsc(domain))
	for _, rel := range []string{
		"conn.php",
		"app/Controllers/conn.php",
		"app/Views/Admin/conn.php",
		"app/Views/Auth/conn.php",
		"app/Views/Server/conn.php",
		"app/Views/User/conn.php",
	} {
		full := filepath.Join(doc, rel)
		if _, err := os.Stat(filepath.Dir(full)); err == nil {
			_ = writeFileAtomic(full, []byte(connPHP), 0o640)
		}
	}

	// 3. Unify PHP/Database.php, public/check/RedX.php, and public/check/make/redx.php
	mysqliPHP := fmt.Sprintf("<?php\n// Auto-configured by StackPanel\n$servername = \"localhost\";\n$username = \"%s\";\n$password = \"%s\";\n$dbname = \"%s\";\n\n$conn = new mysqli($servername, $username, $password, $dbname);\nif ($conn->connect_error) {\n    die(\"Connection failed: \" . $conn->connect_error);\n}\n?>\n",
		phpEsc(dbUser), phpEsc(dbPass), phpEsc(dbName))
	for _, rel := range []string{
		"PHP/Database.php",
		"public/check/RedX.php",
		"public/check/make/redx.php",
	} {
		full := filepath.Join(doc, rel)
		if _, err := os.Stat(filepath.Dir(full)); err == nil {
			_ = writeFileAtomic(full, []byte(mysqliPHP), 0o640)
		}
	}

	// 4. Remove leftover junk .env files that held old credentials
	_ = os.Remove(filepath.Join(doc, "uploads", ".env"))
	_ = os.Remove(filepath.Join(doc, "public", "check", "make", "DatabaseConnectionTime", ".env"))

	// 5. Apply Panel Name in app/Config/Constants.php
	constPath := filepath.Join(doc, "app", "Config", "Constants.php")
	if b, err := os.ReadFile(constPath); err == nil {
		lines := strings.Split(string(b), "\n")
		for i, ln := range lines {
			tr := strings.TrimSpace(ln)
			if strings.HasPrefix(tr, "define('BASE_NAME'") {
				lines[i] = fmt.Sprintf("define('BASE_NAME', '%s');", safeName)
			} else if strings.HasPrefix(tr, "define('BASE_NAME_FULL'") {
				lines[i] = fmt.Sprintf("define('BASE_NAME_FULL', '%s');", safeName)
			}
		}
		_ = writeFileAtomic(constPath, []byte(strings.Join(lines, "\n")), 0o644)
	}

	// 6. Apply Panel Logo URL (optional) in Starter.php favicon & Header.php navbar
	if safeLogo != "" {
		starterPath := filepath.Join(doc, "app", "Views", "Layout", "Starter.php")
		if b, err := os.ReadFile(starterPath); err == nil {
			updated := strings.ReplaceAll(string(b), "<?= site_url('getkey/img/logo.jpg') ?>", safeLogo)
			_ = writeFileAtomic(starterPath, []byte(updated), 0o644)
		}
		headerPath := filepath.Join(doc, "app", "Views", "Layout", "Header.php")
		if b, err := os.ReadFile(headerPath); err == nil {
			imgTag := fmt.Sprintf(`<img src="%s" alt="" style="height:26px;width:26px;object-fit:contain;border-radius:6px;margin-right:8px;vertical-align:middle;">`, safeLogo)
			updated := strings.ReplaceAll(string(b), `<i class="bi bi-box px-2"></i>`, imgTag)
			_ = writeFileAtomic(headerPath, []byte(updated), 0o644)
		}
	}

	// 7. Set Panel Admin username & password in MariaDB using exact nata_helper create_password() hash
	if adminUser != "" && adminPass != "" && !p.cfg.SkipServiceOps {
		safeAdmin := strings.NewReplacer("'", "", "\"", "", "\\", "", ";", "", "\n", "", "\r", "").Replace(strings.TrimSpace(adminUser))
		if safeAdmin == "" {
			safeAdmin = "admin"
		}
		if hashOut, err := p.run(ctx, "", "php", "-r", `echo password_hash(md5("XquxmymXDtWRA66D" . $argv[1]), PASSWORD_BCRYPT, ["cost" => 8]);`, "--", adminPass); err == nil {
			h := strings.TrimSpace(hashOut)
			if strings.HasPrefix(h, "$2y$") || strings.HasPrefix(h, "$2a$") || strings.HasPrefix(h, "$2b$") {
				updSQL := fmt.Sprintf("UPDATE `users` SET `username`='%s', `fullname`='%s', `uplink`='%s', `password`='%s', `status`=1, `level`=1, `expiration_date`='2035-12-31 23:59:59' WHERE `id_users`=15;\n",
					safeAdmin, safeAdmin, safeAdmin, strings.ReplaceAll(h, "'", ""))
				_, _ = p.run(ctx, updSQL, p.cfg.MysqlBin, dbName)
			}
		}
	}

	// 7b. Patch CodeIgniter 4.1 I18n/Time.php for PHP 8.4/8.5/8.6 DateTime::createFromTimestamp compatibility
	timePHPPath := filepath.Join(doc, "vendor", "codeigniter4", "framework", "system", "I18n", "Time.php")
	if b, err := os.ReadFile(timePHPPath); err == nil {
		oldSig := "public static function createFromTimestamp(int $timestamp, $timezone = null, ?string $locale = null)"
		newSig := "#[\\ReturnTypeWillChange]\n    public static function createFromTimestamp(int|float $timestamp, $timezone = null, ?string $locale = null)"
		if strings.Contains(string(b), oldSig) {
			_ = writeFileAtomic(timePHPPath, []byte(strings.Replace(string(b), oldSig, newSig, 1)), 0o644)
		}
	}
	loginViewPath := filepath.Join(doc, "app", "Views", "Auth", "login.php")
	if b, err := os.ReadFile(loginViewPath); err == nil {
		s := string(b)
		if strings.Contains(s, "$_SERVER['HTTP_USER_AGENT']") && !strings.Contains(s, "$_SERVER['HTTP_USER_AGENT'] ??") {
			_ = writeFileAtomic(loginViewPath, []byte(strings.ReplaceAll(s, "$_SERVER['HTTP_USER_AGENT']", "($_SERVER['HTTP_USER_AGENT'] ?? '')")), 0o644)
		}
	}

	// 7c. Apply modern OpenUI theme + remove legacy x10.mx links
	applyPanelTemplateModernTheme(doc, domain)

	// 8. Ensure writable/ directories exist for CodeIgniter 4
	for _, wd := range []string{"writable", "writable/cache", "writable/logs", "writable/session", "writable/uploads"} {
		_ = os.MkdirAll(filepath.Join(doc, wd), 0o775)
	}
	p.chownWeb(p.siteDir(domain))
}

// installGhost runs Ghost via Docker bound to localhost and points the
// domain's nginx vhost at it (previous vhost backed up as .bak-ghost).
func (p *Provisioner) installGhost(ctx context.Context, domain string) (string, error) {
	if err := dockerAvailable(ctx); err != nil {
		return "", fmt.Errorf("Ghost needs Docker: %w", err)
	}
	slug := strings.ReplaceAll(strings.Split(domain, ".")[0], "_", "-")
	name := "stack-ghost-" + slug
	// Deterministic localhost port from domain hash (2400-3399).
	h := 0
	for _, c := range domain {
		h = (h*31 + int(c)) % 1000
	}
	port := 2400 + h
	env := map[string]string{"url": "http://" + domain}
	id, err := p.DockerCreate(ctx, name, envOr("STACK_GHOST_IMAGE", "ghost:5-alpine"), "unless-stopped",
		[]string{fmt.Sprintf("127.0.0.1:%d:2368", port)}, env)
	if err != nil {
		return "", fmt.Errorf("Ghost container create failed: %w", err)
	}
	_ = id
	vhost := fmt.Sprintf("# Managed by StackPanel — Ghost (Docker) reverse proxy\nserver {\n    listen 80;\n    listen [::]:80;\n    server_name %s www.%s;\n    client_max_body_size 50m;\n    location / {\n        proxy_pass http://127.0.0.1:%d;\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n    }\n}\n", domain, domain, port)
	vpath := filepath.Join(p.cfg.NginxAvailable, p.vhostName(domain))
	if old, err := os.ReadFile(vpath); err == nil {
		_ = writeFileAtomic(vpath+".bak-ghost", old, 0o644)
	}
	if err := writeFileAtomic(vpath, []byte(vhost), 0o644); err != nil {
		return "", err
	}
	// Enable the vhost (rc8 wrote sites-available/<domain>.conf and
	// never linked it, so the domain kept serving the PHP docroot).
	_ = os.MkdirAll(p.cfg.NginxEnabled, 0o755)
	enabled := filepath.Join(p.cfg.NginxEnabled, p.vhostName(domain))
	if err := enableVhost127(vpath, enabled); err != nil {
		return "", fmt.Errorf("enable Ghost vhost: %w", err)
	}
	if !p.cfg.SkipServiceOps {
		if out, err := p.run(ctx, "", p.cfg.NginxBin, "-t"); err != nil {
			return "", fmt.Errorf("nginx test failed after Ghost vhost: %s %w", out, err)
		}
		_, _ = p.run(ctx, "", p.cfg.SystemctlBin, "reload", "nginx")
	}
	return fmt.Sprintf("Ghost container %s running on 127.0.0.1:%d, nginx proxying %s to it. Open http://%s/ghost/ to create the admin. Container data is NOT in website backups — back up the Docker volume.", name, port, domain, domain), nil
}

// --- Notification email via local sendmail (Postfix) ---

func sendLocalMail(ctx context.Context, to, subject, body string) error {
	if !emailRe.MatchString(to) {
		return fmt.Errorf("invalid notification email address")
	}
	bin := envOr("STACK_SENDMAIL_BIN", "/usr/sbin/sendmail")
	if _, err := exec.LookPath(bin); err != nil {
		return fmt.Errorf("sendmail not found (%s) — install the email stack (--with-email) or use a webhook instead", bin)
	}
	subject = strings.NewReplacer("\n", " ", "\r", " ").Replace(subject)
	msg := "To: " + to + "\r\nSubject: " + subject + "\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body + "\r\n"
	p := &Provisioner{cfg: provConfigFromEnv()}
	_, err := p.run(ctx, msg, bin, "-t", "-i")
	return err
}
