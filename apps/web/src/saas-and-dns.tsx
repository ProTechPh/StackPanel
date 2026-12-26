import { confirmDialog } from "./confirm-dialog";
// SPDX-License-Identifier: AGPL-3.0-only
// Cloudflare for SaaS (100 Free Customer Custom Hostnames over CGNAT)
// + External DNS API Backend (Cloudflare DNS & deSEC) UI — Vercel Geist style.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Cloud, Copy, ExternalLink, Globe, Plus, RefreshCw, Shield, Sparkles, Trash2 } from "lucide-react";
import {
  api,
  type CFCustomHostname,
  type CFSaaSConfig,
  type EasyConnectDetect,
  type ExternalDNSConfig,
  type ExternalDNSProvider,
  type PanelRole,
} from "./api";
import { Badge, Spinner, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

/* ===================================================================== */
/* 1. Cloudflare for SaaS (100 Free Customer Custom Domains)             */
/* ===================================================================== */

export function CFSaaSPanel({ demo, role }: { demo: boolean; role: PanelRole }) {
  const isAdmin = role === "super_admin";
  const [cfg, setCfg] = useState<CFSaaSConfig | null>(null);
  const [hostnames, setHostnames] = useState<CFCustomHostname[]>([]);
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [zoneId, setZoneId] = useState("");
  const [fallbackOrigin, setFallbackOrigin] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [newHost, setNewHost] = useState("");
  const [copiedKey, setCopiedKey] = useState("");
  const [easyFor, setEasyFor] = useState<string>("");
  const [detectMap, setDetectMap] = useState<Record<string, EasyConnectDetect>>({});
  const [cfOneTimeToken, setCfOneTimeToken] = useState("");

  const load = useCallback(async () => {
    if (demo) {
      setCfg({
        enabled: true,
        zone_id: "demo-zone-id",
        fallback_origin: "tunnel.myhost.app",
        token_configured: true,
        token_masked: "cf_dem••••••••1234",
      });
      setHostnames([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const c = (await api.cfSaaSConfig()).data;
      setCfg(c);
      setEnabled(c.enabled);
      setZoneId(c.zone_id);
      setFallbackOrigin(c.fallback_origin);
      if (c.enabled) {
        const list = await api.cfSaaSHostnames();
        setHostnames(Array.isArray(list.data) ? list.data : []);
      } else {
        setHostnames([]);
      }
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) {
      setMsg({ kind: "err", text: "Demo mode — sign in on a real install to save." });
      return;
    }
    setBusy("save");
    setMsg(null);
    try {
      const res = await api.updateCFSaaSConfig({
        enabled,
        zone_id: zoneId.trim(),
        fallback_origin: fallbackOrigin.trim().toLowerCase(),
        ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
      });
      setCfg(res.data);
      setApiToken("");
      setMsg({ kind: "ok", text: "Cloudflare for SaaS settings saved." });
      if (res.data.enabled) void load();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  const addHost = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("add");
    setMsg(null);
    try {
      const res = await api.addCFSaaSHostname(newHost.trim().toLowerCase());
      setHostnames((prev) => [res.data, ...prev]);
      setNewHost("");
      setMsg({
        kind: "ok",
        text: `Registered ${res.data.hostname} — add the CNAME & TXT records below at your registrar.`,
      });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  const removeHost = async (id: string, hostname: string) => {
    if (demo || !await confirmDialog(`Remove custom hostname ${hostname} from Cloudflare for SaaS?`)) return;
    setBusy(`del-${id}`);
    setMsg(null);
    try {
      await api.deleteCFSaaSHostname(id);
      setHostnames((prev) => prev.filter((h) => h.id !== id));
      setMsg({ kind: "ok", text: `Removed ${hostname}.` });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  const copy = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(""), 1600);
    } catch {
      /* ignore */
    }
  };

  const runDetect = async (h: CFCustomHostname) => {
    setEasyFor(h.id);
    if (demo) {
      setDetectMap((m) => ({
        ...m,
        [h.id]: {
          domain: h.hostname,
          root_domain: h.hostname,
          provider: "cloudflare",
          provider_name: "Cloudflare",
          auto_supported: true,
          domain_connect_available: true,
          nameservers: ["aria.ns.cloudflare.com", "brett.ns.cloudflare.com"],
          dashboard_url: "https://dash.cloudflare.com/",
          token_url: "https://dash.cloudflare.com/profile/api-tokens",
          ips_resolved: [],
        },
      }));
      return;
    }
    setBusy(`detect-${h.id}`);
    setMsg(null);
    try {
      const res = await api.easyConnectDetect(h.hostname);
      setDetectMap((m) => ({ ...m, [h.id]: res.data }));
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  const autoConfigureCF = async (h: CFCustomHostname) => {
    if (!cfOneTimeToken.trim()) return;
    setBusy(`auto-${h.id}`);
    setMsg(null);
    try {
      const res = await api.easyConnectCloudflare({
        domain: h.hostname,
        api_token: cfOneTimeToken.trim(),
        cname_target: h.cname_target,
        txt_name: h.verify_txt_name || h.ssl_txt_name,
        txt_value: h.verify_txt_value || h.ssl_txt_value,
      });
      setCfOneTimeToken("");
      setMsg({
        kind: "ok",
        text: `Auto-configured ${res.data.records_written} DNS record(s) in Cloudflare zone ${res.data.zone}. SSL will activate shortly.`,
      });
      void runDetect(h);
      void load();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  };

  return (
    <section className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              <Globe size={16} strokeWidth={1.75} />
              Cloudflare for SaaS — Customer Custom Domains (100 Free)
            </h3>
            <Badge tone={cfg?.enabled ? "green" : "slate"}>
              {cfg?.enabled ? "Active" : "Not configured"}
            </Badge>
          </div>
          <p className={`mt-1 max-w-[720px] ${noteCls}`}>
            Let customers and resellers connect their own domains with a single{" "}
            <code>CNAME</code> record — no Cloudflare account or nameserver change needed, with
            automatic SSL straight to this CGNAT server.
          </p>
        </div>
        <button type="button" className={btnGhost} disabled={loading || !!busy} onClick={() => void load()}>
          <RefreshCw size={13} strokeWidth={1.75} />
          Refresh
        </button>
      </div>

      {msg && (
        <p
          role={msg.kind === "err" ? "alert" : "status"}
          className={`rounded-md border px-3.5 py-2.5 text-[13px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {msg.text}
        </p>
      )}

      {isAdmin && (
        <form
          onSubmit={saveConfig}
          className="space-y-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className={labelCls}>Cloudflare Zone ID</span>
              <input
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                placeholder="32-char Zone ID"
                className={`${inputCls} font-mono`}
              />
            </label>
            <label className="block">
              <span className={labelCls}>Fallback origin (Tunnel hostname)</span>
              <input
                value={fallbackOrigin}
                onChange={(e) => setFallbackOrigin(e.target.value)}
                placeholder="tunnel.myhost.app"
                className={`${inputCls} font-mono`}
              />
            </label>
            <label className="block">
              <span className={labelCls}>
                API Token {cfg?.token_configured ? `(${cfg.token_masked})` : ""}
              </span>
              <input
                type="password"
                autoComplete="off"
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                placeholder={cfg?.token_configured ? "Leave blank to keep saved" : "SSL & Certificates:Edit"}
                className={`${inputCls} font-mono`}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--ds-gray-1000)]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enable Cloudflare for SaaS custom hostnames
            </label>
            <button type="submit" className={btnPrimary} disabled={busy === "save"}>
              {busy === "save" ? "Saving…" : "Save SaaS config"}
            </button>
          </div>
        </form>
      )}

      {cfg?.enabled ? (
        <div className="space-y-3">
          <form onSubmit={addHost} className="flex flex-wrap items-end gap-2">
            <label className="min-w-[240px] flex-1">
              <span className={labelCls}>Connect a custom domain</span>
              <input
                required
                value={newHost}
                onChange={(e) => setNewHost(e.target.value)}
                placeholder="shop.clientdomain.com"
                className={`${inputCls} font-mono`}
              />
            </label>
            <button type="submit" className={btnPrimary} disabled={busy === "add"}>
              {busy === "add" ? <Spinner /> : <Plus size={14} strokeWidth={2} />}
              {busy === "add" ? "Registering…" : "Add custom domain"}
            </button>
          </form>

          {hostnames.length > 0 ? (
            <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
              {hostnames.map((h) => (
                <div key={h.id} className="space-y-2 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">
                      {h.hostname}
                    </span>
                    <Badge tone={h.status === "active" ? "green" : "amber"}>
                      {h.status || "pending"}
                    </Badge>
                    <Badge tone={h.ssl_status === "active" ? "green" : "slate"}>
                      SSL: {h.ssl_status || "pending"}
                    </Badge>
                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={busy === `detect-${h.id}`}
                        onClick={() => void runDetect(h)}
                      >
                        {busy === `detect-${h.id}` ? <Spinner /> : <Sparkles size={12} strokeWidth={1.75} />}
                        Easy Connect
                      </button>
                      <button
                        type="button"
                        className={btnDanger}
                        disabled={busy === `del-${h.id}`}
                        onClick={() => void removeHost(h.id, h.hostname)}
                      >
                        <Trash2 size={12} strokeWidth={1.75} />
                        Remove
                      </button>
                    </div>
                  </div>
                  {easyFor === h.id && detectMap[h.id] && (
                    <div className="space-y-2.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3 text-[12.5px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[var(--ds-gray-1000)]">
                          Detected DNS: {detectMap[h.id].provider_name}
                        </span>
                        {detectMap[h.id].cname_resolved ? (
                          <Badge tone="green">CNAME → {detectMap[h.id].cname_resolved}</Badge>
                        ) : (
                          <Badge tone="amber">DNS not pointed yet</Badge>
                        )}
                        {detectMap[h.id].dashboard_url && (
                          <a
                            href={detectMap[h.id].dashboard_url}
                            target="_blank"
                            rel="noreferrer"
                            className={`${btnGhost} ml-auto`}
                          >
                            Open {detectMap[h.id].provider_name} <ExternalLink size={11} strokeWidth={1.75} />
                          </a>
                        )}
                      </div>
                      {detectMap[h.id].auto_supported ? (
                        <div className="flex flex-wrap items-end gap-2">
                          <label className="min-w-[220px] flex-1">
                            <span className="mb-1 flex items-center justify-between text-[11.5px] font-medium text-[var(--ds-gray-900)]">
                              <span>One-time Cloudflare API Token (Zone:DNS:Edit — never saved)</span>
                              {detectMap[h.id].token_url && (
                                <a
                                  href={detectMap[h.id].token_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[var(--ds-blue-700)] hover:underline dark:text-[var(--ds-blue-900)]"
                                >
                                  Create token ↗
                                </a>
                              )}
                            </span>
                            <input
                              type="password"
                              autoComplete="off"
                              value={cfOneTimeToken}
                              onChange={(e) => setCfOneTimeToken(e.target.value)}
                              placeholder="Paste one-time Cloudflare token…"
                              className={`${inputCls} font-mono text-[12.5px]`}
                            />
                          </label>
                          <button
                            type="button"
                            className={btnPrimary}
                            disabled={busy === `auto-${h.id}` || !cfOneTimeToken.trim()}
                            onClick={() => void autoConfigureCF(h)}
                          >
                            {busy === `auto-${h.id}` ? <Spinner /> : <Sparkles size={13} strokeWidth={1.75} />}
                            {busy === `auto-${h.id}` ? "Configuring…" : "Auto-Configure DNS"}
                          </button>
                        </div>
                      ) : (
                        <p className={noteCls}>
                          Copy the CNAME and TXT records below into {detectMap[h.id].provider_name},
                          then click <strong>Easy Connect</strong> again to verify live propagation.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="grid gap-1.5 font-mono text-[11.5px] text-[var(--ds-gray-900)]">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="slate">CNAME</Badge>
                      <span>{h.hostname}</span>
                      <span>→</span>
                      <span className="text-[var(--ds-gray-1000)]">{h.cname_target}</span>
                      <button
                        type="button"
                        className="ml-auto inline-flex items-center gap-1 text-[11px] hover:text-[var(--ds-gray-1000)]"
                        onClick={() => void copy(`cn-${h.id}`, h.cname_target)}
                      >
                        {copiedKey === `cn-${h.id}` ? <Check size={11} /> : <Copy size={11} />}
                        {copiedKey === `cn-${h.id}` ? "Copied" : "Copy target"}
                      </button>
                    </div>
                    {h.verify_txt_name && h.verify_txt_value && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="slate">TXT</Badge>
                        <span className="truncate">{h.verify_txt_name}</span>
                        <span>=</span>
                        <span className="truncate text-[var(--ds-gray-1000)]">{h.verify_txt_value}</span>
                        <button
                          type="button"
                          className="ml-auto inline-flex items-center gap-1 text-[11px] hover:text-[var(--ds-gray-1000)]"
                          onClick={() => void copy(`txt-${h.id}`, h.verify_txt_value || "")}
                        >
                          {copiedKey === `txt-${h.id}` ? <Check size={11} /> : <Copy size={11} />}
                          {copiedKey === `txt-${h.id}` ? "Copied" : "Copy value"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className={noteCls}>
              No custom hostnames registered yet. Add a client&apos;s domain above to generate
              their CNAME + SSL verification records.
            </p>
          )}
        </div>
      ) : (
        !isAdmin && (
          <p className={noteCls}>
            Ask your server administrator to enable Cloudflare for SaaS to connect custom domains
            with a single CNAME record.
          </p>
        )
      )}
    </section>
  );
}

/* ===================================================================== */
/* 2. External DNS API Backend Switcher (Cloudflare DNS & deSEC)         */
/* ===================================================================== */

export function ExternalDNSProviderCard({
  demo,
  role,
  onProviderChange,
}: {
  demo: boolean;
  role: PanelRole;
  onProviderChange?: (cfg: ExternalDNSConfig) => void;
}) {
  const isAdmin = role === "super_admin";
  const [cfg, setCfg] = useState<ExternalDNSConfig | null>(null);
  const [provider, setProvider] = useState<ExternalDNSProvider>("local");
  const [apiToken, setApiToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (demo) {
      const d: ExternalDNSConfig = {
        provider: "local",
        token_configured: false,
        token_masked: "",
        account_id: "",
        nameservers: ["Local BIND9 (port 53)"],
        dnssec_auto: false,
      };
      setCfg(d);
      onProviderChange?.(d);
      return;
    }
    api
      .dnsProvider()
      .then((r) => {
        setCfg(r.data);
        setProvider(r.data.provider);
        setAccountId(r.data.account_id);
        onProviderChange?.(r.data);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.updateDNSProvider({
        provider,
        ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
        account_id: accountId.trim(),
      });
      setCfg(res.data);
      setApiToken("");
      onProviderChange?.(res.data);
      setMsg({ kind: "ok", text: `DNS backend switched to ${res.data.provider}.` });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              <Cloud size={16} strokeWidth={1.75} />
              DNS Backend Provider (CGNAT-Ready)
            </h3>
            <Badge tone={cfg?.provider === "local" ? "slate" : "green"}>
              {cfg?.provider === "desec"
                ? "deSEC API (Free + Auto DNSSEC)"
                : cfg?.provider === "cloudflare"
                  ? "Cloudflare DNS API (Free)"
                  : "Local BIND9 (Port 53)"}
            </Badge>
          </div>
          <p className={`mt-1 max-w-[720px] ${noteCls}`}>
            Behind CGNAT? Switch from Local BIND9 to <strong>Cloudflare DNS</strong> or{" "}
            <strong>deSEC</strong> so customer zones and records sync publicly over HTTPS (port 443)
            with real global nameservers.
          </p>
        </div>
        {cfg && (
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11.5px] text-[var(--ds-gray-900)]">
            {cfg.nameservers.map((ns) => (
              <span
                key={ns}
                className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2 py-1"
              >
                {ns}
              </span>
            ))}
          </div>
        )}
      </div>

      {msg && (
        <p
          role={msg.kind === "err" ? "alert" : "status"}
          className={`rounded-md border px-3.5 py-2.5 text-[13px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {msg.text}
        </p>
      )}

      {isAdmin && (
        <form onSubmit={save} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                {
                  id: "local",
                  title: "Local BIND9",
                  desc: "Authoritative DNS on this server. Requires a public VPS IPv4 with port 53 open.",
                },
                {
                  id: "cloudflare",
                  title: "Cloudflare DNS (Free)",
                  desc: "Sync zones & records over HTTPS to Cloudflare's global Anycast DNS. Works behind CGNAT.",
                },
                {
                  id: "desec",
                  title: "deSEC (100% Free)",
                  desc: "Open-source public DNS (ns1.desec.io / ns2.desec.org) with automatic DNSSEC. Works behind CGNAT.",
                },
              ] as const
            ).map((opt) => {
              const active = provider === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setProvider(opt.id)}
                  className={`flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors ${
                    active
                      ? "border-[var(--ds-gray-1000)] bg-[var(--ds-gray-100)]"
                      : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] hover:border-[var(--ds-gray-500)]"
                  }`}
                >
                  <span className="flex w-full items-center justify-between text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">
                    {opt.title}
                    {active && <Check size={14} strokeWidth={2} />}
                  </span>
                  <span className="text-[12px] leading-relaxed text-[var(--ds-gray-900)]">
                    {opt.desc}
                  </span>
                </button>
              );
            })}
          </div>

          {provider !== "local" && (
            <div className="grid gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4 sm:grid-cols-2">
              <label className="block">
                <span className={labelCls}>
                  {provider === "desec" ? "deSEC API Token" : "Cloudflare API Token (Zone:DNS:Edit)"}
                  {cfg?.token_configured ? ` — saved (${cfg.token_masked})` : ""}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder={cfg?.token_configured ? "Leave blank to keep saved token" : "Paste API token"}
                  className={`${inputCls} font-mono`}
                />
              </label>
              {provider === "cloudflare" ? (
                <label className="block">
                  <span className={labelCls}>Cloudflare Account ID (optional, for auto-creating zones)</span>
                  <input
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="32-char Account ID"
                    className={`${inputCls} font-mono`}
                  />
                </label>
              ) : (
                <div className="flex items-center gap-2 self-end rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 py-2 text-[12px] text-[var(--ds-gray-900)]">
                  <Shield size={14} strokeWidth={1.75} className="shrink-0 text-[var(--ds-green-700)]" />
                  <span>deSEC enables DNSSEC automatically on every synced zone.</span>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button type="submit" className={btnPrimary} disabled={saving}>
              {saving ? "Saving…" : "Save DNS provider"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
