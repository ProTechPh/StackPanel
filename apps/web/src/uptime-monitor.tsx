// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from "react";
import { Activity, RefreshCw, CheckCircle2, XCircle, Clock } from "lucide-react";
import { apiRequest } from "./api";

type UptimeSample = {
  checked_at: string;
  up: boolean;
  status_code: number;
  latency_ms: number;
  error?: string;
};

type UptimeItem = {
  project_id: string;
  domain: string;
  kind: "php" | "app";
  status: "up" | "down" | "unknown";
  uptime_pct: number;
  avg_latency_ms: number;
  last_status_code: number;
  last_latency_ms: number;
  last_error?: string;
  last_checked_at?: string;
  history: UptimeSample[];
};

export function UptimeMonitorCard({ demo }: { demo?: boolean }) {
  const [items, setItems] = useState<UptimeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    try {
      const res = await apiRequest<{ data?: UptimeItem[] }>("/api/v1/uptime/summary");
      setItems(Array.isArray(res?.data) ? res.data : []);
    } catch {
      /* silent on dashboard */
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const checkNow = async () => {
    if (demo) return;
    setChecking(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ data?: UptimeItem[]; message?: string }>("/api/v1/uptime/check-now", "POST", {});
      if (Array.isArray(res?.data)) setItems(res.data);
      if (res?.message) setMsg(res.message);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Check failed");
    } finally {
      setChecking(false);
    }
  };

  if (demo || (!loading && items.length === 0)) return null;

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--ds-gray-1000)]">
            <Activity size={15} className="text-emerald-500" /> Website Uptime Monitor
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--ds-gray-700)]">
            Auto-checked every 5 minutes · Instant Telegram &amp; Discord alerts on downtime and recovery.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {msg && <span className="text-[11.5px] font-medium text-emerald-500">{msg}</span>}
          <button
            type="button"
            disabled={checking}
            onClick={() => void checkNow()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
            {checking ? "Checking…" : "Check Now"}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-3 text-[12.5px] text-[var(--ds-gray-700)]">Loading uptime status…</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((item) => {
            const bars = item.history.slice(-30);
            const padCount = Math.max(0, 30 - bars.length);
            return (
              <div
                key={item.project_id}
                className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {item.status === "up" ? (
                      <CheckCircle2 size={15} className="shrink-0 text-emerald-500" />
                    ) : item.status === "down" ? (
                      <XCircle size={15} className="shrink-0 text-red-500" />
                    ) : (
                      <Clock size={15} className="shrink-0 text-[var(--ds-gray-700)]" />
                    )}
                    <span className="truncate font-mono text-[13px] font-semibold text-[var(--ds-gray-1000)]">
                      {item.domain}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11.5px]">
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${
                        item.status === "up"
                          ? "bg-emerald-500/15 text-emerald-500"
                          : item.status === "down"
                            ? "bg-red-500/15 text-red-400"
                            : "bg-[var(--ds-gray-200)] text-[var(--ds-gray-800)]"
                      }`}
                    >
                      {item.status === "up"
                        ? `${item.uptime_pct.toFixed(1)}% UP`
                        : item.status === "down"
                          ? `DOWN (${item.last_error || "err"})`
                          : "Pending"}
                    </span>
                    {item.last_latency_ms > 0 && (
                      <span className="text-[var(--ds-gray-700)]">{item.last_latency_ms}ms</span>
                    )}
                    {item.last_status_code > 0 && (
                      <span className="text-[var(--ds-gray-700)]">HTTP {item.last_status_code}</span>
                    )}
                  </div>
                </div>

                {/* 30-bar status strip */}
                <div className="flex items-center gap-[3px]" title="Recent 5-minute uptime checks (oldest → newest)">
                  {Array.from({ length: padCount }).map((_, idx) => (
                    <span
                      key={`pad-${idx}`}
                      className="h-5 flex-1 rounded-[2px] bg-[var(--ds-gray-alpha-200)]"
                    />
                  ))}
                  {bars.map((b, idx) => (
                    <span
                      key={`${b.checked_at}-${idx}`}
                      title={`${new Date(b.checked_at).toLocaleTimeString()} · ${b.up ? `UP (HTTP ${b.status_code}, ${b.latency_ms}ms)` : `DOWN (${b.error || b.status_code})`}`}
                      className={`h-5 flex-1 rounded-[2px] transition ${
                        b.up ? "bg-emerald-500/80 hover:bg-emerald-400" : "bg-red-500/85 hover:bg-red-400"
                      }`}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
