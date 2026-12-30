// SPDX-License-Identifier: AGPL-3.0-only
// Full JetGate Suite (jetgate.io): Firewall (OWASP WAF + Rate Limit + IP Block + Exemptions),
// Edge Cache (+ 1-click Purge), Load Balancer (Multi-backend Upstream), and Certificate Manager.
import { useCallback, useEffect, useState } from "react";
import {
  Flame, Lock, Network, Plus, RefreshCw, Shield, ShieldCheck, ShieldOff, Trash2, Zap,
} from "lucide-react";
import { apiRequest } from "./api";
import { Badge, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

type JetGateBackend = {
  address: string;
  weight: number;
  max_fails: number;
  fail_timeout: number;
  backup: boolean;
};

type JetGateState = {
  website_id: string;
  domain: string;
  enabled: boolean;
  waf_mode: "on" | "detect" | "off";
  rate_limit_rps: number;
  blocked_ips: string[];
  exempt_paths: string[];
  cache_enabled: boolean;
  cache_ttl_minutes: number;
  cache_bypass_paths: string[];
  lb_enabled: boolean;
  lb_algorithm: "round_robin" | "least_conn" | "ip_hash";
  lb_backends: JetGateBackend[];
  jetgate_installed: boolean;
  jetgate_active: boolean;
  engine: string;
  cert_summary?: string;
  rules_summary?: string;
  apps_summary?: string;
};

type TabId = "firewall" | "cache" | "lb" | "certs";

export function JetGateShieldCard({
  websiteId,
  domain,
  demo,
}: {
  websiteId: string;
  domain: string;
  demo: boolean;
}) {
  const [tab, setTab] = useState<TabId>("firewall");
  const [cfg, setCfg] = useState<JetGateState>({
    website_id: websiteId,
    domain,
    enabled: true,
    waf_mode: "on",
    rate_limit_rps: 0,
    blocked_ips: [],
    exempt_paths: [],
    cache_enabled: true,
    cache_ttl_minutes: 10,
    cache_bypass_paths: ["/wp-admin", "/admin", "/login"],
    lb_enabled: false,
    lb_algorithm: "round_robin",
    lb_backends: [],
    jetgate_installed: true,
    jetgate_active: true,
    engine: "jetgate",
  });
  const [saving, setSaving] = useState(false);
  const [purging, setPurging] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Inputs
  const [ipInput, setIpInput] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [rlInput, setRlInput] = useState("0");
  const [ttlInput, setTtlInput] = useState("10");
  const [beAddr, setBeAddr] = useState("");
  const [beWeight, setBeWeight] = useState("1");
  const [beBackup, setBeBackup] = useState(false);

  const load = useCallback(async () => {
    if (demo || !websiteId) return;
    try {
      const res = (await apiRequest(`/api/v1/websites/${encodeURIComponent(websiteId)}/jetgate`)) as {
        data?: JetGateState;
      };
      if (res?.data) {
        setCfg(res.data);
        setRlInput(String(res.data.rate_limit_rps ?? 0));
        setTtlInput(String(res.data.cache_ttl_minutes ?? 10));
      }
    } catch {
      /* optional on older API */
    }
  }, [websiteId, demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (next: Partial<JetGateState>) => {
    const merged: JetGateState = { ...cfg, ...next };
    setCfg(merged);
    if (demo) {
      setMsg({ kind: "ok", text: "Demo mode — JetGate Suite preview updated." });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = (await apiRequest(`/api/v1/websites/${encodeURIComponent(websiteId)}/jetgate`, "PUT", {
        enabled: merged.enabled,
        waf_mode: merged.waf_mode,
        rate_limit_rps: merged.rate_limit_rps,
        blocked_ips: merged.blocked_ips,
        exempt_paths: merged.exempt_paths,
        cache_enabled: merged.cache_enabled,
        cache_ttl_minutes: merged.cache_ttl_minutes,
        cache_bypass_paths: merged.cache_bypass_paths,
        lb_enabled: merged.lb_enabled,
        lb_algorithm: merged.lb_algorithm,
        lb_backends: merged.lb_backends,
      })) as { data?: JetGateState; message?: string };
      if (res?.data) {
        setCfg(res.data);
        setRlInput(String(res.data.rate_limit_rps ?? 0));
        setTtlInput(String(res.data.cache_ttl_minutes ?? 10));
      }
      setMsg({ kind: "ok", text: res?.message || "JetGate Suite updated." });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
      void load();
    } finally {
      setSaving(false);
    }
  };

  const purgeCache = async () => {
    if (demo) {
      setMsg({ kind: "ok", text: "Demo mode — Cache purged." });
      return;
    }
    setPurging(true);
    setMsg(null);
    try {
      const r = (await apiRequest(`/api/v1/websites/${encodeURIComponent(websiteId)}/jetgate/purge`, "POST", {})) as {
        message?: string;
      };
      setMsg({ kind: "ok", text: r?.message || "JetGate Edge Cache purged!" });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setPurging(false);
    }
  };

  return (
    <section className={`${card} p-5 space-y-4`}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {cfg.enabled ? (
              <ShieldCheck size={16} className="text-emerald-500" />
            ) : (
              <ShieldOff size={16} className="text-slate-400" />
            )}
            <h3 className="text-[15px] font-semibold text-[var(--ds-gray-1000)]">
              JetGate Suite — Firewall, Cache, Load Balancer &amp; Certificates
            </h3>
            <Badge tone={cfg.enabled ? "green" : "slate"}>
              {cfg.enabled ? "Active" : "Disabled"}
            </Badge>
            <Badge tone={cfg.jetgate_active ? "blue" : "slate"}>
              {cfg.jetgate_active ? "JetGate Rust Engine" : "Nginx Engine"}
            </Badge>
          </div>
          <p className={`mt-1 ${noteCls}`}>
            Full <span className="font-mono">jetgate.io</span> protection for <span className="font-mono">{domain}</span> — OWASP CRS WAF, Rate Limiting, IP Blocking, Edge Cache + Purge, Multi-Backend Load Balancer, and TLS/HTTP3 Certificate status with zero-loss reloads.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={btnGhost} onClick={() => void load()}>
            <RefreshCw size={12} /> Refresh
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void save({
                enabled: !cfg.enabled,
                waf_mode: !cfg.enabled ? "on" : "off",
                cache_enabled: !cfg.enabled,
              })
            }
            className={
              cfg.enabled
                ? "inline-flex items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-[12.5px] font-semibold text-red-400 hover:bg-red-500/20 disabled:opacity-50"
                : btnPrimary
            }
          >
            <Shield size={13} />
            {saving ? "Applying…" : cfg.enabled ? "Turn Off JetGate" : "Enable JetGate"}
          </button>
        </div>
      </div>

      {msg && (
        <p
          role="status"
          className={`rounded-md border px-3 py-2 text-[12.5px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {msg.text}
        </p>
      )}

      {cfg.enabled && (
        <>
          {/* 4-Module Tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-[var(--ds-gray-alpha-400)] pb-3">
            {(
              [
                ["firewall", "Firewall & WAF", Flame],
                ["cache", "Edge Cache", Zap],
                ["lb", "Load Balancer", Network],
                ["certs", "Certificate Manager", Lock],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={tab === id ? btnPrimary : btnGhost}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>

          {/* TAB 1: FIREWALL & WAF */}
          {tab === "firewall" && (
            <div className="space-y-4">
              <div className="grid gap-2.5 sm:grid-cols-3">
                {(
                  [
                    ["on", "Block (OWASP CRS)", "Actively blocks SQLi, XSS, LFI & exploits (HTTP 403)"],
                    ["detect", "Detect Only", "Logs suspicious requests without blocking"],
                    ["off", "WAF Off", "Disable OWASP WAF while keeping rate limit / IP rules"],
                  ] as const
                ).map(([mode, title, desc]) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={saving}
                    onClick={() => void save({ waf_mode: mode })}
                    className={`rounded-lg border p-3 text-left transition ${
                      cfg.waf_mode === mode
                        ? "border-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]"
                        : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] hover:border-[var(--ds-gray-500)]"
                    }`}
                  >
                    <div className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">{title}</div>
                    <div className={`mt-0.5 text-[11.5px] ${noteCls}`}>{desc}</div>
                  </button>
                ))}
              </div>

              {/* Rate Limiting */}
              <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex-1 min-w-[200px]">
                    <span className={labelCls}>Rate Limit (requests / second per IP — 0 = Off)</span>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={rlInput}
                      onChange={(e) => setRlInput(e.target.value)}
                      placeholder="e.g. 20"
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    className={btnPrimary}
                    onClick={() => void save({ rate_limit_rps: Math.max(0, parseInt(rlInput || "0", 10) || 0) })}
                  >
                    Apply Rate Limit
                  </button>
                </div>
                <p className={`mt-1.5 text-[11.5px] ${noteCls}`}>
                  Burst is automatically set to 2× your rate limit (minimum 10). Recommended: 20–50 req/s for anti-DDoS / anti-flood.
                </p>
              </div>

              {/* IP Blocklist + WAF Path Exemptions */}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] p-3.5 space-y-2.5">
                  <div className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">IP Blocklist (IPv4 / IPv6 / CIDR)</div>
                  <div className="flex gap-1.5">
                    <input
                      value={ipInput}
                      onChange={(e) => setIpInput(e.target.value)}
                      placeholder="e.g. 1.2.3.4 or 10.0.0.0/24"
                      className={`${inputCls} flex-1 font-mono text-[12px]`}
                    />
                    <button
                      type="button"
                      disabled={saving || !ipInput.trim()}
                      className={btnGhost}
                      onClick={() => {
                        const next = [...(cfg.blocked_ips || []), ipInput.trim()];
                        setIpInput("");
                        void save({ blocked_ips: next });
                      }}
                    >
                      <Plus size={12} /> Block
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(cfg.blocked_ips || []).length === 0 ? (
                      <span className={`text-[12px] ${noteCls}`}>No blocked IPs.</span>
                    ) : (
                      cfg.blocked_ips.map((ip) => (
                        <span
                          key={ip}
                          className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-mono text-[11.5px] text-red-400"
                        >
                          {ip}
                          <button
                            type="button"
                            onClick={() => void save({ blocked_ips: cfg.blocked_ips.filter((x) => x !== ip) })}
                            className="hover:text-white"
                          >
                            ×
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] p-3.5 space-y-2.5">
                  <div className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">WAF Path Exemptions (Webhooks / APIs)</div>
                  <div className="flex gap-1.5">
                    <input
                      value={pathInput}
                      onChange={(e) => setPathInput(e.target.value)}
                      placeholder="e.g. /telegram_webhook.php"
                      className={`${inputCls} flex-1 font-mono text-[12px]`}
                    />
                    <button
                      type="button"
                      disabled={saving || !pathInput.trim()}
                      className={btnGhost}
                      onClick={() => {
                        const next = [...(cfg.exempt_paths || []), pathInput.trim()];
                        setPathInput("");
                        void save({ exempt_paths: next });
                      }}
                    >
                      <Plus size={12} /> Exempt
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(cfg.exempt_paths || []).length === 0 ? (
                      <span className={`text-[12px] ${noteCls}`}>No exempted paths.</span>
                    ) : (
                      cfg.exempt_paths.map((ep) => (
                        <span
                          key={ep}
                          className="inline-flex items-center gap-1 rounded border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--ds-gray-1000)]"
                        >
                          {ep}
                          <button
                            type="button"
                            onClick={() => void save({ exempt_paths: cfg.exempt_paths.filter((x) => x !== ep) })}
                            className="text-red-400 hover:text-red-300"
                          >
                            ×
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: EDGE CACHE */}
          {tab === "cache" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">JetGate Smart Edge Cache</span>
                    <Badge tone={cfg.cache_enabled ? "green" : "slate"}>{cfg.cache_enabled ? "Enabled" : "Off"}</Badge>
                  </div>
                  <p className={`mt-0.5 text-[12px] ${noteCls}`}>
                    Caches static assets (CSS, JS, images, fonts) and Load Balancer responses for faster page loads without breaking PHP sessions.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={purging}
                    onClick={() => void purgeCache()}
                    className={btnGhost}
                  >
                    <RefreshCw size={13} /> {purging ? "Purging…" : "Purge Cache Now"}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void save({ cache_enabled: !cfg.cache_enabled })}
                    className={cfg.cache_enabled ? btnDanger : btnPrimary}
                  >
                    {cfg.cache_enabled ? "Disable Cache" : "Enable Cache"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <label className="w-64">
                  <span className={labelCls}>Cache TTL (minutes, 1–1440)</span>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={ttlInput}
                    onChange={(e) => setTtlInput(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </label>
                <button
                  type="button"
                  disabled={saving}
                  className={btnPrimary}
                  onClick={() => void save({ cache_enabled: true, cache_ttl_minutes: Math.max(1, parseInt(ttlInput || "10", 10) || 10) })}
                >
                  Save Cache TTL
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: LOAD BALANCER */}
          {tab === "lb" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">JetGate Multi-Backend Load Balancer</span>
                    <Badge tone={cfg.lb_enabled ? "green" : "slate"}>{cfg.lb_enabled ? "Active (/jg-lb/)" : "Off"}</Badge>
                  </div>
                  <p className={`mt-0.5 text-[12px] ${noteCls}`}>
                    Distribute traffic across multiple app instances with automatic health failover (`max_fails=3`, `fail_timeout=30s`) under <span className="font-mono">https://{domain}/jg-lb/</span>.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save({ lb_enabled: !cfg.lb_enabled })}
                  className={cfg.lb_enabled ? btnDanger : btnPrimary}
                >
                  {cfg.lb_enabled ? "Disable Load Balancer" : "Enable Load Balancer"}
                </button>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    ["round_robin", "Round Robin", "Distributes requests evenly by weight"],
                    ["least_conn", "Least Connections", "Routes to the backend with fewest active connections"],
                    ["ip_hash", "IP Hash (Sticky)", "Keeps each visitor pinned to the same backend"],
                  ] as const
                ).map(([alg, title, desc]) => (
                  <button
                    key={alg}
                    type="button"
                    disabled={saving}
                    onClick={() => void save({ lb_algorithm: alg })}
                    className={`rounded-lg border p-3 text-left transition ${
                      cfg.lb_algorithm === alg
                        ? "border-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]"
                        : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]"
                    }`}
                  >
                    <div className="text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{title}</div>
                    <div className={`mt-0.5 text-[11px] ${noteCls}`}>{desc}</div>
                  </button>
                ))}
              </div>

              {/* Add Backend Server */}
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex-1 min-w-[200px]">
                  <span className={labelCls}>Backend Address (host:port)</span>
                  <input
                    value={beAddr}
                    onChange={(e) => setBeAddr(e.target.value)}
                    placeholder="e.g. 127.0.0.1:3001"
                    className={`${inputCls} font-mono`}
                  />
                </label>
                <label className="w-24">
                  <span className={labelCls}>Weight</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={beWeight}
                    onChange={(e) => setBeWeight(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </label>
                <label className="flex items-center gap-1.5 pb-2 text-[12.5px] text-[var(--ds-gray-1000)]">
                  <input type="checkbox" checked={beBackup} onChange={(e) => setBeBackup(e.target.checked)} />
                  Backup
                </label>
                <button
                  type="button"
                  disabled={saving || !beAddr.trim()}
                  className={btnPrimary}
                  onClick={() => {
                    const next: JetGateBackend[] = [
                      ...(cfg.lb_backends || []),
                      {
                        address: beAddr.trim(),
                        weight: Math.max(1, parseInt(beWeight || "1", 10) || 1),
                        max_fails: 3,
                        fail_timeout: 30,
                        backup: beBackup,
                      },
                    ];
                    setBeAddr("");
                    setBeWeight("1");
                    setBeBackup(false);
                    void save({ lb_enabled: true, lb_backends: next });
                  }}
                >
                  <Plus size={13} /> Add Backend
                </button>
              </div>

              {/* Backend List */}
              <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
                {(cfg.lb_backends || []).length === 0 ? (
                  <div className={`p-3.5 text-[12.5px] ${noteCls}`}>No load balancer backends added yet. Add 1 or more <span className="font-mono">host:port</span> backends above.</div>
                ) : (
                  cfg.lb_backends.map((b, i) => (
                    <div key={`${b.address}-${i}`} className="flex items-center justify-between px-3.5 py-2.5 text-[12.5px]">
                      <div className="flex items-center gap-2 font-mono text-[var(--ds-gray-1000)]">
                        <span>{b.address}</span>
                        <Badge tone="slate">weight={b.weight}</Badge>
                        {b.backup && <Badge tone="amber">backup</Badge>}
                      </div>
                      <button
                        type="button"
                        className={btnDanger}
                        onClick={() => void save({ lb_backends: cfg.lb_backends.filter((_, idx) => idx !== i) })}
                      >
                        <Trash2 size={12} /> Remove
                      </button>
                    </div>
                  ))
                )}
              </div>

              {cfg.apps_summary && (
                <div>
                  <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">Live JetGate Upstream Health</div>
                  <pre className="max-h-40 overflow-auto rounded-lg border border-white/10 bg-[#0a0a0c] p-3 font-mono text-[11.5px] text-emerald-300">
                    {cfg.apps_summary}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: CERTIFICATE MANAGER */}
          {tab === "certs" && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">TLS &amp; Transport</div>
                  <div className="mt-1 text-[14px] font-bold text-emerald-500">TLS 1.3 · HTTP/2 · HTTP/3</div>
                </div>
                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">Certificate Engine</div>
                  <div className="mt-1 text-[14px] font-bold text-[var(--ds-gray-1000)]">JetGate + Auto-SSL</div>
                </div>
                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">Zero-Loss Reloads</div>
                  <div className="mt-1 text-[14px] font-bold text-emerald-500">● Active</div>
                </div>
              </div>

              <div>
                <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">
                  Live JetGate Certificate Manager Output
                </div>
                <pre className="max-h-44 overflow-auto rounded-lg border border-white/10 bg-[#0a0a0c] p-3 font-mono text-[11.5px] text-emerald-300">
                  {cfg.cert_summary || "No certificate details reported yet (ensure HTTPS / SSL is issued for this domain in SSL Certificates)."}
                </pre>
              </div>

              {cfg.rules_summary && (
                <div>
                  <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">
                    Active OWASP CRS Ruleset
                  </div>
                  <pre className="max-h-32 overflow-auto rounded-lg border border-white/10 bg-[#0a0a0c] p-3 font-mono text-[11.5px] text-sky-300">
                    {cfg.rules_summary}
                  </pre>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
