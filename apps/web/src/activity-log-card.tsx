// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from "react";
import { History, RefreshCw, Search } from "lucide-react";
import { apiRequest, type PanelRole } from "./api";

type ActivityItem = {
  id: string;
  category: string;
  action: string;
  target?: string;
  detail?: string;
  email?: string;
  ip?: string;
  success: boolean;
  at: string;
};

export function ActivityLogCard({ demo, role }: { demo?: boolean; role?: PanelRole }) {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    if (demo) { setLoading(false); return; }
    setBusy(true);
    try {
      const qs = new URLSearchParams();
      if (category !== "all") qs.set("category", category);
      if (query.trim()) qs.set("q", query.trim());
      const res = await apiRequest<{ data?: ActivityItem[] }>(`/api/v1/account/activity?${qs.toString()}`);
      setItems(Array.isArray(res?.data) ? res.data : []);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
      setBusy(false);
    }
  }, [demo, category, query]);

  useEffect(() => {
    void load();
  }, [load]);

  const scopeDesc =
    role === "super_admin"
      ? "Platform-wide login history, firewall blocks, billing events, and site changes with client IP addresses."
      : role === "reseller"
        ? "Login history and account activity for your account and your customers."
        : "Your account's login history (with IP addresses), firewall actions, billing submissions, and site changes.";

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
            <History size={16} /> Activity &amp; Login Audit Log
          </h3>
          <p className="mt-1 text-[12.5px] text-[var(--ds-gray-700)]">{scopeDesc}</p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
        >
          <RefreshCw size={12.5} className={busy ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-0.5 text-[11.5px]">
          {[
            ["all", "All"],
            ["logins", "Logins"],
            ["security", "Security"],
            ["billing", "Billing"],
            ["sites", "Sites & DBs"],
          ].map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => setCategory(val)}
              className={`rounded-md px-2.5 py-1 font-semibold transition ${
                category === val
                  ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                  : "text-[var(--ds-gray-800)] hover:text-[var(--ds-gray-1000)]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="relative ml-auto min-w-[200px] flex-1 sm:max-w-[260px]">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ds-gray-700)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by IP, email, action…"
            className="w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] py-1.5 pl-8 pr-3 text-[12px] text-[var(--ds-gray-1000)] focus:border-[var(--ds-gray-1000)] focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <p className="text-[12.5px] text-[var(--ds-gray-700)]">Loading activity log…</p>
      ) : items.length === 0 ? (
        <p className="text-[12.5px] text-[var(--ds-gray-700)]">No matching activity records found.</p>
      ) : (
        <div className="max-h-[420px] overflow-auto rounded-lg border border-[var(--ds-gray-alpha-400)]">
          <table className="w-full text-left text-[12px]">
            <thead className="sticky top-0 border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Event</th>
                <th className="px-3 py-2">Account &amp; Target</th>
                <th className="px-3 py-2">IP Address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ds-gray-alpha-200)]">
              {items.map((row) => (
                <tr key={row.id} className={!row.success ? "bg-red-500/5" : ""}>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-[var(--ds-gray-700)]">
                    {row.at ? new Date(row.at).toLocaleString() : "—"}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          !row.success
                            ? "bg-red-500/20 text-red-400"
                            : row.category === "security"
                              ? "bg-amber-500/20 text-amber-400"
                              : row.category === "billing"
                                ? "bg-emerald-500/15 text-emerald-500"
                                : "bg-[var(--ds-gray-200)] text-[var(--ds-gray-800)]"
                        }`}
                      >
                        {row.category}
                      </span>
                      <span className="font-mono font-semibold text-[var(--ds-gray-1000)]">{row.action}</span>
                    </div>
                    {row.detail && <div className="mt-0.5 text-[11px] text-[var(--ds-gray-700)]">{row.detail}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-[var(--ds-gray-1000)]">{row.email || "—"}</div>
                    {row.target && row.target !== row.email && (
                      <div className="font-mono text-[11px] text-[var(--ds-gray-700)]">{row.target}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11.5px] text-[var(--ds-gray-900)]">
                    {row.ip || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
