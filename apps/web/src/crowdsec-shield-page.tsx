import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Ban,
  Bell,
  CheckCircle2,
  Flame,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { apiRequest } from "./api";

type CrowdSecDecision = {
  id: number;
  value: string;
  scope: string;
  type: string;
  scenario: string;
  origin: string;
  duration: string;
  created_at?: string;
};

type CrowdSecAlert = {
  id: number;
  scenario: string;
  source_ip: string;
  source_country?: string;
  events_count: number;
  decisions_count: number;
  created_at: string;
};

type CrowdSecBouncer = {
  name: string;
  ip_address: string;
  valid: boolean;
  last_pull: string;
  type: string;
  version: string;
};

type CrowdSecStatus = {
  installed: boolean;
  service_active: boolean;
  bouncer_active: boolean;
  console_enrolled: boolean;
  community_bans_count: number;
  local_decisions: CrowdSecDecision[];
  alerts: CrowdSecAlert[];
  bouncers: CrowdSecBouncer[];
  acquisition_summary: string;
  malware_report: string;
  malware_clean: boolean;
  watchdog_alerts: string[];
  telegram_configured: boolean;
  telegram_chat_id?: string;
  telegram_token_masked?: string;
  server_label?: string;
};

type TabId = "decisions" | "alerts" | "watchdog" | "engine";

