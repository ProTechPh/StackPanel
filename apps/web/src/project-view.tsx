import { confirmDialog } from "./confirm-dialog";
import { LiveFirewallPanel } from "./live-firewall-panel";
import { JetGateShieldCard } from "./jetgate-shield-card";
import { NginxRulesPanel } from "./nginx-rules-panel";
import { MalwareScannerPanel } from "./malware-scanner-panel";
import { SiteCloneCard } from "./site-clone-card";
// SPDX-License-Identifier: AGPL-3.0-only
// Vercel-style Project Overview page for ANY StackPanel project:
//   - Apps & Frameworks (Next.js, Vite/React/Vue, Nuxt, Astro, SvelteKit, Node, Python, Go, Bun, Ruby, Static)
//   - PHP & CMS Websites (WordPress, Laravel, Drupal, Joomla, etc.)

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, ArrowLeft, BarChart3, CheckCircle2, ChevronDown, ChevronRight, Circle,
  Clock, Copy, ExternalLink, Eye, EyeOff, FolderOpen, GitBranch, Globe, KeyRound, Lock, Play, Plus,
  RefreshCw, RotateCcw, Rocket, Settings, Shield, Terminal, Trash2, Webhook, X,
} from "lucide-react";
import { apiRequest } from "./api";

type Rec = Record<string, unknown>;
type Msg = { kind: "ok" | "err"; text: string } | null;

const asRec = (v: unknown): Rec =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {};
const listOf = (raw: unknown, ...keys: string[]): Rec[] => {
  if (Array.isArray(raw)) return raw.map(asRec);
  const r = asRec(raw);
  for (const k of [...keys, "data", "items", "results"]) {
    if (Array.isArray(r[k])) return (r[k] as unknown[]).map(asRec);
  }
  const d = asRec(r.data);
  for (const k of [...keys, "items", "results"]) {
    if (Array.isArray(d[k])) return (d[k] as unknown[]).map(asRec);
  }
  return [];
};
const pick = (r: Rec, ...keys: string[]): string => {
  for (const k of keys) {
    const v = r[k];
    if (typeof v === "string" && v.trim()) return v;
    if (typeof v === "number") return String(v);
  }
  return "";
};
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
const flatten = (raw: unknown): Rec => {
  const r = asRec(raw);
  const d = asRec(r.data);
  const base = Object.keys(d).length ? d : r;
  return { ...asRec(base.fields), ...base };
};
const stripAnsi = (s: string) =>
  s.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, "g"), "");
const errText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

const card = "rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]";
const btnPrimary = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3 text-[12.5px] font-medium text-[var(--ds-background-100)] transition hover:opacity-85 disabled:opacity-45";
const btnGhost = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 text-[12.5px] font-medium text-[var(--ds-gray-1000)] transition hover:bg-[var(--ds-gray-100)] disabled:opacity-45";
const btnDanger = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-red-500/30 bg-[var(--ds-background-100)] px-3 text-[12.5px] font-medium text-red-400 transition hover:bg-red-500/10 disabled:opacity-45";
const inputCls = "w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 py-2 text-[13px] text-[var(--ds-gray-1000)] outline-none placeholder:text-[var(--ds-gray-700)] focus:border-[var(--ds-gray-1000)]";
const labelCls = "mb-1 block text-[12px] font-medium text-[var(--ds-gray-900)]";
const noteCls = "text-[12.5px] leading-relaxed text-[var(--ds-gray-700)]";

function StatusDot({ status }: { status: string }) {
  const s = status.toLowerCase();
  const ok = s === "active" || s === "succeeded" || s === "ready";
  const bad = s === "failed" || s === "error" || s === "suspended";
  const cls = ok ? "bg-emerald-500" : bad ? "bg-red-500" : "bg-amber-500 animate-pulse";
  const label = s === "succeeded" ? "Ready" : s === "active" ? "Ready" : s || "unknown";
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ds-gray-1000)]">
      <span className={`h-2 w-2 rounded-full ${cls}`} />
      <span className="capitalize">{label}</span>
    </span>
  );
}

