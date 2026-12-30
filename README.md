<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/stackpanel-logo-full-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/stackpanel-logo-full-light.svg">
  <img src="assets/stackpanel-logo-full-dark.svg" alt="StackPanel — Web Control" width="420">
</picture>

# StackPanel

### The Most Secure Free & Open-Source Web Hosting Control Panel

**Run your servers. Own your panel.**

Websites · Email · Databases · Docker · DNS · Security — everything in one clean, modern dashboard.  
No licence fees. No lock-in. No phone-home. Your server, your data, your control.

[![Website](https://img.shields.io/badge/Website-stackpanel.astrixstudio.tech-0A0A0A?style=for-the-badge&logo=googlechrome&logoColor=white)](https://stackpanel.astrixstudio.tech)
[![Install Free](https://img.shields.io/badge/Install-Free-171717?style=for-the-badge&logo=linux&logoColor=white)](https://stackpanel.astrixstudio.tech/install)
[![Documentation](https://img.shields.io/badge/Docs-stackpanel.astrixstudio.tech%2Fdocs-14532D?style=for-the-badge&logo=readthedocs&logoColor=white)](https://stackpanel.astrixstudio.tech/docs)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue?style=for-the-badge)](LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-ProTechPh%2FStackPanel-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/ProTechPh/StackPanel)

[![Version](https://img.shields.io/badge/version-1.4.0-0E7C86?style=flat-square)](https://stackpanel.astrixstudio.tech/release/)
[![Multi-OS](https://img.shields.io/badge/OS-Ubuntu%20%7C%20Debian%20%7C%20AlmaLinux%20%7C%20CentOS-334155?style=flat-square)](#supported-operating-systems)
[![Security](https://img.shields.io/badge/Security-JetGate%20WAF%20%2B%20CrowdSec%20%2B%202FA-B91C1C?style=flat-square)](#security-built-in-not-bolted-on)
[![Languages](https://img.shields.io/badge/Languages-50%2B-7C3AED?style=flat-square)](#features)
[![Self-Hosted](https://img.shields.io/badge/Self--Hosted-100%25-15803D?style=flat-square)](#why-stackpanel)

[![CodeQL](https://github.com/ProTechPh/StackPanel/actions/workflows/codeql.yml/badge.svg)](https://github.com/ProTechPh/StackPanel/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/ProTechPh/StackPanel/badge)](https://scorecard.dev/viewer/?uri=github.com/ProTechPh/StackPanel)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18500/badge)](https://www.bestpractices.dev/projects/18500)

**[🌐 Website](https://stackpanel.astrixstudio.tech)** · **[🚀 Install Free](https://stackpanel.astrixstudio.tech/install)** · **[✨ Features](https://stackpanel.astrixstudio.tech/features)** · **[🛡️ Security](https://stackpanel.astrixstudio.tech/security)** · **[📖 Docs](https://stackpanel.astrixstudio.tech/docs)** · **[⬇️ Download](https://stackpanel.astrixstudio.tech/download)** · **[✉️ Contact](https://stackpanel.astrixstudio.tech/contact)** · **[🐙 GitHub](https://github.com/ProTechPh/StackPanel)**

</div>

---

## What is StackPanel?

**StackPanel** is a free, open-source (AGPL-3.0), self-hosted hosting control panel for VPS and dedicated servers. It gives hosting providers, agencies, developers, resellers and communities a familiar cPanel-style experience — icon tiles, categories, every tool where you expect it — rebuilt as modern, secure, open software you fully own.

One command installs the complete stack: **JetGate (OWASP WAF, Edge Cache, Load Balancer & Auto TLS), Nginx/Apache, MariaDB/MySQL, phpMyAdmin, PHP-FPM 8.1–8.6, email server, WebMail, Auto-FTPS, File Manager, DNS, SSL, Docker, CrowdSec IPS, Fail2ban, ClamAV, and Real-Time Telegram Watchdog** — you choose the features, StackPanel builds the command.

> **100% free, forever.** No paid edition, no licence key, no per-account fees. You pay only for your own server.

<div align="center">

![StackPanel Dashboard](docs/screenshots/dashboard.jpg)

*The StackPanel dashboard — clean, fast, light by default, dark when you select it.*

</div>

---

## ⚡ Quick Install

On a fresh supported server, as root:

```bash
curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash
```

With your panel hostname (recommended for HTTPS):

```bash
curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash -s -- --hostname panel.yourdomain.com
```

> 💡 **Tip:** Use the visual **[Install Command Builder](https://stackpanel.astrixstudio.tech/install)** — tick the features you want (Nginx, MariaDB, Email, Docker, Fail2ban, ClamAV…), paste your panel hostname, and copy your personal one-line command. If you don't give a hostname, the installer asks during install.

When installation finishes, you will see:

```text
✓ StackPanel installed successfully
Admin URL:    https://panel.yourdomain.com:2087
User URL:     https://panel.yourdomain.com:2083
Username:     admin
Password:     <random password — shown once, save it now>
WebMail URL:  https://panel.yourdomain.com:2083/webmail/
Admin email:  admin@example.com
More info or Troubleshooting visit https://stackpanel.astrixstudio.tech

Thank you for choosing StackPanel — Free & Open Source Web Control | https://stackpanel.astrixstudio.tech
```

| Who | Port | Example |
|---|---|---|
| **Admin** | `2087` | `https://panel.yourdomain.com:2087` |
| **Users & Resellers** | `2083` | `https://panel.yourdomain.com:2083` |

Full step-by-step guide: **[stackpanel.astrixstudio.tech/install](https://stackpanel.astrixstudio.tech/install)** · **[INSTALL.md](INSTALL.md)** · **[docs/INSTALL-VPS.md](docs/INSTALL-VPS.md)**

---

## 🖥️ Supported Operating Systems

| Operating System | Packages | Status | Notes |
|---|---|---|---|
| **Ubuntu 24.04 LTS** | apt | ✅ Supported | Recommended for new servers — perfect balance of speed, security and long-term support. |
| **Ubuntu 22.04 LTS** | apt | ✅ Supported | Rock-solid LTS, trusted for production hosting worldwide. |
| **Ubuntu 26.04 LTS** | apt | ✅ Supported | Ready for the next generation of Ubuntu. |
| **Debian 12** | apt | ✅ Supported | Famous for stability and reliability. |
| **Debian 13** | apt | ✅ Supported | Newest release — fresh packages, stronger security. |
| **Debian 11** | apt | ✅ Supported | Dependable and trusted, runs smoothly. |
| **AlmaLinux 9** | dnf | ✅ Supported | Enterprise-grade RHEL compatibility — ideal for hosting providers. |
| **AlmaLinux 8** | dnf | ✅ Supported | Stable, secure and business-ready. |
| **CentOS Stream 9** | dnf | ✅ Supported | Modern RHEL-family platform, strong for growing businesses. |
| **CentOS 8** | dnf (vault) | ✅ Supported | Supported via vault repositories — run with confidence. |

**Server requirements:** fresh VPS/dedicated server with root access · 2 CPU · 4 GB RAM · 40 GB disk comfortable start (ClamAV uses ~1 GB RAM — untick it on very small servers) · a hostname pointed at the server for HTTPS · ports 2087/2083 open.

---

## ✨ Features

### 🌐 Websites, JetGate Edge & Applications
- **JetGate Edge Suite** per website: OWASP CRS 4.32.0 WAF (`Block` / `Detect` / `Off`), per-IP rate limiting, CIDR blocklist, path exemptions, Edge Cache with 1-click live purge, multi-backend Load Balancer, and live TLS/HTTP3 Certificate Manager
- Add websites with PHP version, IP, branded free wildcard subdomains, Auto-FTPS, and SSL selection
- One-click CMS & **Plug-and-Play Panel Template** installs (WordPress and more) with **live progress** and real app logos
- Docker applications & Compose stacks with **your own username/password**, over **HTTPS on your panel hostname**
- Node.js, Python and Redis runtimes

### 📧 Email & WebMail
- Modern mailbox creation with quotas and strong-password tools
- **Open WebMail** in one click, clean stylish login
- DKIM, SPF and DMARC records generated for your domains
- Change mailbox passwords anytime

### 🗄️ Databases
- MariaDB/MySQL databases & users with phpMyAdmin built in
- **Export & import** `.sql` / `.sql.gz` with progress and validation
- Change database passwords, extendable upload limits

### 📁 File Manager
- Professional file manager — folders, upload, edit, rename, zip/unzip, trash
- Normal folder icons everywhere, fast and user-friendly

### 🐘 PHP Manager
- PHP **8.1 – 8.6** (including Ubuntu 26.04 LTS), 46 extensions with search and descriptions
- Per-website PHP version, upload/post/memory limits you control

### 🌍 DNS, Domains & IP Management
- BIND9 DNS with full zone management & Name.com registrar integration
- Branded free wildcard subdomains for customers
- Dedicated / shared / multiple IPs per user and reseller, rDNS/PTR

### 👥 Multi-Tenant & Billing
- **Admin, reseller and customer** accounts with their own dashboards, plans, limits, and reseller profit withdrawals
- Forgot Password 6-digit Email OTP recovery
- Login-as-user support, fully audit-logged
- Tenant isolation enforced at the API level

### 🎨 Experience
- cPanel-style icon tiles, exactly 7 per line, right-side live stats rail
- **Light theme by default** on every page — dark only when you select it
- **50+ interface languages**, including Arabic (RTL)
- Command palette, notifications, activity timeline, health & security scores
- Install Command builder — choose features, copy one command
- **No external CDNs or third-party trackers** — fully self-hosted package

---

## 🛡️ Security — Built In, Not Bolted On

StackPanel is built to be **the most secure panel you can self-host**. A hosting panel holds every customer's keys — it should be protected like it.

| Layer | Protection |
|---|---|
| **JetGate OWASP WAF** | Per-website OWASP CRS 4.32.0 WAF, rate limiting, IP/CIDR blocklist, and path exemptions with safe config validation & auto-rollback |
| **CrowdSec Security Shield** | Self-hosted IPS + kernel `nftables` firewall bouncer (15,000+ global attacker blocklist) with built-in free 1-click Ban/Unban in Admin UI |
| **Malware & Webshell Scanner** | Automated daily PHP webshell/malware scanner over `/var/www` + ClamAV antivirus with on-demand scans from Admin UI |
| **Real-Time Watchdog & Alerts** | Instant SSH login PAM alerts, critical system file integrity monitoring (FIM), crypto-miner detection, and CPU/RAM/Disk alerts via Telegram (configured securely in Admin UI) |
| **Brute-force defence** | Fail2ban + CrowdSec ban SSH, FTP & panel attackers automatically; UFW firewall controls; admin/user ports separated (2087/2083) |
| **Account security** | Two-factor authentication (2FA), 6-digit Email OTP password recovery, Argon2id password hashing, plaintext never stored |
| **Tenant isolation** | RBAC keeps admin, reseller and customer data apart at the API level |
| **Audit everything** | Audit log + login history for account changes, support logins and security events |
| **Encryption** | Free Let's Encrypt SSL for panel, websites and Docker apps; FTPS; DKIM/SPF/DMARC for email |
| **Open & auditable** | AGPL-3.0 source — read every line, no phone-home, no hidden licence checks |
| **Recovery** | Built-in backups, export/import and verified updates |


---

## 📸 Screenshots

| Dashboard | Login |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.jpg) | ![Login](docs/screenshots/login.jpg) |

| File Manager | Docker |
|---|---|
| ![File Manager](docs/screenshots/file-manager.jpg) | ![Docker](docs/screenshots/docker.jpg) |

| Create Email | Create Database |
|---|---|
| ![Email](docs/screenshots/email.jpg) | ![Database](docs/screenshots/database.jpg) |

| Service Monitor | Install Command Builder |
|---|---|
| ![Service Monitor](docs/screenshots/monitor.jpg) | ![Install Builder](docs/screenshots/install-command-builder.png) |

More pictures: **[stackpanel.astrixstudio.tech](https://stackpanel.astrixstudio.tech)**

---

## 🚀 Why StackPanel?

|  | **StackPanel** | Typical licence panel |
|---|---|---|
| **Price** | ✅ Free forever — AGPL-3.0 | Monthly per-server / per-account fees |
| **Security tools** | ✅ JetGate WAF, CrowdSec IPS, Malware Scanner, Telegram Watchdog & 2FA included | Often paid add-ons |
| **Source code** | ✅ Open — audit every line | Closed; trust the vendor |
| **Your data** | ✅ Self-hosted, no phone-home | Licence server checks in |
| **Docker apps** | ✅ Built in, HTTPS + your credentials | Separate tooling |
| **Languages** | ✅ 50+ incl. Arabic RTL | Core languages only |
| **Lock-in** | ✅ None — fork it, keep it | Panel stops when licence stops |

**Built for:** hosting providers · agencies & freelancers · developers & self-hosters · resellers · email-focused teams · communities & learners.

---

## 📖 Documentation

- 🌐 **Website:** [stackpanel.astrixstudio.tech](https://stackpanel.astrixstudio.tech)
- 🚀 **Install guide:** [stackpanel.astrixstudio.tech/install](https://stackpanel.astrixstudio.tech/install)
- 📚 **Full documentation:** [stackpanel.astrixstudio.tech/docs](https://stackpanel.astrixstudio.tech/docs)
- 🛡️ **Security:** [stackpanel.astrixstudio.tech/security](https://stackpanel.astrixstudio.tech/security)
- ✨ **Features:** [stackpanel.astrixstudio.tech/features](https://stackpanel.astrixstudio.tech/features)
- ⬇️ **Download / releases:** [stackpanel.astrixstudio.tech/download](https://stackpanel.astrixstudio.tech/download) · [stackpanel.astrixstudio.tech/release](https://stackpanel.astrixstudio.tech/release/)
- 📄 **In this repo:** [INSTALL.md](INSTALL.md) · [docs/INSTALL-VPS.md](docs/INSTALL-VPS.md) · [docs/OS-SUPPORT.md](docs/OS-SUPPORT.md) · [docs/SECURITY-HARDENING.md](docs/SECURITY-HARDENING.md) · [CHANGELOG.md](CHANGELOG.md)

## 🏗️ Source Layout

```text
apps/api/        Go control-plane API (auth, RBAC, provisioning, audit)
apps/web/        React + TypeScript panel UI (self-hosted, no CDN)
agents/          Go server agent (typed, allowlisted commands only)
apps/installer/  One-command multi-OS installer (incl. JetGate, CrowdSec & Watchdog)
templates/       Built-in 1-click plug-and-play website & panel templates
docs/            GitHub Pages website, install, OS support, security and architecture guides
assets/          StackPanel logo, icon and favicon
```

## 🤝 Contributing

Contributions are welcome — bug reports, fixes, translations, documentation and new features.

1. Fork this repository
2. Create a branch: `git checkout -b feature/my-improvement`
3. Make your change and test it
4. Open a pull request with a clear description

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). Found a security issue? Please report it privately — see [SECURITY.md](SECURITY.md).

## 💬 Support

- ✉️ Email: **[contact@stackpanel.astrixstudio.tech](mailto:contact@astrixstudio.tech)**
- 🌐 Website: **[stackpanel.astrixstudio.tech/contact](https://stackpanel.astrixstudio.tech/contact)**
- 🐛 Issues: open an issue in this repository

## 📜 License

StackPanel is free and open-source software licensed under the **[GNU AGPL-3.0](LICENSE)**. The StackPanel name and logo are project trademarks.

---

<div align="center">

<img src="assets/stackpanel-icon-transparent.png" alt="StackPanel icon" width="72">

**StackPanel — Web Control**

Free & Open Source · [stackpanel.astrixstudio.tech](https://stackpanel.astrixstudio.tech) · [Install Free](https://stackpanel.astrixstudio.tech/install)

*Thank you for choosing StackPanel. Run your servers. Own your panel.*

</div>
