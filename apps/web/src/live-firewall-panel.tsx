// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldAlert, ShieldCheck, Ban, CheckCircle2 } from "lucide-react";
import { apiRequest } from "./api";

export type TopIPEntry = {
  ip: string;
  country?: string;
  hits: number;
  hits_403: number;
  hits_429: number;
  hits_404: number;
  hits_5xx: number;
  top_path?: string;
  user_agent?: string;
  last_seen?: string;
  blocked: boolean;
  suspicious: boolean;
  reason?: string;
};

type TopIPsResponse = {
  data: {
    project_id: string;
    domain: string;
    rate_limit: "off" | "relaxed" | "normal" | "strict";
    under_attack_mode: boolean;
    blocked_ips: string[];
    window_minutes: number;
    total_requests: number;
    unique_ips: number;
    top_ips: TopIPEntry[];
    checked_at: string;
  };
};

export function LiveFirewallPanel({
  projectId,
  domain,
  demo,
  onSync,
}: {
  projectId: string;
  domain: string;
  demo?: boolean;
  onSync?: (next: { rateLimit: "off" | "relaxed" | "normal" | "strict"; blockedIPs: string[] }) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [underAttack, setUnderAttack] = useState(false);
  const [windowMins, setWindowMins] = useState(15);
  const [totalReqs, setTotalReqs] = useState(0);
  const [uniqueIPs, setUniqueIPs] = useState(0);
  const [topIPs, setTopIPs] = useState<TopIPEntry[]>([]);

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    setBusyKey("refresh");
    try {
      const res = await apiRequest<TopIPsResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/top-ips`);
      if (res?.data) {
        setUnderAttack(Boolean(res.data.under_attack_mode));
        setWindowMins(res.data.window_minutes || 15);
        setTotalReqs(res.data.total_requests || 0);
        setUniqueIPs(res.data.unique_ips || 0);
        setTopIPs(Array.isArray(res.data.top_ips) ? res.data.top_ips : []);
      }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to scan live traffic." });
    } finally {
      setLoading(false);
      setBusyKey("");
    }
  }, [projectId, demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (
    key: string,
    payload: { action: "block_ip" | "unblock_ip" | "under_attack"; ip?: string; enabled?: boolean },
  ) => {
    if (demo) {
      setMsg({ kind: "err", text: "Demo mode — live server required." });
      return;
    }
    setBusyKey(key);
    setMsg(null);
    try {
      const res = await apiRequest<{
        ok?: boolean;
        message?: string;
        data?: {
          rate_limit: "off" | "relaxed" | "normal" | "strict";
          under_attack_mode: boolean;
          blocked_ips: string[];
        };
      }>(`/api/v1/projects/${encodeURIComponent(projectId)}/quick-firewall`, "POST", payload);
      if (res?.data) {
        setUnderAttack(Boolean(res.data.under_attack_mode));
        onSync?.({
          rateLimit: res.data.rate_limit,
          blockedIPs: Array.isArray(res.data.blocked_ips) ? res.data.blocked_ips : [],
        });
      }
      setMsg({ kind: "ok", text: res?.message || "Firewall updated." });
      await load();
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Firewall action failed." });
    } finally {
      setBusyKey("");
    }
  };

  return (
    <div className="space-y-4">
      {/* Under Attack Mode 1-Click Banner */}
      <section
        className={`rounded-xl border p-5 transition ${
          underAttack
            ? "border-red-500/50 bg-red-500/10"
            : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                underAttack ? "bg-red-500/20 text-red-400" : "bg-[var(--ds-background-200)] text-[var(--ds-gray-900)]"
              }`}
            >
              {underAttack ? <ShieldAlert size={18} /> : <ShieldCheck size={18} />}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[14.5px] font-bold text-[var(--ds-gray-1000)]">Under Attack Mode</h3>
                {underAttack ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2.5 py-0.5 text-[11px] font-bold text-red-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400" /> ACTIVE · 5 req/s Strict
                  </span>
                ) : (
                  <span className="rounded-full bg-[var(--ds-gray-200)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ds-gray-800)]">
                    Standby
                  </span>
                )}
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--ds-gray-800)]">
                Instantly throttles floods on <code className="font-mono">{domain}</code> to <b>5 req/s &amp; 15 concurrent connections per IP</b> directly in Nginx (HTTP 429).
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busyKey !== ""}
            onClick={() => void runAction("under_attack", { action: "under_attack", enabled: !underAttack })}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-[12.5px] font-semibold transition disabled:opacity-50 ${
              underAttack
                ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                : "bg-red-600 text-white hover:bg-red-500"
            }`}
          >
            {underAttack ? (
              <>
                <CheckCircle2 size={14} /> {busyKey === "under_attack" ? "Updating…" : "Disable Under Attack Mode"}
              </>
            ) : (
              <>
                <ShieldAlert size={14} /> {busyKey === "under_attack" ? "Activating…" : "Enable Under Attack Mode"}
              </>
            )}
          </button>
        </div>
      </section>

      {msg && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-[12.5px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
              : "border-rose-500/30 bg-rose-500/10 text-rose-500"
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Top Attacker / Active IPs Table */}
      <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)]">
              Top Attacker &amp; Active IPs (Last {windowMins} min)
            </h3>
            <p className="mt-0.5 text-[12px] text-[var(--ds-gray-700)]">
              Real-time Nginx log scan · <b>{totalReqs.toLocaleString()}</b> requests from <b>{uniqueIPs.toLocaleString()}</b> unique IPs. Click <b>Block</b> to ban an IP immediately (HTTP 403).
            </p>
          </div>
          <button
            type="button"
            disabled={busyKey !== ""}
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
          >
            <RefreshCw size={12.5} className={busyKey === "refresh" ? "animate-spin" : ""} />
            {busyKey === "refresh" ? "Scanning…" : "Refresh"}
          </button>
        </div>

        {loading ? (
          <div className="py-6 text-center text-[12.5px] text-[var(--ds-gray-700)]">Scanning Nginx access logs…</div>
        ) : topIPs.length === 0 ? (
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-6 text-center text-[12.5px] text-[var(--ds-gray-700)]">
            No recent traffic recorded in the last {windowMins} minutes.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-[var(--ds-gray-alpha-400)]">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-gray-700)]">
                <tr>
                  <th className="px-3.5 py-2.5">IP Address</th>
                  <th className="px-3.5 py-2.5">Hits / Errors</th>
                  <th className="px-3.5 py-2.5">Top Path &amp; User-Agent</th>
                  <th className="px-3.5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ds-gray-alpha-200)]">
                {topIPs.map((row) => (
                  <tr
                    key={row.ip}
                    className={row.blocked ? "bg-red-500/5" : row.suspicious ? "bg-amber-500/5" : ""}
                  >
                    <td className="px-3.5 py-2.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-[var(--ds-gray-1000)]">{row.ip}</span>
                        {row.country && (
                          <span className="rounded bg-[var(--ds-background-200)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ds-gray-800)]">
                            {row.country}
                          </span>
                        )}
                        {row.blocked && (
                          <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-bold text-red-400">
                            Blocked
                          </span>
                        )}
                        {row.suspicious && !row.blocked && (
                          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-400">
                            Suspicious
                          </span>
                        )}
                      </div>
                      {row.reason && (
                        <div className="mt-0.5 text-[11px] text-amber-400/90">{row.reason}</div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 align-top font-mono">
                      <div className="font-semibold text-[var(--ds-gray-1000)]">{row.hits.toLocaleString()}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1 text-[10.5px]">
                        {row.hits_429 > 0 && <span className="rounded bg-red-500/15 px-1 text-red-400">429:{row.hits_429}</span>}
                        {row.hits_403 > 0 && <span className="rounded bg-amber-500/15 px-1 text-amber-400">403:{row.hits_403}</span>}
                        {row.hits_404 > 0 && <span className="rounded bg-[var(--ds-gray-200)] px-1 text-[var(--ds-gray-800)]">404:{row.hits_404}</span>}
                        {row.hits_5xx > 0 && <span className="rounded bg-rose-500/15 px-1 text-rose-400">5xx:{row.hits_5xx}</span>}
                      </div>
                    </td>
                    <td className="max-w-[340px] px-3.5 py-2.5 align-top">
                      <div className="truncate font-mono text-[12px] text-[var(--ds-gray-1000)]" title={row.top_path}>
                        {row.top_path || "/"}
                      </div>
                      {row.user_agent && (
                        <div className="mt-0.5 truncate text-[11px] text-[var(--ds-gray-700)]" title={row.user_agent}>
                          {row.user_agent}
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 align-top text-right">
                      {row.blocked ? (
                        <button
                          type="button"
                          disabled={busyKey !== ""}
                          onClick={() => void runAction(`unblock:${row.ip}`, { action: "unblock_ip", ip: row.ip })}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
                        >
                          {busyKey === `unblock:${row.ip}` ? "…" : "Unblock"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== ""}
                          onClick={() => void runAction(`block:${row.ip}`, { action: "block_ip", ip: row.ip })}
                          className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11.5px] font-semibold text-red-400 hover:bg-red-500/25 disabled:opacity-50"
                        >
                          <Ban size={11.5} /> {busyKey === `block:${row.ip}` ? "Blocking…" : "Block IP"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
