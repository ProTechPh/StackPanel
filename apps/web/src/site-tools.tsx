// SPDX-License-Identifier: AGPL-3.0-only
// Website, Database & Email management tools:
//   - WebsiteLogsPanel (Error & Access Logs viewer + download)
//   - PhpIniEditorCard (MultiPHP INI Editor + .user.ini preview)
//   - SiteControlsPanel (Directory Privacy, Error Pages, IP Blocker, Hotlink, Autoindex, Maintenance)
//   - SiteMetricsPanel (Disk Usage Visualizer + Visitors / Traffic Analytics)
//   - SiteGitPanel (Customer Git Version Control + Auto-Deploy Webhook)
//   - SiteTerminalPanel (In-Browser Terminal / Command Runner)
//   - StagingAndMaintenanceCard (One-click Staging clone + Maintenance Mode)
//   - RemoteDbAccessPanel (Remote MariaDB IP Whitelist)
//   - EmailExtrasPanel (Email Routing, Catch-All, SpamAssassin Filter, Track Delivery)
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, apiRequest, type Resource, type Website } from "./api";
import {
  Badge, EmptyState, btnDanger, btnGhost, btnPrimary, card, errText,
  fmtBytes, inputCls, labelCls, noteCls, tdCls, thCls,
} from "./ui";

