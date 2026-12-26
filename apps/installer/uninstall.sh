#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# StackPanel v1.3.1 uninstaller.
# StackPanel is the final name; licensed AGPL-3.0-only.
#
#   sudo bash uninstall.sh --dry-run   # preview: prints steps, changes nothing
#   sudo bash uninstall.sh             # remove panel, KEEP websites/data
#   sudo bash uninstall.sh --purge     # also remove panel state/config and
#                                      # StackPanel-managed website vhosts
#
# By default this KEEPS: your websites in /var/www, all MariaDB databases,
# panel state in /var/lib/stackpanel, config in /etc/stackpanel, mailboxes
# in /var/mail/stackpanel, DKIM keys in /etc/opendkim, DNS zones in
# /etc/bind/stackpanel, FTP configs, and the nginx / PHP / MariaDB /
# Postfix / Dovecot / OpenDKIM / BIND9 / vsftpd packages.
# Mailboxes and DNS zones are NEVER deleted by this script — not even
# with --purge. Delete them by hand only if you are 100% sure.
# Node/Python apps (/var/www/stackpanel-apps + their systemd units),
# Redis data and rclone/Node/Python packages are also kept; Redis and
# rclone packages are removed only with --remove-service-packages.
# v0.9.0: the PostgreSQL state database (database/role "stackpanel")
# is NEVER dropped by this script — not even with --purge (pg_dump it
# first if you need the panel state; see docs/POSTGRES-STORE.md).
# mTLS certificates in /etc/stackpanel/certs are kept by default and
# removed only with --purge (which removes /etc/stackpanel): back up
# the CA first or every enrolled agent must be re-enrolled. The
# rc24 panel TLS self-signed cert in /etc/stackpanel/panel-tls is
# likewise kept by default (so a reinstall reuses it and browsers
# do not see a new certificate) and removed only with --purge.
# Removing the panel nginx site closes 2087/2083 (panel HTTPS),
# 8080 (redirect) and 127.0.0.1:8081 (internal webmail bridge).
set -euo pipefail

DRY_RUN=0
PURGE=0
ASSUME_YES=0
REMOVE_MAIL_CONFIG=0
REMOVE_DNS_CONFIG=0
REMOVE_FTP_CONFIG=0
REMOVE_SERVICE_PACKAGES=0

usage() {
  cat <<'EOF'
StackPanel v1.3.1 uninstaller

Usage:
  sudo bash uninstall.sh [options]

Options:
  --dry-run   Print every step that WOULD run. Change nothing.
              Works without root.
  --purge     Also remove /var/lib/stackpanel (panel state + backups),
              /etc/stackpanel (config, env file, agent token),
              /etc/cron.d/stackpanel, and StackPanel-managed website
              nginx vhosts (sites-*/stackpanel-*.conf). WARNING:
              /var/lib/stackpanel includes secret.key and plugins —
              back secret.key up first or encrypted keys are lost.
              /etc/stackpanel includes the mTLS CA/server certificates
              (certs/), the panel TLS self-signed cert (panel-tls/)
              and DATABASE_URL — back the CA up first or
              enrolled agents must be re-enrolled, and pg_dump the
              PostgreSQL state database first if you use it (the
              database itself is never dropped by this script).
              Websites in /var/www and MariaDB databases are STILL kept.
  --remove-mail-config
              Also remove StackPanel mail config: the Dovecot include
              /etc/dovecot/conf.d/99-stackpanel.conf and the Postfix
              virtual-mailbox/milter settings. Mailboxes in
              /var/mail/stackpanel and DKIM keys are KEPT.
  --remove-dns-config
              Also remove the StackPanel zones include line from
              the BIND config. Zone files are
              /etc/bind/stackpanel are KEPT.
  --remove-ftp-config
              Also remove StackPanel vsftpd settings (restores
              the vsftpd .stackpanel.bak backup if it exists).
              FTP account configs are KEPT.
  --remove-service-packages
              Also remove the service packages with the OS package
              manager (postfix, dovecot, opendkim, bind, vsftpd,
              webmail, redis, rclone, postgresql). Data dirs
              (mail, zones, keys, Redis/PostgreSQL data) are KEPT —
              package removal never drops the stackpanel database.
              nginx/PHP/MariaDB
              and Node.js/Python are still never removed.
  --yes, -y   Do not ask questions (for scripts). Without --purge this
              means: uninstall the panel, keep all data.
  --help, -h  Show this help and exit.

Default (no --purge): stops/disables stackpanel-api and stackpanel-agent,
removes their systemd units, the panel nginx site (2087 admin /
2083 user HTTPS, 8080 redirect, 127.0.0.1:8081 internal bridge) and
/opt/stackpanel. Websites, /var/www, databases, panel state, mailboxes
and DNS zones are kept, so you can reinstall later and pick up where
you left off. Mailboxes/zones are never deleted by this script.
nginx, PHP and MariaDB packages are never removed; mail/DNS/FTP
packages only with --remove-service-packages.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --purge) PURGE=1 ;;
    --remove-mail-config) REMOVE_MAIL_CONFIG=1 ;;
    --remove-dns-config) REMOVE_DNS_CONFIG=1 ;;
    --remove-ftp-config) REMOVE_FTP_CONFIG=1 ;;
    --remove-service-packages) REMOVE_SERVICE_PACKAGES=1 ;;
    --yes|-y) ASSUME_YES=1 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; echo "Try: bash uninstall.sh --help" >&2; exit 2 ;;
  esac
