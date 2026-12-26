import { confirmDialog } from "./confirm-dialog";
// SPDX-License-Identifier: AGPL-3.0-only
// v0.6.0 pages: Developer (Node/Python apps + Git deployments),
// Cache & Backups v2 (Redis/FastCGI cache, schedules, S3 destinations,
// upload/encrypt), and Plugins & Remote (plugin manifests, remote jobs,
// job secrets, CSR certificate helper).
// The v0.6 API client helpers are not in api.ts yet, so this file talks
// to /api/v1 directly with fetch + getToken() (same auth as api.ts) and
// parses responses tolerantly (array, {data:[...]}, nested `fields`).
// Demo mode never fakes a change.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CheckCircle2, CircleAlert, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Rocket, Trash2, Webhook, X } from "lucide-react";
import { DEMO_TOKEN, getToken } from "./api";
import { brand } from "./config/brand";

const card = "rounded-lg bg-[var(--ds-background-100)] border border-[var(--ds-gray-alpha-400)]";
const inputCls = "w-full rounded-md bg-[var(--ds-background-100)] px-3 py-2 text-[13.5px] text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] outline-none placeholder:text-[var(--ds-gray-700)] hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]";
const labelCls = "mb-1.5 block text-[12.5px] font-medium text-[var(--ds-gray-900)]";
const btnPrimary = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[13px] font-medium text-[var(--ds-background-100)] transition-opacity hover:opacity-85 disabled:opacity-45";
const btnGhost = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] transition-colors hover:bg-[var(--ds-gray-100)] hover:border-[var(--ds-gray-500)] disabled:opacity-45";
const btnDanger = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-red-900)] border border-red-500/30 transition-colors hover:bg-[var(--ds-red-100)] disabled:opacity-45";
const thCls = "px-4 py-2.5 font-medium";
const tdCls = "px-4 py-3";
const noteCls = "text-[12.5px] leading-relaxed text-[var(--ds-gray-900)]";
const preCls = "nice-scroll max-h-[320px] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[#0a0a0a] p-4 font-mono text-[12px] leading-relaxed text-[#ededed]";