function SitePicker({ websites, value, onChange }: {
  websites: Website[]; value: string; onChange: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-[12.5px] font-medium text-[var(--ds-gray-900)]">Website</label>
      <select className={`${inputCls} !w-auto min-w-[240px]`} value={value} onChange={(e) => onChange(e.target.value)}>
        {websites.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
      </select>
    </div>
  );
}

/* ===================================================================== */
/* 1. Per-Site Error & Access Logs Viewer                                */
/* ===================================================================== */

export function WebsiteLogsPanel({ websites }: { websites: Website[] }) {
  const [siteId, setSiteId] = useState(websites[0]?.id ?? "");
  const [logType, setLogType] = useState<"error" | "access">("error");
  const [lines, setLines] = useState(200);
  const [filter, setFilter] = useState("");
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === siteId)) setSiteId(websites[0].id);
  }, [websites, siteId]);

  const load = useCallback(async () => {
    if (!siteId) return;
    setLoading(true); setErr("");
    try {
      const r = await api.websiteLogs(siteId, logType, lines);
      setText(r.data.lines || "");
    } catch (e) { setErr(errText(e)); }
    finally { setLoading(false); }
  }, [siteId, logType, lines]);

  useEffect(() => { void load(); }, [load]);

  if (!websites.length) {
    return <div className={`${card} p-6`}><EmptyState icon="terminal" title="No websites yet" sub="Create a website first to inspect its Nginx and PHP logs." /></div>;
  }

  const filtered = filter.trim()
    ? text.split("\n").filter((l) => l.toLowerCase().includes(filter.toLowerCase())).join("\n")
    : text;

  const downloadLog = () => {
    const site = websites.find((w) => w.id === siteId);
    const blob = new Blob([filtered], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${site?.domain ?? "site"}-${logType}.log`;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold">Error & Access Logs</h3>
          <p className={noteCls}>Live tail of Nginx access and PHP/Nginx error logs for troubleshooting 500/404 issues.</p>
        </div>
        <SitePicker websites={websites} value={siteId} onChange={setSiteId} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(["error", "access"] as const).map((t) => (
          <button key={t} type="button" onClick={() => setLogType(t)}
            className={logType === t ? btnPrimary : btnGhost}>
            {t === "error" ? "Error Log" : "Access Log"}
          </button>
        ))}
        <select className={`${inputCls} !w-auto`} value={lines} onChange={(e) => setLines(Number(e.target.value))}>
          <option value={100}>Last 100 lines</option>
          <option value={200}>Last 200 lines</option>
          <option value={500}>Last 500 lines</option>
          <option value={1000}>Last 1000 lines</option>
        </select>
        <input className={`${inputCls} !w-auto min-w-[200px] flex-1`} placeholder="Filter log lines (e.g. 500, PHP Fatal)…"
          value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button type="button" className={btnGhost} onClick={() => void load()} disabled={loading}>
          {loading ? "Loading…" : "↻ Refresh"}
        </button>
        <button type="button" className={btnGhost} onClick={downloadLog} disabled={!filtered}>
          ⤓ Download .log
        </button>
      </div>

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}

      <pre className="max-h-[460px] overflow-auto rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4 font-mono text-[12px] leading-relaxed text-[var(--ds-gray-1000)] whitespace-pre-wrap break-all">
        {filtered || "(empty log)"}
      </pre>
    </div>
  );
}

/* ===================================================================== */
/* 2. Per-Site MultiPHP INI Editor (.user.ini)                           */
/* ===================================================================== */

export function PhpIniEditorCard({ websites }: { websites: Website[] }) {
  const [siteId, setSiteId] = useState(websites[0]?.id ?? "");
  const [cfg, setCfg] = useState({
    display_errors: false, max_input_vars: 3000, date_timezone: "UTC",
    short_open_tag: false, allow_url_fopen: true, custom_directives: "",
  });
  const [preview, setPreview] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === siteId)) setSiteId(websites[0].id);
  }, [websites, siteId]);

  useEffect(() => {
    if (!siteId) return;
    setErr(""); setMsg("");
    api.getPhpIni(siteId).then((r) => { setCfg(r.data); setPreview(r.preview); }).catch((e) => setErr(errText(e)));
  }, [siteId]);

  if (!websites.length) return null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(""); setMsg("");
    try {
      const r = await api.savePhpIni(siteId, cfg);
      setPreview(r.preview);
      setMsg("Saved .user.ini directives for this website.");
    } catch (ex) { setErr(errText(ex)); }
    finally { setSaving(false); }
  };

  return (
    <form onSubmit={save} className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold">MultiPHP INI Editor (.user.ini)</h3>
          <p className={noteCls}>Per-website PHP runtime directives written to <code className="font-mono">public_html/.user.ini</code>.</p>
        </div>
        <SitePicker websites={websites} value={siteId} onChange={setSiteId} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label className={labelCls}>max_input_vars</label>
          <input type="number" min={100} max={100000} className={inputCls}
            value={cfg.max_input_vars} onChange={(e) => setCfg({ ...cfg, max_input_vars: Number(e.target.value) })} />
        </div>
        <div>
          <label className={labelCls}>date.timezone</label>
          <input className={inputCls} placeholder="Asia/Manila"
            value={cfg.date_timezone} onChange={(e) => setCfg({ ...cfg, date_timezone: e.target.value })} />
        </div>
        <div className="flex flex-col justify-center gap-2 pt-4 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={cfg.display_errors} onChange={(e) => setCfg({ ...cfg, display_errors: e.target.checked })} />
            display_errors (debug only)
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={cfg.allow_url_fopen} onChange={(e) => setCfg({ ...cfg, allow_url_fopen: e.target.checked })} />
            allow_url_fopen
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={cfg.short_open_tag} onChange={(e) => setCfg({ ...cfg, short_open_tag: e.target.checked })} />
            short_open_tag
          </label>
        </div>
      </div>

      <div>
        <label className={labelCls}>Custom INI directives (one key = value per line)</label>
        <textarea rows={3} className={`${inputCls} font-mono text-[12.5px]`}
          placeholder="zlib.output_compression = On&#10;session.gc_maxlifetime = 1440"
          value={cfg.custom_directives} onChange={(e) => setCfg({ ...cfg, custom_directives: e.target.value })} />
      </div>

      {preview && (
        <details className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
          <summary className="cursor-pointer text-[12.5px] font-medium text-[var(--ds-gray-900)]">Preview generated .user.ini</summary>
          <pre className="mt-2 font-mono text-[12px] text-[var(--ds-gray-1000)] whitespace-pre-wrap">{preview}</pre>
        </details>
      )}

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
      {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}

      <button type="submit" className={btnPrimary} disabled={saving}>{saving ? "Saving…" : "Save PHP INI"}</button>
    </form>
  );
}

/* ===================================================================== */
/* 3. Website Controls & Security                                        */
/*    Directory Privacy, Custom Error Pages, IP Blocker, Hotlink,        */
/*    Directory Listing (autoindex), Maintenance Mode                    */
/* ===================================================================== */

export function SiteControlsPanel({ websites }: { websites: Website[] }) {
  const [siteId, setSiteId] = useState(websites[0]?.id ?? "");
  const [dirRules, setDirRules] = useState<{ id: string; path: string; label: string; users: { username: string }[] }[]>([]);
  const [dpPath, setDpPath] = useState("");
  const [dpLabel, setDpLabel] = useState("Protected Area");
  const [dpUser, setDpUser] = useState("");
  const [dpPass, setDpPass] = useState("");

  const [blockedIPs, setBlockedIPs] = useState("");
  const [hotlinkEnabled, setHotlinkEnabled] = useState(false);
  const [hotlinkAllowed, setHotlinkAllowed] = useState("");
  const [hotlinkExts, setHotlinkExts] = useState("jpg,jpeg,png,gif,webp,svg,mp4,pdf");
  const [autoindex, setAutoindex] = useState(false);
  const [maintMode, setMaintMode] = useState(false);
  const [maintMsg, setMaintMsg] = useState("");
  const [errPages, setErrPages] = useState<Record<string, string>>({ "403": "", "404": "", "500": "", "503": "" });
  const [activeErrCode, setActiveErrCode] = useState<"403" | "404" | "500" | "503">("404");

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === siteId)) setSiteId(websites[0].id);
  }, [websites, siteId]);

  const load = useCallback(async () => {
    if (!siteId) return;
    setErr("");
    try {
      const r = await api.getSiteControls(siteId);
      const d = r.data;
      setDirRules(d.directory_privacy ?? []);
      setBlockedIPs((d.blocked_ips ?? []).join("\n"));
      setHotlinkEnabled(!!d.hotlink_enabled);
      setHotlinkAllowed((d.hotlink_allowed ?? []).join("\n"));
      setHotlinkExts(d.hotlink_exts || "jpg,jpeg,png,gif,webp,svg,mp4,pdf");
      setAutoindex(!!d.autoindex);
      setMaintMode(!!d.maintenance_mode);
      setMaintMsg(d.maintenance_msg || "");
      setErrPages({ "403": d.error_pages?.["403"] || "", "404": d.error_pages?.["404"] || "", "500": d.error_pages?.["500"] || "", "503": d.error_pages?.["503"] || "" });
    } catch (e) { setErr(errText(e)); }
  }, [siteId]);

  useEffect(() => { void load(); }, [load]);

  if (!websites.length) {
    return <div className={`${card} p-6`}><EmptyState icon="lock" title="No websites yet" sub="Create a website first to configure Directory Privacy, Error Pages, IP Blocker, and Hotlink Protection." /></div>;
  }

  const saveAll = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(""); setMsg("");
    try {
      await api.saveSiteControls(siteId, {
        error_pages: errPages,
        blocked_ips: blockedIPs.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
        hotlink_enabled: hotlinkEnabled,
        hotlink_allowed: hotlinkAllowed.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
        hotlink_exts: hotlinkExts,
        autoindex,
        maintenance_mode: maintMode,
        maintenance_msg: maintMsg,
      });
      setMsg("Website security & controls saved and applied to Nginx.");
    } catch (ex) { setErr(errText(ex)); }
    finally { setSaving(false); }
  };

  const addPrivacy = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true); setErr(""); setMsg("");
    try {
      await api.addDirPrivacy(siteId, { path: dpPath, label: dpLabel, username: dpUser, password: dpPass });
      setDpPath(""); setDpUser(""); setDpPass("");
      setMsg("Password protection added.");
      await load();
    } catch (ex) { setErr(errText(ex)); }
    finally { setSaving(false); }
  };

  const removePrivacy = async (ruleId: string) => {
    setErr("");
    try { await api.deleteDirPrivacy(siteId, ruleId); await load(); }
    catch (ex) { setErr(errText(ex)); }
  };

  return (
    <div className="space-y-5">
      <div className={`${card} flex flex-wrap items-center justify-between gap-3 p-5`}>
        <div>
          <h3 className="text-[15px] font-semibold">Website Controls & Security</h3>
          <p className={noteCls}>Directory Privacy (.htpasswd), Custom Error Pages, IP Blocker, Hotlink Protection, Indexes, and Maintenance Mode.</p>
        </div>
        <SitePicker websites={websites} value={siteId} onChange={setSiteId} />
      </div>

      {err && <div className="rounded-lg border border-[var(--ds-red-400)] bg-[var(--ds-red-100)] px-4 py-3 text-[13px] text-[var(--ds-red-900)]">{err}</div>}
      {msg && <div className="rounded-lg border border-[var(--ds-green-400)] bg-[var(--ds-green-100)] px-4 py-3 text-[13px] text-[var(--ds-green-900)]">{msg}</div>}

      {/* Directory Privacy */}
      <div className={`${card} space-y-4 p-5`}>
        <div>
          <h4 className="text-[14px] font-semibold">Directory Privacy (Password-Protected Folders)</h4>
          <p className={noteCls}>Require HTTP Basic Auth username + password before opening a folder (Nginx <code className="font-mono">auth_basic</code>).</p>
        </div>
        <form onSubmit={addPrivacy} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input className={inputCls} placeholder="Folder (e.g. admin)" value={dpPath} onChange={(e) => setDpPath(e.target.value)} required />
          <input className={inputCls} placeholder="Prompt label" value={dpLabel} onChange={(e) => setDpLabel(e.target.value)} />
          <input className={inputCls} placeholder="Username" value={dpUser} onChange={(e) => setDpUser(e.target.value)} required />
          <input type="password" className={inputCls} placeholder="Password (min 4)" value={dpPass} onChange={(e) => setDpPass(e.target.value)} required />
          <button type="submit" className={btnPrimary} disabled={saving}>+ Protect folder</button>
        </form>
        {dirRules.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--ds-gray-alpha-400)]">
                  <th className={thCls}>Folder</th>
                  <th className={thCls}>Label</th>
                  <th className={thCls}>Users</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody>
                {dirRules.map((r) => (
                  <tr key={r.id} className="border-b border-[var(--ds-gray-alpha-200)]">
                    <td className={`${tdCls} font-mono`}>/{r.path}</td>
                    <td className={tdCls}>{r.label}</td>
                    <td className={tdCls}>{r.users.map((u) => u.username).join(", ")}</td>
                    <td className={`${tdCls} text-right`}>
                      <button type="button" className={btnDanger} onClick={() => void removePrivacy(r.id)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main controls form */}
      <form onSubmit={saveAll} className="space-y-5">
        <div className="grid gap-5 lg:grid-cols-2">
          {/* IP Blocker */}
          <div className={`${card} space-y-3 p-5`}>
            <h4 className="text-[14px] font-semibold">IP Blocker</h4>
            <p className={noteCls}>Block IPs or CIDR ranges from accessing this website (one per line, e.g. <code className="font-mono">203.0.113.5</code> or <code className="font-mono">198.51.100.0/24</code>).</p>
            <textarea rows={4} className={`${inputCls} font-mono text-[12.5px]`}
              placeholder="203.0.113.5&#10;198.51.100.0/24"
              value={blockedIPs} onChange={(e) => setBlockedIPs(e.target.value)} />
          </div>

          {/* Hotlink + Indexes + Maintenance */}
          <div className={`${card} space-y-3 p-5`}>
            <h4 className="text-[14px] font-semibold">Hotlink Protection, Indexes & Maintenance</h4>
            <label className="flex items-center gap-2 text-[13px] font-medium">
              <input type="checkbox" checked={hotlinkEnabled} onChange={(e) => setHotlinkEnabled(e.target.checked)} />
              Enable Hotlink Protection (block external sites from embedding your images/media)
            </label>
            {hotlinkEnabled && (
              <div className="grid gap-2 pl-5">
                <input className={inputCls} placeholder="Extensions: jpg,jpeg,png,gif,webp,svg,mp4,pdf"
                  value={hotlinkExts} onChange={(e) => setHotlinkExts(e.target.value)} />
                <textarea rows={2} className={`${inputCls} font-mono text-[12.5px]`}
                  placeholder="Allowed external domains (one per line, optional)"
                  value={hotlinkAllowed} onChange={(e) => setHotlinkAllowed(e.target.value)} />
              </div>
            )}
            <label className="flex items-center gap-2 text-[13px] font-medium">
              <input type="checkbox" checked={autoindex} onChange={(e) => setAutoindex(e.target.checked)} />
              Enable Directory Listing (<code className="font-mono">autoindex on</code> when no index file exists)
            </label>
            <label className="flex items-center gap-2 text-[13px] font-medium">
              <input type="checkbox" checked={maintMode} onChange={(e) => setMaintMode(e.target.checked)} />
              Enable Maintenance Mode (HTTP 503 + WordPress <code className="font-mono">.maintenance</code>)
            </label>
            {maintMode && (
              <input className={inputCls} placeholder="Maintenance message shown to visitors"
                value={maintMsg} onChange={(e) => setMaintMsg(e.target.value)} />
            )}
          </div>
        </div>

        {/* Custom Error Pages */}
        <div className={`${card} space-y-3 p-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-[14px] font-semibold">Custom Error Pages</h4>
              <p className={noteCls}>Provide custom HTML for HTTP 403, 404, 500, or 503 responses. Leave blank to use the Nginx default.</p>
            </div>
            <div className="flex gap-1.5">
              {(["403", "404", "500", "503"] as const).map((code) => (
                <button key={code} type="button" onClick={() => setActiveErrCode(code)}
                  className={activeErrCode === code ? btnPrimary : btnGhost}>
                  {code}{errPages[code]?.trim() ? " •" : ""}
                </button>
              ))}
            </div>
          </div>
          <textarea rows={6} className={`${inputCls} font-mono text-[12.5px]`}
            placeholder={`<!doctype html>\n<html><body><h1>Error ${activeErrCode}</h1><p>Something went wrong.</p></body></html>`}
            value={errPages[activeErrCode] || ""}
            onChange={(e) => setErrPages({ ...errPages, [activeErrCode]: e.target.value })} />
        </div>

        <button type="submit" className={btnPrimary} disabled={saving}>{saving ? "Saving…" : "Save Website Controls"}</button>
      </form>
    </div>
  );
}