done

# OS family (v1.1.0): EL uses conf.d + named + dnf/firewalld, Debian/
# Ubuntu use sites-* + bind9 + apt/ufw. Parsed, never sourced.
OS_RELEASE_FILE="${STACKPANEL_OS_RELEASE_FILE:-/etc/os-release}"
OS_ID=""
if [ -r "$OS_RELEASE_FILE" ]; then
  OS_ID="$(sed -n 's/^ID=//p' "$OS_RELEASE_FILE" | tail -n 1 | tr -d '"' | tr '[:upper:]' '[:lower:]')"
fi
case "$OS_ID" in
  almalinux|centos|rocky|rhel)
    OS_FAMILY="el"; BIND_UNIT="named"; BIND_CONF_FILE="/etc/named.conf"
    NGINX_DIRS="/etc/nginx/conf.d"; PANEL_VHOST="/etc/nginx/conf.d/stackpanel-panel.conf"
    VSFTPD_CONF="/etc/vsftpd/vsftpd.conf"; PKG_REMOVE="dnf remove -y"
    SERVICE_PACKAGES="postfix dovecot opendkim bind vsftpd roundcube redis rclone postgresql-server postgresql"
    FW_DELETE="sudo firewall-cmd --permanent --remove-port=2087/tcp && sudo firewall-cmd --reload  # repeat per port: 2083 8080 25 587 993 995 110 143 53/tcp 53/udp 21 40000-40100/tcp 8443"
    ;;
  *)
    OS_FAMILY="debian"; BIND_UNIT="bind9"; BIND_CONF_FILE="/etc/bind/named.conf.local"
    NGINX_DIRS="/etc/nginx/sites-enabled /etc/nginx/sites-available"
    PANEL_VHOST="/etc/nginx/sites-available/stackpanel-panel"
    VSFTPD_CONF="/etc/vsftpd.conf"; PKG_REMOVE="apt-get remove -y"
    SERVICE_PACKAGES="postfix dovecot-imapd dovecot-pop3d opendkim opendkim-tools bind9 vsftpd roundcube roundcube-mysql redis-server rclone postgresql"
    FW_DELETE="sudo ufw delete allow 2087/tcp   # + 2083 8080 25 587 993 995 110 143 53/tcp 53/udp 21 40000:40100/tcp 8443"
    ;;
esac

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
step() { printf '\n==> %s\n' "$*"; }

run() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run] %s\n' "$*"
  else
    printf '+ %s\n' "$*"
    "$@"
  fi
}

# Like run(), but a failure is a warning, not a hard stop (e.g. stopping a
# service that is already stopped or was never installed).
run_ok() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run] %s\n' "$*"
  else
    printf '+ %s\n' "$*"
    "$@" || warn "command failed (continuing): $*"
  fi
}

say "============================================================"
say " StackPanel uninstaller"
if [ "$DRY_RUN" = "1" ]; then
  say " Mode: DRY RUN — nothing on this machine will be changed."
