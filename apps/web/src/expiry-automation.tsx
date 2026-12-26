// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BellRing, Clock, Play, CheckCircle2 } from "lucide-react";
import { apiRequest } from "./api";

type ExpiryConfig = {
  reminders_enabled: boolean;
  auto_suspend_enabled: boolean;
  grace_days: number;
};

type ExpiringAccount = {
  id: string;
  name: string;
  email: string;
  role: string;
  plan: string;
  status: string;
  expires_at: string;
  days_left: number;
  last_reminded_at?: string;
};

export function ExpiryAutomationCard({ demo }: { demo?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"" | "save" | "run">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [cfg, setCfg] = useState<ExpiryConfig>({
    reminders_enabled: true,
    auto_suspend_enabled: false,
    grace_days: 3,
  });
  const [accounts, setAccounts] = useState<ExpiringAccount[]>([]);

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    try {
      const res = await apiRequest<{ data?: { config?: ExpiryConfig; accounts?: ExpiringAccount[] } }>("/api/v1/billing/expiry-automation");
      if (res?.data?.config) setCfg(res.data.config);
      if (Array.isArray(res?.data?.accounts)) setAccounts(res.data.accounts);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("save");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string; data?: { config?: ExpiryConfig; accounts?: ExpiringAccount[] } }>(
        "/api/v1/billing/expiry-automation",
        "PUT",
        cfg,
      );
      if (res?.data?.config) setCfg(res.data.config);
      if (Array.isArray(res?.data?.accounts)) setAccounts(res.data.accounts);
      setMsg({ kind: "ok", text: res?.message || "Expiry automation saved." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to save settings." });
    } finally {
      setBusy("");
    }
  };

  const onRunNow = async () => {
    if (demo) return;
    setBusy("run");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string; data?: { config?: ExpiryConfig; accounts?: ExpiringAccount[] } }>(
        "/api/v1/billing/expiry-automation/run-now",
        "POST",
        {},
      );
      if (res?.data?.config) setCfg(res.data.config);
      if (Array.isArray(res?.data?.accounts)) setAccounts(res.data.accounts);
      setMsg({ kind: "ok", text: res?.message || "Expiry check completed." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to run expiry check." });
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
            <BellRing size={16} /> Auto-Expiry Reminders &amp; Auto-Suspend
          </h3>
          <p className="mt-1 text-[12.5px] text-[var(--ds-gray-700)]">
            Automatically notifies customers &amp; you on Telegram/Discord at <b>7 days, 3 days, and 1 day</b> before plan expiry, with optional auto-suspend after grace period.
          </p>
        </div>
        <button
          type="button"
          disabled={busy !== ""}
          onClick={() => void onRunNow()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
        >
          <Play size={12} /> {busy === "run" ? "Checking…" : "Run Check Now"}
        </button>
      </div>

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

      {loading ? (
        <p className="text-[12.5px] text-[var(--ds-gray-700)]">Loading expiry automation…</p>
      ) : (
        <>
          <form onSubmit={onSave} className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={cfg.reminders_enabled}
                  onChange={(e) => setCfg({ ...cfg, reminders_enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span>
                  <b className="block text-[var(--ds-gray-1000)]">Expiry Reminders</b>
                  <span className="text-[11.5px] text-[var(--ds-gray-700)]">Send Telegram/Discord alerts at 7d, 3d, 1d</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={cfg.auto_suspend_enabled}
                  onChange={(e) => setCfg({ ...cfg, auto_suspend_enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span>
                  <b className="block text-[var(--ds-gray-1000)]">Auto-Suspend Overdue</b>
                  <span className="text-[11.5px] text-[var(--ds-gray-700)]">Pause sites after grace period (auto-resumes on pay)</span>
                </span>
              </label>

              <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
                <span className="block font-bold text-[var(--ds-gray-1000)]">Grace Period (Days)</span>
                <select
                  value={cfg.grace_days}
                  onChange={(e) => setCfg({ ...cfg, grace_days: Number(e.target.value) })}
                  className="mt-1.5 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1 text-[12px] text-[var(--ds-gray-1000)]"
                >
                  <option value={0}>0 days (immediate)</option>
                  <option value={1}>1 day</option>
                  <option value={3}>3 days (Recommended)</option>
                  <option value={5}>5 days</option>
                  <option value={7}>7 days</option>
                  <option value={14}>14 days</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy !== ""}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
            >
              <CheckCircle2 size={13.5} /> {busy === "save" ? "Saving…" : "Save Automation Settings"}
            </button>
          </form>

          {/* Upcoming Renewals & Overdue List */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--ds-gray-1000)]">
              <Clock size={13.5} /> Expiring Within 30 Days / Overdue ({accounts.length})
            </div>
            {accounts.length === 0 ? (
              <p className="text-[12px] text-[var(--ds-gray-700)]">No accounts expiring within the next 30 days.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--ds-gray-alpha-400)]">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">
                    <tr>
                      <th className="px-3 py-2">Account</th>
                      <th className="px-3 py-2">Plan</th>
                      <th className="px-3 py-2">Expires</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ds-gray-alpha-200)]">
                    {accounts.map((a) => (
                      <tr key={a.id}>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-[var(--ds-gray-1000)]">{a.name}</div>
                          <div className="text-[11px] text-[var(--ds-gray-700)]">{a.email}</div>
                        </td>
                        <td className="px-3 py-2 font-mono">{a.plan}</td>
                        <td className="px-3 py-2 font-mono">
                          {new Date(a.expires_at).toLocaleDateString()} ({a.days_left <= 0 ? `${Math.abs(a.days_left)}d overdue` : `${a.days_left}d left`})
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase ${
                              a.status === "suspended" || a.status === "overdue"
                                ? "bg-red-500/20 text-red-400"
                                : a.status === "due_soon"
                                  ? "bg-amber-500/20 text-amber-400"
                                  : "bg-emerald-500/15 text-emerald-500"
                            }`}
                          >
                            {a.status.replace("_", " ")}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