/* ===================================================================== */
/* 4. Real-Time Vercel-Style Analytics (Combined + Per-Site) & Disk      */
/* ===================================================================== */

type AnalyticsData = {
  domain: string; range: string; websites_count: number; online_now: number;
  total_requests: number; unique_visitors: number; bounce_rate: number; total_bytes: number;
  status_2xx: number; status_3xx: number; status_4xx: number; status_5xx: number;
  series: { label: string; visitors: number; views: number; bytes: number }[];
  top_paths: { key: string; count: number }[];
  top_hostnames: { key: string; count: number }[];
  top_referrers: { key: string; count: number }[];
  top_ips: { key: string; count: number }[];
  devices: { key: string; count: number }[];
  browsers: { key: string; count: number }[];
  os: { key: string; count: number }[];
  recent: { domain?: string; ip: string; time: string; method: string; path: string; status: number; bytes: number }[];
};

function AnalyticsChart({ series, metric }: {
  series: { label: string; visitors: number; views: number; bytes: number }[];
  metric: "visitors" | "views" | "bytes";
}) {
  const W = 960;
  const H = 240;
  const PAD_L = 42;
  const PAD_R = 16;
  const PAD_T = 18;
  const PAD_B = 28;
  const vals = series.map((s) => (metric === "visitors" ? s.visitors : metric === "views" ? s.views : s.bytes));
  const rawMax = Math.max(0, ...vals);
  const max = rawMax === 0 ? 100 : rawMax * 1.15;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const pts = vals.map((v, i) => {
    const x = PAD_L + (vals.length < 2 ? plotW / 2 : (i / (vals.length - 1)) * plotW);
    const y = PAD_T + plotH - (Math.min(max, Math.max(0, v)) / max) * plotH;
    return [x, y] as const;
  });
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = pts.length >= 2
    ? `${line} L${pts[pts.length - 1][0].toFixed(1)},${PAD_T + plotH} L${pts[0][0].toFixed(1)},${PAD_T + plotH} Z`
    : "";
  const fmtY = (n: number) => (metric === "bytes" ? fmtBytes(n) : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
  const step = Math.max(1, Math.ceil(series.length / 7));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Traffic time series">
      <defs>
        <linearGradient id="sp-an-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--ds-gray-1000)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--ds-gray-1000)" stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {[0, 0.5, 1].map((g) => {
        const y = PAD_T + plotH - g * plotH;
        return (
          <g key={g}>
            <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke="var(--ds-gray-alpha-400)" strokeWidth="1" />
            <text x={PAD_L - 8} y={y + 4} textAnchor="end" fill="var(--ds-gray-700)" fontSize="10.5" fontFamily="var(--font-mono)">
              {fmtY(g * max)}
            </text>
          </g>
        );
      })}
      {area && <path d={area} fill="url(#sp-an-fill)" />}
      {pts.length >= 2 && <path d={line} fill="none" stroke="var(--ds-gray-1000)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {pts.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={vals[i] > 0 ? 2.5 : 0} fill="var(--ds-gray-1000)" />
      ))}
      {series.map((s, i) => (
        i % step === 0 || i === series.length - 1 ? (
          <text key={i} x={pts[i]?.[0] ?? PAD_L} y={H - 6} textAnchor="middle" fill="var(--ds-gray-700)" fontSize="10.5" fontFamily="var(--font-mono)">
            {s.label}
          </text>
        ) : null
      ))}
    </svg>
  );
}