fi
if [ "$PURGE" = "1" ]; then
  say " Mode: PURGE — panel state, config and StackPanel-managed"
  say " website vhosts will also be removed."
else
  say " Mode: keep data — websites, /var/www, databases and panel"
  say " state (/var/lib/stackpanel) will be KEPT."
fi
say " nginx / PHP / MariaDB packages are never removed."
say " Mailboxes (/var/mail/stackpanel) and DNS zones (/etc/bind/stackpanel)"
say " are never deleted by this script, not even with --purge."
say " PostgreSQL state database 'stackpanel' is never dropped either"
say " (pg_dump first if needed). mTLS certs (/etc/stackpanel/certs)"
say " are kept unless --purge removes /etc/stackpanel."
say "============================================================"

# --- Root check (skipped in dry-run) -----------------------------------------
if [ "$(id -u)" != "0" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    warn "not running as root — fine for --dry-run; a real uninstall needs: sudo bash uninstall.sh"
  else
    echo "Please run as root:  sudo bash uninstall.sh" >&2
    echo "(Or preview safely first:  bash uninstall.sh --dry-run)" >&2
    exit 1
  fi
fi

# --- Ask about purge when interactive and not told ----------------------------
if [ "$PURGE" != "1" ] && [ "$ASSUME_YES" != "1" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    say "[dry-run] Would ask: also remove panel state/config and StackPanel-managed"
    say "[dry-run] website vhosts (--purge)? [y/N]  (default: No, keep everything)"
  elif [ -t 0 ] && [ -r /dev/tty ]; then
    printf '\nAlso remove panel state/config (/var/lib/stackpanel, /etc/stackpanel)\n'
    printf 'and StackPanel-managed website vhosts? Websites and databases stay. [y/N] '
    read -r ANSWER < /dev/tty || ANSWER=""
    case "$ANSWER" in
      y|Y|yes|YES) PURGE=1; say "Purge selected." ;;
      *) say "Keeping panel state, config and website vhosts." ;;
    esac
  else
    say "Non-interactive run without --purge: keeping panel state, config and website vhosts."
  fi
fi

if [ "$PURGE" = "1" ] && [ "$ASSUME_YES" != "1" ] && [ "$DRY_RUN" != "1" ] && [ -t 0 ] && [ -r /dev/tty ]; then
  printf '\nPURGE will permanently delete /var/lib/stackpanel and /etc/stackpanel.\n'
  printf 'Type PURGE to continue, anything else to cancel: '
  read -r CONFIRM < /dev/tty || CONFIRM=""
  if [ "$CONFIRM" != "PURGE" ]; then
    echo "Cancelled — nothing was removed." >&2
    exit 1
  fi
fi

# --- Stop and disable services ---------------------------------------------------
step "Stopping and disabling StackPanel services"
run_ok systemctl stop stackpanel-api stackpanel-agent
run_ok systemctl disable stackpanel-api stackpanel-agent
# rc1 leftovers are stopped/disabled too, but their directories and
# migration backups are NEVER deleted by this script (rollback copy).
run_ok systemctl stop velopanel-api velopanel-agent
run_ok systemctl disable velopanel-api velopanel-agent

# --- Remove systemd units ------------------------------------------------------------
step "Removing systemd units"
run rm -f /etc/systemd/system/stackpanel-api.service /etc/systemd/system/stackpanel-agent.service
run_ok systemctl daemon-reload

# --- Remove panel nginx site ------------------------------------------------------------
step "Removing panel nginx site (2087/2083 HTTPS, 8080 redirect, 127.0.0.1:8081 internal)"
run rm -f /etc/nginx/sites-enabled/stackpanel-panel
run rm -f "$PANEL_VHOST"
run rm -f "$PANEL_VHOST.stackpanel-prev"

# --- Purge: managed website vhosts + cron ------------------------------------------------
if [ "$PURGE" = "1" ]; then
  step "Purge: removing StackPanel-managed website vhosts (stackpanel-*.conf)"
  if [ "$DRY_RUN" = "1" ]; then
    for _d in $NGINX_DIRS; do
      say "[dry-run] rm -f $_d/stackpanel-*.conf"
    done
    unset _d
  else
    for _d in $NGINX_DIRS; do
      rm -f "$_d"/stackpanel-*.conf
    done
    unset _d
    say "+ removed StackPanel nginx vhosts from: $NGINX_DIRS (if any)"
  fi
  run rm -f /etc/cron.d/stackpanel