export function CrowdSecShieldPage({ demo }: { demo: boolean }) {
  const [data, setData] = useState<CrowdSecStatus | null>(null);
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<TabId>("decisions");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Manual ban form
  const [banIP, setBanIP] = useState("");
  const [banDuration, setBanDuration] = useState("24h");
  const [banReason, setBanReason] = useState("Manual ban via StackPanel");
  const [search, setSearch] = useState("");

  // Telegram settings form (saved to /etc/stackpanel/security-alerts.env on server, never in Git)
  const [tgToken, setTgToken] = useState("");
  const [tgChatId, setTgChatId] = useState("");
  const [tgLabel, setTgLabel] = useState("");

  const load = useCallback(async () => {
    if (demo) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ data: CrowdSecStatus }>("/api/v1/security/crowdsec/status");
      setData(res.data);
      if (res.data.telegram_chat_id !== undefined) setTgChatId(res.data.telegram_chat_id);
      if (res.data.server_label !== undefined) setTgLabel(res.data.server_label);
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to load CrowdSec Shield status" });
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    load();
  }, [load]);

  const handleBan = async (ipOverride?: string, reasonOverride?: string) => {
    const target = (ipOverride ?? banIP).trim();
    if (!target) {
      setMsg({ kind: "err", text: "Enter an IP address or CIDR range to ban." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest("/api/v1/security/crowdsec/ban", "POST", {
        ip: target,
        duration: banDuration,
        reason: reasonOverride ?? banReason,
      });
      setMsg({ kind: "ok", text: `Banned ${target} for ${banDuration} in CrowdSec + kernel nftables.` });
      if (!ipOverride) setBanIP("");
      await load();
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Ban failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleUnban = async (dec: CrowdSecDecision) => {
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest("/api/v1/security/crowdsec/unban", "POST", { id: dec.id, ip: dec.value });
      setMsg({ kind: "ok", text: `Unbanned ${dec.value} (decision #${dec.id}).` });
      await load();
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Unban failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleMalwareScan = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ data: { summary: string; clean: boolean } }>(
        "/api/v1/security/crowdsec/malware-scan",
        "POST"
      );
      setMsg({
        kind: res.data.clean ? "ok" : "err",
        text: res.data.summary || "Malware scan finished.",
      });
      await load();
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Malware scan failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleTestAlert = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest("/api/v1/security/crowdsec/test-alert", "POST");
      setMsg({ kind: "ok", text: "Test security alert sent to Telegram + watchdog log!" });
      await load();
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Test alert failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTelegram = async (clear = false) => {
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest("/api/v1/security/crowdsec/telegram-config", "POST", {
        bot_token: tgToken.trim(),
        chat_id: tgChatId.trim(),
        server_label: tgLabel.trim(),
        clear,
      });
      setTgToken("");
      setMsg({
        kind: "ok",
        text: clear
          ? "Telegram alert credentials cleared."
          : "Telegram Bot Token & Chat ID saved securely to /etc/stackpanel/security-alerts.env (chmod 600).",
      });
      await load();
    } catch (e: unknown) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to save Telegram settings" });
    } finally {
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredDecisions = (data?.local_decisions ?? []).filter(
    (d) => !q || d.value.toLowerCase().includes(q) || d.scenario.toLowerCase().includes(q) || d.origin.toLowerCase().includes(q)
  );
  const filteredAlerts = (data?.alerts ?? []).filter(
    (a) => !q || a.source_ip.toLowerCase().includes(q) || a.scenario.toLowerCase().includes(q)
  );

  const cardCls =
    "rounded-2xl border border-slate-200/80 bg-white/95 p-5 shadow-sm dark:border-white/10 dark:bg-[#111318]";
  const inputCls =
    "rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-900 outline-none focus:border-emerald-500 dark:border-white/15 dark:bg-[#0b0d11] dark:text-white";

  if (demo) {
    return (
      <div className={cardCls}>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          CrowdSec Security Shield is only available on a live server installation.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
            <Shield className="h-5 w-5 text-emerald-500" />
            CrowdSec Shield &amp; Server Protection
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Self-hosted IPS dashboard (100% free manual Ban/Unban, live nftables firewall blocklist, PHP malware scanner &amp; Telegram watchdog).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            disabled={busy}
            onClick={handleMalwareScan}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/15 dark:bg-[#161920] dark:text-slate-200 dark:hover:bg-white/10"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
            Scan Malware Now
          </button>
          <button
            disabled={busy}
            onClick={handleTestAlert}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/15 dark:bg-[#161920] dark:text-slate-200 dark:hover:bg-white/10"
          >
            <Bell className="h-3.5 w-3.5 text-sky-500" />
            Test Telegram Alert
          </button>
          <button
            disabled={loading || busy}
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          {msg.kind === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Top 4 KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              CrowdSec Engine
            </span>
            <ShieldCheck className={`h-4 w-4 ${data?.service_active ? "text-emerald-500" : "text-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-black text-slate-900 dark:text-white">
              {loading && !data ? "…" : data?.service_active ? "Active" : "Offline"}
            </span>
            {data?.bouncer_active && (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                nftables ON
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Console: {data?.console_enrolled ? "Enrolled (Community)" : "Local only"}
          </p>
        </div>

        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Blocked IPs (Kernel)
            </span>
            <Flame className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-black text-slate-900 dark:text-white">
              {loading && !data ? "…" : (data?.community_bans_count ?? 0).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-slate-500">
              ({data?.local_decisions.length ?? 0} local)
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Global + local bans enforced in nftables
          </p>
        </div>

        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              PHP Malware Scanner
            </span>
            <ShieldAlert className={`h-4 w-4 ${data?.malware_clean ? "text-emerald-500" : "text-amber-500"}`} />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-black text-slate-900 dark:text-white">
              {loading && !data ? "…" : data?.malware_clean ? "CLEAN" : data?.malware_report ? "Review" : "Ready"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Daily 03:30 UTC scan over /var/www
          </p>
        </div>

        <button
          type="button"
          onClick={() => setTab("watchdog")}
          className={`${cardCls} text-left transition hover:border-sky-500/40`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Telegram Watchdog
            </span>
            <Bell className={`h-4 w-4 ${data?.telegram_configured ? "text-sky-500" : "text-slate-400"}`} />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-xl font-black text-slate-900 dark:text-white">
              {loading && !data ? "…" : data?.telegram_configured ? "Connected" : "Log Only"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Click to configure Bot Token &amp; Chat ID
          </p>
        </button>
      </div>

      {/* Quick Manual Ban Box (Free Decision Management) */}
      <div className={cardCls}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900 dark:text-white">
            <Ban className="h-4 w-4 text-rose-500" />
            Quick Manual Ban (Kernel Firewall)
          </h3>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            LAN, Tailscale &amp; Loopback IPs are protected from accidental bans
          </span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-12">
          <input
            value={banIP}
            onChange={(e) => setBanIP(e.target.value)}
            placeholder="IP or CIDR (e.g. 203.0.113.5 or 203.0.113.0/24)"
            className={`${inputCls} sm:col-span-4`}
          />
          <select
            value={banDuration}
            onChange={(e) => setBanDuration(e.target.value)}
            className={`${inputCls} sm:col-span-2`}
          >
            <option value="1h">1 hour</option>
            <option value="4h">4 hours</option>
            <option value="24h">24 hours</option>
            <option value="7d">7 days</option>
            <option value="30d">30 days</option>
          </select>
          <input
            value={banReason}
            onChange={(e) => setBanReason(e.target.value)}
            placeholder="Reason"
            className={`${inputCls} sm:col-span-4`}
          />
          <button
            disabled={busy || !banIP.trim()}
            onClick={() => handleBan()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50 sm:col-span-2"
          >
            <Ban className="h-3.5 w-3.5" />
            Ban IP
          </button>
        </div>
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["decisions", `Local Bans (${data?.local_decisions.length ?? 0})`, Ban],
              ["alerts", `Recent Attacks (${data?.alerts.length ?? 0})`, Activity],
              ["watchdog", `Watchdog & Malware (${data?.watchdog_alerts.length ?? 0})`, ShieldAlert],
              ["engine", `Bouncers & Metrics (${data?.bouncers.length ?? 0})`, Server],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                tab === id
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-[#111318] dark:text-slate-300 dark:hover:bg-white/5"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {(tab === "decisions" || tab === "alerts") && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter IP or scenario…"
              className={`${inputCls} pl-8 text-xs`}
            />
          </div>
        )}
      </div>

      {/* TAB 1: LOCAL BANS */}
      {tab === "decisions" && (
        <div className={`${cardCls} overflow-x-auto p-0`}>
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">IP / Range</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Origin</th>
                <th className="px-4 py-3">Scenario / Reason</th>
                <th className="px-4 py-3">Remaining</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {filteredDecisions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                    No active local or manual bans right now. (Global community blocklist of{" "}
                    {(data?.community_bans_count ?? 0).toLocaleString()} IPs is enforced automatically in nftables.)
                  </td>
                </tr>
              ) : (
                filteredDecisions.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono font-bold text-slate-900 dark:text-white">{d.value}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-600 dark:text-rose-300">
                        {d.type}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 dark:text-slate-300">{d.origin}</td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{d.scenario}</td>
                    <td className="px-4 py-3 font-mono text-slate-500">{d.duration}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        disabled={busy}
                        onClick={() => handleUnban(d)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        Unban
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 2: RECENT ALERTS */}
      {tab === "alerts" && (
        <div className={`${cardCls} overflow-x-auto p-0`}>
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">ID</th>
                <th className="px-4 py-3">Attacker IP</th>
                <th className="px-4 py-3">Scenario</th>
                <th className="px-4 py-3">Events</th>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3 text-right">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {filteredAlerts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                    All quiet — no local attack alerts recorded yet.
                  </td>
                </tr>
              ) : (
                filteredAlerts.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono text-slate-500">#{a.id}</td>
                    <td className="px-4 py-3 font-mono font-bold text-slate-900 dark:text-white">
                      {a.source_ip || "—"}
                      {a.source_country ? <span className="ml-1.5 text-[10px] text-slate-400">({a.source_country})</span> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{a.scenario}</td>
                    <td className="px-4 py-3 font-mono">{a.events_count}</td>
                    <td className="px-4 py-3 text-slate-500">{a.created_at}</td>
                    <td className="px-4 py-3 text-right">
                      {a.source_ip && (
                        <button
                          disabled={busy}
                          onClick={() => handleBan(a.source_ip, `Banned from alert #${a.id}: ${a.scenario}`)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                        >
                          <Ban className="h-3 w-3" />
                          Ban 24h
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 3: WATCHDOG & MALWARE REPORT */}
      {tab === "watchdog" && (
        <div className="space-y-4">
          {/* Telegram Bot Token & Chat ID Admin Config */}
          <div className={cardCls}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900 dark:text-white">
                  <Bell className="h-4 w-4 text-sky-500" />
                  Telegram Security Alerts Configuration
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Stored securely on the server in <code className="font-mono">/etc/stackpanel/security-alerts.env</code> (root-only, never in Git).
                </p>
              </div>
              {data?.telegram_configured && (
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                  Saved: {data.telegram_token_masked}
                </span>
              )}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-12">
              <input
                type="password"
                value={tgToken}
                onChange={(e) => setTgToken(e.target.value)}
                placeholder={
                  data?.telegram_configured
                    ? `Leave blank to keep (${data.telegram_token_masked})`
                    : "Telegram Bot Token (from @BotFather)"
                }
                className={`${inputCls} sm:col-span-4`}
              />
              <input
                value={tgChatId}
                onChange={(e) => setTgChatId(e.target.value)}
                placeholder="Chat ID (e.g. 123456789)"
                className={`${inputCls} sm:col-span-3`}
              />
              <input
                value={tgLabel}
                onChange={(e) => setTgLabel(e.target.value)}
                placeholder="Server Label (e.g. StackPanel)"
                className={`${inputCls} sm:col-span-3`}
              />
              <div className="flex gap-1.5 sm:col-span-2">
                <button
                  disabled={busy}
                  onClick={() => handleSaveTelegram(false)}
                  className="flex-1 rounded-xl bg-sky-600 px-3 py-2 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  Save
                </button>
                {data?.telegram_configured && (
                  <button
                    disabled={busy}
                    onClick={() => handleSaveTelegram(true)}
                    title="Clear Telegram credentials"
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs font-bold text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
          <div className={cardCls}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Latest PHP Malware &amp; Webshell Scan
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                  data?.malware_clean
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                    : "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                }`}
              >
                {data?.malware_clean ? "CLEAN" : "CHECK REPORT"}
              </span>
            </div>
            <pre className="max-h-72 overflow-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11.5px] leading-relaxed text-emerald-300">
              {data?.malware_report || "No scan report found yet. Click 'Scan Malware Now' above."}
            </pre>
          </div>

          <div className={cardCls}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Real-Time Watchdog &amp; SSH Login Log
              </h3>
              <span className="text-[11px] text-slate-500">Newest first</span>
            </div>
            <div className="max-h-72 space-y-1.5 overflow-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
              {(data?.watchdog_alerts ?? []).length === 0 ? (
                <div className="text-slate-400">No security alerts logged yet.</div>
              ) : (
                (data?.watchdog_alerts ?? []).map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.includes("[CRITICAL]") || line.includes("[ALERT]")
                        ? "text-rose-400"
                        : line.includes("[WARN]")
                        ? "text-amber-300"
                        : "text-sky-300"
                    }
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* TAB 4: BOUNCERS & ACQUISITION METRICS */}
      {tab === "engine" && (
        <div className="space-y-4">
          <div className={`${cardCls} overflow-x-auto p-0`}>
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-extrabold text-slate-900 dark:border-white/10 dark:text-white">
              Connected Remediation Bouncers
            </div>
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">IP</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Last API Pull</th>
                  <th className="px-4 py-2.5">Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {(data?.bouncers ?? []).map((b) => (
                  <tr key={b.name}>
                    <td className="px-4 py-2.5 font-mono font-bold text-slate-900 dark:text-white">{b.name}</td>
                    <td className="px-4 py-2.5 font-mono">{b.ip_address}</td>
                    <td className="px-4 py-2.5">
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                        {b.valid ? "Valid" : "Invalid"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-500">{b.last_pull}</td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{b.type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className={cardCls}>
            <h3 className="mb-3 text-sm font-extrabold text-slate-900 dark:text-white">
              Live Log Acquisition Metrics
            </h3>
            <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
              {data?.acquisition_summary || "No acquisition metrics yet."}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
