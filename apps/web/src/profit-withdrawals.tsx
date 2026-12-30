// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, RefreshCw, TrendingUp, Wallet, X } from "lucide-react";
import { apiRequest, type PanelRole } from "./api";
import { confirmDialog } from "./confirm-dialog";
import { Spinner, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

interface ProfitConfig {
  reseller_share_pct: number;
  min_withdraw_php: number;
}

interface ResellerWallet {
  balance_php: number;
  total_earned_php: number;
  self_collected_php: number;
  total_withdrawn_php: number;
}

interface ProfitSummary {
  role: string;
  config: ProfitConfig;
  totals?: {
    gross_revenue_php: number;
    admin_profit_php: number;
    reseller_profit_php: number;
    pending_withdraw_php: number;
  };
  wallet?: ResellerWallet;
  client_sales_php?: number;
  total_profit_php?: number;
  resellers?: Array<{
    id: string;
    name: string;
    email: string;
    clients: number;
    direct_to_admin?: boolean;
    gross_sales_php: number;
    admin_profit_php: number;
    reseller_profit_php: number;
    balance_php: number;
    self_collected_php: number;
    total_withdrawn_php: number;
  }>;
  withdrawals?: Array<Record<string, unknown>>;
  ledger?: Array<Record<string, unknown>>;
}

function s(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function n(v: unknown): number {
  return typeof v === "number" ? v : Number(v || 0);
}

function php(val: number): string {
  return `₱${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function ProfitWithdrawalsCard({ demo, role }: { demo: boolean; role: PanelRole }) {
  const [loading, setLoading] = useState(!demo);
  const [data, setData] = useState<ProfitSummary | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [cfgForm, setCfgForm] = useState<ProfitConfig>({
    reseller_share_pct: 20,
    min_withdraw_php: 100,
  });

  const [wdForm, setWdForm] = useState({
    method: "GCash",
    account_name: "",
    account_number: "",
    amount: "",
  });

  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ data: ProfitSummary }>("/api/v1/billing/profit/summary");
      const d = res?.data;
      if (d) {
        setData(d);
        if (d.config) setCfgForm(d.config);
      }
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  if (role !== "super_admin" && role !== "reseller") return null;

  const saveConfig = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("save-cfg");
    setMsg(null);
    try {
      await apiRequest("/api/v1/billing/profit/config", "PUT", {
        reseller_share_pct: Number(cfgForm.reseller_share_pct),
        min_withdraw_php: Number(cfgForm.min_withdraw_php),
      });
      setMsg({ kind: "ok", text: "Profit split & withdrawal settings saved." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const requestWithdrawal = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("req-wd");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/billing/withdrawals", "POST", {
        method: wdForm.method,
        account_name: wdForm.account_name.trim(),
        account_number: wdForm.account_number.trim(),
        amount: parseFloat(wdForm.amount || "0"),
      });
      setMsg({ kind: "ok", text: res?.message || "Withdrawal request submitted!" });
      setWdForm((p) => ({ ...p, amount: "" }));
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const toggleResellerDirect = async (resellerId: string, nextDirect: boolean) => {
    setBusy(`dir-${resellerId}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/billing/reseller-mode", "PUT", {
        reseller_id: resellerId,
        direct_to_admin: nextDirect,
      });
      setMsg({ kind: "ok", text: res?.message || "Updated reseller billing mode." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const reviewWithdrawal = async (id: string, action: "paid" | "reject") => {
    const promptText =
      action === "paid"
        ? "Mark this withdrawal as PAID?"
        : "Reject this withdrawal and return the balance to the reseller's wallet?";
    if (!(await confirmDialog(promptText))) return;
    setBusy(`rev-${id}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>(`/api/v1/billing/withdrawals/${encodeURIComponent(id)}/review`, "POST", {
        action,
        note: reviewNotes[id] || "",
      });
      setMsg({ kind: "ok", text: res?.message || "Updated." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  if (loading) {
    return (
      <section className={`${card} flex items-center justify-center p-8`}>
        <Spinner />
      </section>
    );
  }

  // ==================== RESELLER VIEW ====================
  if (role === "reseller") {
    const w = data?.wallet;
    const cfg = data?.config || cfgForm;
    const balance = w?.balance_php || 0;
    const ledger = data?.ledger || [];
    const withdrawals = data?.withdrawals || [];

    return (
      <section className={`${card} space-y-5 p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
              <TrendingUp size={16} className="text-emerald-500" /> My Profit &amp; Withdrawals
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-500">
                {cfg.reseller_share_pct}% Direct-to-Admin Share
              </span>
            </h3>
            <p className={`mt-0.5 ${noteCls}`}>
              Track your total client sales, profit earned, and withdraw your share from clients who paid the Platform Admin directly.
            </p>
          </div>
          <button type="button" className={btnGhost} onClick={() => void load()}>
            <RefreshCw size={12} /> Refresh
          </button>
        </div>

        {msg && (
          <div className={`flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-[12.5px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
              : "border-red-500/30 bg-red-500/10 text-red-400"
          }`}>
            <span>{msg.text}</span>
            <button type="button" onClick={() => setMsg(null)}>✕</button>
          </div>
        )}

        {/* Reseller Profit Metrics */}
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3.5">
            <div className="text-[11px] font-semibold uppercase text-emerald-500">Available to Withdraw</div>
            <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(balance)}</div>
          </div>
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
            <div className="text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">Total Profit</div>
            <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(data?.total_profit_php || 0)}</div>
            <div className="mt-0.5 text-[11px] text-[var(--ds-gray-700)]">
              Admin-split: {php(w?.total_earned_php || 0)} · Self: {php(w?.self_collected_php || 0)}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
            <div className="text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">Total Withdrawn</div>
            <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(w?.total_withdrawn_php || 0)}</div>
          </div>
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
            <div className="text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">Clients&apos; Total Sales</div>
            <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(data?.client_sales_php || 0)}</div>
          </div>
        </div>

        {/* Request Withdrawal Form */}
        <form onSubmit={requestWithdrawal} className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-1.5 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">
              <Wallet size={14} /> Request Withdrawal (GCash / Maya / Bank)
            </h4>
            <span className="text-[11.5px] text-[var(--ds-gray-700)]">Min withdrawal: {php(cfg.min_withdraw_php)}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <label>
              <span className={labelCls}>Method</span>
              <select value={wdForm.method} onChange={(e) => setWdForm({ ...wdForm, method: e.target.value })} className={inputCls}>
                <option value="GCash">GCash</option>
                <option value="Maya">Maya</option>
                <option value="Bank Transfer">Bank Transfer</option>
              </select>
            </label>
            <label>
              <span className={labelCls}>Account Name</span>
              <input required value={wdForm.account_name} onChange={(e) => setWdForm({ ...wdForm, account_name: e.target.value })}
                className={inputCls} placeholder="Juan Dela Cruz" />
            </label>
            <label>
              <span className={labelCls}>Mobile / Account #</span>
              <input required value={wdForm.account_number} onChange={(e) => setWdForm({ ...wdForm, account_number: e.target.value })}
                className={inputCls} placeholder="09XX XXX XXXX" />
            </label>
            <label>
              <div className="flex items-center justify-between">
                <span className={labelCls}>Amount (PHP)</span>
                {balance >= cfg.min_withdraw_php && (
                  <button type="button" onClick={() => setWdForm({ ...wdForm, amount: String(balance) })}
                    className="mb-1 text-[11px] font-semibold text-emerald-500 hover:underline">
                    Max ({php(balance)})
                  </button>
                )}
              </div>
              <input required type="number" step="0.01" min={cfg.min_withdraw_php} max={balance}
                value={wdForm.amount} onChange={(e) => setWdForm({ ...wdForm, amount: e.target.value })}
                className={inputCls} placeholder={`Min ₱${cfg.min_withdraw_php}`} />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="submit" className={btnPrimary} disabled={busy === "req-wd" || balance < cfg.min_withdraw_php}>
              {busy === "req-wd" ? "Submitting…" : "Request Withdrawal"}
            </button>
            {balance < cfg.min_withdraw_php && (
              <span className="text-[12px] text-[var(--ds-gray-700)]">
                Earn <b className="text-[var(--ds-gray-1000)]">{php(cfg.min_withdraw_php - balance)}</b> more from Direct-to-Admin client payments to withdraw.
              </span>
            )}
          </div>
        </form>

        {/* Profit Ledger & Withdrawal History */}
        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <h4 className="mb-2 text-[13px] font-bold text-[var(--ds-gray-1000)]">Recent Client Profit ({ledger.length})</h4>
            {ledger.length === 0 ? (
              <p className={noteCls}>Profit entries appear automatically once your clients&apos; payments are approved.</p>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)] text-[12px]">
                {ledger.slice(0, 10).map((row, idx) => (
                  <div key={s(row.id) || idx} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div>
                      <div className="font-semibold text-[var(--ds-gray-1000)]">{s(row.customer_name) || s(row.customer_email)}</div>
                      <div className="text-[11px] text-[var(--ds-gray-700)]">
                        {s(row.plan_name)} · Gross {php(n(row.gross_php))} · {row.collected_by_admin ? `Direct to Admin (${n(row.reseller_share_pct)}%)` : "Self-collected"}
                      </div>
                    </div>
                    <div className="font-mono font-bold text-emerald-500">+{php(n(row.reseller_profit_php))}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <h4 className="mb-2 text-[13px] font-bold text-[var(--ds-gray-1000)]">Withdrawal History ({withdrawals.length})</h4>
            {withdrawals.length === 0 ? (
              <p className={noteCls}>No withdrawal requests yet.</p>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)] text-[12px]">
                {withdrawals.slice(0, 10).map((po, idx) => {
                  const st = s(po.status);
                  return (
                    <div key={s(po.id) || idx} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                      <div>
                        <div className="font-semibold text-[var(--ds-gray-1000)]">{php(n(po.amount))} via {s(po.method)}</div>
                        <div className="text-[11px] text-[var(--ds-gray-700)]">{s(po.account_name)} · {s(po.account_number)}</div>
                        {s(po.note) && <div className="text-[11px] text-amber-400">Note: {s(po.note)}</div>}
                      </div>
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize ${
                        st === "paid" ? "bg-emerald-500/15 text-emerald-500"
                          : st === "rejected" ? "bg-red-500/15 text-red-400"
                            : "bg-amber-500/15 text-amber-400"
                      }`}>{st}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }

  // ==================== SUPER ADMIN VIEW ====================
  const totals = data?.totals;
  const resellers = data?.resellers || [];
  const withdrawals = data?.withdrawals || [];
  const pendingCount = withdrawals.filter((w) => s(w.status) === "pending").length;

  return (
    <section className={`${card} space-y-5 p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
            <TrendingUp size={16} className="text-emerald-500" /> Profit Tracker &amp; Reseller Withdrawals
            {pendingCount > 0 && (
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-400">
                {pendingCount} pending withdrawal{pendingCount > 1 ? "s" : ""}
              </span>
            )}
          </h3>
          <p className={`mt-0.5 ${noteCls}`}>
            Track your net Admin profit vs Resellers&apos; profit across all verified payments, configure the Direct-to-Admin split %, and process Reseller withdrawals.
          </p>
        </div>
        <button type="button" className={btnGhost} onClick={() => void load()}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {msg && (
        <div className={`flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-[12.5px] font-medium ${
          msg.kind === "ok"
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
            : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)}>✕</button>
        </div>
      )}

      {/* Admin Profit Metric Tiles */}
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3.5">
          <div className="text-[11px] font-semibold uppercase text-emerald-500">Your Admin Profit</div>
          <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(totals?.admin_profit_php || 0)}</div>
        </div>
        <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
          <div className="text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">Resellers&apos; Profit</div>
          <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(totals?.reseller_profit_php || 0)}</div>
        </div>
        <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
          <div className="text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">Total Platform Revenue</div>
          <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(totals?.gross_revenue_php || 0)}</div>
        </div>
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3.5">
          <div className="text-[11px] font-semibold uppercase text-amber-500">Pending Withdrawals</div>
          <div className="mt-1 text-[20px] font-bold text-[var(--ds-gray-1000)]">{php(totals?.pending_withdraw_php || 0)}</div>
        </div>
      </div>

      {/* Profit Split Settings */}
      <form onSubmit={saveConfig} className="grid gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4 sm:grid-cols-3">
        <label>
          <span className={labelCls}>Reseller Profit Share (% on Direct-to-Admin)</span>
          <input type="number" min={1} max={90} step="1" value={cfgForm.reseller_share_pct}
            onChange={(e) => setCfgForm({ ...cfgForm, reseller_share_pct: Number(e.target.value) })} className={inputCls} />
          <span className="mt-1 block text-[11px] text-[var(--ds-gray-700)]">
            Admin keeps {Math.max(0, 100 - Number(cfgForm.reseller_share_pct || 0))}% · Reseller gets {Number(cfgForm.reseller_share_pct || 0)}%
          </span>
        </label>
        <label>
          <span className={labelCls}>Minimum Withdrawal (PHP)</span>
          <input type="number" min={20} step="10" value={cfgForm.min_withdraw_php}
            onChange={(e) => setCfgForm({ ...cfgForm, min_withdraw_php: Number(e.target.value) })} className={inputCls} />
        </label>
        <div className="flex items-end">
          <button type="submit" className={btnPrimary} disabled={busy === "save-cfg"}>
            {busy === "save-cfg" ? "Saving…" : "Save Profit Split"}
          </button>
        </div>
      </form>

      {/* Per-Reseller Profit Breakdown */}
      <div>
        <h4 className="mb-2 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Reseller Profit Breakdown ({resellers.length})</h4>
        {resellers.length === 0 ? (
          <p className={noteCls}>No reseller accounts yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-[var(--ds-gray-alpha-400)]">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] uppercase text-[var(--ds-gray-700)]">
                <tr>
                  <th className="px-3.5 py-2">Reseller</th>
                  <th className="px-3.5 py-2">Payment Mode</th>
                  <th className="px-3.5 py-2">Clients</th>
                  <th className="px-3.5 py-2">Gross Sales</th>
                  <th className="px-3.5 py-2">Your Profit</th>
                  <th className="px-3.5 py-2">Reseller Profit</th>
                  <th className="px-3.5 py-2">Withdrawable</th>
                  <th className="px-3.5 py-2">Withdrawn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ds-gray-alpha-400)]">
                {resellers.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3.5 py-2">
                      <div className="font-semibold text-[var(--ds-gray-1000)]">{r.name}</div>
                      <div className="font-mono text-[11px] text-[var(--ds-gray-700)]">{r.email}</div>
                    </td>
                    <td className="px-3.5 py-2">
                      <button
                        type="button"
                        disabled={busy === `dir-${r.id}`}
                        onClick={() => void toggleResellerDirect(r.id, !r.direct_to_admin)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                          r.direct_to_admin
                            ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25"
                            : "border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-900)] hover:border-[var(--ds-gray-600)]"
                        }`}
                      >
                        {r.direct_to_admin ? "Direct to Admin" : "Reseller Collects"}
                      </button>
                    </td>
                    <td className="px-3.5 py-2">{r.clients}</td>
                    <td className="px-3.5 py-2 font-mono">{php(r.gross_sales_php)}</td>
                    <td className="px-3.5 py-2 font-mono font-semibold text-emerald-500">{php(r.admin_profit_php)}</td>
                    <td className="px-3.5 py-2 font-mono">{php(r.reseller_profit_php)}</td>
                    <td className="px-3.5 py-2 font-mono text-amber-400">{php(r.balance_php)}</td>
                    <td className="px-3.5 py-2 font-mono text-[var(--ds-gray-700)]">{php(r.total_withdrawn_php)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reseller Withdrawal Requests Queue */}
      <div>
        <h4 className="mb-2 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Reseller Withdrawal Requests ({withdrawals.length})</h4>
        {withdrawals.length === 0 ? (
          <p className={noteCls}>No withdrawal requests yet.</p>
        ) : (
          <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
            {withdrawals.map((po) => {
              const id = s(po.id);
              const st = s(po.status);
              return (
                <div key={id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-[12.5px]">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[var(--ds-gray-1000)]">{s(po.reseller_name)}</span>
                      <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">{s(po.reseller_email)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize ${
                        st === "paid" ? "bg-emerald-500/15 text-emerald-500"
                          : st === "rejected" ? "bg-red-500/15 text-red-400"
                            : "bg-amber-500/15 text-amber-400"
                      }`}>{st}</span>
                    </div>
                    <div className="mt-0.5 text-[var(--ds-gray-900)]">
                      <b>{php(n(po.amount))}</b> via <b>{s(po.method)}</b> — {s(po.account_name)} ({s(po.account_number)})
                    </div>
                    {s(po.note) && <div className="text-[11px] text-amber-400">Note: {s(po.note)}</div>}
                  </div>
                  {st === "pending" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={reviewNotes[id] || ""} onChange={(e) => setReviewNotes({ ...reviewNotes, [id]: e.target.value })}
                        className={`${inputCls} !w-44 !py-1.5 text-[12px]`} placeholder="GCash ref # / note" />
                      <button type="button" className={btnPrimary} disabled={busy === `rev-${id}`} onClick={() => void reviewWithdrawal(id, "paid")}>
                        <Check size={12} /> Mark Paid
                      </button>
                      <button type="button" className={btnDanger} disabled={busy === `rev-${id}`} onClick={() => void reviewWithdrawal(id, "reject")}>
                        <X size={12} /> Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