else
  say "Keeping StackPanel-managed website vhosts and /etc/cron.d/stackpanel (use --purge to remove them)."
  say "Note: websites keep running under nginx/PHP/MariaDB without the panel."
fi

# Reload nginx so the removed sites stop being served (only if config is valid).
if [ "$DRY_RUN" = "1" ]; then
  say "[dry-run] nginx -t && systemctl reload-or-restart nginx"
else
  if nginx -t; then
    run_ok systemctl reload-or-restart nginx
  else
    warn "nginx -t failed — NOT reloading nginx. Fix the config, then run: nginx -t && systemctl reload-or-restart nginx"
  fi
fi

# --- Remove program files ------------------------------------------------------------------
step "Removing StackPanel program files"
run rm -rf /opt/stackpanel

# --- Purge: state + config ---------------------------------------------------------------------
if [ "$PURGE" = "1" ]; then
  step "Purge: removing panel state and config"
  run rm -rf /var/lib/stackpanel
  run rm -rf /etc/stackpanel
else
  say "Keeping /var/lib/stackpanel (state + backups) and /etc/stackpanel (config)."
  say "Reinstalling later will reuse them — your admin password stays the same."
fi


# --- Optional service config / package removal -----------------------------------
# All opt-in. None of these ever delete mailboxes, DKIM keys or DNS zones.
if [ "$REMOVE_MAIL_CONFIG" = "1" ]; then
  step "Removing StackPanel mail config (mailboxes + DKIM keys kept)"
  run rm -f /etc/dovecot/conf.d/99-stackpanel.conf
  if [ "$DRY_RUN" = "1" ]; then
    say "[dry-run] postconf -X virtual_mailbox_domains virtual_mailbox_maps virtual_alias_maps virtual_mailbox_base virtual_uid_maps virtual_gid_maps smtpd_milters non_smtpd_milters (if postconf exists)"
    say "[dry-run] systemctl restart postfix dovecot (if present)"
  elif command -v postconf >/dev/null 2>&1; then
    run_ok postconf -X virtual_mailbox_domains virtual_mailbox_maps \
      virtual_alias_maps virtual_mailbox_base virtual_uid_maps \
      virtual_gid_maps smtpd_milters non_smtpd_milters
    run_ok systemctl restart postfix
    run_ok systemctl restart dovecot
  else
    say "postconf not found — no Postfix settings to remove."
  fi
  say "Kept: /var/mail/stackpanel (mailboxes), /etc/opendkim (DKIM keys/tables),"
  say "/etc/postfix/stackpanel and /etc/dovecot/stackpanel (account maps/users)."
fi

if [ "$REMOVE_DNS_CONFIG" = "1" ]; then
  step "Removing StackPanel DNS include (zone files kept)"
  if [ "$DRY_RUN" = "1" ]; then
    say "[dry-run] Remove StackPanel zone include lines from $BIND_CONF_FILE (if present)"
    say "[dry-run] named-checkconf && systemctl restart $BIND_UNIT (if present)"
  elif [ -f "$BIND_CONF_FILE" ]; then
    sed -i '\|include "/etc/bind/stackpanel/|d; \|include "/var/named/stackpanel/|d' "$BIND_CONF_FILE"
    say "+ removed StackPanel zones include from $BIND_CONF_FILE (if it was there)"
    if command -v named-checkconf >/dev/null 2>&1; then
      run_ok named-checkconf
    fi
    run_ok systemctl restart "$BIND_UNIT"
  else
    say "$BIND_CONF_FILE not found — nothing to remove."
  fi
  say "Kept: /etc/bind/stackpanel (zone files). Delete by hand only if sure."
fi

