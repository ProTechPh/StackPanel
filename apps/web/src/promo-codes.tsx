// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Tag, Plus, Trash2 } from "lucide-react";
import { apiRequest } from "./api";

type PromoItem = {
  id: string;
  code?: string;
  discount_type?: "percent" | "fixed";
  discount_value?: number;
  max_uses?: number;
  uses?: number;
  expires_at?: string;
  active?: boolean;
};

export function PromoCodesCard({ demo }: { demo?: boolean }) {
  const [items, setItems] = useState<PromoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [code, setCode] = useState("");
  const [dType, setDType] = useState<"percent" | "fixed">("percent");
  const [dVal, setDVal] = useState("20");
  const [maxUses, setMaxUses] = useState("0");
  const [expiresAt, setExpiresAt] = useState("");

  const load = useCallback(async () => {
    if (demo) { setLoading(false); return; }
    try {
      const res = await apiRequest<{ data?: PromoItem[] }>("/api/v1/billing/promos");
      setItems(Array.isArray(res?.data) ? res.data : []);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("create");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/billing/promos", "POST", {
        code: code.trim().toUpperCase(),
        discount_type: dType,
        discount_value: Number(dVal) || 0,
        max_uses: Number(maxUses) || 0,
        expires_at: expiresAt.trim(),
      });
      setCode("");
      setMsg({ kind: "ok", text: res?.message || "Promo code created!" });
      await load();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to create promo code." });
    } finally {
      setBusy("");
    }
  };

  const onDelete = async (id: string) => {
    if (demo) return;
    setBusy(`del:${id}`);
    setMsg(null);
    try {
      await apiRequest(`/api/v1/billing/promos/${encodeURIComponent(id)}`, "DELETE");
      setMsg({ kind: "ok", text: "Promo code deleted." });
      await load();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Delete failed." });
    } finally {
      setBusy("");
    }
  };

  const inputCls =
    "mt-1 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12.5px] text-[var(--ds-gray-1000)] focus:border-[var(--ds-gray-1000)] focus:outline-none";

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div>
        <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
          <Tag size={15} /> Promo Codes &amp; Vouchers
        </h3>
        <p className="mt-1 text-[12.5px] text-[var(--ds-gray-700)]">
          Create discount vouchers (percentage or fixed ₱ off) that customers can apply on PayMongo Auto-Checkout and Billing &amp; Payments.
        </p>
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

      <form onSubmit={onCreate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end">
        <label className="block text-[11.5px] font-semibold text-[var(--ds-gray-900)]">
          Code
          <input
            required
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="LAUNCH20"
            className={`${inputCls} font-mono uppercase`}
          />
        </label>
        <label className="block text-[11.5px] font-semibold text-[var(--ds-gray-900)]">
          Type
          <select value={dType} onChange={(e) => setDType(e.target.value as "percent" | "fixed")} className={inputCls}>
            <option value="percent">Percent (%)</option>
            <option value="fixed">Fixed Amount (₱)</option>
          </select>
        </label>
        <label className="block text-[11.5px] font-semibold text-[var(--ds-gray-900)]">
          Value
          <input required type="number" min={1} max={dType === "percent" ? 90 : 100000} value={dVal} onChange={(e) => setDVal(e.target.value)} className={`${inputCls} font-mono`} />
        </label>
        <label className="block text-[11.5px] font-semibold text-[var(--ds-gray-900)]">
          Max Uses (0=∞)
          <input type="number" min={0} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className={`${inputCls} font-mono`} />
        </label>
        <label className="block text-[11.5px] font-semibold text-[var(--ds-gray-900)]">
          Expires (optional)
          <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} className={inputCls} />
        </label>
        <button
          type="submit"
          disabled={busy !== ""}
          className="inline-flex h-[34px] items-center justify-center gap-1 rounded-md bg-[var(--ds-gray-1000)] px-3 text-[12.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
        >
          <Plus size={13.5} /> {busy === "create" ? "Adding…" : "Add Promo"}
        </button>
      </form>

      {loading ? (
        <p className="text-[12px] text-[var(--ds-gray-700)]">Loading promo codes…</p>
      ) : items.length === 0 ? (
        <p className="text-[12px] text-[var(--ds-gray-700)]">No promo codes yet. Create your first voucher above.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[var(--ds-gray-alpha-400)]">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[11px] font-semibold uppercase text-[var(--ds-gray-700)]">
              <tr>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Discount</th>
                <th className="px-3 py-2">Usage</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ds-gray-alpha-200)]">
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2 font-mono font-bold text-[var(--ds-gray-1000)]">{p.code}</td>
                  <td className="px-3 py-2 font-mono text-emerald-500 font-semibold">
                    {p.discount_type === "fixed" ? `₱${p.discount_value} off` : `${p.discount_value}% off`}
                  </td>
                  <td className="px-3 py-2 font-mono">
                    {p.uses ?? 0} / {(p.max_uses ?? 0) > 0 ? p.max_uses : "∞"}
                  </td>
                  <td className="px-3 py-2 font-mono text-[var(--ds-gray-700)]">{p.expires_at || "No expiry"}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => void onDelete(p.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-400 hover:bg-red-500/20"
                    >
                      <Trash2 size={11.5} /> Delete
                    </button>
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
