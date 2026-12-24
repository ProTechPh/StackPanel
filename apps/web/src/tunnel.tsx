// SPDX-License-Identifier: AGPL-3.0-only
// Cloudflare Tunnel (CGNAT Public Access) UI — Vercel Geist style.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Plug,
  Power,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { api, type PanelRole, type TunnelStatus } from "./api";
import { CFSaaSPanel } from "./saas-and-dns";
import { Badge, Spinner, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

const DEMO_STATUS: TunnelStatus = {
  installed: true,
  version: "cloudflared version 2025.2.0 (demo)",
  service_active: false,
  service_status: "stopped",
  token_configured: false,
  token_masked: "",
  quick_tunnel_running: false,
  quick_tunnel_url: "",
  target_url: "http://127.0.0.1:80",
  server_ip: "172.29.82.63",
  is_private_ip: true,
};

export function PublicTunnelPanel({
  demo,
  role,
}: {
  demo: boolean;
  role: PanelRole;
}) {
  const [status, setStatus] = useState<TunnelStatus | null>(demo ? DEMO_STATUS : null);
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState<"" | "install" | "connect" | "disconnect" | "quick-start" | "quick-stop">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [token, setToken] = useState("");
  const [targetUrl, setTargetUrl] = useState("http://127.0.0.1:80");
  const [copied, setCopied] = useState(false);

  const isAdmin = role === "super_admin";

  const load = useCallback(async () => {
    if (demo) {
      setStatus(DEMO_STATUS);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.tunnelStatus();
      setStatus(res.data);
      if (res.data.target_url) setTargetUrl(res.data.target_url);
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (
    key: typeof busy,
    fn: () => Promise<{ data: TunnelStatus }>,
    okText: string,
  ) => {
    if (demo) {
      setMsg({ kind: "err", text: "Demo mode — sign in on a real install to manage tunnels." });
      return;
    }
    setBusy(key);
    setMsg(null);
    try {
      const res = await fn();
      setStatus(res.data);
      setMsg({ kind: "ok", text: okText });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  const onConnect = async (e: FormEvent) => {
    e.preventDefault();
    await act("connect", () => api.tunnelConnect(token.trim()), "Cloudflare Tunnel connected.");
    setToken("");
  };

  const copyQuick = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  const badgeTone =
    status?.service_active
      ? "green"
      : status?.quick_tunnel_running
        ? "blue"
        : status?.installed
          ? "slate"
          : "amber";

  const badgeLabel =
    status?.service_active
      ? "Connected (Custom Domains)"
      : status?.quick_tunnel_running
        ? "Quick Tunnel Live"
        : status?.installed
          ? "Ready (Not connected)"
          : "cloudflared not installed";

  return (
    <div className="space-y-4">
      {msg && (
        <p
          role={msg.kind === "err" ? "alert" : "status"}
          className={`rounded-lg border px-4 py-3 text-[13px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {msg.text}
        </p>
      )}

      {status?.last_error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-[var(--ds-amber-100)] px-4 py-3 text-[12.5px] text-[var(--ds-amber-900)]"
        >
          <AlertTriangle size={15} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          <span className="break-all font-mono">{status.last_error}</span>
        </div>
      )}

      {/* Status Hero */}
      <section className={`${card} p-5`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
                Public Tunnel (CGNAT Bypass)
              </h3>
              {loading ? <Badge tone="slate">Checking…</Badge> : <Badge tone={badgeTone}>{badgeLabel}</Badge>}
              {status?.is_private_ip && (
                <Badge tone="amber">CGNAT / Private IP ({status.server_ip})</Badge>
              )}
            </div>
            <p className={`mt-1 max-w-[700px] ${noteCls}`}>
              Publish custom domains with free HTTPS even when this server is self-hosted behind
              CGNAT (PLDT, Converge, Globe, Starlink, or WSL) — zero port forwarding required.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnGhost} disabled={loading || !!busy} onClick={() => void load()}>
              <RefreshCw size={13} strokeWidth={1.75} />
              Refresh
            </button>
            {isAdmin && status && !status.installed && (
              <button
                type="button"
                className={btnPrimary}
                disabled={!!busy}
                onClick={() =>
                  void act("install", () => api.tunnelInstall(), "cloudflared installed successfully.")
                }
              >
                {busy === "install" ? <Spinner /> : <Download size={14} strokeWidth={1.75} />}
                {busy === "install" ? "Installing…" : "Install cloudflared"}
              </button>
            )}
          </div>
        </div>

        {status?.installed && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3.5 py-2 font-mono text-[12px] text-[var(--ds-gray-900)]">
            <span className="inline-flex items-center gap-1.5 text-[var(--ds-gray-1000)]">
              <Cloud size={14} strokeWidth={1.75} />
              {status.version || "cloudflared installed"}
            </span>
            {status.token_configured && (
              <span className="ml-auto">Token: {status.token_masked}</span>
            )}
          </div>
        )}
      </section>

      {/* 1. Custom Domain Cloudflare Tunnel (Admin connector setup only) */}
      {isAdmin && (
      <section className={`${card} p-5 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              <ShieldCheck size={16} strokeWidth={1.75} />
              Custom Domains via Cloudflare Tunnel (100% Free)
            </h3>
            <p className={noteCls}>
              Connect your free Cloudflare Zero Trust tunnel once, then route unlimited custom
              domains to your StackPanel websites with automatic SSL.
            </p>
          </div>
          <a
            href="https://one.dash.cloudflare.com/"
            target="_blank"
            rel="noreferrer"
            className={btnGhost}
          >
            Open Cloudflare Zero Trust <ExternalLink size={12} strokeWidth={1.75} />
          </a>
        </div>

        <ol className="grid gap-3 sm:grid-cols-3">
          {[
            {
              step: "1",
              title: "Add domain to Cloudflare",
              body: "Use Cloudflare's free DNS plan for your custom domain.",
            },
            {
              step: "2",
              title: "Create Tunnel & copy token",
              body: "In Zero Trust → Networks → Tunnels, create a Cloudflared tunnel and copy the connector token.",
            },
            {
              step: "3",
              title: "Route hostname to Nginx",
              body: "Add a Public Hostname (e.g. yourdomain.com) pointing to HTTP → 127.0.0.1:80.",
            },
          ].map((s) => (
            <li
              key={s.step}
              className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5"
            >
              <span className="inline-grid h-5 w-5 place-items-center rounded-full bg-[var(--ds-gray-1000)] font-mono text-[11px] font-semibold text-[var(--ds-background-100)]">
                {s.step}
              </span>
              <p className="mt-2 text-[13px] font-semibold text-[var(--ds-gray-1000)]">{s.title}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ds-gray-900)]">{s.body}</p>
            </li>
          ))}
        </ol>

        <form onSubmit={onConnect} className="space-y-3 border-t border-[var(--ds-gray-alpha-400)] pt-4">
            <label className="block">
              <span className={labelCls}>
                Cloudflare Tunnel Token
                {status?.token_configured && (
                  <span className="ml-2 font-mono text-[11.5px] font-normal text-[var(--ds-gray-900)]">
                    (saved: {status.token_masked} — leave blank to reconnect with saved token)
                  </span>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="eyJhIjoi..."
                required={!status?.token_configured}
                className={`${inputCls} font-mono`}
              />
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className={btnPrimary}
                disabled={!!busy || !status?.installed}
              >
                {busy === "connect" ? <Spinner /> : <Plug size={14} strokeWidth={1.75} />}
                {busy === "connect"
                  ? "Connecting…"
                  : status?.service_active
                    ? "Reconnect Tunnel"
                    : "Connect Tunnel"}
              </button>
              {status?.service_active && (
                <button
                  type="button"
                  className={btnGhost}
                  disabled={!!busy}
                  onClick={() =>
                    void act("disconnect", () => api.tunnelDisconnect(false), "Cloudflare Tunnel stopped.")
                  }
                >
                  <Power size={13} strokeWidth={1.75} />
                  Stop
                </button>
              )}
              {status?.token_configured && (
                <button
                  type="button"
                  className={btnDanger}
                  disabled={!!busy}
                  onClick={() =>
                    void act(
                      "disconnect",
                      () => api.tunnelDisconnect(true),
                      "Tunnel stopped and saved token removed.",
                    )
                  }
                >
                  Disconnect &amp; clear token
                </button>
              )}
            </div>
          </form>
      </section>
      )}

      {/* 2. Cloudflare for SaaS (100 Free Customer Custom Domains) */}
      <CFSaaSPanel demo={demo} role={role} />

      {/* 3. Instant Quick Tunnel (Admin zero-account preview) */}
      {isAdmin && (
      <section className={`${card} p-5 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              <Zap size={16} strokeWidth={1.75} />
              Instant Quick Tunnel (Zero Account)
            </h3>
            <p className={noteCls}>
              Generate a temporary public <code>https://*.trycloudflare.com</code> URL immediately
              without a Cloudflare account — ideal for live client demos behind CGNAT.
            </p>
          </div>
          {status?.quick_tunnel_running && <Badge tone="green">● Live</Badge>}
        </div>

        {status?.quick_tunnel_url && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-500/25 bg-[var(--ds-green-100)] px-3.5 py-2.5 text-[13px]">
            <a
              href={status.quick_tunnel_url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 truncate font-mono font-medium text-[var(--ds-green-900)] hover:underline"
            >
              {status.quick_tunnel_url}
            </a>
            <button type="button" className={btnGhost} onClick={() => void copyQuick(status.quick_tunnel_url)}>
              {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />}
              {copied ? "Copied" : "Copy"}
            </button>
            <a
              href={status.quick_tunnel_url}
              target="_blank"
              rel="noreferrer"
              className={btnPrimary}
            >
              Open <ExternalLink size={12} strokeWidth={1.75} />
            </a>
          </div>
        )}

        {isAdmin && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-[240px] flex-1">
              <span className={labelCls}>Local target URL</span>
              <input
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="http://127.0.0.1:80"
                className={`${inputCls} font-mono`}
              />
            </label>
            {status?.quick_tunnel_running ? (
              <button
                type="button"
                className={btnDanger}
                disabled={!!busy}
                onClick={() =>
                  void act("quick-stop", () => api.quickTunnelStop(), "Quick Tunnel stopped.")
                }
              >
                {busy === "quick-stop" ? <Spinner /> : <Power size={13} strokeWidth={1.75} />}
                Stop Quick Tunnel
              </button>
            ) : (
              <button
                type="button"
                className={btnPrimary}
                disabled={!!busy || !status?.installed}
                onClick={() =>
                  void act(
                    "quick-start",
                    () => api.quickTunnelStart(targetUrl),
                    "Quick Tunnel started.",
                  )
                }
              >
                {busy === "quick-start" ? <Spinner /> : <Zap size={13} strokeWidth={1.75} />}
                {busy === "quick-start" ? "Starting…" : "Start Quick Tunnel"}
              </button>
            )}
          </div>
        )}
      </section>
      )}
    </div>
  );
}

/** Shown on DNS pages when the server has a private/CGNAT IP (port 53 unreachable publicly). */
export function CgnatDnsBanner({
  demo,
  role,
  go,
}: {
  demo: boolean;
  role: PanelRole;
  go: (page: string) => void;
}) {
  const [info, setInfo] = useState<{ ip: string; tunnelActive: boolean } | null>(null);

  useEffect(() => {
    if (demo) return;
    let alive = true;
    Promise.all([api.tunnelStatus(), api.dnsProvider().catch(() => null)])
      .then(([tRes, dRes]) => {
        if (!alive || !tRes.data?.is_private_ip) return;
        // Hide the local-BIND9 warning once an external CGNAT-ready DNS provider is active.
        if (dRes?.data && dRes.data.provider !== "local" && dRes.data.token_configured) {
          setInfo(null);
          return;
        }
        setInfo({ ip: tRes.data.server_ip, tunnelActive: !!tRes.data.service_active });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [demo]);

  if (!info) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-start gap-3 rounded-lg border border-amber-500/30 bg-[var(--ds-amber-100)] px-4 py-3 text-[13px] text-[var(--ds-amber-900)]"
    >
      <AlertTriangle size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          Private / CGNAT IP detected ({info.ip}) — local BIND9 cannot serve public DNS
        </p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed opacity-90">
          Authoritative DNS requires a public IPv4 with port 53 open. Manage your custom domain&apos;s
          DNS records at Cloudflare (free) and route traffic through{" "}
          <strong>Public Tunnel (CGNAT)</strong>
          {info.tunnelActive ? " (connected)" : ""}.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnPrimary} onClick={() => go("domains:tunnel")}>
          Public Tunnel (CGNAT) →
        </button>
        {role === "super_admin" && (
          <button type="button" className={btnGhost} onClick={() => go("platform:ai-cloud")}>
            Cloudflare DNS Sync
          </button>
        )}
      </div>
    </div>
  );
}