function BreakdownCard({ title, tabs, activeTab, onTab, rows, rightLabel = "VISITORS" }: {
  title?: string;
  tabs?: { id: string; label: string }[];
  activeTab?: string;
  onTab?: (id: string) => void;
  rows: { key: string; count: number }[];
  rightLabel?: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
      <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-4 pt-2.5">
        <div className="flex items-center gap-4">
          {tabs ? tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => onTab?.(t.id)}
              className={`border-b-2 pb-2.5 text-[13px] font-medium transition-colors ${activeTab === t.id
                ? "border-[var(--ds-gray-1000)] text-[var(--ds-gray-1000)]"
                : "border-transparent text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]"}`}>
              {t.label}
            </button>
          )) : (
            <span className="border-b-2 border-[var(--ds-gray-1000)] pb-2.5 text-[13px] font-medium text-[var(--ds-gray-1000)]">{title}</span>
          )}
        </div>
        <span className="pb-2.5 font-mono text-[10.5px] uppercase tracking-wider text-[var(--ds-gray-700)]">{rightLabel}</span>
      </div>
      <div className="min-h-[168px] p-4">
        {rows.length === 0 ? (
          <div className="grid h-[136px] place-items-center text-center text-[13px] text-[var(--ds-gray-700)]">
            No data found for selected period.
          </div>
        ) : (
          <div className="space-y-1.5">
            {rows.map((r) => (
              <div key={r.key} className="relative overflow-hidden rounded-md px-2.5 py-1.5 text-[13px]">
                <div className="pointer-events-none absolute inset-y-0 left-0 rounded-md bg-[var(--ds-gray-alpha-100)]"
                  style={{ width: `${Math.max(4, Math.round((r.count / max) * 100))}%` }} />
                <div className="relative flex items-center justify-between gap-3">
                  <span className="truncate font-mono text-[12.5px] text-[var(--ds-gray-1000)]">{r.key}</span>
                  <span className="shrink-0 font-mono text-[12.5px] font-medium tabular-nums text-[var(--ds-gray-1000)]">{r.count.toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function SiteMetricsPanel({ websites }: { websites: Website[] }) {
  const [scope, setScope] = useState<string>("all"); // "all" = Combined All Websites, or specific websiteId
  const [range, setRange] = useState<"24h" | "7d" | "30d" | "all">("7d");
  const [metricTab, setMetricTab] = useState<"visitors" | "views" | "bytes">("visitors");
  const [leftTab, setLeftTab] = useState<"pages" | "hostnames" | "ips">("pages");
  const [rightTab, setRightTab] = useState<"referrers" | "status">("referrers");
  const [live, setLive] = useState(true);
  const [disk, setDisk] = useState<{ total_bytes: number; total_files: number; folders: { name: string; path: string; bytes: number; files: number; pct: number }[] } | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (scope !== "all" && websites.length && !websites.some((w) => w.id === scope)) {
      setScope("all");
    }
  }, [websites, scope]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setErr("");
    try {
      if (scope === "all") {
        const a = await api.combinedAnalytics(range);
        setAnalytics(a.data);
        setDisk(null);
      } else {
        const [d, a] = await Promise.all([api.siteDiskUsage(scope), api.siteAnalytics(scope, range)]);
        setDisk(d.data);
        setAnalytics(a.data);
      }
    } catch (e) { setErr(errText(e)); }
    finally { if (!silent) setLoading(false); }
  }, [scope, range]);

  useEffect(() => { void load(false); }, [load]);
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => { void load(true); }, 5000);
    return () => window.clearInterval(id);
  }, [live, load]);

  const statusRows = analytics ? [
    { key: "2xx Success", count: analytics.status_2xx },
    { key: "3xx Redirect", count: analytics.status_3xx },
    { key: "4xx Client Error", count: analytics.status_4xx },
    { key: "5xx Server Error", count: analytics.status_5xx },
  ].filter((r) => r.count > 0) : [];

  const leftRows = analytics
    ? (leftTab === "pages" ? analytics.top_paths : leftTab === "hostnames" ? analytics.top_hostnames : analytics.top_ips)
    : [];
  const rightRows = analytics
    ? (rightTab === "referrers" ? analytics.top_referrers : statusRows)
    : [];

  return (
    <div className="space-y-4">
      {/* Vercel Analytics Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select className={`${inputCls} !w-auto min-w-[230px] font-medium`} value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Analytics scope">
            <option value="all">All Websites (Combined · {websites.length})</option>
            {websites.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
          </select>
          <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--ds-gray-900)]">
            <span className={`h-2 w-2 rounded-full ${(analytics?.online_now ?? 0) > 0 ? "bg-emerald-500" : "bg-[var(--ds-gray-500)]"}`} />
            <span className="font-mono tabular-nums">{analytics?.online_now ?? 0}</span> online
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select className={`${inputCls} !w-auto`} value={range} onChange={(e) => setRange(e.target.value as typeof range)} aria-label="Time range">
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
            <option value="all">All Time</option>
          </select>
          <button type="button" className={btnGhost} onClick={() => setLive((v) => !v)}>
            <span className={`inline-block h-2 w-2 rounded-full ${live ? "bg-emerald-500" : "bg-[var(--ds-gray-500)]"}`} />
            {live ? "Live (5s)" : "Paused"}
          </button>
          <button type="button" className={btnGhost} onClick={() => void load(false)} disabled={loading}>
            {loading ? "…" : "↻ Refresh"}
          </button>
        </div>
      </div>

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}

      {/* Vercel Metric Tabs + Full-Width Chart */}
      <div className="overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
        <div className="grid grid-cols-2 border-b border-[var(--ds-gray-alpha-400)] sm:grid-cols-4">
          {([
            ["visitors", "Visitors", (analytics?.unique_visitors ?? 0).toLocaleString()],
            ["views", "Page Views", (analytics?.total_requests ?? 0).toLocaleString()],
            ["bytes", "Bandwidth", fmtBytes(analytics?.total_bytes ?? 0)],
          ] as const).map(([id, label, val]) => (
            <button key={id} type="button" onClick={() => setMetricTab(id)}
              className={`border-r border-[var(--ds-gray-alpha-400)] px-5 py-4 text-left transition-colors ${metricTab === id
                ? "border-b-2 border-b-[var(--ds-gray-1000)] bg-[var(--ds-background-200)]"
                : "hover:bg-[var(--ds-gray-alpha-100)]"}`}>
              <span className="block text-[12.5px] text-[var(--ds-gray-900)]">{label}</span>
              <span className="mt-1 block text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-[var(--ds-gray-1000)]">{val}</span>
            </button>
          ))}
          <div className="px-5 py-4">
            <span className="block text-[12.5px] text-[var(--ds-gray-900)]">Bounce Rate</span>
            <span className="mt-1 block text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-[var(--ds-gray-1000)]">{analytics?.bounce_rate ?? 0}%</span>
          </div>
        </div>
        <div className="p-4">
          <AnalyticsChart series={analytics?.series ?? []} metric={metricTab} />
        </div>
      </div>

      {/* 2-Column Row: Pages/Hostnames/IPs + Referrers/Status */}
      <div className="grid gap-4 lg:grid-cols-2">
        <BreakdownCard
          tabs={[
            { id: "pages", label: "Pages" },
            { id: "hostnames", label: "Hostnames" },
            { id: "ips", label: "Top IPs" },
          ]}
          activeTab={leftTab}
          onTab={(id) => setLeftTab(id as typeof leftTab)}
          rows={leftRows}
          rightLabel="HITS"
        />
        <BreakdownCard
          tabs={[
            { id: "referrers", label: "Referrers" },
            { id: "status", label: "Status Codes" },
          ]}
          activeTab={rightTab}
          onTab={(id) => setRightTab(id as typeof rightTab)}
          rows={rightRows}
          rightLabel="HITS"
        />
      </div>

      {/* 3-Column Row: Devices + Browsers + Operating Systems */}
      <div className="grid gap-4 md:grid-cols-3">
        <BreakdownCard title="Devices" rows={analytics?.devices ?? []} rightLabel="HITS" />
        <BreakdownCard title="Browsers" rows={analytics?.browsers ?? []} rightLabel="HITS" />
        <BreakdownCard title="Operating Systems" rows={analytics?.os ?? []} rightLabel="HITS" />
      </div>

      {/* Disk Usage Breakdown (shown when a single website is selected) */}
      {disk && (
        <div className={`${card} space-y-3 p-5`}>
          <div className="flex items-center justify-between">
            <h4 className="text-[14px] font-semibold">Disk Usage Breakdown</h4>
            <span className={noteCls}>{fmtBytes(disk.total_bytes)} across {disk.total_files.toLocaleString()} files</span>
          </div>
          {disk.folders.length === 0 ? (
            <p className={noteCls}>No files found in this website yet.</p>
          ) : (
            <div className="space-y-2.5">
              {disk.folders.map((f) => (
                <div key={f.name} className="space-y-1">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-mono font-medium">{f.name}</span>
                    <span className="tabular-nums text-[var(--ds-gray-900)]">{fmtBytes(f.bytes)} · {f.files} files ({f.pct}%)</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ds-gray-200)]">
                    <div className="h-full rounded-full bg-[var(--ds-gray-1000)]" style={{ width: `${Math.max(2, Math.min(100, f.pct))}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ===================================================================== */
/* 5. Customer Git Version Control + Auto-Deploy Webhook                 */
/* ===================================================================== */

export function SiteGitPanel({ websites }: { websites: Website[] }) {
  const [siteId, setSiteId] = useState(websites[0]?.id ?? "");
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [subfolder, setSubfolder] = useState("");
  const [cfg, setCfg] = useState<{
    repo_url: string; branch: string; subfolder: string; webhook_token: string;
    last_deploy_at?: string; last_status?: string; last_output?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === siteId)) setSiteId(websites[0].id);
  }, [websites, siteId]);

  const load = useCallback(async () => {
    if (!siteId) return;
    setErr("");
    try {
      const r = await api.getSiteGit(siteId);
      setCfg(r.data);
      if (r.data) {
        setRepoUrl(r.data.repo_url);
        setBranch(r.data.branch || "main");
        setSubfolder(r.data.subfolder || "");
      } else {
        setRepoUrl(""); setBranch("main"); setSubfolder("");
      }
    } catch (e) { setErr(errText(e)); }
  }, [siteId]);

  useEffect(() => { void load(); }, [load]);

  if (!websites.length) {
    return <div className={`${card} p-6`}><EmptyState icon="code" title="No websites yet" sub="Create a website first to connect a Git repository." /></div>;
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await api.saveSiteGit(siteId, { repo_url: repoUrl, branch, subfolder });
      setCfg(r.data);
      setMsg("Git repository connected. Use Pull & Deploy or add the webhook URL to GitHub/GitLab.");
    } catch (ex) { setErr(errText(ex)); }
    finally { setBusy(false); }
  };

  const deploy = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      await api.deploySiteGit(siteId);
      setMsg("Git pull / deploy completed.");
      await load();
    } catch (ex) { setErr(errText(ex)); await load(); }
    finally { setBusy(false); }
  };

  const disconnect = async () => {
    setBusy(true); setErr(""); setMsg("");
    try { await api.deleteSiteGit(siteId); setCfg(null); setRepoUrl(""); setMsg("Repository disconnected."); }
    catch (ex) { setErr(errText(ex)); }
    finally { setBusy(false); }
  };

  const webhookUrl = cfg ? `${window.location.origin}/api/v1/webhooks/git/${cfg.webhook_token}` : "";

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold">Git Version Control & Auto-Deploy</h3>
          <p className={noteCls}>Connect a GitHub / GitLab repository to your website and auto-pull on every push via webhook.</p>
        </div>
        <SitePicker websites={websites} value={siteId} onChange={setSiteId} />
      </div>

      <form onSubmit={save} className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className={labelCls}>Repository URL (HTTPS or SSH)</label>
          <input className={inputCls} placeholder="https://github.com/username/project.git"
            value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} required />
        </div>
        <div>
          <label className={labelCls}>Branch</label>
          <input className={inputCls} placeholder="main" value={branch} onChange={(e) => setBranch(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls}>Deploy Subfolder (optional, blank = public_html root)</label>
          <input className={inputCls} placeholder="app" value={subfolder} onChange={(e) => setSubfolder(e.target.value)} />
        </div>
        <div className="flex items-end gap-2">
          <button type="submit" className={btnPrimary} disabled={busy}>{cfg ? "Update Repo" : "Connect Repo"}</button>
          {cfg && <button type="button" className={btnDanger} onClick={() => void disconnect()} disabled={busy}>Disconnect</button>}
        </div>
      </form>

      {cfg && (
        <div className="space-y-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px]">
              <span className="font-semibold">Auto-Deploy Webhook URL</span>
              <p className={noteCls}>Add this POST URL in GitHub → Settings → Webhooks to auto-deploy on push.</p>
            </div>
            <button type="button" className={btnPrimary} onClick={() => void deploy()} disabled={busy}>
              {busy ? "Deploying…" : "↓ Pull & Deploy Now"}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input readOnly className={`${inputCls} font-mono text-[12px]`} value={webhookUrl} />
            <button type="button" className={btnGhost} onClick={() => { void navigator.clipboard.writeText(webhookUrl); setMsg("Webhook URL copied."); }}>Copy</button>
          </div>
          {cfg.last_output && (
            <div>
              <div className="mb-1 flex items-center gap-2 text-[12px]">
                <Badge tone={cfg.last_status === "succeeded" ? "green" : "red"}>{cfg.last_status || "unknown"}</Badge>
                <span className={noteCls}>{cfg.last_deploy_at}</span>
              </div>
              <pre className="max-h-40 overflow-auto rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-3 font-mono text-[12px] whitespace-pre-wrap">{cfg.last_output}</pre>
            </div>
          )}
        </div>
      )}

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
      {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}
    </div>
  );
}

/* ===================================================================== */
/* 6. In-Browser Terminal / Command Runner                               */
/* ===================================================================== */

export function SiteTerminalPanel({ websites }: { websites: Website[] }) {
  const [siteId, setSiteId] = useState(websites[0]?.id ?? "");
  const [cwd, setCwd] = useState("");
  const [cmd, setCmd] = useState("");
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [lines, setLines] = useState<{ prompt: string; out: string; code: number }[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === siteId)) setSiteId(websites[0].id);
  }, [websites, siteId]);

  useEffect(() => { setCwd(""); setLines([]); }, [siteId]);

  if (!websites.length) {
    return <div className={`${card} p-6`}><EmptyState icon="terminal" title="No websites yet" sub="Create a website first to open its web terminal." /></div>;
  }

  const site = websites.find((w) => w.id === siteId);
  const promptStr = `${site?.domain ?? "site"}:/${cwd}$`;

  const run = async (commandToRun: string) => {
    const trimmed = commandToRun.trim();
    if (!trimmed || running) return;
    if (trimmed === "clear") { setLines([]); setCmd(""); return; }
    setRunning(true);
    setHistory((h) => [trimmed, ...h.slice(0, 49)]);
    setHistIdx(-1);
    setCmd("");
    try {
      const r = await api.runSiteTerminal(siteId, trimmed, cwd);
      setCwd(r.data.cwd);
      setLines((prev) => [...prev, { prompt: `${promptStr} ${trimmed}`, out: r.data.output, code: r.data.exit_code }]);
    } catch (e) {
      setLines((prev) => [...prev, { prompt: `${promptStr} ${trimmed}`, out: errText(e), code: 1 }]);
    } finally {
      setRunning(false);
      window.setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    }
  };

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold">Web Terminal</h3>
          <p className={noteCls}>Run PHP, Composer, WP-CLI, Git, Node/npm, and file commands inside your website&apos;s <code className="font-mono">public_html</code>.</p>
        </div>
        <SitePicker websites={websites} value={siteId} onChange={setSiteId} />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {["ls -la", "php -v", "composer --version", "git status", "wp --info", "du -sh *"].map((preset) => (
          <button key={preset} type="button" className={btnGhost} onClick={() => void run(preset)} disabled={running}>
            <code className="font-mono text-[12px]">{preset}</code>
          </button>
        ))}
        <button type="button" className={`${btnGhost} ml-auto`} onClick={() => setLines([])}>Clear</button>
      </div>

      <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[#0a0a0a] p-4 font-mono text-[12.5px] text-[#ededed]">
        <div className="max-h-[360px] space-y-2 overflow-y-auto">
          {lines.length === 0 && (
            <p className="text-[#888]">Ready in /{cwd || "public_html"}. Type a command below or click a quick preset.</p>
          )}
          {lines.map((l, i) => (
            <div key={i} className="space-y-1">
              <div className="text-[#52a8ff]">{l.prompt}</div>
              {l.out && <pre className={`whitespace-pre-wrap break-all ${l.code !== 0 ? "text-[#ff6166]" : "text-[#ededed]"}`}>{l.out}</pre>}
            </div>
          ))}
          <div ref={endRef} />
        </div>
        <form onSubmit={(e) => { e.preventDefault(); void run(cmd); }} className="mt-3 flex items-center gap-2 border-t border-white/10 pt-3">
          <span className="shrink-0 text-[#46a758]">{promptStr}</span>
          <input value={cmd} onChange={(e) => setCmd(e.target.value)} disabled={running}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && history.length) {
                e.preventDefault();
                const next = Math.min(histIdx + 1, history.length - 1);
                setHistIdx(next); setCmd(history[next]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (histIdx <= 0) { setHistIdx(-1); setCmd(""); }
                else { const next = histIdx - 1; setHistIdx(next); setCmd(history[next]); }
              }
            }}
            placeholder="composer install"
            className="w-full bg-transparent text-[#ededed] outline-none placeholder:text-[#666]" />
          <button type="submit" disabled={running} className="rounded bg-white px-3 py-1 text-[12px] font-medium text-black disabled:opacity-50">
            {running ? "…" : "Run"}
          </button>
        </form>
      </div>
    </div>
  );
}

/* ===================================================================== */
/* 7. WordPress / Website Staging & Maintenance Card                     */
/* ===================================================================== */

export function StagingAndMaintenanceCard({ websites, onRefresh }: { websites: Website[]; onRefresh: () => void }) {
  const [apps, setApps] = useState<{ id: string; domain: string; name: string; maintenance_mode?: boolean }[]>([]);
  const [selectedKey, setSelectedKey] = useState(websites[0] ? `php:${websites[0].id}` : "");
  const [prefix, setPrefix] = useState("staging");
  const [maintActive, setMaintActive] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    apiRequest<{ data?: { id: string; fields?: Record<string, unknown> }[] }>("/api/v1/apps")
      .then((r) => {
        const list = (r.data ?? []).map((a) => ({
          id: a.id,
          domain: String(a.fields?.domain ?? ""),
          name: String(a.fields?.name ?? a.id),
          maintenance_mode: Boolean(a.fields?.maintenance_mode),
        })).filter((a) => a.domain);
        setApps(list);
      })
      .catch(() => null);
  }, []);

  const allTargets = [
    ...websites.map((w) => ({ key: `php:${w.id}`, id: w.id, domain: w.domain, kind: "php" as const, maint: undefined as boolean | undefined })),
    ...apps.map((a) => ({ key: `app:${a.id}`, id: a.id, domain: a.domain, kind: "app" as const, maint: a.maintenance_mode })),
  ];

  useEffect(() => {
    if (allTargets.length && !allTargets.some((t) => t.key === selectedKey)) {
      setSelectedKey(allTargets[0].key);
    }
  }, [websites, apps, selectedKey]);

  const target = allTargets.find((t) => t.key === selectedKey) ?? allTargets[0];

  useEffect(() => {
    if (!target) return;
    setMaintActive(null);
    if (target.kind === "app") {
      setMaintActive(Boolean(target.maint));
    } else {
      apiRequest<{ data?: { maintenance_mode?: boolean } }>(`/api/v1/websites/${encodeURIComponent(target.id)}/controls`)
        .then((r) => setMaintActive(Boolean(r.data?.maintenance_mode)))
        .catch(() => setMaintActive(false));
    }
  }, [target?.key]);

  if (!target) return null;

  const createStaging = async (e: FormEvent) => {
    e.preventDefault();
    if (target.kind !== "php") return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await api.createStagingSite(target.id, prefix);
      setMsg(`Staging site created: ${r.data.domain}`);
      onRefresh();
    } catch (ex) { setErr(errText(ex)); }
    finally { setBusy(false); }
  };

  const toggleMaint = async (enabled: boolean) => {
    setBusy(true); setErr(""); setMsg("");
    try {
      if (target.kind === "php") {
        await api.toggleMaintenance(target.id, enabled);
      } else {
        await apiRequest(`/api/v1/apps/${encodeURIComponent(target.id)}/maintenance`, "POST", { enabled });
        setApps((prev) => prev.map((a) => (a.id === target.id ? { ...a, maintenance_mode: enabled } : a)));
      }
      setMaintActive(enabled);
      setMsg(enabled ? `Maintenance mode enabled on ${target.domain} (HTTP 503).` : `Maintenance mode disabled on ${target.domain} — site is live.`);
    } catch (ex) { setErr(errText(ex)); }
    finally { setBusy(false); }
  };

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-semibold">Staging Clone &amp; Maintenance Mode</h3>
            {maintActive !== null && (
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                maintActive ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-400"
              }`}>
                {maintActive ? "Maintenance Active (503)" : "Live"}
              </span>
            )}
          </div>
          <p className={noteCls}>Clone any PHP website into a staging subdomain or toggle a 503 Maintenance page on any PHP site or App in one click.</p>
        </div>
        <label className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ds-gray-900)]">
          <span>Project</span>
          <select value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)}
            className="h-9 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 text-[13px] text-[var(--ds-gray-1000)] outline-none">
            {allTargets.map((t) => (
              <option key={t.key} value={t.key}>{t.domain} ({t.kind === "php" ? "PHP" : "App"})</option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        {target.kind === "php" && (
          <form onSubmit={createStaging} className="flex flex-wrap items-end gap-2">
            <div>
              <label className={labelCls}>Staging Subdomain Prefix</label>
              <div className="flex items-center">
                <input className={`${inputCls} !w-36 rounded-r-none`} value={prefix} onChange={(e) => setPrefix(e.target.value)} />
                <span className="rounded-r-md border border-l-0 border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 text-[13px] text-[var(--ds-gray-900)]">
                  .{target.domain}
                </span>
              </div>
            </div>
            <button type="submit" className={btnPrimary} disabled={busy}>{busy ? "Cloning…" : "Create Staging Copy"}</button>
          </form>
        )}
        <div className="ml-auto flex gap-2">
          <button type="button" className={maintActive ? btnGhost : btnPrimary} onClick={() => void toggleMaint(true)} disabled={busy}>Enable Maintenance</button>
          <button type="button" className={maintActive ? btnPrimary : btnGhost} onClick={() => void toggleMaint(false)} disabled={busy}>Disable Maintenance</button>
        </div>
      </div>

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
      {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}
    </div>
  );
}

/* ===================================================================== */
/* 8. Remote MariaDB / MySQL Access Panel                                */
/* ===================================================================== */

export function RemoteDbAccessPanel() {
  const [hosts, setHosts] = useState<Resource[]>([]);
  const [host, setHost] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try { const r = await api.listRemoteDbHosts(); setHosts(r.data ?? []); }
    catch (e) { setErr(errText(e)); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(""); setMsg("");
    try {
      await api.addRemoteDbHost(host, comment);
      setHost(""); setComment("");
      setMsg("Remote database host added.");
      await load();
    } catch (ex) { setErr(errText(ex)); }
    finally { setBusy(false); }
  };

  const remove = async (id: string) => {
    setErr("");
    try { await api.deleteRemoteDbHost(id); await load(); }
    catch (ex) { setErr(errText(ex)); }
  };

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div>
        <h3 className="text-[15px] font-semibold">Remote Database Access (MariaDB / MySQL)</h3>
        <p className={noteCls}>Whitelist external IP addresses or wildcards (e.g. <code className="font-mono">203.0.113.10</code>, <code className="font-mono">203.0.113.%</code>, or <code className="font-mono">%</code>) to connect remotely.</p>
      </div>

      <form onSubmit={add} className="grid gap-3 sm:grid-cols-3">
        <input className={inputCls} placeholder="Host IP, CIDR, or %" value={host} onChange={(e) => setHost(e.target.value)} required />
        <input className={inputCls} placeholder="Comment (e.g. Office / Staging VPS)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <button type="submit" className={btnPrimary} disabled={busy}>{busy ? "Adding…" : "+ Add Access Host"}</button>
      </form>

      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
      {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}

      {hosts.length === 0 ? (
        <p className={noteCls}>No remote hosts configured yet — databases only accept local connections (127.0.0.1).</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--ds-gray-alpha-400)]">
                <th className={thCls}>Host</th>
                <th className={thCls}>Comment</th>
                <th className={thCls} />
              </tr>
            </thead>
            <tbody>
              {hosts.map((h) => (
                <tr key={h.id} className="border-b border-[var(--ds-gray-alpha-200)]">
                  <td className={`${tdCls} font-mono font-medium`}>{String(h.fields?.host ?? h.id)}</td>
                  <td className={tdCls}>{String(h.fields?.comment ?? "—")}</td>
                  <td className={`${tdCls} text-right`}>
                    <button type="button" className={btnDanger} onClick={() => void remove(h.id)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ===================================================================== */
/* 9. Email Extras: Routing, Catch-All, SpamAssassin, Track Delivery     */
/* ===================================================================== */

export function EmailExtrasPanel({ tab }: { tab: "routing" | "spam" | "delivery" }) {
  const [routing, setRouting] = useState<{ domain: string; mode: "local" | "remote" | "auto" }[]>([]);
  const [catchAll, setCatchAll] = useState<{ domain: string; action: "discard" | "fail" | "forward"; forward_to: string; fail_message: string }[]>([]);
  const [spam, setSpam] = useState<{ enabled: boolean; threshold: number; action: "tag" | "junk" | "delete"; whitelist: string[]; blacklist: string[] }>({
    enabled: true, threshold: 5, action: "junk", whitelist: [], blacklist: [],
  });
  const [wlText, setWlText] = useState("");
  const [blText, setBlText] = useState("");
  const [delivery, setDelivery] = useState<{ time: string; recipient: string; status: "delivered" | "deferred" | "bounced"; detail: string }[]>([]);
  const [deliveryFilter, setDeliveryFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setErr("");
    try {
      if (tab === "routing") {
        const [rt, ca] = await Promise.all([api.getMailRouting(), api.getMailCatchAll()]);
        setRouting(rt.data ?? []);
        setCatchAll(ca.data ?? []);
      } else if (tab === "spam") {
        const r = await api.getMailSpam();
        setSpam(r.data);
        setWlText((r.data.whitelist ?? []).join("\n"));
        setBlText((r.data.blacklist ?? []).join("\n"));
      } else {
        const r = await api.mailDeliveryLog();
        setDelivery(r.data ?? []);
      }
    } catch (e) { setErr(errText(e)); }
  }, [tab]);

  useEffect(() => { void load(); }, [load]);

  if (tab === "routing") {
    return (
      <div className="space-y-5">
        {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
        {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}

        <div className={`${card} space-y-3 p-5`}>
          <div>
            <h3 className="text-[15px] font-semibold">Email Routing (Local vs Remote MX)</h3>
            <p className={noteCls}>Choose <strong>Remote Mail Exchanger</strong> if your domain uses Google Workspace, Microsoft 365, Zoho, or Cloudflare Email Routing so local mail is sent externally.</p>
          </div>
          {routing.length === 0 ? <p className={noteCls}>No domains on this account yet.</p> : (
            <div className="space-y-2">
              {routing.map((item) => (
                <div key={item.domain} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] p-3">
                  <span className="font-mono text-[13px] font-medium">{item.domain}</span>
                  <div className="flex items-center gap-2">
                    <select className={`${inputCls} !w-auto`} value={item.mode}
                      onChange={async (e) => {
                        const mode = e.target.value as "local" | "remote" | "auto";
                        setRouting((prev) => prev.map((x) => (x.domain === item.domain ? { ...x, mode } : x)));
                        try { await api.saveMailRouting(item.domain, mode); setMsg(`Updated routing for ${item.domain} → ${mode}.`); }
                        catch (ex) { setErr(errText(ex)); }
                      }}>
                      <option value="local">Local Mail Exchanger (this server)</option>
                      <option value="remote">Remote Mail Exchanger (Google / Zoho / M365)</option>
                      <option value="auto">Automatic Detect</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className={`${card} space-y-3 p-5`}>
          <div>
            <h3 className="text-[15px] font-semibold">Default Address (Catch-All)</h3>
            <p className={noteCls}>Decide what happens to emails sent to unrouted addresses on your domain (e.g. typos).</p>
          </div>
          {catchAll.length === 0 ? <p className={noteCls}>No domains on this account yet.</p> : (
            <div className="space-y-3">
              {catchAll.map((item) => (
                <div key={item.domain} className="grid gap-2 rounded-lg border border-[var(--ds-gray-alpha-400)] p-3 sm:grid-cols-4">
                  <div className="flex items-center font-mono text-[13px] font-medium">{item.domain}</div>
                  <select className={inputCls} value={item.action}
                    onChange={(e) => setCatchAll((prev) => prev.map((x) => (x.domain === item.domain ? { ...x, action: e.target.value as "discard" | "fail" | "forward" } : x)))}>
                    <option value="fail">Bounce with error</option>
                    <option value="discard">Discard silently</option>
                    <option value="forward">Forward to email</option>
                  </select>
                  <input className={inputCls} placeholder={item.action === "forward" ? "inbox@example.com" : "Optional bounce note"}
                    value={item.action === "forward" ? item.forward_to : item.fail_message}
                    onChange={(e) => setCatchAll((prev) => prev.map((x) => (x.domain === item.domain
                      ? (item.action === "forward" ? { ...x, forward_to: e.target.value } : { ...x, fail_message: e.target.value }) : x)))} />
                  <button type="button" className={btnPrimary} disabled={busy}
                    onClick={async () => {
                      setBusy(true); setErr(""); setMsg("");
                      try { await api.saveMailCatchAll(item); setMsg(`Saved catch-all for ${item.domain}.`); }
                      catch (ex) { setErr(errText(ex)); }
                      finally { setBusy(false); }
                    }}>Save</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (tab === "spam") {
    const saveSpam = async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true); setErr(""); setMsg("");
      try {
        await api.saveMailSpam({
          ...spam,
          whitelist: wlText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
          blacklist: blText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
        });
        setMsg("Spam filter settings saved.");
      } catch (ex) { setErr(errText(ex)); }
      finally { setBusy(false); }
    };

    return (
      <form onSubmit={saveSpam} className={`${card} space-y-4 p-5`}>
        <div>
          <h3 className="text-[15px] font-semibold">Spam Filters (SpamAssassin)</h3>
          <p className={noteCls}>Configure spam score threshold, automatic action, and sender whitelist/blacklist.</p>
        </div>
        <label className="flex items-center gap-2 text-[13px] font-medium">
          <input type="checkbox" checked={spam.enabled} onChange={(e) => setSpam({ ...spam, enabled: e.target.checked })} />
          Enable Spam Filter
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls}>Spam Score Threshold: {spam.threshold} (1 = strictest, 10 = most permissive)</label>
            <input type="range" min={1} max={10} value={spam.threshold}
              onChange={(e) => setSpam({ ...spam, threshold: Number(e.target.value) })} className="w-full" />
          </div>
          <div>
            <label className={labelCls}>Action on Spam</label>
            <select className={inputCls} value={spam.action} onChange={(e) => setSpam({ ...spam, action: e.target.value as "tag" | "junk" | "delete" })}>
              <option value="junk">Move to Junk / Spam folder</option>
              <option value="tag">Tag subject with [SPAM]</option>
              <option value="delete">Auto-delete immediately</option>
            </select>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls}>Whitelist (always allow — one email or *@domain per line)</label>
            <textarea rows={4} className={`${inputCls} font-mono text-[12.5px]`} value={wlText} onChange={(e) => setWlText(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Blacklist (always block — one email or *@domain per line)</label>
            <textarea rows={4} className={`${inputCls} font-mono text-[12.5px]`} value={blText} onChange={(e) => setBlText(e.target.value)} />
          </div>
        </div>
        {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
        {msg && <p className="text-[13px] text-[var(--ds-green-900)]">{msg}</p>}
        <button type="submit" className={btnPrimary} disabled={busy}>{busy ? "Saving…" : "Save Spam Settings"}</button>
      </form>
    );
  }

  // Track Delivery tab
  const rows = deliveryFilter.trim()
    ? delivery.filter((d) => `${d.recipient} ${d.status} ${d.detail}`.toLowerCase().includes(deliveryFilter.toLowerCase()))
    : delivery;

  return (
    <div className={`${card} space-y-4 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold">Track Delivery</h3>
          <p className={noteCls}>Inspect recent outgoing/incoming mail delivery status (delivered, deferred, bounced).</p>
        </div>
        <div className="flex items-center gap-2">
          <input className={`${inputCls} !w-56`} placeholder="Filter recipient or status…"
            value={deliveryFilter} onChange={(e) => setDeliveryFilter(e.target.value)} />
          <button type="button" className={btnGhost} onClick={() => void load()}>↻ Refresh</button>
        </div>
      </div>
      {err && <p className="text-[13px] text-[var(--ds-red-900)]">{err}</p>}
      {rows.length === 0 ? (
        <p className={noteCls}>No delivery events found yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--ds-gray-alpha-400)]">
                <th className={thCls}>Time</th>
                <th className={thCls}>Recipient</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-b border-[var(--ds-gray-alpha-200)]">
                  <td className={`${tdCls} whitespace-nowrap font-mono text-[12px]`}>{r.time}</td>
                  <td className={`${tdCls} font-mono`}>{r.recipient}</td>
                  <td className={tdCls}>
                    <Badge tone={r.status === "delivered" ? "green" : r.status === "bounced" ? "red" : "amber"}>{r.status}</Badge>
                  </td>
                  <td className={`${tdCls} text-[12px] text-[var(--ds-gray-900)]`}>{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
