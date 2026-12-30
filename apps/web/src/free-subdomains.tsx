// SPDX-License-Identifier: AGPL-3.0-only
// Hybrid Free Subdomain feature (Vercel-style *.base_domain + zero-config sslip.io/nip.io).
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Check, Copy, Globe, RefreshCw, Sparkles } from "lucide-react";
import {
  api,
  type FreeSubdomainCheck,
  type FreeSubdomainConfig,
  type FreeSubdomainProvider,
  type PanelRole,
} from "./api";
import { Badge, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

const ADJECTIVES = [
  "swift", "bright", "crisp", "nova", "lunar", "cedar", "amber", "nordic",
  "rapid", "solid", "quiet", "vivid", "prime", "clear", "cobalt", "mint",
];
const NOUNS = [
  "cloud", "stack", "pulse", "forge", "studio", "craft", "haven", "spark",
  "harbor", "ridge", "orbit", "delta", "prism", "atlas", "beacon", "vertex",
];

function randomSlug(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${adj}-${noun}-${num}`;
}

export function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 63);
}

const DEMO_CONFIG: FreeSubdomainConfig = {
  enabled: true,
  provider: "sslip",
  base_domain: "",
  suffix: "203-0-113-10.sslip.io",
  max_per_user: 3,
  allow_customers: true,
  reserved: [],
  server_ip: "203.0.113.10",
  used_by_user: 0,
  allowed_for_user: true,
};

export function useFreeSubdomainConfig(demo: boolean) {
  const [config, setConfig] = useState<FreeSubdomainConfig | null>(demo ? DEMO_CONFIG : null);
  const [loading, setLoading] = useState(!demo);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    if (demo) {
      setConfig(DEMO_CONFIG);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await api.freeSubdomains();
      setConfig(res.data);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { config, setConfig, loading, error, reload };
}

/* ===================================================================== */
/* 1. Domain input with Custom Domain / Free Subdomain toggle (Add Site) */
/* ===================================================================== */

export function DomainModeField({
  demo,
  domain,
  onDomainChange,
  onSuggestSsl,
}: {
  demo: boolean;
  domain: string;
  onDomainChange: (domain: string) => void;
  onSuggestSsl?: (ssl: boolean) => void;
}) {
  const { config } = useFreeSubdomainConfig(demo);
  const [mode, setMode] = useState<"custom" | "free">("custom");
  const [slug, setSlug] = useState("");
  const [selectedOption, setSelectedOption] = useState<string>("");
  const [check, setCheck] = useState<FreeSubdomainCheck | null>(null);
  const [checking, setChecking] = useState(false);

  const canUseFree = !!config?.allowed_for_user && !!config.suffix;
  const dashedIp = (config?.server_ip ?? "127.0.0.1").replace(/[.:]/g, "-");
  const customDomains: string[] =
    config?.base_domains && config.base_domains.length > 0
      ? config.base_domains
      : config?.base_domain
        ? [config.base_domain]
        : [];

  const providerOptions: { key: string; id: FreeSubdomainProvider; suffix: string; baseDomain?: string }[] =
    config?.provider === "custom" && customDomains.length > 0
      ? customDomains.map((d) => ({ key: `custom:${d}`, id: "custom" as const, suffix: d, baseDomain: d }))
      : [
          ...customDomains.map((d) => ({ key: `custom:${d}`, id: "custom" as const, suffix: d, baseDomain: d })),
          { key: "sslip", id: "sslip", suffix: `${dashedIp}.sslip.io` },
          { key: "nip", id: "nip", suffix: `${dashedIp}.nip.io` },
          { key: "traefik", id: "traefik", suffix: `${dashedIp}.traefik.me` },
          { key: "lvh", id: "lvh", suffix: "lvh.me" },
        ];

  const defaultOpt =
    providerOptions.find((o) => o.id === config?.provider) ?? providerOptions[0];
  const currentOpt =
    providerOptions.find((o) => o.key === selectedOption) ?? defaultOpt;
  const activeProvider: FreeSubdomainProvider = currentOpt?.id ?? config?.provider ?? "sslip";
  const activeSuffix = currentOpt?.suffix ?? config?.suffix ?? "";
  const activeBaseDomain = currentOpt?.baseDomain;
  const isLocalOnly = activeProvider === "lvh" || (!!config?.is_private_ip && activeProvider !== "custom");

  // Keep parent `form.domain` synced when editing in free-subdomain mode
  useEffect(() => {
    if (mode !== "free" || !activeSuffix) return;
    const clean = sanitizeSlug(slug).replace(/-+$/, "");
    onDomainChange(clean ? `${clean}.${activeSuffix}` : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, slug, activeSuffix]);

  // Debounced availability check
  useEffect(() => {
    if (mode !== "free" || !activeSuffix) {
      setCheck(null);
      return;
    }
    const clean = sanitizeSlug(slug).replace(/-+$/, "");
    if (!clean) {
      setCheck(null);
      return;
    }
    if (demo) {
      setCheck({ available: true, domain: `${clean}.${activeSuffix}`, reason: "" });
      return;
    }
    let alive = true;
    setChecking(true);
    const id = window.setTimeout(() => {
      api
        .checkFreeSubdomain(clean, activeProvider, activeBaseDomain)
        .then((r) => {
          if (alive) setCheck(r.data);
        })
        .catch(() => {
          if (alive) setCheck(null);
        })
        .finally(() => {
          if (alive) setChecking(false);
        });
    }, 280);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [mode, slug, activeSuffix, activeProvider, activeBaseDomain, demo]);

  const switchMode = (next: "custom" | "free") => {
    setMode(next);
    if (next === "free") {
      if (!slug) {
        const generated = randomSlug();
        setSlug(generated);
        if (activeSuffix) onDomainChange(`${generated}.${activeSuffix}`);
      }
      if (isLocalOnly) {
        onSuggestSsl?.(false);
      }
    } else if (next === "custom") {
      onDomainChange("");
    }
  };

  const changeOption = (nextKey: string) => {
    setSelectedOption(nextKey);
    const opt = providerOptions.find((o) => o.key === nextKey);
    if (opt && (opt.id === "lvh" || (config?.is_private_ip && opt.id !== "custom"))) {
      onSuggestSsl?.(false);
    }
  };

  return (
    <div className="sm:col-span-2 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`${labelCls} mb-0`}>Domain</span>
        {canUseFree && (
          <div
            className="inline-flex rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-0.5"
            role="tablist"
            aria-label="Domain source"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "custom"}
              onClick={() => switchMode("custom")}
              className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                mode === "custom"
                  ? "bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)] shadow-[var(--ds-shadow-small)]"
                  : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
              }`}
            >
              Custom domain
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "free"}
              onClick={() => switchMode("free")}
              className={`inline-flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                mode === "free"
                  ? "bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)] shadow-[var(--ds-shadow-small)]"
                  : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
              }`}
            >
              <Sparkles size={12} strokeWidth={1.75} />
              Free subdomain
            </button>
          </div>
        )}
      </div>

      {mode === "custom" ? (
        <div>
          <input
            required
            value={domain}
            onChange={(e) => onDomainChange(e.target.value)}
            placeholder="example.com"
            className={`${inputCls} text-[14.5px] font-medium`}
            autoFocus
          />
          <span className={`mt-1 block ${noteCls}`}>
            Point the domain&apos;s DNS A record at this server (or the IP you pick below) for SSL.
          </span>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-stretch gap-2">
            <div className="flex min-w-0 flex-1 items-center overflow-hidden rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] focus-within:border-[var(--ds-gray-1000)]">
              <input
                required
                value={slug}
                onChange={(e) => setSlug(sanitizeSlug(e.target.value))}
                placeholder="my-awesome-site"
                aria-label="Free subdomain slug"
                className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-[13.5px] text-[var(--ds-gray-1000)] outline-none placeholder:text-[var(--ds-gray-700)]"
                autoFocus
              />
              <select
                aria-label="Free domain provider"
                value={currentOpt?.key ?? ""}
                onChange={(e) => changeOption(e.target.value)}
                className="shrink-0 cursor-pointer border-l border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 font-mono text-[12.5px] text-[var(--ds-gray-1000)] outline-none hover:bg-[var(--ds-gray-100)]"
              >
                {providerOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    .{opt.suffix}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setSlug(randomSlug())}
              title="Generate a random subdomain name"
            >
              <RefreshCw size={13} strokeWidth={1.75} />
              Random
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            {checking ? (
              <span className="text-[var(--ds-gray-900)]">Checking availability…</span>
            ) : check ? (
              check.available ? (
                <Badge tone="green">
                  <Check size={11} strokeWidth={2.2} /> Available · {check.domain}
                </Badge>
              ) : (
                <Badge tone="red">{check.reason || "Unavailable"}</Badge>
              )
            ) : null}
            <span className="text-[var(--ds-gray-900)]">
              {activeProvider === "custom"
                ? "Instant wildcard subdomain — no external DNS setup needed."
                : activeProvider === "lvh"
                  ? "Clean local domain resolving to 127.0.0.1 (no IP in URL)."
                  : `Zero-config ${activeProvider === "traefik" ? "traefik.me" : `${activeProvider}.io`} preview domain pointing to ${config?.server_ip}.`}
              {config && config.max_per_user > 0
                ? ` (${config.used_by_user}/${config.max_per_user} used)`
                : ""}
            </span>
          </div>
          {isLocalOnly && (
            <p className="rounded-md border border-amber-500/25 bg-[var(--ds-amber-100)] px-3 py-2 text-[12px] text-[var(--ds-amber-900)]">
              {activeProvider === "lvh"
                ? "lvh.me resolves to 127.0.0.1 for local testing — SSL is turned off automatically."
                : `Private/local IP (${config?.server_ip}) detected — Let's Encrypt cannot reach local/WSL IPs over port 80, so SSL has been turned off automatically for local testing.`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ===================================================================== */
/* 2. Admin Settings Panel (Domains -> Free Subdomains)                  */
/* ===================================================================== */

export function FreeSubdomainsPanel({
  demo,
  role,
  go,
}: {
  demo: boolean;
  role: PanelRole;
  go: (page: string) => void;
}) {
  const { config, setConfig, loading, error, reload } = useFreeSubdomainConfig(demo);
  const [enabled, setEnabled] = useState(true);
  const [provider, setProvider] = useState<FreeSubdomainProvider>("sslip");
  const [baseDomain, setBaseDomain] = useState("");
  const [maxPerUser, setMaxPerUser] = useState("3");
  const [allowCustomers, setAllowCustomers] = useState(true);
  const [reservedText, setReservedText] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!config) return;
    setEnabled(config.enabled);
    setProvider(config.provider);
    const list =
      config.base_domains && config.base_domains.length > 0
        ? config.base_domains
        : config.base_domain
          ? [config.base_domain]
          : [];
    setBaseDomain(list.join(", "));
    setMaxPerUser(String(config.max_per_user));
    setAllowCustomers(config.allow_customers);
    setReservedText((config.reserved ?? []).join(", "));
  }, [config]);

  const isAdmin = role === "super_admin";

  const parsedCustomDomains = baseDomain
    .split(/[,\n;\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^\*\./, ""))
    .filter(Boolean);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) {
      setStatus({ kind: "err", text: "Demo mode — sign in on a real install to save settings." });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const res = await api.updateFreeSubdomains({
        enabled,
        provider,
        base_domain: parsedCustomDomains[0] ?? "",
        base_domains: parsedCustomDomains,
        max_per_user: Math.max(0, parseInt(maxPerUser, 10) || 0),
        allow_customers: allowCustomers,
        reserved: reservedText
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      });
      setConfig(res.data);
      setStatus({ kind: "ok", text: "Free subdomain settings saved." });
    } catch (err) {
      setStatus({ kind: "err", text: errText(err) });
    } finally {
      setSaving(false);
    }
  };

  const previewSuffix =
    provider === "custom"
      ? parsedCustomDomains[0] || "sites.yourdomain.com"
      : provider === "lvh"
        ? "lvh.me"
        : provider === "traefik"
          ? `${(config?.server_ip ?? "203.0.113.10").replace(/\./g, "-")}.traefik.me`
          : `${(config?.server_ip ?? "203.0.113.10").replace(/\./g, "-")}.${provider}.io`;

  const serverCnameHost = (() => {
    const h = typeof window !== "undefined" ? window.location.hostname : "";
    const parts = h.split(".");
    if (parts.length >= 3 && (parts[0] === "panel" || parts[0] === "users" || parts[0] === "app")) {
      return `server.${parts.slice(1).join(".")}`;
    }
    return h && h !== "localhost" && h !== "127.0.0.1" ? h : "server.yourdomain.com";
  })();
  const dnsRecord = `*.${previewSuffix}  CNAME  ${serverCnameHost} (Proxied)`;

  const copyDns = async () => {
    try {
      await navigator.clipboard.writeText(dnsRecord);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-lg border border-red-500/25 bg-[var(--ds-red-100)] px-4 py-3 text-[13px] text-[var(--ds-red-900)]">
          Could not load free subdomain settings: {error}
          <button type="button" className={`${btnGhost} ml-3`} onClick={() => void reload()}>
            Retry
          </button>
        </div>
      )}
      {status && (
        <p
          role="status"
          className={`rounded-lg border px-4 py-3 text-[13px] font-medium ${
            status.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {status.text}
        </p>
      )}
      {isAdmin && config?.cookie_isolation_warning && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-[var(--ds-amber-100)] px-4 py-3 text-[13px] text-[var(--ds-amber-900)]"
        >
          <AlertTriangle size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          <span>{config.cookie_isolation_warning}</span>
        </div>
      )}

      {/* Overview / live preview card */}
      <section className={`${card} p-5`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
                Instant Free Subdomains
              </h3>
              <Badge tone={enabled ? "green" : "slate"}>{enabled ? "Enabled" : "Disabled"}</Badge>
            </div>
            <p className={`mt-1 max-w-[680px] ${noteCls}`}>
              Let users launch websites immediately without buying a domain — just like{" "}
              <code>*.vercel.app</code>. Works zero-config via <code>sslip.io</code> or with your
              own wildcard base domain.
            </p>
          </div>
          <button type="button" className={btnPrimary} onClick={() => go("websites:add")}>
            <Globe size={14} strokeWidth={1.75} />
            Create site with free subdomain
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3.5 py-2.5 text-[12.5px]">
          <span className="font-medium text-[var(--ds-gray-900)]">
            {provider === "custom" && parsedCustomDomains.length > 1 ? "Available Free Domains:" : "Preview URL:"}
          </span>
          {provider === "custom" && parsedCustomDomains.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              {parsedCustomDomains.map((d) => (
                <code
                  key={d}
                  className="rounded border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2 py-0.5 font-mono text-[12px] text-[var(--ds-gray-1000)]"
                >
                  *.{d}
                </code>
              ))}
            </div>
          ) : (
            <code className="font-mono text-[var(--ds-gray-1000)]">
              https://my-site.{previewSuffix}
            </code>
          )}
          {isAdmin && config && (
            <span className="ml-auto font-mono text-[11.5px] text-[var(--ds-gray-900)]">
              Server IP: {config.server_ip}
            </span>
          )}
        </div>
      </section>

      {isAdmin ? (
        <form onSubmit={save} className={`${card} space-y-5 p-5`}>
          <div>
            <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              Provider configuration
            </h3>
            <p className={noteCls}>
              Choose zero-config preview domains or connect your own wildcard domain for branded,
              rate-limit-free SSL.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                {
                  id: "sslip",
                  title: "sslip.io (Zero-config)",
                  desc: "Free out of the box. Auto-resolves to your server IP with zero DNS setup.",
                },
                {
                  id: "nip",
                  title: "nip.io (Zero-config)",
                  desc: "Alternative public wildcard DNS that resolves embedded IP addresses.",
                },
                {
                  id: "traefik",
                  title: "traefik.me (Zero-config)",
                  desc: "Magic wildcard DNS popular with Docker and reverse-proxy setups.",
                },
                {
                  id: "lvh",
                  title: "lvh.me (Clean local)",
                  desc: "Resolves *.lvh.me to 127.0.0.1 — clean URLs with no IP address for local/WSL dev.",
                },
                {
                  id: "custom",
                  title: "Custom wildcard domain",
                  desc: "Best for production (like *.vercel.app). Point *.yourdomain.com → Server IP.",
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

          {provider === "custom" && (
            <div className="space-y-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4">
              <label className="block">
                <span className={labelCls}>Wildcard base domain(s) (comma-separated)</span>
                <input
                  required
                  value={baseDomain}
                  onChange={(e) => setBaseDomain(e.target.value)}
                  placeholder="sites.yourdomain.com, apps.yourdomain.com"
                  className={`${inputCls} font-mono`}
                />
                <span className={`mt-1 block ${noteCls}`}>
                  Add one or more wildcard domains separated by commas. Customers can pick any of these in Add Website → Free subdomain.
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 py-2 text-[12px]">
                <span className="font-medium text-[var(--ds-gray-900)]">Required DNS record:</span>
                <code className="flex-1 truncate font-mono text-[var(--ds-gray-1000)]">
                  {dnsRecord}
                </code>
                <button type="button" className={btnGhost} onClick={() => void copyDns()}>
                  <Copy size={12} strokeWidth={1.75} />
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>Max free subdomains per customer (0 = unlimited)</span>
              <input
                type="number"
                min={0}
                max={1000}
                value={maxPerUser}
                onChange={(e) => setMaxPerUser(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="block">
              <span className={labelCls}>Extra reserved slugs (comma-separated)</span>
              <input
                value={reservedText}
                onChange={(e) => setReservedText(e.target.value)}
                placeholder="vip, staging, internal"
                className={`${inputCls} font-mono`}
              />
              <span className={`mt-1 block ${noteCls}`}>
                Built-in blocklist already protects admin, panel, mail, api, login, bank, etc.
              </span>
            </label>
          </div>

          <div className="flex flex-wrap gap-5">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--ds-gray-1000)]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enable free subdomains
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--ds-gray-1000)]">
              <input
                type="checkbox"
                checked={allowCustomers}
                onChange={(e) => setAllowCustomers(e.target.checked)}
              />
              Allow customers &amp; resellers to claim free subdomains
            </label>
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--ds-gray-alpha-400)] pt-4">
            <button type="submit" className={btnPrimary} disabled={saving || loading}>
              {saving ? "Saving…" : "Save settings"}
            </button>
          </div>
        </form>
      ) : (
        <section className={`${card} p-5`}>
          <p className={noteCls}>
            {config?.allowed_for_user
              ? `Your account can create up to ${config.max_per_user || "unlimited"} free subdomain${config.max_per_user === 1 ? "" : "s"} under ${(config.base_domains && config.base_domains.length > 0 ? config.base_domains : [config.suffix]).map((d) => `.${d}`).join(", ")} (${config.used_by_user} currently in use).`
              : "Free subdomains are currently disabled by your server administrator."}
          </p>
        </section>
      )}
    </div>
  );
}