type Msg = { kind: "ok" | "err"; text: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const DEMO_MSG: Msg = { kind: "err", text: "Demo mode — the API is offline, so changes are disabled. Sign in on a real install to make changes." };

function Banner({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return <p role="status" className={`rounded-xl px-4 py-3 text-[13.5px] font-medium ring-1 ${msg.kind === "ok"
    ? "bg-emerald-500/10 text-emerald-800 ring-emerald-600/25 dark:text-emerald-200"
    : "bg-red-500/10 text-red-700 ring-red-600/25 dark:text-red-300"}`}>{msg.text}</p>;
}
function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: string }) {
  const tones: Record<string, string> = {
    green: "bg-emerald-500/10 text-emerald-700 ring-emerald-600/25 dark:text-emerald-300",
    amber: "bg-amber-500/10 text-amber-700 ring-amber-600/25 dark:text-amber-300",
    red: "bg-red-500/10 text-red-700 ring-red-600/25 dark:text-red-300",
    slate: "bg-slate-500/10 text-slate-600 ring-slate-500/25 dark:text-slate-300",
    teal: "bg-teal-500/10 text-teal-700 ring-teal-600/25 dark:text-teal-300",
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${tones[tone] ?? tones.slate}`}>{children}</span>;
}
const tableHead = (cols: string[]) => (
  <thead><tr className="border-b border-slate-900/[.06] bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400 dark:border-white/10 dark:bg-white/[.03]">
    {cols.map((c) => <th key={c} className={thCls}>{c}</th>)}
  </tr></thead>
);
const emptyRow = (cols: number, text: string) => (
  <tr><td colSpan={cols} className="px-5 py-8 text-center text-[13.5px] text-slate-500 dark:text-slate-400">{text}</td></tr>
);
function tone(s: string): string {
  const v = s.toLowerCase();
  if (["active", "running", "online", "up", "installed", "enabled", "ready", "success", "succeeded", "completed", "done", "ok"].includes(v)) return "green";
  if (["down", "offline", "failed", "error", "exited", "dead", "disabled"].includes(v)) return "red";
  if (["pending", "queued", "running_job", "building", "deploying", "paused", "coming"].includes(v)) return "amber";
  return "slate";
}

/* ---------- tolerant API layer (v0.6 endpoints, not in api.ts yet) ---------- */

type Row = Record<string, unknown>;
interface Resp { data: unknown; message?: string }

async function req(path: string, method = "GET", body?: unknown): Promise<Resp> {
  const token = getToken();
  const res = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token && token !== DEMO_TOKEN ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  if (!res.ok) {
    const b = (parsed ?? {}) as { error?: { message?: string }; message?: string };
    throw new Error(b.error?.message ?? b.message ?? `Request failed (${res.status})`);
  }
  if (parsed && typeof parsed === "object" && "data" in (parsed as Row)) {
    const p = parsed as { data: unknown; message?: string };
    return { data: p.data, message: p.message };
  }
  return { data: parsed, message: undefined };
}
const enc = encodeURIComponent;

/** Accept [..], {items:[..]}, {apps:[..]} … — first array value wins. */
function listOf(data: unknown): Row[] {
  if (Array.isArray(data)) return data as Row[];
  if (data && typeof data === "object") {
    for (const v of Object.values(data as Row)) {
      if (Array.isArray(v)) return v as Row[];
    }
  }
  return [];
}
const asRow = (data: unknown): Row =>
  data && typeof data === "object" && !Array.isArray(data) ? (data as Row) : {};

/** Read a field from the row itself or its nested `fields` bag. */
function pick(r: Row, ...keys: string[]): unknown {
  const fields = asRow(r.fields);
  for (const k of keys) {
    if (r[k] !== undefined && r[k] !== null && r[k] !== "") return r[k];
    if (fields[k] !== undefined && fields[k] !== null && fields[k] !== "") return fields[k];
  }
  return undefined;
}
const s = (r: Row, ...keys: string[]): string => {
  const v = pick(r, ...keys);
  return v === undefined ? "" : String(v);
};
const b = (r: Row, ...keys: string[]): boolean => pick(r, ...keys) === true;
const idOf = (r: Row): string => s(r, "id", "uuid", "name");
const when = (r: Row, ...keys: string[]): string => {
  const v = s(r, ...keys);
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString();
};
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return env;
}

function useRunner(demo: boolean, setMsg: (m: Msg) => void) {
  const [busy, setBusy] = useState("");
  async function run(key: string, fn: () => Promise<Resp>, okText: string): Promise<Resp | null> {
    if (demo) { setMsg(DEMO_MSG); return null; }
    setBusy(key); setMsg(null);
    try {
      const res = await fn();
      setMsg({ kind: "ok", text: res.message || okText });
      return res;
    } catch (e) { setMsg({ kind: "err", text: errText(e) }); return null; }
    finally { setBusy(""); }
  }
  return { busy, run };
}

function SectionHead({ title, onRefresh }: { title: string; onRefresh?: () => void }) {
  return (
    <div className="flex items-center px-5 py-4">
      <h2 className="text-[15px] font-bold">{title}</h2>
      {onRefresh && <button className={`${btnGhost} ml-auto`} onClick={onRefresh}>↻ Refresh</button>}
    </div>
  );
}

/* ---------------- Developer: apps + deployments ---------------- */

const START_PRESETS: Record<string, string[]> = {
  node: ["next-start", "nuxt-start", "astro-start", "sveltekit-start", "nestjs-start", "node-server", "node-index", "node-app", "npm-start"],
  python: ["fastapi-uvicorn", "django-gunicorn", "flask-gunicorn", "gunicorn-app", "uvicorn-main", "python-app"],
  ruby: ["ruby-puma", "ruby-app"],
  go: ["go-app", "go-run"],
  bun: ["bun-start", "bun-index", "bun-server"],
  static: ["static-dist", "static-out", "static-root"],
};
const WORKER_PRESETS = ["laravel-queue", "node-worker", "python-worker"];
const BUILD_PRESETS = [
  "none", "npm-build", "npm-install-build", "npm-ci", "npm-install",
  "bun-build", "pip-requirements", "go-build", "ruby-bundle", "composer-install",
];

interface FrameworkTemplate {
  id: string;
  label: string;
  runtime: string;
  startPreset: string;
  buildPreset: string;
  port: string;
  tag: string;
}

const FRAMEWORKS: FrameworkTemplate[] = [
  { id: "nextjs", label: "Next.js", runtime: "node", startPreset: "next-start", buildPreset: "npm-build", port: "3000", tag: "SSR" },
  { id: "vite", label: "Vite / React / Vue", runtime: "static", startPreset: "static-dist", buildPreset: "npm-build", port: "0", tag: "SPA" },
  { id: "nuxt", label: "Nuxt", runtime: "node", startPreset: "nuxt-start", buildPreset: "npm-build", port: "3000", tag: "SSR" },
  { id: "astro", label: "Astro", runtime: "node", startPreset: "astro-start", buildPreset: "npm-build", port: "4321", tag: "SSR" },
  { id: "sveltekit", label: "SvelteKit", runtime: "node", startPreset: "sveltekit-start", buildPreset: "npm-build", port: "3000", tag: "SSR" },
  { id: "express", label: "Node / Express", runtime: "node", startPreset: "node-server", buildPreset: "npm-ci", port: "3000", tag: "API" },
  { id: "nestjs", label: "NestJS", runtime: "node", startPreset: "nestjs-start", buildPreset: "npm-build", port: "3000", tag: "API" },
  { id: "fastapi", label: "FastAPI", runtime: "python", startPreset: "fastapi-uvicorn", buildPreset: "pip-requirements", port: "8000", tag: "Python" },
  { id: "django", label: "Django", runtime: "python", startPreset: "django-gunicorn", buildPreset: "pip-requirements", port: "8000", tag: "Python" },
  { id: "flask", label: "Flask", runtime: "python", startPreset: "flask-gunicorn", buildPreset: "pip-requirements", port: "8000", tag: "Python" },
  { id: "go", label: "Go", runtime: "go", startPreset: "go-app", buildPreset: "go-build", port: "8080", tag: "Binary" },
  { id: "bun", label: "Bun", runtime: "bun", startPreset: "bun-start", buildPreset: "bun-build", port: "3000", tag: "TS/JS" },
  { id: "ruby", label: "Ruby / Rails", runtime: "ruby", startPreset: "ruby-puma", buildPreset: "ruby-bundle", port: "3000", tag: "Puma" },
  { id: "static", label: "Static HTML", runtime: "static", startPreset: "static-root", buildPreset: "none", port: "0", tag: "Nginx" },
];

interface RuntimeStatus { id: string; name: string; available: boolean; version: string }
interface QuotaInfo { apps_used: number; apps_limit: number; plan_name: string }
interface EnvEntry { key: string; value: string }

function parseDotEnvEntries(text: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = stripped.indexOf("=");
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    let value = stripped.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) out.push({ key, value });
  }
  return out;
}

export function DeveloperPage({ demo }: { demo: boolean }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [apps, setApps] = useState<Row[]>([]);
  const [deployments, setDeployments] = useState<Row[]>([]);
  const [runtimes, setRuntimes] = useState<RuntimeStatus[]>([]);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [logs, setLogs] = useState("");
  const [logsFor, setLogsFor] = useState("");
  const { busy, run } = useRunner(demo, setMsg);

  // create-app form
  const [framework, setFramework] = useState("nextjs");
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [runtime, setRuntime] = useState("node");
  const [port, setPort] = useState("3000");
  const [startPreset, setStartPreset] = useState("next-start");
  const [envText, setEnvText] = useState("");

  // deploy form
  const [deployAppId, setDeployAppId] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [buildPreset, setBuildPreset] = useState("npm-build");

  // Vercel-style Env Vars modal state
  const [envApp, setEnvApp] = useState<Row | null>(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envEntries, setEnvEntries] = useState<EnvEntry[]>([]);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");

  // Auto-deploy Webhook modal state
  const [hookApp, setHookApp] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const [a, d, rt] = await Promise.allSettled([
      req("/api/v1/apps"),
      req("/api/v1/deployments"),
      req("/api/v1/developer/runtimes"),
    ]);
    if (a.status === "fulfilled") setApps(listOf(a.value.data));
    else setMsg({ kind: "err", text: errText(a.reason) });
    if (d.status === "fulfilled") setDeployments(listOf(d.value.data));
    if (rt.status === "fulfilled") {
      const dObj = asRow(rt.value.data);
      if (Array.isArray(dObj.runtimes)) setRuntimes(dObj.runtimes as RuntimeStatus[]);
      if (dObj.quota && typeof dObj.quota === "object") setQuota(dObj.quota as QuotaInfo);
    }
  }, []);
  useEffect(() => { if (!demo) void load(); }, [demo, load]);
  useEffect(() => {
    if (!deployAppId && apps.length) setDeployAppId(idOf(apps[0]));
  }, [apps, deployAppId]);

  function applyFramework(fw: FrameworkTemplate) {
    setFramework(fw.id);
    setRuntime(fw.runtime);
    setStartPreset(fw.startPreset);
    setBuildPreset(fw.buildPreset);
    setPort(fw.port);
  }

  async function openEnvModal(app: Row) {
    setEnvApp(app);
    setRevealed({});
    setNewKey("");
    setNewVal("");
    setBulkOpen(false);
    setBulkText("");
    if (demo) {
      setEnvEntries([{ key: "NODE_ENV", value: "production" }, { key: "DATABASE_URL", value: "postgres://user:pass@127.0.0.1:5432/app" }]);
      return;
    }
    setEnvLoading(true);
    try {
      const res = await req(`/api/v1/apps/${enc(idOf(app))}/env`);
      const envObj = asRow(asRow(res.data).env);
      const entries = Object.entries(envObj)
        .map(([k, v]) => ({ key: k, value: String(v ?? "") }))
        .sort((a, b) => a.key.localeCompare(b.key));
      setEnvEntries(entries);
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
      setEnvEntries([]);
    } finally {
      setEnvLoading(false);
    }
  }

  async function saveEnvVars(restartAfter: boolean) {
    if (!envApp) return;
    const id = idOf(envApp);
    const map: Record<string, string> = {};
    for (const row of envEntries) {
      const k = row.key.trim();
      if (k) map[k] = row.value;
    }
    const ok = await run(`env-${id}`, async () => {
      const r = await req(`/api/v1/apps/${enc(id)}`, "PATCH", { env: map });
      if (restartAfter && s(envApp, "runtime") !== "static") {
        await req(`/api/v1/apps/${enc(id)}/restart`, "POST", {}).catch(() => null);
      }
      return r;
    }, restartAfter && s(envApp, "runtime") !== "static"
      ? "Environment variables saved and app restarted."
      : "Environment variables saved.");
    if (ok) {
      setEnvApp(null);
      await load();
    }
  }

  async function createApp(e: FormEvent) {
    e.preventDefault();
    const res = await run("create-app", () => req("/api/v1/apps", "POST", {
      name, domain, runtime, framework,
      port: runtime === "static" ? 0 : (Number(port) || 0),
      start_preset: startPreset,
      build_preset: buildPreset,
      env: parseEnv(envText),
    }), "App created.");
    if (res) { setName(""); setDomain(""); setEnvText(""); await load(); }
  }

  async function createDeployment(e: FormEvent) {
    e.preventDefault();
    if (!deployAppId) { setMsg({ kind: "err", text: "Create an app first, then deploy to it." }); return; }
    const res = await run("deploy", () => req("/api/v1/deployments", "POST", {
      app_id: deployAppId, repo_url: repoUrl, branch, build_preset: buildPreset,
    }), "Deployment finished.");
    if (res) { setRepoUrl(""); await load(); }
  }

  const atLimit = Boolean(quota && quota.apps_limit > 0 && quota.apps_used >= quota.apps_limit);

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      {demo && <Banner msg={{ kind: "err", text: "Demo mode — Developer apps need a real install (Node, Python, Go, Bun, Ruby, or Static Nginx)." }} />}

      {/* Runtime Readiness & Plan Quota Bar */}
      {(runtimes.length > 0 || quota) && (
        <section className={`${card} flex flex-wrap items-center justify-between gap-3 px-5 py-3.5`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold uppercase tracking-wide text-[var(--ds-gray-900)]">Runtimes</span>
            {runtimes.map((rt) => (
              <span key={rt.id} title={rt.available ? (rt.version || "Available") : "Not installed on this server"}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${
                  rt.available
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-gray-100)] text-[var(--ds-gray-800)] opacity-70"
                }`}>
                {rt.available ? <CheckCircle2 className="h-3 w-3" /> : <CircleAlert className="h-3 w-3" />}
                {rt.name}
              </span>
            ))}
          </div>
          {quota && (
            <div className="flex items-center gap-2 text-[12.5px]">
              <span className="text-[var(--ds-gray-900)]">Plan ({quota.plan_name}):</span>
              <Badge tone={atLimit ? "amber" : "slate"}>
                {quota.apps_limit > 0 ? `${quota.apps_used} / ${quota.apps_limit} apps` : `${quota.apps_used} / ∞ apps`}
              </Badge>
            </div>
          )}
        </section>
      )}

      <section data-section="apps" className={`${card} overflow-hidden`}>
        <SectionHead title="Apps (Next.js / Node / Python / Go / Bun / Ruby / Static)" onRefresh={() => void load()} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-left text-[13.5px]">
            {tableHead(["App", "Domain", "Runtime & Preset", "Env Vars", "Status", "Actions"])}
            <tbody>
              {apps.length ? apps.map((a) => {
                const id = idOf(a);
                const status = s(a, "status", "state") || "unknown";
                const envKeys = Array.isArray(a.env_keys) ? a.env_keys : [];
                const isStatic = s(a, "runtime") === "static";
                const hasRepo = Boolean(s(a, "repo_url"));
                return (
                  <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={tdCls}>
                      <div className="font-semibold">{s(a, "name") || id}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {s(a, "framework") ? `${s(a, "framework")} · ` : ""}{id}
                      </div>
                    </td>
                    <td className={tdCls}>
                      <div>{s(a, "domain") || "—"}</div>
                      {!isStatic && s(a, "port") && <div className="font-mono text-[11px] text-slate-400">127.0.0.1:{s(a, "port")}</div>}
                    </td>
                    <td className={tdCls}>
                      <Badge tone="slate">{s(a, "runtime") || "—"}</Badge>
                      <span className="ml-2 font-mono text-[12px] text-slate-400">{s(a, "start_preset")}</span>
                    </td>
                    <td className={tdCls}>
                      <button type="button" className={btnGhost} onClick={() => void openEnvModal(a)}>
                        <KeyRound className="h-3.5 w-3.5" />
                        {envKeys.length} var{envKeys.length === 1 ? "" : "s"}
                      </button>
                    </td>
                    <td className={tdCls}><Badge tone={tone(status)}>● {status}</Badge></td>
                    <td className={tdCls}><div className="flex flex-wrap gap-1.5">
                      {hasRepo && (
                        <button type="button" className={btnGhost} disabled={busy === `redeploy-${id}`}
                          onClick={async () => {
                            if (await run(`redeploy-${id}`, () => req("/api/v1/deployments", "POST", {
                              app_id: id, repo_url: s(a, "repo_url"),
                              branch: s(a, "branch") || "main",
                              build_preset: s(a, "build_preset") || "none",
                            }), "Redeploy finished.")) await load();
                          }}>
                          <Rocket className="h-3.5 w-3.5" /> Redeploy
                        </button>
                      )}
                      <button type="button" className={btnGhost} onClick={() => setHookApp(a)} title="Auto-deploy webhook URL">
                        <Webhook className="h-3.5 w-3.5" /> Hook
                      </button>
                      {!isStatic && (
                        <button type="button" className={btnGhost} disabled={busy === id} onClick={async () => {
                          if (await run(id, () => req(`/api/v1/apps/${enc(id)}/restart`, "POST", {}), "App restarted.")) await load();
                        }}><RefreshCw className="h-3.5 w-3.5" /> Restart</button>
                      )}
                      {!isStatic && (
                        <button type="button" className={btnGhost} disabled={busy === `logs-${id}`} onClick={async () => {
                          const res = await run(`logs-${id}`, () => req(`/api/v1/apps/${enc(id)}/logs`), "Logs loaded.");
                          if (res) {
                            const d = res.data;
                            setLogsFor(s(a, "name") || id);
                            setLogs(typeof d === "string" ? d
                              : s(asRow(d), "logs", "output", "text") || JSON.stringify(d, null, 2) || "(no logs)");
                          }
                        }}>Logs</button>
                      )}
                      <button type="button" className={btnDanger} disabled={busy === id} onClick={async () => {
                        if (!await confirmDialog(`Delete app ${s(a, "name") || id}? Its service and proxy vhost are removed.`)) return;
                        if (await run(id, () => req(`/api/v1/apps/${enc(id)}`, "DELETE"), "App deleted.")) await load();
                      }}>Delete</button>
                    </div></td>
                  </tr>
                );
              }) : emptyRow(6, "No apps yet — pick a framework below (Next.js, Vite, FastAPI, Go, Bun, Static) to create your first app.")}
            </tbody>
          </table>
        </div>
        <p className={`px-5 pb-4 ${noteCls}`}>
          Dynamic apps listen on <code>127.0.0.1:$PORT</code> behind an Nginx reverse proxy; Static/SPA apps are served directly by Nginx with SPA fallback routing.
        </p>
      </section>

      {logs && (
        <section className={`${card} p-5`}>
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-bold">Logs{logsFor ? ` — ${logsFor}` : ""}</h2>
            <button type="button" className={btnGhost} onClick={() => setLogs("")}><X className="h-3.5 w-3.5" /> Close</button>
          </div>
          <pre className={`${preCls} mt-3`}>{logs}</pre>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section data-section="create-app" className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Create app</h2>
          <p className={`mt-1 ${noteCls}`}>Pick a framework preset — runtime, start command, build command, and port are pre-filled automatically.</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {FRAMEWORKS.map((fw) => (
              <button key={fw.id} type="button" onClick={() => applyFramework(fw)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium transition ${
                  framework === fw.id
                    ? "border-[var(--ds-gray-1000)] bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                    : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] text-[var(--ds-gray-900)] hover:border-[var(--ds-gray-500)] hover:text-[var(--ds-gray-1000)]"
                }`}>
                <span>{fw.label}</span>
                <span className="opacity-65 text-[10.5px]">{fw.tag}</span>
              </button>
            ))}
          </div>
          <form onSubmit={createApp} className="mt-4 space-y-3">
            {atLimit && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] text-amber-800 dark:text-amber-200">
                Your plan ({quota?.plan_name}) allows {quota?.apps_limit} app(s) and you already have {quota?.apps_used}. Delete an app or upgrade your plan to add more.
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>App name</span>
                <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="my-nextjs-app" className={inputCls} /></label>
              <label><span className={labelCls}>Domain</span>
                <input required value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="app.example.com" className={inputCls} /></label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label><span className={labelCls}>Runtime</span>
                <select value={runtime} onChange={(e) => {
                  const nextRt = e.target.value;
                  setRuntime(nextRt);
                  setStartPreset(START_PRESETS[nextRt][0]);
                  setPort(nextRt === "static" ? "0" : nextRt === "python" ? "8000" : nextRt === "go" ? "8080" : "3000");
                }} className={inputCls}>
                  <option value="node">Node.js</option>
                  <option value="python">Python</option>
                  <option value="go">Go</option>
                  <option value="bun">Bun</option>
                  <option value="ruby">Ruby</option>
                  <option value="static">Static / SPA (Nginx)</option>
                </select></label>
              <label><span className={labelCls}>{runtime === "static" ? "Port (Nginx)" : "Port (0 = auto)"}</span>
                <input type="number" min={0} max={65535} disabled={runtime === "static"} value={runtime === "static" ? "0" : port}
                  onChange={(e) => setPort(e.target.value)} className={inputCls} /></label>
              <label><span className={labelCls}>Start preset</span>
                <select value={startPreset} onChange={(e) => setStartPreset(e.target.value)} className={inputCls}>
                  {(START_PRESETS[runtime] ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
                </select></label>
            </div>
            <label className="block"><span className={labelCls}>Initial Environment Variables (optional — paste .env, editable anytime)</span>
              <textarea value={envText} onChange={(e) => setEnvText(e.target.value)} rows={3} placeholder={"NODE_ENV=production\nNEXT_PUBLIC_API_URL=https://api.example.com"} className={`${inputCls} font-mono text-[12.5px]`} /></label>
            <button className={btnPrimary} disabled={busy === "create-app" || atLimit}>{busy === "create-app" ? "Creating…" : "Create app"}</button>
          </form>
        </section>

        <section data-section="deploy" className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Deploy from Git</h2>
          <p className={`mt-1 ${noteCls}`}>Clone from GitHub, GitLab, or Bitbucket, inject your app's environment variables at build time, build, and switch live atomically.</p>
          <form onSubmit={createDeployment} className="mt-4 space-y-3">
            <label className="block"><span className={labelCls}>App</span>
              <select required value={deployAppId} onChange={(e) => setDeployAppId(e.target.value)} className={inputCls}>
                <option value="">— choose an app —</option>
                {apps.map((a) => <option key={idOf(a)} value={idOf(a)}>{s(a, "name") || idOf(a)} ({s(a, "runtime")})</option>)}
              </select></label>
            <label className="block"><span className={labelCls}>Repository URL (HTTPS .git)</span>
              <input required value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} placeholder="https://github.com/you/your-app.git" className={inputCls} /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>Branch</span>
                <input required value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" className={inputCls} /></label>
              <label><span className={labelCls}>Build preset</span>
                <select value={buildPreset} onChange={(e) => setBuildPreset(e.target.value)} className={inputCls}>
                  {BUILD_PRESETS.map((p) => <option key={p} value={p}>{p}</option>)}
                </select></label>
            </div>
            <button className={btnPrimary} disabled={busy === "deploy"}>{busy === "deploy" ? "Building & Deploying…" : "Deploy now"}</button>
            <p className={noteCls}>
              Your app's saved <strong>Environment Variables</strong> (e.g. <code>NEXT_PUBLIC_*</code>, <code>VITE_*</code>) are injected automatically during build.
              After your first deploy, use <strong>Hook</strong> on any app to auto-deploy on every <code>git push</code>.
            </p>
          </form>
        </section>
      </div>

      <section data-section="deployments" className={`${card} overflow-hidden`}>
        <SectionHead title="Deployments" onRefresh={() => void load()} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-[13.5px]">
            {tableHead(["Deployment", "App", "Repository", "Branch & Preset", "Status", "When", "Actions"])}
            <tbody>
              {deployments.length ? deployments.map((d) => {
                const id = idOf(d);
                const status = s(d, "status", "state") || "unknown";
                const appName = s(apps.find((a) => idOf(a) === s(d, "app_id")) ?? {}, "name");
                const buildLog = s(d, "log_tail");
                return (
                  <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={`${tdCls} font-mono text-[12px]`}>{id.slice(0, 18)}</td>
                    <td className={tdCls}>{appName || s(d, "app_id") || "—"}</td>
                    <td className={`${tdCls} max-w-[240px] truncate font-mono text-[12px]`} title={s(d, "repo_url")}>{s(d, "repo_url") || "—"}</td>
                    <td className={tdCls}>
                      <span>{s(d, "branch") || "—"}</span>
                      {s(d, "build_preset") && <span className="ml-2 font-mono text-[11px] text-slate-400">{s(d, "build_preset")}</span>}
                    </td>
                    <td className={tdCls}><Badge tone={tone(status)}>● {status}</Badge></td>
                    <td className={tdCls}>{when(d, "created_at", "started_at", "finished_at")}</td>
                    <td className={tdCls}><div className="flex flex-wrap gap-1.5">
                      {buildLog && (
                        <button type="button" className={btnGhost} onClick={() => { setLogsFor(`Build ${id.slice(0, 12)}`); setLogs(buildLog); }}>Build log</button>
                      )}
                      <button type="button" className={btnGhost} disabled={busy === id} onClick={async () => {
                        if (!await confirmDialog("Roll back to this deployment? The app restarts on this release.")) return;
                        if (await run(id, () => req(`/api/v1/deployments/${enc(id)}/rollback`, "POST", {}), "Rollback finished.")) await load();
                      }}>Rollback</button>
                    </div></td>
                  </tr>
                );
              }) : emptyRow(7, "No deployments yet — deploy an app from Git above.")}
            </tbody>
          </table>
        </div>
      </section>

      {/* Vercel-style Environment Variables & Credentials Modal */}
      {envApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setEnvApp(null)}>
          <div className={`${card} w-full max-w-2xl overflow-hidden shadow-2xl`} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-bold">Environment Variables — {s(envApp, "name")}</h3>
                <p className={noteCls}>Encrypted at rest, injected at build time and runtime. <code>PORT</code> is managed automatically.</p>
              </div>
              <button type="button" className={btnGhost} onClick={() => setEnvApp(null)}><X className="h-4 w-4" /></button>
            </div>
            <div className="max-h-[65vh] space-y-4 overflow-y-auto p-5">
              {/* Add single env var */}
              <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
                <input value={newKey} onChange={(e) => setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
                  placeholder="KEY (e.g. DATABASE_URL)" className={`${inputCls} font-mono text-[12.5px]`} />
                <input value={newVal} onChange={(e) => setNewVal(e.target.value)}
                  placeholder="Value or secret" className={`${inputCls} font-mono text-[12.5px]`} />
                <button type="button" className={btnPrimary} onClick={() => {
                  const k = newKey.trim();
                  if (!k) return;
                  setEnvEntries((prev) => {
                    const idx = prev.findIndex((x) => x.key === k);
                    if (idx >= 0) return prev.map((x, i) => (i === idx ? { key: k, value: newVal } : x));
                    return [...prev, { key: k, value: newVal }];
                  });
                  setNewKey(""); setNewVal("");
                }}><Plus className="h-3.5 w-3.5" /> Add</button>
              </div>

              {/* Bulk .env paste */}
              <div>
                <button type="button" className="text-[12px] font-medium text-[var(--ds-gray-900)] underline-offset-2 hover:underline"
                  onClick={() => setBulkOpen((v) => !v)}>
                  {bulkOpen ? "Hide .env bulk paste" : "Paste .env file (bulk import)"}
                </button>
                {bulkOpen && (
                  <div className="mt-2 space-y-2">
                    <textarea rows={4} value={bulkText} onChange={(e) => setBulkText(e.target.value)}
                      placeholder={"DATABASE_URL=postgres://...\nOPENAI_API_KEY=sk-...\nNEXT_PUBLIC_SITE_URL=https://..."}
                      className={`${inputCls} font-mono text-[12px]`} />
                    <button type="button" className={btnGhost} onClick={() => {
                      const parsed = parseDotEnvEntries(bulkText);
                      if (!parsed.length) return;
                      setEnvEntries((prev) => {
                        const map = new Map(prev.map((x) => [x.key, x.value]));
                        for (const p of parsed) map.set(p.key, p.value);
                        return [...map.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => a.key.localeCompare(b.key));
                      });
                      setBulkText("");
                      setBulkOpen(false);
                    }}>Import {parseDotEnvEntries(bulkText).length || ""} variable(s)</button>
                  </div>
                )}
              </div>

              {/* Existing variables list */}
              {envLoading ? (
                <p className={noteCls}>Decrypting environment variables…</p>
              ) : envEntries.length === 0 ? (
                <p className={`${noteCls} rounded-lg border border-dashed border-[var(--ds-gray-alpha-400)] p-4 text-center`}>
                  No environment variables yet. Add one above or paste a <code>.env</code> file.
                </p>
              ) : (
                <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
                  {envEntries.map((entry, idx) => {
                    const isShown = Boolean(revealed[entry.key]);
                    return (
                      <div key={`${entry.key}-${idx}`} className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
                        <span className="min-w-[150px] font-mono text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{entry.key}</span>
                        <input
                          type={isShown ? "text" : "password"}
                          value={entry.value}
                          onChange={(e) => setEnvEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                          className="min-w-[180px] flex-1 rounded bg-transparent px-2 py-1 font-mono text-[12.5px] text-[var(--ds-gray-900)] outline-none focus:bg-[var(--ds-gray-100)]"
                        />
                        <button type="button" className={btnGhost} title={isShown ? "Hide value" : "Reveal value"}
                          onClick={() => setRevealed((r) => ({ ...r, [entry.key]: !r[entry.key] }))}>
                          {isShown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                        <button type="button" className={btnGhost} title="Copy value"
                          onClick={() => { void navigator.clipboard?.writeText(entry.value); setMsg({ kind: "ok", text: `Copied ${entry.key}` }); }}>
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" className={btnDanger} title="Remove variable"
                          onClick={() => setEnvEntries((prev) => prev.filter((_, i) => i !== idx))}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--ds-gray-alpha-400)] px-5 py-3.5">
              <button type="button" className={btnGhost} onClick={() => setEnvApp(null)}>Cancel</button>
              <button type="button" className={btnGhost} disabled={busy === `env-${idOf(envApp)}`} onClick={() => void saveEnvVars(false)}>Save only</button>
              <button type="button" className={btnPrimary} disabled={busy === `env-${idOf(envApp)}`} onClick={() => void saveEnvVars(true)}>
                {s(envApp, "runtime") === "static" ? "Save variables" : "Save & Restart app"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Auto-Deploy Webhook Modal */}
      {hookApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setHookApp(null)}>
          <div className={`${card} w-full max-w-xl overflow-hidden shadow-2xl`} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-bold">Auto-Deploy Webhook — {s(hookApp, "name")}</h3>
                <p className={noteCls}>Add this URL to GitHub / GitLab Webhooks (or call via POST) to auto-build &amp; redeploy on push.</p>
              </div>
              <button type="button" className={btnGhost} onClick={() => setHookApp(null)}><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-3 p-5">
              {s(hookApp, "webhook_token") ? (
                <>
                  <div>
                    <span className={labelCls}>Deploy Hook URL (POST)</span>
                    <div className="flex gap-2">
                      <input readOnly value={`${window.location.origin}/api/v1/webhooks/app/${s(hookApp, "webhook_token")}`}
                        className={`${inputCls} font-mono text-[12px]`} />
                      <button type="button" className={btnPrimary} onClick={() => {
                        void navigator.clipboard?.writeText(`${window.location.origin}/api/v1/webhooks/app/${s(hookApp, "webhook_token")}`);
                        setMsg({ kind: "ok", text: "Webhook URL copied." });
                      }}><Copy className="h-3.5 w-3.5" /> Copy</button>
                    </div>
                  </div>
                  <p className={noteCls}>
                    Repository configured: <code>{s(hookApp, "repo_url") || "none yet — run one manual Git deploy first"}</code> ({s(hookApp, "branch") || "main"}, preset <code>{s(hookApp, "build_preset") || "none"}</code>).
                  </p>
                </>
              ) : (
                <p className={noteCls}>Click <strong>Generate / Rotate token</strong> below to create a deploy hook URL for this app.</p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" className={btnGhost} disabled={busy === `hook-${idOf(hookApp)}`} onClick={async () => {
                  const res = await run(`hook-${idOf(hookApp)}`, () => req(`/api/v1/apps/${enc(idOf(hookApp))}/webhook/rotate`, "POST", {}), "Webhook token rotated.");
                  if (res) {
                    setHookApp(asRow(res.data));
                    await load();
                  }
                }}><RefreshCw className="h-3.5 w-3.5" /> {s(hookApp, "webhook_token") ? "Rotate token" : "Generate token"}</button>
                <button type="button" className={btnPrimary} onClick={() => setHookApp(null)}>Done</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <WorkersSection demo={demo} />
    </div>
  );
}

/* ---------------- Queue workers (systemd, preset-only) ---------------- */

function WorkersSection({ demo }: { demo: boolean }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [workers, setWorkers] = useState<Row[]>([]);
  const [logs, setLogs] = useState("");
  const [name, setName] = useState("");
  const [preset, setPreset] = useState(WORKER_PRESETS[0]);
  const [workingDir, setWorkingDir] = useState("");
  const { busy, run } = useRunner(demo, setMsg);
  const load = useCallback(async () => {
    try { const r = await req("/api/v1/workers"); setWorkers(listOf(r.data)); }
    catch (e) { setMsg({ kind: "err", text: errText(e) }); }
  }, []);
  useEffect(() => { if (!demo) void load(); }, [demo, load]);
  async function createWorker(e: FormEvent) {
    e.preventDefault();
    const res = await run("create-worker", () => req("/api/v1/workers", "POST", {
      name, preset, working_dir: workingDir,
    }), "Worker created.");
    if (res) { setName(""); setWorkingDir(""); await load(); }
  }
  return (
    <section data-section="workers" className={`${card} overflow-hidden`}>
      <SectionHead title="Queue workers" onRefresh={() => void load()} />
      <div className="px-5"><Banner msg={msg} /></div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-[13.5px]">
          {tableHead(["Worker", "Preset", "Working directory", "Status", "Actions"])}
          <tbody>
            {workers.length ? workers.map((w) => {
              const id = idOf(w);
              const status = s(w, "status", "state") || "unknown";
              return (
                <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                  <td className={tdCls}><div className="font-semibold">{s(w, "name") || id}</div>
                    <div className="font-mono text-[11px] text-slate-400">{s(w, "slug") || id}</div></td>
                  <td className={tdCls}><Badge tone="teal">{s(w, "preset") || "—"}</Badge>
                    <span className="ml-2 font-mono text-[12px] text-slate-400">{s(w, "command")}</span></td>
                  <td className={`${tdCls} max-w-[260px] truncate font-mono text-[12px]`} title={s(w, "working_dir")}>{s(w, "working_dir") || "—"}</td>
                  <td className={tdCls}><Badge tone={tone(status)}>● {status}</Badge></td>
                  <td className={tdCls}><div className="flex flex-wrap gap-1.5">
                    <button className={btnGhost} disabled={busy === id} onClick={async () => {
                      if (await run(id, () => req(`/api/v1/workers/${enc(id)}/restart`, "POST", {}), "Worker restarted.")) await load();
                    }}>Restart</button>
                    <button className={btnGhost} disabled={busy === `wlogs-${id}`} onClick={async () => {
                      const res = await run(`wlogs-${id}`, () => req(`/api/v1/workers/${enc(id)}/logs`), "Logs loaded.");
                      if (res) setLogs(typeof res.data === "string" ? res.data
                        : s(asRow(res.data), "logs", "output", "text") || JSON.stringify(res.data, null, 2) || "(no logs)");
                    }}>Logs</button>
                    <button className={btnDanger} disabled={busy === id} onClick={async () => {
                      if (!await confirmDialog(`Delete worker ${s(w, "name") || id}? Its systemd unit is removed; your files stay.`)) return;
                      if (await run(id, () => req(`/api/v1/workers/${enc(id)}`, "DELETE"), "Worker deleted.")) await load();
                    }}>Delete</button>
                  </div></td>
                </tr>
              );
            }) : emptyRow(5, demo ? "No workers in demo mode." : "No queue workers yet — create one below (Laravel queue, Node or Python worker).")}
          </tbody>
        </table>
      </div>
      {logs && <div className="px-5 pb-4"><pre className={preCls}>{logs}</pre></div>}
      <form onSubmit={createWorker} className="grid gap-3 px-5 pb-5 sm:grid-cols-4">
        <label><span className={labelCls}>Name</span>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="mail-queue" className={inputCls} /></label>
        <label><span className={labelCls}>Preset</span>
          <select value={preset} onChange={(e) => setPreset(e.target.value)} className={inputCls}>
            {WORKER_PRESETS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select></label>
        <label className="sm:col-span-2"><span className={labelCls}>Working directory (inside a site/app)</span>
          <input required value={workingDir} onChange={(e) => setWorkingDir(e.target.value)} placeholder="/var/www/example.com/public_html" className={`${inputCls} font-mono`} /></label>
        <div className="sm:col-span-4 flex flex-wrap items-center gap-3">
          <button className={btnPrimary} disabled={busy === "create-worker"}>{busy === "create-worker" ? "Creating…" : "Create worker"}</button>
          <p className={noteCls}>Workers run as systemd units with Restart=always and resource limits.
            Presets only — free-form shell commands are never accepted.</p>
        </div>
      </form>
    </section>
  );
}

/* ---------------- Cache & Backups v2 ---------------- */

export function CacheBackupsPage({ demo }: { demo: boolean }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [cacheStatus, setCacheStatus] = useState<Row | null>(null);
  const [websites, setWebsites] = useState<Row[]>([]);
  const [websiteId, setWebsiteId] = useState("");
  const [siteCache, setSiteCache] = useState<Row | null>(null);
  const [redisOn, setRedisOn] = useState(false);
  const [fastcgiOn, setFastcgiOn] = useState(false);
  const [schedules, setSchedules] = useState<Row[]>([]);
  const [destinations, setDestinations] = useState<Row[]>([]);
  const [backups, setBackups] = useState<Row[]>([]);
  const { busy, run } = useRunner(demo, setMsg);

  // schedule form
  const [schedWebsiteId, setSchedWebsiteId] = useState("");
  const [frequency, setFrequency] = useState("daily");
  const [retention, setRetention] = useState("3");
  const [nextRunDate, setNextRunDate] = useState("");
  const [schedEnabled, setSchedEnabled] = useState(true);

  // destination form
  const [destName, setDestName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");

  // upload / encrypt
  const [backupId, setBackupId] = useState("");
  const [destinationId, setDestinationId] = useState("");
  const [passphrase, setPassphrase] = useState("");

  const load = useCallback(async () => {
    const [cs, ws, sc, ds, bk] = await Promise.allSettled([
      req("/api/v1/cache/status"), req("/api/v1/websites"),
      req("/api/v1/backup-schedules"), req("/api/v1/backup-destinations"),
      req("/api/v1/backups"),
    ]);
    if (cs.status === "fulfilled") setCacheStatus(asRow(cs.value.data));
    if (ws.status === "fulfilled") setWebsites(listOf(ws.value.data));
    if (sc.status === "fulfilled") setSchedules(listOf(sc.value.data));
    if (ds.status === "fulfilled") setDestinations(listOf(ds.value.data));
    if (bk.status === "fulfilled") setBackups(listOf(bk.value.data));
    const failed = [cs, ws, sc, ds, bk].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (failed) setMsg({ kind: "err", text: errText(failed.reason) });
  }, []);
  useEffect(() => { if (!demo) void load(); }, [demo, load]);
  useEffect(() => {
    if (!websiteId && websites.length) setWebsiteId(idOf(websites[0]));
    if (!schedWebsiteId && websites.length) setSchedWebsiteId(idOf(websites[0]));
  }, [websites, websiteId, schedWebsiteId]);
  useEffect(() => {
    if (!backupId && backups.length) setBackupId(idOf(backups[0]));
    if (!destinationId && destinations.length) setDestinationId(idOf(destinations[0]));
  }, [backups, destinations, backupId, destinationId]);

  const loadSiteCache = useCallback(async (id: string) => {
    if (!id || demo) return;
    try {
      const res = await req(`/api/v1/websites/${enc(id)}/cache`);
      const row = asRow(res.data);
      setSiteCache(row);
      setRedisOn(b(row, "redis_object_cache", "redis"));
      setFastcgiOn(b(row, "fastcgi_cache", "fastcgi"));
    } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
  }, [demo]);
  useEffect(() => { void loadSiteCache(websiteId); }, [websiteId, loadSiteCache]);

  const websiteLabel = (id: string) =>
    s(websites.find((w) => idOf(w) === id) ?? {}, "domain") || id || "—";
  const redisInfo = cacheStatus ? asRow(cacheStatus.redis) : {};
  const redisInstalled = cacheStatus
    ? pick(redisInfo, "installed") === true || b(cacheStatus, "redis_installed", "redis_available")
    : false;
  const redisRunning = cacheStatus
    ? pick(redisInfo, "running") === true || b(cacheStatus, "redis_running", "redis_active")
    : false;

  async function saveSiteCache(e: FormEvent) {
    e.preventDefault();
    if (!websiteId) { setMsg({ kind: "err", text: "Choose a website first." }); return; }
    const res = await run("cache-save", () => req(`/api/v1/websites/${enc(websiteId)}/cache`, "PUT", {
      redis_object_cache: redisOn, fastcgi_cache: fastcgiOn,
    }), "Cache settings saved.");
    if (res) { await loadSiteCache(websiteId); await load(); }
  }

  async function createSchedule(e: FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      website_id: schedWebsiteId, frequency,
      retention: Math.min(30, Math.max(1, Number(retention) || 3)),
      enabled: schedEnabled,
    };
    if (nextRunDate) {
      const dt = new Date(nextRunDate);
      if (!Number.isNaN(dt.getTime())) payload.next_run = dt.toISOString();
    }
    const res = await run("sched", () => req("/api/v1/backup-schedules", "POST", payload), "Auto backup schedule created.");
    if (res) { setNextRunDate(""); await load(); }
  }

  async function createDestination(e: FormEvent) {
    e.preventDefault();
    const res = await run("dest", () => req("/api/v1/backup-destinations", "POST", {
      name: destName, endpoint, bucket, region,
      access_key: accessKey, secret_key: secretKey,
    }), "Backup destination saved. Keys are stored encrypted and never shown again.");
    if (res) { setDestName(""); setEndpoint(""); setBucket(""); setRegion(""); setAccessKey(""); setSecretKey(""); await load(); }
  }

  const websiteOptions = websites.length
    ? websites.map((w) => <option key={idOf(w)} value={idOf(w)}>{s(w, "domain") || idOf(w)}</option>)
    : [<option key="none" value="">— no websites yet —</option>];

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      {demo && <Banner msg={{ kind: "err", text: "Demo mode — cache and backup settings need a real install (Redis: --with-redis, S3 upload: --with-rclone)." }} />}

      <section data-section="cache" className={`${card} p-5`}>
        <div className="flex items-center">
          <h2 className="text-[15px] font-bold">Cache status</h2>
          <button className={`${btnGhost} ml-auto`} onClick={() => void load()}>↻ Refresh</button>
        </div>
        {cacheStatus ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
            <Badge tone={redisInstalled ? (redisRunning ? "green" : "amber") : "red"}>
              Redis: {redisInstalled ? (redisRunning ? "running" : "installed, not running") : "not installed"}
            </Badge>
            {s(cacheStatus, "redis_version", "version") && <Badge tone="slate">v{s(cacheStatus, "redis_version", "version")}</Badge>}
            {s(cacheStatus, "fastcgi_cache_dir") && <Badge tone="slate">FastCGI dir: {s(cacheStatus, "fastcgi_cache_dir")}</Badge>}
            {s(cacheStatus, "message", "note", "error") && <span className={noteCls}>{s(cacheStatus, "message", "note", "error")}</span>}
          </div>
        ) : <p className={`mt-2 ${noteCls}`}>{demo ? "Status loads on a real install." : "Loading…"}</p>}
        {cacheStatus && !redisInstalled && (
          <>
            <pre className={`${preCls} mt-4`}>curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash -s -- --with-redis</pre>
            <p className={`mt-2 ${noteCls}`}>Re-running the installer is an upgrade: state, password, websites and mailboxes are preserved (with a backup). Redis binds to localhost only and is never opened in the firewall.</p>
          </>
        )}
        <p className={`mt-3 ${noteCls}`}>
          Honest notes: the Redis <strong>object cache</strong> toggle only wires the server side —
          WordPress still needs an object-cache plugin (e.g. “Redis Object Cache”) activated in
          wp-admin before it does anything. <strong>FastCGI cache</strong> is nginx page caching for
          PHP sites; purge it after publishing changes if visitors see stale pages. Neither cache
          is a CDN — there is no edge network in {brand.name} yet.
        </p>
      </section>

      <section data-section="cache-websites" className={`${card} p-5`}>
        <h2 className="text-[15px] font-bold">Per-website cache</h2>
        <form onSubmit={saveSiteCache} className="mt-4 space-y-3">
          <label className="block"><span className={labelCls}>Website</span>
            <select value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} className={inputCls}>{websiteOptions}</select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 ring-1 ring-slate-900/10 dark:ring-white/15">
              <input type="checkbox" checked={redisOn} onChange={(e) => setRedisOn(e.target.checked)} />
              <span className="text-[13.5px] font-semibold">Redis object cache</span>
            </label>
            <label className="flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 ring-1 ring-slate-900/10 dark:ring-white/15">
              <input type="checkbox" checked={fastcgiOn} onChange={(e) => setFastcgiOn(e.target.checked)} />
              <span className="text-[13.5px] font-semibold">Nginx FastCGI page cache</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={btnPrimary} disabled={busy === "cache-save"}>{busy === "cache-save" ? "Saving…" : "Save cache settings"}</button>
            <button type="button" className={btnGhost} disabled={!websiteId || busy === "cache-purge"} onClick={async () => {
              if (await run("cache-purge", () => req(`/api/v1/websites/${enc(websiteId)}/cache/purge`, "POST", {}), "Cache purged for this website.")) await loadSiteCache(websiteId);
            }}>Purge cache now</button>
          </div>
          {siteCache && s(siteCache, "note", "message") && <p className={noteCls}>{s(siteCache, "note", "message")}</p>}
        </form>
      </section>

      <section data-section="schedules" className={`${card} overflow-hidden`}>
        <SectionHead title="Backup schedules" onRefresh={() => void load()} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-[13.5px]">
            {tableHead(["Website", "Frequency", "Keep (max 30)", "Next run", "Last run", "Enabled", "Actions"])}
            <tbody>
              {schedules.length ? schedules.map((sc) => {
                const id = idOf(sc);
                return (
                  <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={tdCls}>{websiteLabel(s(sc, "website_id"))}</td>
                    <td className={tdCls}>{s(sc, "frequency") || "—"}</td>
                    <td className={tdCls}>{s(sc, "retention") || "—"} backups</td>
                    <td className={tdCls}>{when(sc, "next_run")}</td>
                    <td className={tdCls}>{when(sc, "last_run_at", "last_run")}</td>
                    <td className={tdCls}><Badge tone={b(sc, "enabled") ? "green" : "slate"}>{b(sc, "enabled") ? "enabled" : "disabled"}</Badge></td>
                    <td className={tdCls}><div className="flex flex-wrap gap-1.5">
                      <button className={btnGhost} disabled={busy === id} onClick={async () => {
                        if (await run(id, () => req(`/api/v1/backup-schedules/${enc(id)}/run`, "POST", {}), "Backup started.")) await load();
                      }}>Run now</button>
                      <button className={btnDanger} disabled={busy === id} onClick={async () => {
                        if (!await confirmDialog("Delete this backup schedule? Existing backups are kept.")) return;
                        if (await run(id, () => req(`/api/v1/backup-schedules/${enc(id)}`, "DELETE"), "Schedule deleted.")) await load();
                      }}>Delete</button>
                    </div></td>
                  </tr>
                );
              }) : emptyRow(7, "No auto backup schedules yet — add one below.")}
            </tbody>
          </table>
        </div>
        <form onSubmit={createSchedule} className="grid gap-3 border-t border-slate-900/5 px-5 py-4 dark:border-white/10 sm:grid-cols-2 lg:grid-cols-6">
          <label><span className={labelCls}>Website</span>
            <select required value={schedWebsiteId} onChange={(e) => setSchedWebsiteId(e.target.value)} className={inputCls}>{websiteOptions}</select></label>
          <label><span className={labelCls}>Frequency</span>
            <select value={frequency} onChange={(e) => setFrequency(e.target.value)} className={inputCls}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select></label>
          <label><span className={labelCls}>Custom date &amp; time (next run)</span>
            <input type="datetime-local" value={nextRunDate} onChange={(e) => setNextRunDate(e.target.value)} className={inputCls} /></label>
          <label><span className={labelCls}>Retention (1–30 max)</span>
            <input type="number" min={1} max={30} value={retention} onChange={(e) => setRetention(e.target.value)} className={inputCls} /></label>
          <label className="flex items-end gap-2.5 pb-2.5">
            <input type="checkbox" checked={schedEnabled} onChange={(e) => setSchedEnabled(e.target.checked)} />
            <span className="text-[13.5px] font-semibold">Enabled</span>
          </label>
          <div className="flex items-end">
            <button className={btnPrimary} disabled={busy === "sched"}>{busy === "sched" ? "Creating…" : "Add schedule"}</button>
          </div>
        </form>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section data-section="s3" className={`${card} overflow-hidden`}>
          <SectionHead title="S3 backup destinations" onRefresh={() => void load()} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-[13.5px]">
              {tableHead(["Name", "Bucket", "Region", "Endpoint"])}
              <tbody>
                {destinations.length ? destinations.map((d) => (
                  <tr key={idOf(d)} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={`${tdCls} font-semibold`}>{s(d, "name") || idOf(d)}</td>
                    <td className={`${tdCls} font-mono text-[12.5px]`}>{s(d, "bucket") || "—"}</td>
                    <td className={tdCls}>{s(d, "region") || "—"}</td>
                    <td className={`${tdCls} max-w-[200px] truncate font-mono text-[12px]`} title={s(d, "endpoint")}>{s(d, "endpoint") || "AWS default"}</td>
                  </tr>
                )) : emptyRow(4, "No destinations yet — add an S3-compatible bucket below.")}
              </tbody>
            </table>
          </div>
          <form onSubmit={createDestination} className="space-y-3 border-t border-slate-900/5 px-5 py-4 dark:border-white/10">
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>Name</span>
                <input required value={destName} onChange={(e) => setDestName(e.target.value)} placeholder="offsite-backups" className={inputCls} /></label>
              <label><span className={labelCls}>Bucket</span>
                <input required value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="my-backup-bucket" className={inputCls} /></label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>Endpoint (blank = AWS S3)</span>
                <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://s3.eu-central-1.amazonaws.com" className={inputCls} /></label>
              <label><span className={labelCls}>Region</span>
                <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="eu-central-1" className={inputCls} /></label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>Access key</span>
                <input required value={accessKey} onChange={(e) => setAccessKey(e.target.value)} autoComplete="off" className={`${inputCls} font-mono`} /></label>
              <label><span className={labelCls}>Secret key</span>
                <input required type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} autoComplete="new-password" className={`${inputCls} font-mono`} /></label>
            </div>
            <button className={btnPrimary} disabled={busy === "dest"}>{busy === "dest" ? "Saving…" : "Add destination"}</button>
            <p className={noteCls}>
              Uploads run through <strong>rclone</strong> (installer flag <code>--with-rclone</code>) —
              without it, uploads fail with an honest error. Keys are stored encrypted, never shown
              again, and should belong to a bucket-scoped user, not your root cloud account.
            </p>
          </form>
        </section>

        <section data-section="encrypted" className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Upload / encrypt a backup</h2>
          <div className="mt-4 space-y-3">
            <label className="block"><span className={labelCls}>Backup</span>
              <select value={backupId} onChange={(e) => setBackupId(e.target.value)} className={inputCls}>
                {backups.length ? backups.map((bk) => (
                  <option key={idOf(bk)} value={idOf(bk)}>
                    {s(bk, "name", "file", "filename") || idOf(bk)} · {websiteLabel(s(bk, "website_id"))} · {when(bk, "created_at")}
                  </option>
                )) : <option value="">— no backups yet (run one first) —</option>}
              </select></label>
            <label className="block"><span className={labelCls}>Destination</span>
              <select value={destinationId} onChange={(e) => setDestinationId(e.target.value)} className={inputCls}>
                {destinations.length ? destinations.map((d) => (
                  <option key={idOf(d)} value={idOf(d)}>{s(d, "name") || idOf(d)} ({s(d, "bucket")})</option>
                )) : <option value="">— add a destination first —</option>}
              </select></label>
            <button className={btnPrimary} disabled={!backupId || !destinationId || busy === "upload"} onClick={async () => {
              if (await run("upload", () => req(`/api/v1/backups/${enc(backupId)}/upload`, "POST", { destination_id: destinationId }), "Backup upload started.")) await load();
            }}>{busy === "upload" ? "Uploading…" : "Upload to destination"}</button>
            <hr className="border-slate-900/5 dark:border-white/10" />
            <label className="block"><span className={labelCls}>Encryption passphrase</span>
              <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" placeholder="Long passphrase — you will need it to restore" className={inputCls} /></label>
            <button className={btnGhost} disabled={!backupId || passphrase.length < 8 || busy === "encrypt"} onClick={async () => {
              if (!await confirmDialog("Encrypt this backup with the passphrase? Without the passphrase the backup cannot be restored — there is no recovery.")) return;
              const res = await run("encrypt", () => req(`/api/v1/backups/${enc(backupId)}/encrypt`, "POST", { passphrase }), "Backup encrypted.");
              if (res) { setPassphrase(""); await load(); }
            }}>{busy === "encrypt" ? "Encrypting…" : "Encrypt backup"}</button>
            <p className={noteCls}>
              Encrypt <strong>before</strong> uploading if the bucket is not fully yours. Store the
              passphrase in a password manager — {brand.name} does not keep a copy, and an encrypted
              backup without its passphrase is unrecoverable by design.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}

/* ---------------- Plugins & Remote jobs ---------------- */

export function PluginsRemotePage({ demo }: { demo: boolean }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [plugins, setPlugins] = useState<Row[]>([]);
  const [jobs, setJobs] = useState<Row[]>([]);
  const [servers, setServers] = useState<Row[]>([]);
  const [secretOut, setSecretOut] = useState("");
  const { busy, run } = useRunner(demo, setMsg);

  // plugin install form (manifest fields; JSON paste fills them)
  const [pName, setPName] = useState("");
  const [pVersion, setPVersion] = useState("");
  const [pDescription, setPDescription] = useState("");
  const [pPermissions, setPPermissions] = useState("");
  const [pChecksum, setPChecksum] = useState("");
  const [pSignature, setPSignature] = useState("");
  const [manifestJson, setManifestJson] = useState("");

  // remote job form
  const [jobServerId, setJobServerId] = useState("");
  const [command, setCommand] = useState("website.create");
  const [argsText, setArgsText] = useState("");

  // job-secret + CSR helpers
  const [secretServerId, setSecretServerId] = useState("");
  const [csrPem, setCsrPem] = useState("");

  const load = useCallback(async () => {
    const [pl, jb, sv] = await Promise.allSettled([
      req("/api/v1/plugins"), req("/api/v1/remote-jobs"), req("/api/v1/servers"),
    ]);
    if (pl.status === "fulfilled") setPlugins(listOf(pl.value.data));
    if (jb.status === "fulfilled") setJobs(listOf(jb.value.data));
    if (sv.status === "fulfilled") setServers(listOf(sv.value.data));
    const failed = [pl, jb, sv].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (failed) setMsg({ kind: "err", text: errText(failed.reason) });
  }, []);
  useEffect(() => { if (!demo) void load(); }, [demo, load]);
  useEffect(() => {
    const remote = servers.find((sv) => s(sv, "kind") !== "local") ?? servers[0];
    if (remote) {
      if (!jobServerId) setJobServerId(idOf(remote));
      if (!secretServerId) setSecretServerId(idOf(remote));
    }
  }, [servers, jobServerId, secretServerId]);

  const serverLabel = (id: string) => {
    const sv = servers.find((x) => idOf(x) === id);
    return sv ? (s(sv, "name", "hostname") || id) : (id || "—");
  };
  const serverOptions = servers.length
    ? servers.map((sv) => (
      <option key={idOf(sv)} value={idOf(sv)}>
        {s(sv, "name", "hostname") || idOf(sv)}{s(sv, "kind") ? ` (${s(sv, "kind")})` : ""}{s(sv, "status") ? ` — ${s(sv, "status")}` : ""}
      </option>
    ))
    : [<option key="none" value="">— no servers registered —</option>];

  function fillFromManifestJson() {
    try {
      const m = JSON.parse(manifestJson) as Row;
      const inner = asRow(m.manifest);
      const src = Object.keys(inner).length ? inner : m;
      setPName(s(src, "name"));
      setPVersion(s(src, "version"));
      setPDescription(s(src, "description"));
      const perms = pick(src, "permissions");
      setPPermissions(Array.isArray(perms) ? perms.map(String).join(", ") : s(src, "permissions"));
      setPChecksum(s(src, "checksum", "sha256"));
      setPSignature(s(src, "signature"));
      setMsg({ kind: "ok", text: "Manifest parsed — review the fields, then install." });
    } catch {
      setMsg({ kind: "err", text: "That is not valid manifest JSON." });
    }
  }

  async function installPlugin(e: FormEvent) {
    e.preventDefault();
    const res = await run("plugin-install", () => req("/api/v1/plugins/install", "POST", {
      manifest: {
        name: pName, version: pVersion, description: pDescription,
        permissions: pPermissions.split(",").map((p) => p.trim()).filter(Boolean),
        checksum: pChecksum, signature: pSignature,
      },
    }), "Plugin installed (disabled until you enable it).");
    if (res) {
      setPName(""); setPVersion(""); setPDescription("");
      setPPermissions(""); setPChecksum(""); setPSignature(""); setManifestJson("");
      await load();
    }
  }

  async function createJob(e: FormEvent) {
    e.preventDefault();
    const res = await run("job", () => req("/api/v1/remote-jobs", "POST", {
      server_id: jobServerId, command,
      args: parseEnv(argsText),
    }), "Remote job queued.");
    if (res) { setArgsText(""); await load(); }
  }

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      {demo && <Banner msg={{ kind: "err", text: "Demo mode — plugins and remote jobs need a real install and a registered remote server." }} />}

      <section data-section="plugins" className={`${card} overflow-hidden`}>
        <SectionHead title="Plugins" onRefresh={() => void load()} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-[13.5px]">
            {tableHead(["Plugin", "Version", "Permissions", "Status", "Actions"])}
            <tbody>
              {plugins.length ? plugins.map((p) => {
                const id = idOf(p);
                const enabled = b(p, "enabled") || s(p, "status").toLowerCase() === "enabled";
                const perms = pick(p, "permissions");
                return (
                  <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={tdCls}><div className="font-semibold">{s(p, "name") || id}</div>
                      <div className="max-w-[320px] truncate text-[12px] text-slate-400" title={s(p, "description")}>{s(p, "description")}</div></td>
                    <td className={`${tdCls} font-mono text-[12.5px]`}>{s(p, "version") || "—"}</td>
                    <td className={`${tdCls} font-mono text-[11.5px]`}>
                      {Array.isArray(perms) ? perms.map(String).join(", ") : (s(p, "permissions") || "—")}
                    </td>
                    <td className={tdCls}><Badge tone={enabled ? "green" : "slate"}>{enabled ? "enabled" : "disabled"}</Badge></td>
                    <td className={tdCls}><div className="flex flex-wrap gap-1.5">
                      {enabled
                        ? <button className={btnGhost} disabled={busy === id} onClick={async () => {
                            if (await run(id, () => req(`/api/v1/plugins/${enc(id)}/disable`, "POST", {}), "Plugin disabled.")) await load();
                          }}>Disable</button>
                        : <button className={btnGhost} disabled={busy === id} onClick={async () => {
                            if (await run(id, () => req(`/api/v1/plugins/${enc(id)}/enable`, "POST", {}), "Plugin enabled.")) await load();
                          }}>Enable</button>}
                      <button className={btnGhost} disabled={busy === `tok-${id}`} onClick={async () => {
                        const res = await run(`tok-${id}`, () => req(`/api/v1/plugins/${enc(id)}/token`, "POST", {}), "Plugin API token issued — copy it now, it is shown once.");
                        if (res) {
                          const d = asRow(res.data);
                          setSecretOut(s(d, "token", "api_token") || JSON.stringify(res.data, null, 2));
                        }
                      }}>Issue token</button>
                      <button className={btnDanger} disabled={busy === id} onClick={async () => {
                        if (!await confirmDialog(`Remove plugin ${s(p, "name") || id}? Its tokens stop working immediately.`)) return;
                        if (await run(id, () => req(`/api/v1/plugins/${enc(id)}`, "DELETE"), "Plugin removed.")) await load();
                      }}>Remove</button>
                    </div></td>
                  </tr>
                );
              }) : emptyRow(5, "No plugins installed — install one from a signed manifest below.")}
            </tbody>
          </table>
        </div>
        <p className={`px-5 pb-4 ${noteCls}`}>
          Honest notes: the backend verifies the <strong>checksum</strong> (SHA-256 of
          widget.html) when a zip is installed; the signature field is stored as declared and
          is <strong>not</strong> publisher-verified yet. New plugins start
          <strong> disabled</strong>. Only install manifests from sources you trust, and review the
          requested permissions: they define what the plugin's API token may do. There is no public
          plugin marketplace yet — manifests are pasted by an admin on purpose.
        </p>
      </section>

      {secretOut && (
        <section className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Shown once — copy now</h2>
          <pre className={`${preCls} mt-3`}>{secretOut}</pre>
          <button className={`${btnGhost} mt-3`} onClick={() => setSecretOut("")}>I saved it — hide</button>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section data-section="install-plugin" className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Install plugin from manifest</h2>
          <div className="mt-4 space-y-3">
            <label className="block"><span className={labelCls}>Paste manifest JSON (optional — fills the fields)</span>
              <textarea value={manifestJson} onChange={(e) => setManifestJson(e.target.value)} rows={3}
                placeholder={'{"name":"example","version":"1.0.0","description":"…","permissions":["read:status"],"checksum":"sha256:…","signature":"…"}'}
                className={`${inputCls} font-mono text-[12.5px]`} /></label>
            <button type="button" className={btnGhost} disabled={!manifestJson} onClick={fillFromManifestJson}>Fill fields from JSON</button>
          </div>
          <form onSubmit={installPlugin} className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className={labelCls}>Name</span>
                <input required value={pName} onChange={(e) => setPName(e.target.value)} placeholder="example-plugin" className={inputCls} /></label>
              <label><span className={labelCls}>Version</span>
                <input required value={pVersion} onChange={(e) => setPVersion(e.target.value)} placeholder="1.0.0" className={inputCls} /></label>
            </div>
            <label className="block"><span className={labelCls}>Description</span>
              <input value={pDescription} onChange={(e) => setPDescription(e.target.value)} placeholder="What this plugin does" className={inputCls} /></label>
            <label className="block"><span className={labelCls}>Permissions (comma separated)</span>
              <input value={pPermissions} onChange={(e) => setPPermissions(e.target.value)} placeholder="read:status, read:websites" className={`${inputCls} font-mono`} /></label>
            <label className="block"><span className={labelCls}>Checksum</span>
              <input required value={pChecksum} onChange={(e) => setPChecksum(e.target.value)} placeholder="sha256:…" className={`${inputCls} font-mono`} /></label>
            <label className="block"><span className={labelCls}>Signature</span>
              <textarea required value={pSignature} onChange={(e) => setPSignature(e.target.value)} rows={2} placeholder="Base64 signature from the plugin author" className={`${inputCls} font-mono text-[12.5px]`} /></label>
            <button className={btnPrimary} disabled={busy === "plugin-install"}>{busy === "plugin-install" ? "Verifying + installing…" : "Install plugin"}</button>
          </form>
        </section>

        <section data-section="remote-jobs" className={`${card} p-5`}>
          <h2 className="text-[15px] font-bold">Run a remote job</h2>
          <form onSubmit={createJob} className="mt-4 space-y-3">
            <label className="block"><span className={labelCls}>Server</span>
              <select required value={jobServerId} onChange={(e) => setJobServerId(e.target.value)} className={inputCls}>{serverOptions}</select></label>
            <label className="block"><span className={labelCls}>Command (allow-listed)</span>
              <select required value={command} onChange={(e) => setCommand(e.target.value)} className={`${inputCls} font-mono`}>
                <option value="website.create">website.create</option>
                <option value="metrics.collect">metrics.collect</option>
                <option value="service.status">service.status</option>
              </select></label>
            <label className="block"><span className={labelCls}>Arguments (KEY=value, one per line)</span>
              <textarea value={argsText} onChange={(e) => setArgsText(e.target.value)} rows={3} placeholder={"domain=example.com  (website.create)\nservice=nginx  (service.status)\n— none —  (metrics.collect)"} className={`${inputCls} font-mono`} /></label>
            <button className={btnPrimary} disabled={busy === "job"}>{busy === "job" ? "Queueing…" : "Queue job"}</button>
            <p className={noteCls}>
              Jobs run on the remote agent with a per-server <strong>job secret</strong> (below) —
              only allow-listed commands are accepted, never arbitrary shell. The agent must be
              online (recent heartbeat) or the job stays queued. Full <strong>mTLS</strong> between
              panel and agents is the next step; today the CSR helper below issues the client
              certificate the agent will present once mTLS lands — keep using HTTPS + job secrets
              until then, and never expose the agent port to the internet.
            </p>
          </form>
        </section>
      </div>

      <section data-section="remote-jobs-list" className={`${card} overflow-hidden`}>
        <SectionHead title="Remote jobs" onRefresh={() => void load()} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-[13.5px]">
            {tableHead(["Job", "Server", "Command", "Status", "When", "Result"])}
            <tbody>
              {jobs.length ? jobs.map((j) => {
                const id = idOf(j);
                const status = s(j, "status", "state") || "unknown";
                const args = pick(j, "args");
                return (
                  <tr key={id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                    <td className={`${tdCls} font-mono text-[12px]`}>{id.slice(0, 18)}</td>
                    <td className={tdCls}>{serverLabel(s(j, "server_id"))}</td>
                    <td className={`${tdCls} font-mono text-[12.5px]`}>
                      {s(j, "command")}{Array.isArray(args) && args.length ? ` ${args.map(String).join(" ")}` : ""}
                    </td>
                    <td className={tdCls}><Badge tone={tone(status)}>● {status}</Badge></td>
                    <td className={tdCls}>{when(j, "created_at", "queued_at", "finished_at")}</td>
                    <td className={`${tdCls} max-w-[280px] truncate text-[12.5px] text-slate-500 dark:text-slate-400`}
                      title={s(j, "result", "output", "message", "error")}>
                      {s(j, "result", "output", "message", "error") || "—"}
                    </td>
                  </tr>
                );
              }) : emptyRow(6, "No remote jobs yet — queue one above.")}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${card} p-5`}>
        <h2 className="text-[15px] font-bold">Agent trust: job secret + certificate (CSR)</h2>
        <div className="mt-4 space-y-3">
          <label className="block"><span className={labelCls}>Server</span>
            <select value={secretServerId} onChange={(e) => setSecretServerId(e.target.value)} className={inputCls}>{serverOptions}</select></label>
          <div className="flex flex-wrap gap-2">
            <button className={btnGhost} disabled={!secretServerId || busy === "job-secret"} onClick={async () => {
              if (!await confirmDialog("Generate a new job secret for this server? The old secret stops working — update the agent config with the new one.")) return;
              const res = await run("job-secret", () => req(`/api/v1/servers/${enc(secretServerId)}/job-secret`, "POST", {}), "New job secret generated — copy it now, it is shown once.");
              if (res) {
                const d = asRow(res.data);
                setSecretOut(s(d, "job_secret", "secret", "token") || JSON.stringify(res.data, null, 2));
              }
            }}>{busy === "job-secret" ? "Generating…" : "Generate / rotate job secret"}</button>
          </div>
          <label className="block"><span className={labelCls}>Certificate signing request (CSR, PEM)</span>
            <textarea value={csrPem} onChange={(e) => setCsrPem(e.target.value)} rows={5}
              placeholder={"-----BEGIN CERTIFICATE REQUEST-----\n…\n-----END CERTIFICATE REQUEST-----"}
              className={`${inputCls} font-mono text-[12px]`} /></label>
          <button className={btnPrimary} disabled={!secretServerId || !csrPem.includes("CERTIFICATE REQUEST") || busy === "cert"} onClick={async () => {
            const res = await run("cert", () => req(`/api/v1/servers/${enc(secretServerId)}/certificate`, "POST", { csr_pem: csrPem }), "Certificate issued — copy it to the agent now.");
            if (res) {
              const d = asRow(res.data);
              setSecretOut(s(d, "certificate_pem", "certificate", "cert_pem", "pem") || JSON.stringify(res.data, null, 2));
              setCsrPem("");
            }
          }}>{busy === "cert" ? "Issuing…" : "Issue certificate from CSR"}</button>
          <p className={noteCls}>
            How to make a CSR on the remote server (private key never leaves it):
            <code className="mx-1">openssl req -new -newkey rsa:2048 -nodes -keyout agent.key -out agent.csr -subj "/CN=agent"</code>
            then paste <code>agent.csr</code> above and save the returned certificate next to
            <code> agent.key</code> on that server. This prepares mTLS; until the agent enforces it,
            the job secret + HTTPS remain the actual protection — rotate the secret if it leaks.
          </p>
        </div>
      </section>
    </div>
  );
}