if [ "$REMOVE_FTP_CONFIG" = "1" ]; then
  step "Removing StackPanel FTP config (account configs kept)"
  if [ "$DRY_RUN" = "1" ]; then
    say "[dry-run] If $VSFTPD_CONF.stackpanel.bak exists: restore it over $VSFTPD_CONF"
    say "[dry-run] Else: remove the user_config_dir line from $VSFTPD_CONF"
    say "[dry-run] systemctl restart vsftpd (if present)"
  elif [ -f "$VSFTPD_CONF.stackpanel.bak" ]; then
    run cp -a "$VSFTPD_CONF.stackpanel.bak" "$VSFTPD_CONF"
    say "Restored original $VSFTPD_CONF from .stackpanel.bak backup."
    run_ok systemctl restart vsftpd
  elif [ -f "$VSFTPD_CONF" ]; then
    sed -i '/^user_config_dir=\/etc\/vsftpd\/stackpanel\/users$/d' "$VSFTPD_CONF"
    say "+ removed StackPanel user_config_dir line from $VSFTPD_CONF"
    run_ok systemctl restart vsftpd
  else
    say "$VSFTPD_CONF not found — nothing to remove."
  fi
  say "Kept: /etc/vsftpd/stackpanel (per-account FTP configs)."
fi

if [ "$REMOVE_SERVICE_PACKAGES" = "1" ]; then
  step "Removing service packages (data dirs kept)"
  say "Packages: $SERVICE_PACKAGES"
  say "This is $PKG_REMOVE (not purge): config/data under /etc and"
  say "/var/mail stay on disk. nginx/PHP/MariaDB are NOT touched."
  # shellcheck disable=SC2086
  run_ok $PKG_REMOVE $SERVICE_PACKAGES
fi

# --- What is intentionally left behind -------------------------------------------------------------
step "Done"
cat <<'EOF'
Left on this server on purpose:
  - Websites in /var/www and all MariaDB databases (never touched)
  - Mailboxes in /var/mail/stackpanel and DKIM keys in /etc/opendkim
    (never deleted by this script — remove by hand only if 100% sure)
  - DNS zones in /etc/bind/stackpanel and FTP configs in
    /etc/vsftpd/stackpanel (same rule: never auto-deleted)
  - nginx, PHP-FPM, MariaDB, Node.js and Python packages (never
    removed); Postfix / Dovecot / OpenDKIM / BIND9 / vsftpd /
    webmail / Redis / rclone packages too, unless you passed
    --remove-service-packages
  - Node/Python apps in /var/www/stackpanel-apps and their systemd
    units (stackpanel-app-*.service in /etc/systemd/system) — apps
    keep running without the panel; stop/remove them by hand
  - Redis data and /var/cache/nginx/stackpanel-fastcgi (cache files)
  - PostgreSQL database/role "stackpanel" and /var/lib/postgresql data
    (never dropped here; remove by hand only after a pg_dump backup:
    sudo -u postgres dropdb stackpanel — only if 100% sure)
  - mTLS certificates in /etc/stackpanel/certs (unless --purge removed
    /etc/stackpanel — then the CA is gone and agents need re-enrollment)
  - Panel TLS self-signed cert in /etc/stackpanel/panel-tls (kept so a
    reinstall reuses it; removed only with --purge. Let's Encrypt
    certs in /etc/letsencrypt are never touched)
  - Firewall rules (remove what you no longer need yourself; the
    exact command for this OS is printed after this box.
    8081/8090/8091 were 127.0.0.1-only, never opened by the installer;
    PostgreSQL 5432 was never opened either)
  - The 'stackpanel' and 'vmail' system users (harmless; remove with:
    sudo userdel stackpanel ; sudo userdel vmail)
  - Install log /var/log/stackpanel-install.log
  - rc1 (VeloPanel) leftovers if you migrated: /opt/velopanel,
    /etc/velopanel, /var/lib/velopanel and any
    /var/lib/stackpanel-migration-backup-* directory. This script
    never deletes them — remove by hand only after a proven backup
EOF
if [ "$PURGE" != "1" ]; then
  cat <<'EOF'
  - Panel state/config, so a reinstall picks up where you left off.
    To remove those too, run:  sudo bash uninstall.sh --purge
EOF
fi
say "Firewall cleanup for this OS (run yourself if wanted):"
say "  $FW_DELETE"
if [ "$DRY_RUN" = "1" ]; then
  say ""
  say "[dry-run] Nothing was changed."
fi
exit 0