function fmtWhen(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`;
}

function parseDotEnv(text: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const clean = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    const key = clean.slice(0, eq).trim();
    let value = clean.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) out.push({ key, value });
  }
  return out;
}

export type ProjectTab = "overview" | "deployments" | "analytics" | "domains" | "routing" | "crons" | "logs" | "env" | "settings";
type AnalyticsData = {
  domain?: string;
  range?: string;
  online_now?: number;
  total_requests?: number;
  unique_visitors?: number;
  bounce_rate?: number;
  total_bytes?: number;
  status_2xx?: number;
  status_3xx?: number;
  status_4xx?: number;
  status_5xx?: number;
  series?: { label: string; visitors: number; views: number; bytes: number }[];
  top_paths?: { key: string; count: number }[];
  top_hostnames?: { key: string; count: number }[];
  top_referrers?: { key: string; count: number }[];
  top_ips?: { key: string; count: number }[];
  countries?: { key: string; count: number }[];
  devices?: { key: string; count: number }[];
  browsers?: { key: string; count: number }[];
  os?: { key: string; count: number }[];
  recent?: { ip: string; time: string; method: string; path: string; status: number; bytes: number }[];
};

export function ProjectOverviewPage({ appId, demo, go, onBack, activeTab, onTabChange, onMetaChange }: {
  appId: string;
  demo: boolean;
  go: (p: string) => void;
  onBack: () => void;
  activeTab?: ProjectTab;
  onTabChange?: (t: ProjectTab) => void;
  onMetaChange?: (meta: { name: string; domain: string; kind: "app" | "php"; framework: string }) => void;
}) {
  const [internalTab, setInternalTab] = useState<ProjectTab>("overview");
  const tab = activeTab ?? internalTab;
  const setTab = (next: ProjectTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [kind, setKind] = useState<"app" | "php">("app");
  const [app, setApp] = useState<Rec | null>(null);
  const [deployments, setDeployments] = useState<Rec[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [analyticsRange, setAnalyticsRange] = useState<"24h" | "7d" | "30d" | "all">("7d");
  const [chartMetric, setChartMetric] = useState<"visitors" | "views">("views");
  const [pagesTab, setPagesTab] = useState<"pages" | "hostnames">("pages");
  const [refTab, setRefTab] = useState<"referrers" | "status">("referrers");
  const [geoTab, setGeoTab] = useState<"countries" | "ips">("countries");
  const [devTab, setDevTab] = useState<"devices" | "browsers">("devices");
  const [loading, setLoading] = useState(!demo);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState("");
  const [showSettingsStrip, setShowSettingsStrip] = useState(false);
  const [livePreview, setLivePreview] = useState(true);
  const [previewNonce, setPreviewNonce] = useState(0);

  // Selected build log viewer / PHP logs
  const [selectedDep, setSelectedDep] = useState<Rec | null>(null);
  const [logFilter, setLogFilter] = useState("");
  const [runtimeLogs, setRuntimeLogs] = useState("");

  // Additional domain input + live DNS checker state
  const [newExtraDomain, setNewExtraDomain] = useState("");
  const [dnsChecks, setDnsChecks] = useState<Record<string, {
    loading?: boolean;
    status?: "valid" | "pending" | "proxy_detected" | "invalid";
    provider_name?: string;
    expected_ip?: string;
    ips_resolved?: string[];
    record_type?: string;
    record_name?: string;
    record_value?: string;
    message?: string;
    dashboard_url?: string;
    saas_enabled?: boolean;
    saas_status?: string;
    saas_ssl_status?: string;
    verify_txt_name?: string;
    verify_txt_value?: string;
    ssl_txt_name?: string;
    ssl_txt_value?: string;
  }>>({});
  const [expandedDns, setExpandedDns] = useState<Record<string, boolean>>({});

  // Env vars state (apps only)
  const [envRows, setEnvRows] = useState<{ key: string; value: string }[]>([]);
  const [envLoaded, setEnvLoaded] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");

  // Settings form state
  const [domainInput, setDomainInput] = useState("");
  const [portInput, setPortInput] = useState("");
  const [repoInput, setRepoInput] = useState("");
  const [branchInput, setBranchInput] = useState("main");
  const [buildPresetInput, setBuildPresetInput] = useState("none");
  const [outputDirInput, setOutputDirInput] = useState("");
  const [rootDirInput, setRootDirInput] = useState("");
  const [maintMode, setMaintMode] = useState(false);
  const [maintMsg, setMaintMsg] = useState("We are currently performing scheduled maintenance. Please check back shortly.");

  // Routing & Firewall state (Redirects + Blocked IPs + Layer-7 DDoS Rate Limit)
  const [redirects, setRedirects] = useState<{ from: string; to: string; code: number }[]>([]);
  const [newRedFrom, setNewRedFrom] = useState("");
  const [newRedTo, setNewRedTo] = useState("");
  const [newRedCode, setNewRedCode] = useState<301 | 302>(301);
  const [blockedIPs, setBlockedIPs] = useState<string[]>([]);
  const [newBlockIP, setNewBlockIP] = useState("");
  const [rateLimit, setRateLimit] = useState<"off" | "relaxed" | "normal" | "strict">("off");
  const [phpControlsCache, setPhpControlsCache] = useState<Rec | null>(null);

  // Project Cron Jobs state
  const [crons, setCrons] = useState<{
    id: string; schedule: string; path: string; method: string; enabled: boolean;
    last_run_at?: string; last_status?: number; last_duration_ms?: number; last_error?: string;
  }[]>([]);
  const [cronSched, setCronSched] = useState("0 * * * *");
  const [cronPath, setCronPath] = useState("/api/cron/health");
  const [cronMethod, setCronMethod] = useState<"GET" | "POST">("GET");

  const analyticsReqRef = useRef(0);
  const loadAnalytics = useCallback(async (targetId: string, projectKind: "app" | "php", rng: string) => {
    if (demo || !targetId) return;
    const reqId = ++analyticsReqRef.current;
    try {
      const path = projectKind === "php"
        ? `/api/v1/websites/${encodeURIComponent(targetId)}/analytics?range=${encodeURIComponent(rng)}`
        : `/api/v1/apps/${encodeURIComponent(targetId)}/analytics?range=${encodeURIComponent(rng)}`;
      const res = await apiRequest(path);
      if (analyticsReqRef.current !== reqId) return;
      const data = asRec(asRec(res).data) as AnalyticsData;
      setAnalytics(data);
    } catch {
      if (analyticsReqRef.current === reqId) setAnalytics(null);
    }
  }, [demo]);

  const loadAll = useCallback(async () => {
    if (demo) return;
    try {
      let resolvedKind: "app" | "php" = appId.startsWith("web_") || appId.startsWith("site_") ? "php" : "app";
      let loaded: Rec | null = null;

      if (resolvedKind === "app") {
        try {
          const [aRes, dRes] = await Promise.all([
            apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}`),
            apiRequest(`/api/v1/deployments?app_id=${encodeURIComponent(appId)}`),
          ]);
          loaded = flatten(aRes);
          const deps = listOf(dRes, "deployments", "data").map((raw) => ({ ...asRec(raw.fields), ...raw }));
          setDeployments(deps);
          setSelectedDep((prev) => {
            if (!prev) return deps[0] ?? null;
            const found = deps.find((d) => pick(d, "id") === pick(prev, "id"));
            return found ?? deps[0] ?? null;
          });
        } catch {
          // Fall back to PHP website endpoint
          resolvedKind = "php";
        }
      }

      if (resolvedKind === "php") {
        const wRes = await apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}`);
        loaded = flatten(wRes);
        setDeployments([]);
      }

      setKind(resolvedKind);
      setApp(loaded);
      if (loaded) {
        const dom = pick(loaded, "domain");
        const nm = pick(loaded, "name") || dom || appId;
        const fw = resolvedKind === "php"
          ? (loaded.wordpress ? "WordPress" : `PHP ${pick(loaded, "php_version") || "8.3"}`)
          : (pick(loaded, "framework") || pick(loaded, "runtime") || "app");
        onMetaChange?.({ name: nm, domain: dom, kind: resolvedKind, framework: fw });
        setDomainInput(dom);
        setPortInput(pick(loaded, "port"));
        setRepoInput(pick(loaded, "repo_url"));
        setBranchInput(pick(loaded, "branch") || "main");
        setBuildPresetInput(pick(loaded, "build_preset") || "none");
        setOutputDirInput(pick(loaded, "output_dir"));
        setRootDirInput(pick(loaded, "root_dir"));
        if (resolvedKind === "app") {
          setMaintMode(Boolean(loaded.maintenance_mode));
          if (pick(loaded, "maintenance_msg")) setMaintMsg(pick(loaded, "maintenance_msg"));
          setBlockedIPs(strList(loaded.blocked_ips));
          setRateLimit((pick(loaded, "rate_limit") || "off") as "off" | "relaxed" | "normal" | "strict");
          const rawReds = Array.isArray(loaded.redirects) ? loaded.redirects : [];
          setRedirects(rawReds.map((r) => {
            const o = asRec(r);
            return { from: pick(o, "from"), to: pick(o, "to"), code: Number(o.code) === 302 ? 302 : 301 };
          }).filter((r) => r.from && r.to));
        } else {
          apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}/controls`)
            .then((cRes) => {
              const cd = asRec(asRec(cRes).data);
              setPhpControlsCache(cd);
              setMaintMode(Boolean(cd.maintenance_mode));
              if (pick(cd, "maintenance_msg")) setMaintMsg(pick(cd, "maintenance_msg"));
              setBlockedIPs(strList(cd.blocked_ips));
              setRateLimit((pick(cd, "rate_limit") || "off") as "off" | "relaxed" | "normal" | "strict");
              const rawReds = Array.isArray(cd.redirects) ? cd.redirects : [];
              setRedirects(rawReds.map((r) => {
                const o = asRec(r);
                return { from: pick(o, "from"), to: pick(o, "to"), code: Number(o.code) === 302 ? 302 : 301 };
              }).filter((r) => r.from && r.to));
            })
            .catch(() => null);
        }
      }
      void loadAnalytics(appId, resolvedKind, analyticsRange);
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setLoading(false);
    }
  }, [appId, demo, analyticsRange, loadAnalytics]);

  useEffect(() => {
    analyticsReqRef.current++;
    setAnalytics(null);
    setApp(null);
    setDeployments([]);
    setLoading(!demo);
    void loadAll();
  }, [appId, demo, loadAll]);

  // Reload analytics only when range changes for the active project
  useEffect(() => {
    if (app && pick(app, "id") === appId) {
      void loadAnalytics(appId, kind, analyticsRange);
    }
  }, [analyticsRange, kind, app, appId, loadAnalytics]);

  // Poll deployments while any build is running
  useEffect(() => {
    const hasRunning = deployments.some((d) => pick(d, "status") === "running");
    if (!hasRunning || demo) return;
    const t = window.setInterval(() => void loadAll(), 1200);
    return () => window.clearInterval(t);
  }, [deployments, demo, loadAll]);

  // Lazy-load env vars when switching to Env tab (apps only)
  useEffect(() => {
    if (kind !== "app" || tab !== "env" || envLoaded || demo) return;
    apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/env`)
      .then((res) => {
        const d = asRec(asRec(res).data);
        const envObj = asRec(d.env);
        setEnvRows(Object.entries(envObj).map(([key, value]) => ({ key, value: String(value ?? "") })).sort((a, b) => a.key.localeCompare(b.key)));
        setEnvLoaded(true);
      })
      .catch((e) => setMsg({ kind: "err", text: errText(e) }));
  }, [kind, tab, envLoaded, appId, demo]);

  // Lazy-load runtime / PHP logs when switching to Logs tab
  const loadRuntimeLogs = useCallback(async () => {
    if (demo || !app) return;
    try {
      if (kind === "php") {
        const r = await apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}/logs?type=error&lines=120`);
        const d = asRec(asRec(r).data);
        setRuntimeLogs(pick(d, "lines", "logs", "output", "text") || "(no error logs yet)");
      } else if (pick(app, "runtime") !== "static") {
        const r = await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/logs`);
        const d = asRec(asRec(r).data);
        setRuntimeLogs(pick(d, "logs", "output", "text") || "(no runtime logs yet)");
      }
    } catch (e) {
      setRuntimeLogs(errText(e));
    }
  }, [appId, app, kind, demo]);

  useEffect(() => {
    if (tab === "logs") void loadRuntimeLogs();
  }, [tab, loadRuntimeLogs]);

  const checkDomainDns = useCallback(async (dom: string) => {
    if (!dom || demo) return;
    setDnsChecks((prev) => ({ ...prev, [dom]: { ...prev[dom], loading: true } }));
    try {
      const res = await apiRequest(`/api/v1/domains/easy-connect/detect?domain=${encodeURIComponent(dom)}`);
      const d = asRec(asRec(res).data);
      const st = (pick(d, "status") || "invalid") as "valid" | "pending" | "proxy_detected" | "invalid";
      setDnsChecks((prev) => ({
        ...prev,
        [dom]: {
          loading: false,
          status: st,
          provider_name: pick(d, "provider_name"),
          expected_ip: pick(d, "expected_ip"),
          ips_resolved: strList(d.ips_resolved),
          record_type: pick(d, "record_type") || "A",
          record_name: pick(d, "record_name") || "@",
          record_value: pick(d, "record_value") || pick(d, "expected_ip"),
          message: pick(d, "message"),
          dashboard_url: pick(d, "dashboard_url"),
          saas_enabled: Boolean(d.saas_enabled),
          saas_status: pick(d, "saas_status"),
          saas_ssl_status: pick(d, "saas_ssl_status"),
          verify_txt_name: pick(d, "verify_txt_name"),
          verify_txt_value: pick(d, "verify_txt_value"),
          ssl_txt_name: pick(d, "ssl_txt_name"),
          ssl_txt_value: pick(d, "ssl_txt_value"),
        },
      }));
      if (st !== "valid") {
        setExpandedDns((prev) => ({ ...prev, [dom]: true }));
      }
    } catch (e) {
      setDnsChecks((prev) => ({
        ...prev,
        [dom]: { loading: false, status: "invalid", message: errText(e) },
      }));
    }
  }, [demo]);

  // Auto-check all project domains whenever switching to Domains tab
  useEffect(() => {
    if (tab !== "domains" || !app || demo) return;
    const primary = pick(app, "domain");
    const extras = kind === "php" ? strList(app.aliases) : strList(app.extra_domains);
    for (const d of [primary, ...extras].filter(Boolean)) {
      if (!dnsChecks[d]) void checkDomainDns(d);
    }
  }, [tab, app, kind, demo, dnsChecks, checkDomainDns]);

  const loadCrons = useCallback(async () => {
    if (demo) return;
    try {
      const res = await apiRequest(`/api/v1/projects/${encodeURIComponent(appId)}/crons`);
      const list = listOf(res, "data").map((c) => ({
        id: pick(c, "id"),
        schedule: pick(c, "schedule"),
        path: pick(c, "path"),
        method: pick(c, "method") || "GET",
        enabled: c.enabled !== false,
        last_run_at: pick(c, "last_run_at"),
        last_status: typeof c.last_status === "number" ? c.last_status : undefined,
        last_duration_ms: typeof c.last_duration_ms === "number" ? c.last_duration_ms : undefined,
        last_error: pick(c, "last_error"),
      }));
      setCrons(list);
    } catch { /* ignore */ }
  }, [appId, demo]);

  useEffect(() => {
    if (tab === "crons") void loadCrons();
  }, [tab, loadCrons]);

  async function redeploy(customRepo?: string, customBranch?: string) {
    if (!app || kind !== "app") return;
    const repo = (customRepo ?? pick(app, "repo_url")).trim();
    const branch = (customBranch ?? pick(app, "branch")) || "main";
    const bp = pick(app, "build_preset") || "none";
    if (!repo) {
      setTab("settings");
      setMsg({ kind: "err", text: "Add a Git repository URL in Settings first, then click Redeploy." });
      return;
    }
    setBusy("redeploy");
    setMsg(null);
    try {
      await apiRequest("/api/v1/deployments", "POST", {
        app_id: appId, repo_url: repo, branch, build_preset: bp, async: true,
      });
      setMsg({ kind: "ok", text: "Build started — streaming live build logs." });
      setTab("logs");
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function rollbackTo(dep: Rec) {
    const depId = pick(dep, "id");
    if (!depId || !await confirmDialog("Roll back production to this deployment?")) return;
    setBusy(`rb-${depId}`);
    setMsg(null);
    try {
      await apiRequest(`/api/v1/deployments/${encodeURIComponent(depId)}/rollback`, "POST", {});
      setMsg({ kind: "ok", text: "Rolled back successfully." });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function addExtraDomain(e: FormEvent) {
    e.preventDefault();
    if (!app) return;
    const dom = newExtraDomain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!dom) return;
    setBusy("add-domain");
    setMsg(null);
    try {
      if (kind === "php") {
        await apiRequest("/api/v1/domains", "POST", { kind: "alias", website_id: appId, domain: dom });
      } else {
        const current = strList(app.extra_domains);
        await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}`, "PATCH", {
          extra_domains: [...current, dom],
        });
      }
      setNewExtraDomain("");
      setMsg({ kind: "ok", text: `Attached ${dom} to this project. Point its DNS A record to this server.` });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function removeExtraDomain(dom: string) {
    if (!app || !await confirmDialog(`Remove ${dom} from this project?`)) return;
    setBusy(`rm-dom-${dom}`);
    setMsg(null);
    try {
      if (kind === "php") {
        await apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}/aliases/${encodeURIComponent(dom)}`, "DELETE");
      } else {
        const next = strList(app.extra_domains).filter((d) => d.toLowerCase() !== dom.toLowerCase());
        await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}`, "PATCH", { extra_domains: next });
      }
      setMsg({ kind: "ok", text: `Removed ${dom}.` });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function saveEnvVars(restartAfter: boolean) {
    const map: Record<string, string> = {};
    for (const r of envRows) {
      const k = r.key.trim();
      if (k) map[k] = r.value;
    }
    setBusy("env-save");
    setMsg(null);
    try {
      await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}`, "PATCH", { env: map });
      if (restartAfter && app && pick(app, "runtime") !== "static") {
        await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/restart`, "POST", {}).catch(() => null);
      }
      setMsg({ kind: "ok", text: restartAfter ? "Environment variables saved & applied." : "Environment variables saved." });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function toggleMaintenance(enabled: boolean) {
    if (!app) return;
    setBusy("maint");
    setMsg(null);
    try {
      const endpoint = kind === "php"
        ? `/api/v1/websites/${encodeURIComponent(appId)}/maintenance`
        : `/api/v1/apps/${encodeURIComponent(appId)}/maintenance`;
      await apiRequest(endpoint, "POST", { enabled, message: maintMsg });
      setMaintMode(enabled);
      setPreviewNonce((n) => n + 1);
      setMsg({ kind: "ok", text: enabled ? "Maintenance mode enabled (HTTP 503)." : "Maintenance mode disabled — site is live." });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function issueSSLForDomain(targetDomain: string) {
    setBusy(`ssl-${targetDomain}`);
    setMsg(null);
    try {
      const endpoint = kind === "php"
        ? `/api/v1/websites/${encodeURIComponent(appId)}/ssl`
        : `/api/v1/apps/${encodeURIComponent(appId)}/ssl`;
      await apiRequest(endpoint, "POST", { domain: targetDomain, email: `admin@${targetDomain}` });
      setMsg({ kind: "ok", text: `SSL certificate issued for ${targetDomain}.` });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function saveRoutingAndFirewall() {
    setBusy("routing-save");
    setMsg(null);
    try {
      if (kind === "app") {
        await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/routing`, "PUT", {
          redirects,
          blocked_ips: blockedIPs,
          rate_limit: rateLimit,
        });
      } else {
        await apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}/controls`, "PUT", {
          ...(phpControlsCache ?? {}),
          redirects,
          blocked_ips: blockedIPs,
          rate_limit: rateLimit,
        });
      }
      setMsg({ kind: "ok", text: "Routing redirects & firewall rules applied to Nginx." });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function createProjectCron(e: FormEvent) {
    e.preventDefault();
    setBusy("cron-add");
    setMsg(null);
    try {
      await apiRequest(`/api/v1/projects/${encodeURIComponent(appId)}/crons`, "POST", {
        schedule: cronSched.trim(),
        path: cronPath.trim(),
        method: cronMethod,
      });
      setMsg({ kind: "ok", text: `Cron job scheduled (${cronSched.trim()} ${cronMethod} ${cronPath.trim()}).` });
      await loadCrons();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function runProjectCronNow(cronId: string) {
    setBusy(`cron-run-${cronId}`);
    setMsg(null);
    try {
      const r = await apiRequest(`/api/v1/projects/${encodeURIComponent(appId)}/crons/${encodeURIComponent(cronId)}/run`, "POST", {});
      const d = asRec(asRec(r).data);
      const st = Number(d.last_status) || 0;
      setMsg({ kind: st >= 200 && st < 400 ? "ok" : "err", text: st ? `Cron executed — HTTP ${st} (${d.last_duration_ms ?? 0}ms).` : (pick(d, "last_error") || "Cron failed") });
      await loadCrons();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function deleteProjectCron(cronId: string) {
    setBusy(`cron-del-${cronId}`);
    setMsg(null);
    try {
      await apiRequest(`/api/v1/projects/${encodeURIComponent(appId)}/crons/${encodeURIComponent(cronId)}`, "DELETE");
      await loadCrons();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    if (!app || kind !== "app") return;
    setBusy("settings-save");
    setMsg(null);
    try {
      const patch: Rec = {
        domain: domainInput.trim().toLowerCase(),
        build_preset: buildPresetInput,
        branch: branchInput.trim() || "main",
        output_dir: outputDirInput.trim(),
        root_dir: rootDirInput.trim(),
      };
      if (pick(app, "runtime") !== "static") patch.port = Number(portInput) || 0;
      await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}`, "PATCH", patch);
      setMsg({ kind: "ok", text: "Project settings updated." });
      await loadAll();
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  if (loading && !app) {
    return <div className={`${card} p-8 text-center text-[13px] text-[var(--ds-gray-700)]`}>Loading project…</div>;
  }
  if (!app) {
    return (
      <div className={`${card} p-8 text-center space-y-3`}>
        <p className="text-[14px] text-[var(--ds-gray-900)]">{msg?.text || "Project not found."}</p>
        <button type="button" className={btnGhost} onClick={onBack}><ArrowLeft size={14} /> Back to Websites</button>
      </div>
    );
  }

  const isPhp = kind === "php";
  const domain = pick(app, "domain");
  const name = pick(app, "name") || domain || appId;
  const runtime = isPhp ? `PHP ${pick(app, "php_version") || "8.3"}` : pick(app, "runtime");
  const framework = isPhp ? (app.wordpress ? "WordPress" : `PHP ${pick(app, "php_version") || "8.3"}`) : (pick(app, "framework") || runtime);
  const startPreset = isPhp ? "php-fpm" : pick(app, "start_preset");
  const buildPreset = isPhp ? "php-fpm" : (pick(app, "build_preset") || "none");
  const repoUrl = pick(app, "repo_url");
  const branch = pick(app, "branch") || "main";
  const port = pick(app, "port");
  const status = pick(app, "status") || "active";
  const release = isPhp ? (pick(app, "document_root") || `/var/www/${domain}/public_html`) : (pick(app, "current_release") || "initial");
  const webhookToken = pick(app, "webhook_token");
  const envKeys = Array.isArray(app.env_keys) ? app.env_keys : [];
  const extraDomains = isPhp ? strList(app.aliases) : strList(app.extra_domains);
  const allDomains = [domain, ...extraDomains].filter(Boolean);
  const latestDep = deployments[0] ?? null;
  const prevDep = deployments.find((d, idx) => idx > 0 && pick(d, "status") === "succeeded") ?? null;
  const visitScheme = app.ssl ? "https" : "http";
  const visitUrl = domain ? `${visitScheme}://${domain}` : "";
  const previewBase = pick(app, "preview_url");
  const previewImageBase = previewBase
    ? previewBase.replace("/preview/", "/preview-image/").replace(/\/+$/, "")
    : "";
  const previewSrc = previewImageBase
    ? `${previewImageBase}${previewNonce ? `?_r=${previewNonce}` : ""}`
    : "";
  const isPaused = status === "stopped" || status === "suspended" || status === "paused";
  const buildSucceededCount = deployments.filter((d) => pick(d, "status") === "succeeded").length;
  const errorCount = deployments.filter((d) => pick(d, "status") === "failed").length;
  const errorRate = deployments.length ? Math.round((errorCount / deployments.length) * 100) : 0;

  const activeLogRaw = stripAnsi(pick(selectedDep ?? latestDep ?? {}, "log_tail"));
  const activeLogLines = activeLogRaw ? activeLogRaw.split("\n") : [];
  const filteredLogLines = logFilter.trim()
    ? activeLogLines.filter((l) => l.toLowerCase().includes(logFilter.trim().toLowerCase()))
    : activeLogLines;

  // Analytics series chart (full-width SVG coordinates 0..1000 x 0..220)
  const series = analytics?.series ?? [];
  const metricValues = series.map((p) => (chartMetric === "visitors" ? p.visitors : p.views));
  const maxMetric = Math.max(1, ...metricValues);
  const yMaxLabel = maxMetric <= 2 ? 2 : Math.ceil(maxMetric / 2) * 2;
  const chartLinePoints = series.length > 1
    ? series.map((p, i) => {
      const val = chartMetric === "visitors" ? p.visitors : p.views;
      const x = (i / (series.length - 1)) * 1000;
      const y = 200 - (val / yMaxLabel) * 184;
      return { x, y, label: p.label, val };
    })
    : [{ x: 0, y: 200, label: "", val: 0 }, { x: 1000, y: 200, label: "", val: 0 }];
  const chartPath = chartLinePoints
    .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(" ");
  const chartAreaPath = `${chartPath} L1000,200 L0,200 Z`;

  // Mini overview sparkline (always views)
  const maxViewsMini = Math.max(1, ...series.map((p) => p.views));
  const miniSparkPath = series.length > 1
    ? series.map((p, i) => {
      const x = (i / (series.length - 1)) * 420;
      const y = 94 - (p.views / maxViewsMini) * 82;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ")
    : "M0,92 L420,92";

  const webhookUrl = webhookToken ? `${window.location.origin}/api/v1/webhooks/app/${webhookToken}` : "";

  const tabs: [ProjectTab, string][] = isPhp
    ? [
      ["overview", "Overview"],
      ["analytics", "Analytics"],
      ["domains", `Domains (${allDomains.length})`],
      ["routing", "Routing & Firewall"],
      ["crons", "Cron Jobs"],
      ["logs", "Logs"],
      ["settings", "Settings"],
    ]
    : [
      ["overview", "Overview"],
      ["deployments", `Deployments (${deployments.length})`],
      ["analytics", "Analytics"],
      ["domains", `Domains (${allDomains.length})`],
      ["routing", "Routing & Firewall"],
      ["crons", "Cron Jobs"],
      ["logs", "Logs"],
      ["env", `Environment Variables (${envKeys.length})`],
      ["settings", "Settings"],
    ];

  return (
    <div className="space-y-5">
      {/* Top Project Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" onClick={onBack} className={`${btnGhost} !px-2.5`} title="Back to Websites">
            <ArrowLeft size={14} />
          </button>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]">
            {isPhp ? <Globe size={16} /> : <Terminal size={16} />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[18px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">{name}</h2>
              <span className="rounded-full border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2 py-0.5 font-mono text-[11px] text-[var(--ds-gray-900)]">
                {framework}
              </span>
            </div>
            {domain && (
              <a href={visitUrl} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-[12.5px] text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                <span>{domain}</span>
                {extraDomains.length > 0 && <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">+{extraDomains.length}</span>}
                <ExternalLink size={11} />
              </a>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isPhp && (
            <button type="button" className={btnGhost} onClick={() => go("files")}>
              <FolderOpen size={13.5} /> Files
            </button>
          )}
          {!isPhp && repoUrl && (
            <a href={repoUrl.replace(/\.git$/, "")} target="_blank" rel="noreferrer" className={btnGhost} title="Open Git repository">
              <GitBranch size={13.5} /> Repo
            </a>
          )}
          {!isPhp && prevDep && (
            <button type="button" className={btnGhost} disabled={Boolean(busy)} onClick={() => void rollbackTo(prevDep)}>
              <RotateCcw size={13.5} /> Instant Rollback
            </button>
          )}
          {!isPhp && (
            <button type="button" className={btnGhost} disabled={busy === "redeploy"} onClick={() => void redeploy()}>
              <Rocket size={13.5} /> {busy === "redeploy" ? "Starting…" : "Redeploy"}
            </button>
          )}
          {visitUrl && (
            <a href={visitUrl} target="_blank" rel="noreferrer" className={btnPrimary}>
              Visit <ExternalLink size={13} />
            </a>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-[var(--ds-gray-alpha-400)]">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)}
            className={`border-b-2 px-3.5 py-2 text-[13px] font-medium transition ${
              tab === id
                ? "border-[var(--ds-gray-1000)] text-[var(--ds-gray-1000)]"
                : "border-transparent text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]"
            }`}>
            {label}
          </button>
        ))}
      </div>

      {msg && (
        <p role="status" className={`rounded-lg border px-4 py-2.5 text-[13px] ${
          msg.kind === "ok"
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
            : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>
          {msg.text}
        </p>
      )}

      {maintMode && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0 text-amber-400" />
            <span>Maintenance mode is enabled — visitors currently receive an HTTP 503 maintenance page.</span>
          </div>
          <button type="button" className={btnPrimary} disabled={busy === "maint"} onClick={() => void toggleMaintenance(false)}>
            Disable Maintenance
          </button>
        </div>
      )}

      {isPaused && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-200">
          <span>This project is currently paused/suspended. Resume it to bring it back online.</span>
          <button type="button" className={btnPrimary} disabled={busy === "restart"} onClick={async () => {
            setBusy("restart");
            try {
              if (isPhp) {
                await apiRequest(`/api/v1/websites/${encodeURIComponent(appId)}/activate`, "POST", {});
              } else {
                await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/restart`, "POST", {});
              }
              setMsg({ kind: "ok", text: "Project resumed." });
              await loadAll();
            } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
            finally { setBusy(""); }
          }}>
            <RefreshCw size={13} /> Resume Project
          </button>
        </div>
      )}

      {/* ==================== TAB 1: OVERVIEW ==================== */}
      {tab === "overview" && (
        <div className="space-y-5">
          {/* Production Deployment Hero Card */}
          <section className={`${card} overflow-hidden`}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ds-gray-alpha-400)] px-5 py-3.5">
              <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">
                {isPhp ? "Production Website" : "Production Deployment"}
              </h3>
              <div className="flex items-center gap-2">
                <button type="button" className={btnGhost} onClick={() => setTab("analytics")}>Analytics</button>
                <button type="button" className={btnGhost} onClick={() => setTab("logs")}>{isPhp ? "Logs" : "Build Logs"}</button>
                {!isPhp && <button type="button" className={btnGhost} onClick={() => setTab("deployments")}>Deployments</button>}
              </div>
            </div>

            <div className="grid gap-6 p-5 lg:grid-cols-[340px_minmax(0,1fr)]">
              {/* Left Preview Frame (Vercel-style static screenshot image thumbnail) */}
              <div className="overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[#0a0a0a]">
                <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-1.5 text-[11px] text-[#888]">
                  <span className="min-w-0 flex-1 truncate font-mono">{domain || name}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    {livePreview && previewSrc && (
                      <button type="button" onClick={() => setPreviewNonce((n) => n + 1)}
                        className="text-[11px] text-[#a1a1a1] hover:text-white" title="Recapture preview image">
                        <RefreshCw size={11} />
                      </button>
                    )}
                    <button type="button" onClick={() => setLivePreview((v) => !v)}
                      className="text-[11px] text-[#a1a1a1] hover:text-white">
                      {livePreview ? "Hide" : "Preview"}
                    </button>
                  </div>
                </div>
                {livePreview && previewSrc ? (
                  <div className="group relative h-[212px] w-full overflow-hidden bg-[#0a0a0a]">
                    <img
                      key={`${previewSrc}-${previewNonce}`}
                      alt={`${name} preview`}
                      src={previewSrc}
                      loading="lazy"
                      className="h-full w-full object-cover object-top select-none"
                    />
                    {visitUrl && (
                      <a href={visitUrl} target="_blank" rel="noreferrer"
                        className="absolute inset-0 flex items-end justify-end bg-black/0 p-2.5 opacity-0 transition group-hover:bg-black/35 group-hover:opacity-100">
                        <span className="inline-flex items-center gap-1 rounded-md border border-white/25 bg-black/80 px-2.5 py-1 text-[11.5px] font-medium text-white backdrop-blur-sm">
                          Open live site <ExternalLink size={11} />
                        </span>
                      </a>
                    )}
                  </div>
                ) : (
                  <div className="flex h-[212px] flex-col items-center justify-center gap-2.5 bg-gradient-to-br from-[#111] via-[#0a0a0a] to-[#171717] p-4 text-center">
                    <div className="grid h-10 w-10 place-items-center rounded-full border border-white/15 bg-white/5 text-white">
                      <Globe size={18} />
                    </div>
                    <div className="text-[13.5px] font-semibold text-white">{name}</div>
                    <div className="font-mono text-[11.5px] text-[#888]">{framework} · {startPreset || runtime}</div>
                    {visitUrl && (
                      <a href={visitUrl} target="_blank" rel="noreferrer"
                        className="mt-1 inline-flex items-center gap-1 rounded-md border border-white/20 px-2.5 py-1 text-[11.5px] text-white hover:bg-white/10">
                        Open live site <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* Right Deployment Metadata */}
              <div className="flex flex-col justify-between gap-4">
                <div className="space-y-3.5 text-[13px]">
                  <div>
                    <div className="text-[11.5px] text-[var(--ds-gray-700)]">{isPhp ? "Document Root" : "Deployment"}</div>
                    <div className="mt-0.5 truncate font-mono text-[13px] font-medium text-[var(--ds-gray-1000)]">{release}</div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ds-gray-700)]">
                      <span>Domains</span>
                      <button type="button" onClick={() => setTab("domains")} title="Add another domain"
                        className="grid h-4 w-4 place-items-center rounded-full border border-[var(--ds-gray-alpha-400)] text-[var(--ds-gray-900)] hover:border-[var(--ds-gray-1000)] hover:text-[var(--ds-gray-1000)]">
                        <Plus size={10} />
                      </button>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2">
                      {domain ? (
                        <a href={visitUrl} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-[var(--ds-gray-1000)] hover:underline">
                          {domain} <ExternalLink size={11} />
                        </a>
                      ) : <span className="text-[var(--ds-gray-700)]">—</span>}
                      {extraDomains.length > 0 && (
                        <button type="button" onClick={() => setTab("domains")}
                          className="rounded-full border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2 py-0.5 font-mono text-[11px] text-[var(--ds-gray-900)] hover:border-[var(--ds-gray-1000)]">
                          +{extraDomains.length}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-8">
                    <div>
                      <div className="text-[11.5px] text-[var(--ds-gray-700)]">Status</div>
                      <div className="mt-0.5"><StatusDot status={latestDep ? pick(latestDep, "status") : status} /></div>
                    </div>
                    <div>
                      <div className="text-[11.5px] text-[var(--ds-gray-700)]">{isPhp ? "Created" : "Last Deployed"}</div>
                      <div className="mt-0.5 text-[var(--ds-gray-1000)]">
                        {latestDep ? fmtWhen(pick(latestDep, "finished_at", "started_at", "created_at")) : fmtWhen(pick(app, "created_at"))}
                      </div>
                    </div>
                    {latestDep && Number(latestDep.duration_ms) > 0 && (
                      <div>
                        <div className="text-[11.5px] text-[var(--ds-gray-700)]">Duration</div>
                        <div className="mt-0.5 font-mono text-[var(--ds-gray-1000)]">{Math.max(1, Math.round(Number(latestDep.duration_ms) / 1000))}s</div>
                      </div>
                    )}
                    {isPhp && (
                      <div>
                        <div className="text-[11.5px] text-[var(--ds-gray-700)]">SSL</div>
                        <div className="mt-0.5 text-[var(--ds-gray-1000)]">{app.ssl ? "HTTPS Active" : "HTTP only"}</div>
                      </div>
                    )}
                  </div>
                  {!isPhp && (
                    <div>
                      <div className="text-[11.5px] text-[var(--ds-gray-700)]">Source</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[12px] text-[var(--ds-gray-900)]">
                        <GitBranch size={12.5} />
                        <span>{branch}</span>
                        {repoUrl && <span className="truncate text-[var(--ds-gray-700)]">· {repoUrl}</span>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Collapsible Deployment Settings Strip */}
            <div className="border-t border-[var(--ds-gray-alpha-400)] px-5 py-3">
              <button type="button" onClick={() => setShowSettingsStrip((v) => !v)}
                className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]">
                {showSettingsStrip ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                Deployment Settings
                <span className="rounded-full bg-[var(--ds-gray-200)] px-2 py-0.5 text-[11px] text-[var(--ds-gray-900)]">
                  {runtime} · {buildPreset}
                </span>
              </button>
              {showSettingsStrip && (
                <div className="mt-3 grid gap-3 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5 text-[12.5px] sm:grid-cols-4">
                  <div><span className="block text-[11px] text-[var(--ds-gray-700)]">Framework</span><span className="font-mono">{framework}</span></div>
                  <div><span className="block text-[11px] text-[var(--ds-gray-700)]">Build / Engine</span><span className="font-mono">{buildPreset}</span></div>
                  <div><span className="block text-[11px] text-[var(--ds-gray-700)]">Attached Domains</span><span className="font-mono">{allDomains.length}</span></div>
                  <div><span className="block text-[11px] text-[var(--ds-gray-700)]">Serving</span><span className="font-mono">{isPhp || runtime === "static" ? "Nginx (80/443)" : `127.0.0.1:${port}`}</span></div>
                </div>
              )}
            </div>

            {/* Bottom Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-5 py-2.5 text-[12px] text-[var(--ds-gray-700)]">
              <span>
                {isPhp
                  ? "Attach additional alias domains, inspect PHP error logs, or manage files directly."
                  : <>To update your Production Deployment, push to the <code className="font-mono text-[var(--ds-gray-1000)]">{branch}</code> branch (using Webhook) or click Redeploy.</>}
              </span>
              <button type="button" onClick={() => setTab(isPhp ? "domains" : "settings")} className="font-medium text-[var(--ds-gray-1000)] hover:underline">
                {isPhp ? "Manage Domains →" : "Webhook URL →"}
              </button>
            </div>
          </section>

          {/* Bottom 3-Column Grid (Project Checklist, Observability, Analytics — matches Vercel Overview) */}
          <div className="grid gap-4 lg:grid-cols-3">
            {/* Column 1: Setup Checklist */}
            <section className={`${card} p-5`}>
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">Project Checklist</h4>
                <span className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                  {isPhp
                    ? [Boolean(domain), Boolean(app.ssl), extraDomains.length > 0, status === "active"].filter(Boolean).length
                    : [Boolean(repoUrl), Boolean(domain), envKeys.length > 0, buildSucceededCount > 0].filter(Boolean).length}/4
                </span>
              </div>
              <div className="space-y-2">
                {(isPhp ? [
                  { ok: Boolean(domain), label: `Primary Domain (${domain})`, action: () => setTab("domains") },
                  { ok: extraDomains.length > 0, label: `Additional Domains (${extraDomains.length})`, action: () => setTab("domains") },
                  { ok: Boolean(app.ssl), label: app.ssl ? "SSL Certificate Active" : "Issue SSL Certificate", action: () => go("websites:ssl") },
                  { ok: status === "active", label: "PHP-FPM & Nginx Active", action: () => setTab("logs") },
                ] : [
                  { ok: Boolean(repoUrl), label: "Connect Git Repository", action: () => setTab("settings") },
                  { ok: Boolean(domain), label: `Domains (${allDomains.length} attached)`, action: () => setTab("domains") },
                  { ok: envKeys.length > 0, label: `Environment Variables (${envKeys.length})`, action: () => setTab("env") },
                  { ok: buildSucceededCount > 0, label: "Successful Production Build", action: () => setTab("logs") },
                ]).map((item) => (
                  <button key={item.label} type="button" onClick={item.action}
                    className="flex w-full items-center gap-2.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 text-left text-[12.5px] transition hover:border-[var(--ds-gray-500)]">
                    {item.ok
                      ? <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />
                      : <Circle size={14} className="shrink-0 text-[var(--ds-gray-700)]" />}
                    <span className="flex-1 truncate text-[var(--ds-gray-1000)]">{item.label}</span>
                    <ChevronRight size={13} className="shrink-0 text-[var(--ds-gray-700)]" />
                  </button>
                ))}
              </div>
            </section>

            {/* Column 2: Analytics (matches Vercel Analytics 1w card) */}
            <section className={`${card} cursor-pointer p-5 transition hover:border-[var(--ds-gray-500)]`} onClick={() => setTab("analytics")}>
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h4 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">Analytics</h4>
                  <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">{analyticsRange}</span>
                </div>
                <ChevronRight size={14} className="text-[var(--ds-gray-700)]" />
              </div>
              <div className="space-y-3 text-[12.5px]">
                <div className="flex items-baseline justify-between">
                  <div>
                    <div className="text-[20px] font-semibold tracking-tight text-[var(--ds-gray-1000)]">
                      {analytics?.unique_visitors ?? 0} <span className="text-[12.5px] font-normal text-[var(--ds-gray-700)]">Visitors</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--ds-gray-700)]">
                      <span className={`h-1.5 w-1.5 rounded-full ${(analytics?.online_now ?? 0) > 0 ? "bg-emerald-500" : "bg-[var(--ds-gray-500)]"}`} />
                      {analytics?.online_now ?? 0} online
                    </div>
                  </div>
                  <div className="text-right font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                    <div>{analytics?.total_requests ?? 0} reqs</div>
                    <div>{fmtBytes(analytics?.total_bytes ?? 0)}</div>
                  </div>
                </div>
                <svg viewBox="0 0 420 100" preserveAspectRatio="none" className="h-12 w-full overflow-visible" aria-hidden>
                  <path d={miniSparkPath} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" className="text-[var(--ds-gray-900)]" />
                </svg>
                <div className="flex items-center justify-between text-[11.5px] text-[var(--ds-gray-700)]">
                  <span>2xx: <strong className="font-mono text-[var(--ds-gray-1000)]">{analytics?.status_2xx ?? 0}</strong></span>
                  <span>4xx/5xx: <strong className="font-mono text-[var(--ds-gray-1000)]">{(analytics?.status_4xx ?? 0) + (analytics?.status_5xx ?? 0)}</strong></span>
                  <span>Bounce: <strong className="font-mono text-[var(--ds-gray-1000)]">{analytics?.bounce_rate ?? 0}%</strong></span>
                </div>
              </div>
            </section>

            {/* Column 3: Observability / Quick Actions */}
            <section className={`${card} p-5`}>
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">Quick Actions</h4>
                <Activity size={14} className="text-[var(--ds-gray-700)]" />
              </div>
              <div className="space-y-2">
                <button type="button" onClick={() => setTab("domains")} className={`${btnGhost} w-full justify-start`}>
                  <Globe size={13.5} /> Add / Manage Domains ({allDomains.length})
                </button>
                <button type="button" onClick={() => setTab("analytics")} className={`${btnGhost} w-full justify-start`}>
                  <BarChart3 size={13.5} /> Full Traffic Analytics
                </button>
                {!isPhp ? (
                  <button type="button" onClick={() => setTab("env")} className={`${btnGhost} w-full justify-start`}>
                    <KeyRound size={13.5} /> Manage Environment Variables
                  </button>
                ) : (
                  <button type="button" onClick={() => go("websites:php")} className={`${btnGhost} w-full justify-start`}>
                    <Settings size={13.5} /> PHP Settings &amp; INI
                  </button>
                )}
                <button type="button" onClick={() => setTab("logs")} className={`${btnGhost} w-full justify-start`}>
                  <Terminal size={13.5} /> View {isPhp ? "Error & Access Logs" : "Build & Runtime Logs"}
                </button>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: DEPLOYMENTS (Apps) ==================== */}
      {tab === "deployments" && !isPhp && (
        <section className={`${card} overflow-hidden`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ds-gray-alpha-400)] px-5 py-3.5">
            <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">
              Deployment History · <span className="font-mono text-[12px] text-[var(--ds-gray-700)]">{buildSucceededCount} ok / {errorRate}% fail</span>
            </h3>
            <button type="button" className={btnPrimary} disabled={busy === "redeploy"} onClick={() => void redeploy()}>
              <Rocket size={13} /> New Deployment
            </button>
          </div>
          <div className="divide-y divide-[var(--ds-gray-alpha-200)]">
            {deployments.length ? deployments.map((d, idx) => {
              const id = pick(d, "id");
              const st = pick(d, "status") || "unknown";
              const dur = Number(d.duration_ms) ? `${Math.max(1, Math.round(Number(d.duration_ms) / 1000))}s` : "—";
              return (
                <div key={id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-[var(--ds-background-200)]">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{pick(d, "release") || id.slice(0, 16)}</span>
                      {idx === 0 && st === "succeeded" && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">Current</span>
                      )}
                      <StatusDot status={st} />
                    </div>
                    <div className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                      {pick(d, "branch") || "main"} · {pick(d, "build_preset") || "none"} · {dur} · {fmtWhen(pick(d, "started_at", "created_at"))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" className={btnGhost} onClick={() => { setSelectedDep(d); setTab("logs"); }}>
                      Build Logs
                    </button>
                    {idx > 0 && st === "succeeded" && (
                      <button type="button" className={btnGhost} disabled={busy === `rb-${id}`} onClick={() => void rollbackTo(d)}>
                        <RotateCcw size={13} /> Rollback
                      </button>
                    )}
                  </div>
                </div>
              );
            }) : (
              <div className="p-8 text-center text-[13px] text-[var(--ds-gray-700)]">No deployments yet — click Redeploy above.</div>
            )}
          </div>
        </section>
      )}

      {/* ==================== TAB 3: ANALYTICS (Vercel Layout) ==================== */}
      {tab === "analytics" && (() => {
        const statusItems = [
          { key: "2xx Success", count: analytics?.status_2xx ?? 0 },
          { key: "3xx Redirect / Cache", count: analytics?.status_3xx ?? 0 },
          { key: "4xx Client Error", count: analytics?.status_4xx ?? 0 },
          { key: "5xx Server Error", count: analytics?.status_5xx ?? 0 },
        ].filter((x) => x.count > 0);
        const renderBarList = (items: { key: string; count: number }[]) => {
          if (!items.length) {
            return (
              <div className="flex min-h-[170px] flex-col items-center justify-center gap-2 text-[12.5px] text-[var(--ds-gray-700)]">
                <BarChart3 size={16} className="opacity-50" />
                <span>No data found for selected period.</span>
              </div>
            );
          }
          const max = Math.max(1, ...items.map((x) => x.count));
          return (
            <div className="space-y-1.5">
              {items.slice(0, 8).map((it) => {
                const pct = Math.max(4, Math.round((it.count / max) * 100));
                return (
                  <div key={it.key} className="relative flex items-center justify-between gap-3 overflow-hidden rounded-md px-3 py-2 text-[12.5px]">
                    <div className="pointer-events-none absolute inset-y-0 left-0 rounded-md bg-[var(--ds-gray-alpha-200)]" style={{ width: `${pct}%` }} />
                    <span className="relative truncate font-mono text-[var(--ds-gray-1000)]">{it.key}</span>
                    <span className="relative shrink-0 font-mono text-[12px] text-[var(--ds-gray-900)]">{it.count}</span>
                  </div>
                );
              })}
            </div>
          );
        };
        const subTabBtn = (active: boolean) =>
          `border-b-2 pb-2 text-[12.5px] font-medium transition ${
            active
              ? "border-[var(--ds-gray-1000)] text-[var(--ds-gray-1000)]"
              : "border-transparent text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]"
          }`;
        return (
          <div className="space-y-4">
            {/* Top bar matching Vercel Analytics */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                <Globe size={14} className="text-[var(--ds-gray-700)]" />
                {domain && (
                  <a href={visitUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-[var(--ds-gray-1000)] hover:underline">
                    {domain} <ExternalLink size={11} />
                  </a>
                )}
                {extraDomains.length > 0 && <span className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">+{extraDomains.length}</span>}
                <span className="text-[var(--ds-gray-500)]">·</span>
                <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--ds-gray-700)]">
                  <span className={`h-2 w-2 rounded-full ${(analytics?.online_now ?? 0) > 0 ? "bg-emerald-500" : "bg-[var(--ds-gray-500)]"}`} />
                  {analytics?.online_now ?? 0} online
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {(["24h", "7d", "30d", "all"] as const).map((r) => (
                  <button key={r} type="button" onClick={() => setAnalyticsRange(r)}
                    className={analyticsRange === r ? btnPrimary : btnGhost}>
                    {r === "24h" ? "Last 24h" : r === "7d" ? "Last 7 Days" : r === "30d" ? "Last 30 Days" : "All"}
                  </button>
                ))}
                <button type="button" className={`${btnGhost} !px-2.5`} onClick={() => void loadAnalytics(appId, kind, analyticsRange)} title="Refresh analytics">
                  <RefreshCw size={13} />
                </button>
              </div>
            </div>

            {/* Unified Metric Header + Full-Width Chart Card */}
            <section className={`${card} overflow-hidden`}>
              <div className="grid grid-cols-2 divide-x divide-[var(--ds-gray-alpha-400)] border-b border-[var(--ds-gray-alpha-400)] sm:grid-cols-4">
                <button type="button" onClick={() => setChartMetric("visitors")}
                  className={`border-b-2 p-4 text-left transition hover:bg-[var(--ds-background-200)] ${
                    chartMetric === "visitors" ? "border-b-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]/50" : "border-b-transparent"
                  }`}>
                  <div className="text-[12px] text-[var(--ds-gray-700)]">Visitors</div>
                  <div className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-[var(--ds-gray-1000)]">
                    {analytics?.unique_visitors ?? 0}
                  </div>
                </button>
                <button type="button" onClick={() => setChartMetric("views")}
                  className={`border-b-2 p-4 text-left transition hover:bg-[var(--ds-background-200)] ${
                    chartMetric === "views" ? "border-b-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]/50" : "border-b-transparent"
                  }`}>
                  <div className="text-[12px] text-[var(--ds-gray-700)]">Page Views / Requests</div>
                  <div className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-[var(--ds-gray-1000)]">
                    {analytics?.total_requests ?? 0}
                  </div>
                </button>
                <div className="p-4">
                  <div className="text-[12px] text-[var(--ds-gray-700)]">Bounce Rate</div>
                  <div className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-[var(--ds-gray-1000)]">
                    {analytics?.bounce_rate ?? 0}%
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-[12px] text-[var(--ds-gray-700)]">Data Transfer</div>
                  <div className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-[var(--ds-gray-1000)]">
                    {fmtBytes(analytics?.total_bytes ?? 0)}
                  </div>
                </div>
              </div>

              {/* Full-width Chart Canvas */}
              <div className="p-5">
                <div className="relative h-[220px] w-full pl-9">
                  {/* Y-axis labels */}
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex flex-col justify-between pb-6 font-mono text-[10.5px] text-[var(--ds-gray-700)]">
                    <span>{yMaxLabel}</span>
                    <span>{Math.round(yMaxLabel / 2)}</span>
                    <span>0</span>
                  </div>
                  {/* Horizontal gridlines + full-bleed SVG */}
                  <div className="relative h-[196px] w-full">
                    <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-[var(--ds-gray-alpha-200)]" />
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-[var(--ds-gray-alpha-200)]" />
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-[var(--ds-gray-alpha-400)]" />
                    <svg viewBox="0 0 1000 200" preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-label="Traffic chart">
                      <defs>
                        <linearGradient id="spAnalyticsFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="currentColor" stopOpacity="0.16" />
                          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                        </linearGradient>
                      </defs>
                      <path d={chartAreaPath} fill="url(#spAnalyticsFill)" className="text-[var(--ds-gray-1000)]" />
                      <path d={chartPath} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" className="text-[var(--ds-gray-1000)]" />
                    </svg>
                  </div>
                  {/* X-axis ticks */}
                  {series.length > 0 && (
                    <div className="mt-2 flex items-center justify-between font-mono text-[10.5px] text-[var(--ds-gray-700)]">
                      <span>{series[0]?.label}</span>
                      {series.length > 4 && <span>{series[Math.floor(series.length / 2)]?.label}</span>}
                      <span>{series[series.length - 1]?.label}</span>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Row 2: 2-Column Vercel Cards (Pages/Hostnames | Referrers/Status) */}
            <div className="grid gap-4 lg:grid-cols-2">
              <section className={`${card} p-4`}>
                <div className="mb-3 flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)]">
                  <div className="flex gap-4">
                    <button type="button" onClick={() => setPagesTab("pages")} className={subTabBtn(pagesTab === "pages")}>Pages</button>
                    <button type="button" onClick={() => setPagesTab("hostnames")} className={subTabBtn(pagesTab === "hostnames")}>Hostnames</button>
                  </div>
                  <span className="pb-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">Requests</span>
                </div>
                {renderBarList(pagesTab === "pages" ? (analytics?.top_paths ?? []) : (analytics?.top_hostnames ?? []))}
              </section>

              <section className={`${card} p-4`}>
                <div className="mb-3 flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)]">
                  <div className="flex gap-4">
                    <button type="button" onClick={() => setRefTab("referrers")} className={subTabBtn(refTab === "referrers")}>Referrers</button>
                    <button type="button" onClick={() => setRefTab("status")} className={subTabBtn(refTab === "status")}>Status Codes</button>
                  </div>
                  <span className="pb-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">Requests</span>
                </div>
                {renderBarList(refTab === "referrers" ? (analytics?.top_referrers ?? []) : statusItems)}
              </section>
            </div>

            {/* Row 3: 3-Column Vercel Cards (Countries/IPs | Devices/Browsers | Operating Systems) */}
            <div className="grid gap-4 lg:grid-cols-3">
              <section className={`${card} p-4`}>
                <div className="mb-3 flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)]">
                  <div className="flex gap-4">
                    <button type="button" onClick={() => setGeoTab("countries")} className={subTabBtn(geoTab === "countries")}>Countries</button>
                    <button type="button" onClick={() => setGeoTab("ips")} className={subTabBtn(geoTab === "ips")}>Client IPs</button>
                  </div>
                  <span className="pb-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">Hits</span>
                </div>
                {renderBarList(geoTab === "countries" ? (analytics?.countries ?? []) : (analytics?.top_ips ?? []))}
              </section>

              <section className={`${card} p-4`}>
                <div className="mb-3 flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)]">
                  <div className="flex gap-4">
                    <button type="button" onClick={() => setDevTab("devices")} className={subTabBtn(devTab === "devices")}>Devices</button>
                    <button type="button" onClick={() => setDevTab("browsers")} className={subTabBtn(devTab === "browsers")}>Browsers</button>
                  </div>
                  <span className="pb-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">Hits</span>
                </div>
                {renderBarList(devTab === "devices" ? (analytics?.devices ?? []) : (analytics?.browsers ?? []))}
              </section>

              <section className={`${card} p-4`}>
                <div className="mb-3 flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)]">
                  <span className="border-b-2 border-[var(--ds-gray-1000)] pb-2 text-[12.5px] font-medium text-[var(--ds-gray-1000)]">Operating Systems</span>
                  <span className="pb-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">Hits</span>
                </div>
                {renderBarList(analytics?.os ?? [])}
              </section>
            </div>

            {/* Row 4: Recent Requests Log */}
            <section className={`${card} overflow-hidden`}>
              <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-3">
                <h4 className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">Recent Requests</h4>
                <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">Live Nginx access log</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono text-[12px]">
                  <thead className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] text-[var(--ds-gray-700)]">
                    <tr>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2">Method</th>
                      <th className="px-4 py-2">Path</th>
                      <th className="px-4 py-2">Client IP</th>
                      <th className="px-4 py-2">Size</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ds-gray-alpha-200)]">
                    {(analytics?.recent ?? []).length ? (analytics?.recent ?? []).slice(0, 15).map((hit, idx) => (
                      <tr key={`${hit.time}-${idx}`} className="hover:bg-[var(--ds-background-200)]">
                        <td className="px-4 py-2">
                          <span className={hit.status >= 500 ? "text-red-400" : hit.status >= 400 ? "text-amber-400" : "text-emerald-400"}>{hit.status}</span>
                        </td>
                        <td className="px-4 py-2 text-[var(--ds-gray-900)]">{hit.method}</td>
                        <td className="max-w-[300px] truncate px-4 py-2 text-[var(--ds-gray-1000)]">{hit.path}</td>
                        <td className="px-4 py-2 text-[var(--ds-gray-700)]">{hit.ip}</td>
                        <td className="px-4 py-2 text-[var(--ds-gray-700)]">{fmtBytes(hit.bytes)}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={5} className="px-4 py-6 text-center font-sans text-[var(--ds-gray-700)]">No requests recorded yet. Visit your site to see live traffic here.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        );
      })()}

      {/* ==================== TAB 4: DOMAINS (Multi-Domain / Alias) ==================== */}
      {tab === "domains" && (
        <div className="space-y-4">
          <section className={`${card} p-5 space-y-4`}>
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Project Domains</h3>
              <p className={noteCls}>
                Attach additional custom domains or subdomains to this {isPhp ? "PHP website" : "app"}. Nginx&apos;s{" "}
                <code className="font-mono">server_name</code> is updated automatically so all attached domains serve the same project.
              </p>
            </div>

            <form onSubmit={addExtraDomain} className="flex flex-wrap gap-2">
              <input required value={newExtraDomain} onChange={(e) => setNewExtraDomain(e.target.value)}
                placeholder="e.g. app.yourdomain.com or custom-domain.com"
                className={`${inputCls} min-w-[240px] flex-1 font-mono`} />
              <button type="submit" className={btnPrimary} disabled={busy === "add-domain"}>
                <Plus size={13.5} /> {busy === "add-domain" ? "Adding…" : "Add Domain"}
              </button>
            </form>

            <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
              {allDomains.map((d, idx) => {
                const isPrimary = idx === 0 && d === domain;
                const chk = dnsChecks[d];
                const st = chk?.status;
                const isOpen = Boolean(expandedDns[d]);
                const badgeCls = st === "valid"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                  : st === "proxy_detected" || st === "pending"
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                    : "border-red-500/30 bg-red-500/10 text-red-400";
                const badgeLabel = chk?.loading
                  ? "Checking…"
                  : st === "valid"
                    ? "Valid Configuration"
                    : st === "pending"
                      ? "Verifying SSL / DNS"
                      : st === "proxy_detected"
                        ? "Proxy Detected"
                        : st === "invalid"
                          ? "Invalid Configuration"
                          : "Check DNS";
                return (
                  <div key={d} className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {st === "valid" ? (
                          <CheckCircle2 size={16} className="shrink-0 text-emerald-500" />
                        ) : st === "proxy_detected" || st === "pending" ? (
                          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
                        ) : st === "invalid" ? (
                          <AlertTriangle size={16} className="shrink-0 text-red-400" />
                        ) : (
                          <Globe size={16} className="shrink-0 text-[var(--ds-gray-700)]" />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <a href={`${isPrimary ? visitScheme : "http"}://${d}`} target="_blank" rel="noreferrer"
                              className="font-mono text-[13px] font-semibold text-[var(--ds-gray-1000)] hover:underline">
                              {d}
                            </a>
                            <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                              isPrimary
                                ? "bg-emerald-500/15 text-emerald-400"
                                : "border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-900)]"
                            }`}>
                              {isPrimary ? "Production" : "Alias"}
                            </span>
                          </div>
                          {chk?.ips_resolved && chk.ips_resolved.length > 0 && (
                            <div className="mt-0.5 font-mono text-[11px] text-[var(--ds-gray-700)]">
                              Resolves to {chk.ips_resolved.join(", ")}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" onClick={() => setExpandedDns((prev) => ({ ...prev, [d]: !prev[d] }))}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-medium transition ${badgeCls}`}>
                          <span>{badgeLabel}</span>
                          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        </button>
                        <button type="button" className={`${btnGhost} !px-2`} disabled={chk?.loading}
                          onClick={() => void checkDomainDns(d)} title="Refresh DNS check">
                          <RefreshCw size={13} className={chk?.loading ? "animate-spin" : ""} />
                        </button>
                        {isPrimary && (
                          <button type="button" className={btnGhost} disabled={busy === `ssl-${d}`}
                            onClick={() => void issueSSLForDomain(d)} title="Issue or renew free Let's Encrypt HTTPS certificate">
                            <Lock size={12} /> {busy === `ssl-${d}` ? "Issuing…" : app.ssl ? "Renew SSL" : "Issue SSL"}
                          </button>
                        )}
                        <a href={`${isPrimary ? visitScheme : "http"}://${d}`} target="_blank" rel="noreferrer" className={btnGhost}>
                          Visit <ExternalLink size={12} />
                        </a>
                        {!isPrimary && (
                          <button type="button" className={btnDanger} disabled={busy === `rm-dom-${d}`} onClick={() => void removeExtraDomain(d)}>
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Expandable Vercel-style DNS Records & Status Panel */}
                    {isOpen && chk && (
                      <div className="mt-3.5 space-y-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4 text-[12.5px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[var(--ds-gray-900)]">
                            {st === "valid"
                              ? <>DNS is properly configured for <strong className="font-mono text-[var(--ds-gray-1000)]">{d}</strong>.</>
                              : st === "pending"
                                ? <>Domain registered — waiting for Cloudflare SSL/ownership verification for <strong className="font-mono text-[var(--ds-gray-1000)]">{d}</strong>.</>
                                : st === "proxy_detected"
                                  ? <>Proxy detected{chk.provider_name && chk.provider_name !== "Custom DNS Provider" ? <> at <strong>{chk.provider_name}</strong></> : null}. Disable proxy (DNS Only) if you need direct routing or Let&apos;s Encrypt HTTP-01 SSL.</>
                                  : <>Update the DNS record{chk.provider_name && chk.provider_name !== "Custom DNS Provider" ? <> at <strong>{chk.provider_name}</strong></> : null} to match the record below:</>}
                          </p>
                          {chk.dashboard_url && (
                            <a href={chk.dashboard_url} target="_blank" rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ds-gray-1000)] hover:underline">
                              Open {chk.provider_name} <ExternalLink size={11} />
                            </a>
                          )}
                        </div>

                        {chk.message && <p className="text-[12px] text-[var(--ds-gray-700)]">{chk.message}</p>}

                        {chk.record_value && (
                          <div className="overflow-x-auto rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
                            <table className="w-full text-left font-mono text-[12px]">
                              <thead className="border-b border-[var(--ds-gray-alpha-400)] text-[11px] text-[var(--ds-gray-700)]">
                                <tr>
                                  <th className="px-3.5 py-2">Type</th>
                                  <th className="px-3.5 py-2">Name</th>
                                  <th className="px-3.5 py-2">Value</th>
                                  <th className="px-3.5 py-2">Proxy</th>
                                </tr>
                              </thead>
                              <tbody>
                                <tr>
                                  <td className="px-3.5 py-2.5 font-semibold text-[var(--ds-gray-1000)]">{chk.record_type || "A"}</td>
                                  <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                    <span className="inline-flex items-center gap-1.5">
                                      {chk.record_name || "@"}
                                      <button type="button" title="Copy name"
                                        onClick={() => { void navigator.clipboard?.writeText(chk.record_name || "@"); setMsg({ kind: "ok", text: "Copied record name." }); }}
                                        className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                        <Copy size={11} />
                                      </button>
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                    <span className="inline-flex items-center gap-1.5">
                                      {chk.record_value}
                                      <button type="button" title="Copy value"
                                        onClick={() => { void navigator.clipboard?.writeText(chk.record_value || ""); setMsg({ kind: "ok", text: "Copied DNS value." }); }}
                                        className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                        <Copy size={11} />
                                      </button>
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-[var(--ds-gray-700)]">Disabled (DNS only)</td>
                                </tr>
                                {chk.verify_txt_name && chk.verify_txt_value && st !== "valid" && (
                                  <tr className="border-t border-[var(--ds-gray-alpha-400)]">
                                    <td className="px-3.5 py-2.5 font-semibold text-[var(--ds-gray-1000)]">TXT</td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                      <span className="inline-flex items-center gap-1.5">
                                        {chk.verify_txt_name}
                                        <button type="button" title="Copy TXT name"
                                          onClick={() => { void navigator.clipboard?.writeText(chk.verify_txt_name || ""); setMsg({ kind: "ok", text: "Copied TXT name." }); }}
                                          className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                          <Copy size={11} />
                                        </button>
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                      <span className="inline-flex items-center gap-1.5 break-all">
                                        {chk.verify_txt_value}
                                        <button type="button" title="Copy TXT value"
                                          onClick={() => { void navigator.clipboard?.writeText(chk.verify_txt_value || ""); setMsg({ kind: "ok", text: "Copied TXT value." }); }}
                                          className="shrink-0 text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                          <Copy size={11} />
                                        </button>
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-700)]">DNS only</td>
                                  </tr>
                                )}
                                {chk.ssl_txt_name && chk.ssl_txt_value && st !== "valid" && (
                                  <tr className="border-t border-[var(--ds-gray-alpha-400)]">
                                    <td className="px-3.5 py-2.5 font-semibold text-[var(--ds-gray-1000)]">TXT</td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                      <span className="inline-flex items-center gap-1.5">
                                        {chk.ssl_txt_name}
                                        <button type="button" title="Copy SSL TXT name"
                                          onClick={() => { void navigator.clipboard?.writeText(chk.ssl_txt_name || ""); setMsg({ kind: "ok", text: "Copied SSL TXT name." }); }}
                                          className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                          <Copy size={11} />
                                        </button>
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-1000)]">
                                      <span className="inline-flex items-center gap-1.5 break-all">
                                        {chk.ssl_txt_value}
                                        <button type="button" title="Copy SSL TXT value"
                                          onClick={() => { void navigator.clipboard?.writeText(chk.ssl_txt_value || ""); setMsg({ kind: "ok", text: "Copied SSL TXT value." }); }}
                                          className="shrink-0 text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]">
                                          <Copy size={11} />
                                        </button>
                                      </span>
                                    </td>
                                    <td className="px-3.5 py-2.5 text-[var(--ds-gray-700)]">DNS only</td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB: ROUTING & FIREWALL ==================== */}
      {tab === "routing" && (
        <div className="space-y-4">
          {kind === "php" && <JetGateShieldCard websiteId={appId} domain={domain} demo={demo} />}
          <LiveFirewallPanel projectId={appId} domain={domain} demo={demo} onSync={({ rateLimit: rl, blockedIPs: ips }) => { setRateLimit(rl); setBlockedIPs(ips); }} />
          <section className={`${card} p-5 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Layer-7 DDoS Protection &amp; Rate Limiting</h3>
                <p className={noteCls}>Throttle HTTP flood bursts and concurrent connections per IP directly at Nginx (returns HTTP 429).</p>
              </div>
              <button type="button" className={btnPrimary} disabled={busy === "routing-save"} onClick={() => void saveRoutingAndFirewall()}>
                <Shield size={13} /> {busy === "routing-save" ? "Applying…" : "Save & Apply to Nginx"}
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {([
                ["off", "Off", "No Nginx request throttle"],
                ["relaxed", "Relaxed (50 req/s)", "High-traffic apps · 60 conn/IP"],
                ["normal", "Normal (20 req/s)", "Recommended · 30 conn/IP"],
                ["strict", "Under Attack (5 req/s)", "Aggressive flood block · 15 conn/IP"],
              ] as const).map(([val, title, sub]) => (
                <button key={val} type="button" onClick={() => setRateLimit(val)}
                  className={`rounded-lg border p-3.5 text-left transition ${
                    rateLimit === val
                      ? "border-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]"
                      : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] hover:border-[var(--ds-gray-500)]"
                  }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">{title}</span>
                    {rateLimit === val && <CheckCircle2 size={14} className="text-emerald-500" />}
                  </div>
                  <div className="mt-1 text-[11.5px] text-[var(--ds-gray-700)]">{sub}</div>
                </button>
              ))}
            </div>
          </section>

          <section className={`${card} p-5 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Redirects (301 / 302)</h3>
                <p className={noteCls}>Route legacy paths to new URLs directly at Nginx (equivalent to Vercel <code>redirects</code>).</p>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_100px_auto]">
              <input value={newRedFrom} onChange={(e) => setNewRedFrom(e.target.value)} placeholder="/old-page" className={`${inputCls} font-mono`} />
              <input value={newRedTo} onChange={(e) => setNewRedTo(e.target.value)} placeholder="/new-page or https://..." className={`${inputCls} font-mono`} />
              <select value={newRedCode} onChange={(e) => setNewRedCode(Number(e.target.value) === 302 ? 302 : 301)}
                className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 text-[13px] text-[var(--ds-gray-1000)]">
                <option value={301}>301</option>
                <option value={302}>302</option>
              </select>
              <button type="button" className={btnGhost} onClick={() => {
                const f = newRedFrom.trim();
                const t = newRedTo.trim();
                if (!f || !t) return;
                setRedirects((prev) => [...prev, { from: f.startsWith("/") ? f : `/${f}`, to: t, code: newRedCode }]);
                setNewRedFrom(""); setNewRedTo("");
              }}><Plus size={13.5} /> Add</button>
            </div>

            <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
              {redirects.length ? redirects.map((r, idx) => (
                <div key={`${r.from}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 font-mono text-[12.5px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-[var(--ds-background-200)] px-1.5 py-0.5 text-[11px] text-[var(--ds-gray-900)]">{r.code}</span>
                    <span className="text-[var(--ds-gray-1000)]">{r.from}</span>
                    <span className="text-[var(--ds-gray-700)]">→</span>
                    <span className="text-[var(--ds-gray-900)]">{r.to}</span>
                  </div>
                  <button type="button" className={btnDanger} onClick={() => setRedirects((prev) => prev.filter((_, i) => i !== idx))}>
                    <Trash2 size={12.5} />
                  </button>
                </div>
              )) : <div className="p-5 text-center text-[12.5px] text-[var(--ds-gray-700)]">No redirect rules configured yet.</div>}
            </div>
          </section>

          <section className={`${card} p-5 space-y-4`}>
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Firewall — IP Blocklist</h3>
              <p className={noteCls}>Block abusive IPv4/IPv6 addresses or CIDR subnets from accessing this project (returns HTTP 403).</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input value={newBlockIP} onChange={(e) => setNewBlockIP(e.target.value)} placeholder="e.g. 203.0.113.50 or 198.51.100.0/24"
                className={`${inputCls} min-w-[240px] flex-1 font-mono`} />
              <button type="button" className={btnGhost} onClick={() => {
                const ip = newBlockIP.trim();
                if (!ip || blockedIPs.includes(ip)) return;
                setBlockedIPs((prev) => [...prev, ip]);
                setNewBlockIP("");
              }}><Plus size={13.5} /> Block IP</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {blockedIPs.length ? blockedIPs.map((ip) => (
                <span key={ip} className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 font-mono text-[12px] text-red-300">
                  {ip}
                  <button type="button" onClick={() => setBlockedIPs((prev) => prev.filter((x) => x !== ip))} className="hover:text-white"><X size={11} /></button>
                </span>
              )) : <span className="text-[12.5px] text-[var(--ds-gray-700)]">No blocked IPs.</span>}
            </div>
          </section>
          <NginxRulesPanel projectId={appId} domain={domain} kind={kind} demo={demo} />
          <MalwareScannerPanel projectId={appId} domain={domain} demo={demo} />
        </div>
      )}

      {/* ==================== TAB: CRON JOBS (Vercel Crons) ==================== */}
      {tab === "crons" && (
        <section className={`${card} p-5 space-y-4`}>
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Project Cron Jobs</h3>
            <p className={noteCls}>Schedule recurring HTTP requests to endpoints on <code className="font-mono">{domain}</code> (like Vercel Cron Jobs).</p>
          </div>

          <form onSubmit={createProjectCron} className="grid gap-2.5 sm:grid-cols-[160px_1fr_95px_auto]">
            <input required value={cronSched} onChange={(e) => setCronSched(e.target.value)} placeholder="0 * * * *" className={`${inputCls} font-mono`} />
            <input required value={cronPath} onChange={(e) => setCronPath(e.target.value)} placeholder="/api/cron/sync" className={`${inputCls} font-mono`} />
            <select value={cronMethod} onChange={(e) => setCronMethod(e.target.value === "POST" ? "POST" : "GET")}
              className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 text-[13px] text-[var(--ds-gray-1000)]">
              <option value="GET">GET</option>
              <option value="POST">POST</option>
            </select>
            <button type="submit" className={btnPrimary} disabled={busy === "cron-add"}>
              <Clock size={13} /> Add Cron
            </button>
          </form>

          <div className="flex flex-wrap gap-1.5 text-[11.5px]">
            {[
              ["Every 5 min", "*/5 * * * *"],
              ["Hourly", "0 * * * *"],
              ["Daily (00:00)", "0 0 * * *"],
              ["Weekly (Sun)", "0 0 * * 0"],
            ].map(([label, expr]) => (
              <button key={expr} type="button" onClick={() => setCronSched(expr)}
                className="rounded-full border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2.5 py-0.5 text-[var(--ds-gray-900)] hover:border-[var(--ds-gray-1000)]">
                {label} <code className="ml-1 font-mono text-[10.5px] text-[var(--ds-gray-700)]">{expr}</code>
              </button>
            ))}
          </div>

          <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
            {crons.length ? crons.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[12.5px]">
                    <span className="rounded bg-[var(--ds-background-200)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ds-gray-1000)]">{c.schedule}</span>
                    <span className="text-[var(--ds-gray-700)]">{c.method}</span>
                    <span className="text-[var(--ds-gray-1000)]">{c.path}</span>
                    {typeof c.last_status === "number" && c.last_status > 0 && (
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] ${
                        c.last_status < 400 ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                      }`}>HTTP {c.last_status}</span>
                    )}
                  </div>
                  <div className="text-[11.5px] text-[var(--ds-gray-700)]">
                    {c.last_run_at ? `Last run ${fmtWhen(c.last_run_at)} (${c.last_duration_ms ?? 0}ms)` : "Never run yet"}
                    {c.last_error ? ` · ${c.last_error}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" className={btnGhost} disabled={busy === `cron-run-${c.id}`} onClick={() => void runProjectCronNow(c.id)}>
                    <Play size={12} /> {busy === `cron-run-${c.id}` ? "Running…" : "Run Now"}
                  </button>
                  <button type="button" className={btnDanger} disabled={busy === `cron-del-${c.id}`} onClick={() => void deleteProjectCron(c.id)}>
                    <Trash2 size={12.5} />
                  </button>
                </div>
              </div>
            )) : <div className="p-6 text-center text-[13px] text-[var(--ds-gray-700)]">No cron jobs scheduled for this project yet.</div>}
          </div>
        </section>
      )}

      {/* ==================== TAB 5: LOGS (BUILD + RUNTIME / PHP) ==================== */}
      {tab === "logs" && (
        <div className="space-y-4">
          {!isPhp && (
            <section className={`${card} p-5`}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Build Logs</h3>
                  {selectedDep && <StatusDot status={pick(selectedDep, "status")} />}
                  <span className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">{activeLogLines.length} lines</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {deployments.length > 1 && (
                    <select value={pick(selectedDep ?? {}, "id")}
                      onChange={(e) => setSelectedDep(deployments.find((d) => pick(d, "id") === e.target.value) ?? null)}
                      className="h-8 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2 font-mono text-[12px] text-[var(--ds-gray-1000)]">
                      {deployments.map((d) => (
                        <option key={pick(d, "id")} value={pick(d, "id")}>
                          {pick(d, "release") || pick(d, "id").slice(0, 14)} ({pick(d, "status")})
                        </option>
                      ))}
                    </select>
                  )}
                  <input value={logFilter} onChange={(e) => setLogFilter(e.target.value)}
                    placeholder="Find in logs…" className="h-8 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 text-[12px] text-[var(--ds-gray-1000)] outline-none" />
                  <button type="button" className={btnGhost} onClick={() => void navigator.clipboard?.writeText(activeLogRaw)}>
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
              <pre className="nice-scroll max-h-[380px] min-h-[180px] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[#0a0a0a] p-4 font-mono text-[12px] leading-relaxed text-[#ededed]">
                {filteredLogLines.join("\n") || "(no build logs recorded for this deployment)"}
              </pre>
            </section>
          )}

          {(isPhp || runtime !== "static") && (
            <section className={`${card} p-5`}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">{isPhp ? "Nginx / PHP Error Logs" : "Runtime Logs"}</h3>
                <button type="button" className={btnGhost} onClick={() => void loadRuntimeLogs()}>
                  <RefreshCw size={13} /> Refresh
                </button>
              </div>
              <pre className="nice-scroll max-h-[340px] min-h-[160px] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[#0a0a0a] p-4 font-mono text-[12px] leading-relaxed text-[#ededed]">
                {runtimeLogs || "(click Refresh to load logs)"}
              </pre>
            </section>
          )}
        </div>
      )}

      {/* ==================== TAB 6: ENVIRONMENT VARIABLES (Apps) ==================== */}
      {tab === "env" && !isPhp && (
        <section className={`${card} p-5 space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Environment Variables</h3>
              <p className={noteCls}>Encrypted at rest and injected at both build time and runtime. <code>PORT</code> is managed automatically.</p>
            </div>
            <button type="button" className={btnGhost} onClick={() => setBulkOpen((v) => !v)}>
              {bulkOpen ? "Hide .env paste" : "Paste .env file"}
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
            <input value={newKey} onChange={(e) => setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
              placeholder="KEY (e.g. DATABASE_URL)" className={`${inputCls} font-mono`} />
            <input value={newVal} onChange={(e) => setNewVal(e.target.value)}
              placeholder="Value or secret" className={`${inputCls} font-mono`} />
            <button type="button" className={btnPrimary} onClick={() => {
              const k = newKey.trim();
              if (!k) return;
              setEnvRows((prev) => {
                const idx = prev.findIndex((x) => x.key === k);
                if (idx >= 0) return prev.map((x, i) => (i === idx ? { key: k, value: newVal } : x));
                return [...prev, { key: k, value: newVal }];
              });
              setNewKey(""); setNewVal("");
            }}><Plus size={13.5} /> Add</button>
          </div>

          {bulkOpen && (
            <div className="space-y-2 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
              <textarea rows={4} value={bulkText} onChange={(e) => setBulkText(e.target.value)}
                placeholder={"DATABASE_URL=postgres://...\nNEXT_PUBLIC_API_URL=https://..."} className={`${inputCls} font-mono`} />
              <div className="flex justify-end gap-2">
                <button type="button" className={btnGhost} onClick={() => { setBulkOpen(false); setBulkText(""); }}>Cancel</button>
                <button type="button" className={btnPrimary} onClick={() => {
                  const parsed = parseDotEnv(bulkText);
                  if (parsed.length) {
                    setEnvRows((prev) => {
                      const map = new Map(prev.map((x) => [x.key, x.value]));
                      for (const p of parsed) map.set(p.key, p.value);
                      return [...map.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => a.key.localeCompare(b.key));
                    });
                  }
                  setBulkText(""); setBulkOpen(false);
                }}>Import variables</button>
              </div>
            </div>
          )}

          <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
            {envRows.length ? envRows.map((entry, idx) => {
              const shown = Boolean(revealed[entry.key]);
              return (
                <div key={`${entry.key}-${idx}`} className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
                  <span className="min-w-[160px] font-mono text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{entry.key}</span>
                  <input type={shown ? "text" : "password"} value={entry.value}
                    onChange={(e) => setEnvRows((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                    className="min-w-[180px] flex-1 rounded bg-transparent px-2 py-1 font-mono text-[12.5px] text-[var(--ds-gray-900)] outline-none focus:bg-[var(--ds-gray-100)]" />
                  <button type="button" className={btnGhost} onClick={() => setRevealed((r) => ({ ...r, [entry.key]: !r[entry.key] }))}>
                    {shown ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                  <button type="button" className={btnGhost} onClick={() => { void navigator.clipboard?.writeText(entry.value); setMsg({ kind: "ok", text: `Copied ${entry.key}` }); }}>
                    <Copy size={13} />
                  </button>
                  <button type="button" className={btnDanger} onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}>
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            }) : (
              <div className="p-6 text-center text-[13px] text-[var(--ds-gray-700)]">No environment variables configured yet.</div>
            )}
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={btnGhost} disabled={busy === "env-save"} onClick={() => void saveEnvVars(false)}>Save only</button>
            <button type="button" className={btnPrimary} disabled={busy === "env-save"} onClick={() => void saveEnvVars(true)}>
              {runtime === "static" ? "Save Variables" : "Save & Restart App"}
            </button>
          </div>
        </section>
      )}

      {/* ==================== TAB 7: SETTINGS ==================== */}
      {tab === "settings" && (
        <div className="space-y-4">
          {isPhp && <SiteCloneCard websiteId={appId} domain={domain} demo={demo} />}
          {!isPhp && (
            <>
              <section className={`${card} p-5`}>
                <h3 className="mb-3 text-[14px] font-semibold text-[var(--ds-gray-1000)]">Build, Output &amp; Runtime Settings</h3>
                <form onSubmit={saveSettings} className="grid gap-3 sm:grid-cols-2">
                  <label><span className={labelCls}>Primary Domain</span>
                    <input required value={domainInput} onChange={(e) => setDomainInput(e.target.value)} className={inputCls} />
                  </label>
                  <label><span className={labelCls}>{runtime === "static" ? "Port (Nginx static)" : "Localhost Port"}</span>
                    <input disabled={runtime === "static"} value={runtime === "static" ? "Nginx" : portInput} onChange={(e) => setPortInput(e.target.value)} className={inputCls} />
                  </label>
                  <label><span className={labelCls}>Build Preset</span>
                    <select value={buildPresetInput} onChange={(e) => setBuildPresetInput(e.target.value)}
                      className="w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 py-2 text-[13px] text-[var(--ds-gray-1000)]">
                      <option value="none">none (no build step)</option>
                      <option value="npm-build">npm-build (npm ci + npm run build)</option>
                      <option value="npm-ci">npm-ci (npm ci only)</option>
                      <option value="pip-requirements">pip-requirements (venv + pip install)</option>
                      <option value="bun-build">bun-build (bun install + build)</option>
                    </select>
                  </label>
                  <label><span className={labelCls}>Default Git Branch</span>
                    <input value={branchInput} onChange={(e) => setBranchInput(e.target.value)} placeholder="main" className={`${inputCls} font-mono`} />
                  </label>
                  <label><span className={labelCls}>Output Directory Override (static/SPA)</span>
                    <input value={outputDirInput} onChange={(e) => setOutputDirInput(e.target.value)} placeholder="e.g. dist, out, build (blank = preset default)" className={`${inputCls} font-mono`} />
                  </label>
                  <label><span className={labelCls}>Root Directory (monorepo subfolder)</span>
                    <input value={rootDirInput} onChange={(e) => setRootDirInput(e.target.value)} placeholder="e.g. apps/web (blank = repo root)" className={`${inputCls} font-mono`} />
                  </label>
                  <div className="sm:col-span-2">
                    <button className={btnPrimary} disabled={busy === "settings-save"}>Save Build &amp; Runtime Settings</button>
                  </div>
                </form>
              </section>

              <section className={`${card} p-5 space-y-3`}>
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Git Repository &amp; Auto-Deploy Webhook</h3>
                  <p className={noteCls}>Add this webhook URL to GitHub / GitLab to trigger automatic rebuilds on every push.</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-[1.5fr_0.7fr_auto]">
                  <input value={repoInput} onChange={(e) => setRepoInput(e.target.value)} placeholder="https://github.com/user/repo.git" className={`${inputCls} font-mono text-[12.5px]`} />
                  <input value={branchInput} onChange={(e) => setBranchInput(e.target.value)} placeholder="main" className={`${inputCls} font-mono text-[12.5px]`} />
                  <button type="button" className={btnPrimary} disabled={busy === "redeploy"} onClick={() => void redeploy(repoInput, branchInput)}>
                    Deploy Repo
                  </button>
                </div>
                {webhookUrl && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <input readOnly value={webhookUrl} className={`${inputCls} min-w-[240px] flex-1 font-mono text-[12px]`} />
                    <button type="button" className={btnGhost} onClick={() => { void navigator.clipboard?.writeText(webhookUrl); setMsg({ kind: "ok", text: "Webhook URL copied." }); }}>
                      <Copy size={13} /> Copy
                    </button>
                    <button type="button" className={btnGhost} onClick={async () => {
                      await apiRequest(`/api/v1/apps/${encodeURIComponent(appId)}/webhook/rotate`, "POST", {});
                      setMsg({ kind: "ok", text: "Webhook token rotated." });
                      await loadAll();
                    }}>
                      <Webhook size={13} /> Rotate
                    </button>
                  </div>
                )}
              </section>
            </>
          )}

          {isPhp && (
            <section className={`${card} p-5 space-y-3`}>
              <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">PHP Website Controls</h3>
              <p className={noteCls}>Manage PHP version, SSL certificate, File Manager, Git Deploy, and Staging from Websites.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnGhost} onClick={() => go("websites:php")}>PHP Settings &amp; INI</button>
                <button type="button" className={btnGhost} onClick={() => go("websites:ssl")}>SSL Certificates</button>
                <button type="button" className={btnGhost} onClick={() => go("websites:git")}>Git Deploy</button>
                <button type="button" className={btnGhost} onClick={() => go("websites:staging")}>Staging &amp; Maintenance</button>
              </div>
            </section>
          )}

          {/* Maintenance Mode Card (works for both Apps & PHP Websites) */}
          <section className={`${card} p-5 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">Maintenance Mode</h3>
                <p className={noteCls}>Show a clean HTTP 503 Maintenance page to visitors while you perform updates.</p>
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                maintMode ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-400"
              }`}>
                {maintMode ? "Maintenance Active" : "Live"}
              </span>
            </div>
            <div>
              <label className={labelCls}>Maintenance Message</label>
              <input value={maintMsg} onChange={(e) => setMaintMsg(e.target.value)}
                placeholder="We are currently performing scheduled maintenance. Please check back shortly."
                className={inputCls} />
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={maintMode ? btnGhost : btnPrimary} disabled={busy === "maint"} onClick={() => void toggleMaintenance(true)}>
                Enable Maintenance
              </button>
              <button type="button" className={maintMode ? btnPrimary : btnGhost} disabled={busy === "maint"} onClick={() => void toggleMaintenance(false)}>
                Disable Maintenance
              </button>
            </div>
          </section>

          <section className={`${card} border-red-500/30 p-5`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[14px] font-semibold text-red-400">Danger Zone</h3>
                <p className={noteCls}>Delete this project, its Nginx vhost, and deployment configuration.</p>
              </div>
              <button type="button" className={btnDanger} onClick={async () => {
                if (!await confirmDialog(`Permanently delete ${name} (${domain})?`)) return;
                try {
                  await apiRequest(isPhp ? `/api/v1/websites/${encodeURIComponent(appId)}` : `/api/v1/apps/${encodeURIComponent(appId)}`, "DELETE");
                  onBack();
                } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
              }}>
                <X size={13} /> Delete Project
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
