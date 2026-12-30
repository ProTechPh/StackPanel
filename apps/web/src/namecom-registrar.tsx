// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, CheckCircle2, Globe, RefreshCw, Search, Settings, ShoppingCart, X, XCircle } from "lucide-react";
import { apiRequest, type PanelRole } from "./api";
import { confirmDialog } from "./confirm-dialog";
import { Spinner, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

interface NameComConfig {
  enabled: boolean;
  mode: "test" | "live";
  username?: string;
  token_set?: boolean;
  token_masked?: string;
  usd_to_php: number;
  markup_pct: number;
  markup_php: number;
  default_nameservers?: string;
}

interface SearchResult {
  domain: string;
  available: boolean;
  premium: boolean;
  price_php: number;
  price_usd: number;
  renewal_php: number;
  renewal_usd: number;
  wholesale_usd?: number;
  wholesale_php?: number;
  exact: boolean;
}

function s(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function n(v: unknown): number {
  return typeof v === "number" ? v : Number(v || 0);
}

export function NameComRegistrarPanel({ demo, role, go }: { demo: boolean; role: PanelRole; go: (p: string) => void }) {
  const isAdmin = role === "super_admin";
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [status, setStatus] = useState<NameComConfig>({
    enabled: false,
    mode: "test",
    usd_to_php: 58,
    markup_pct: 15,
    markup_php: 100,
  });

  const [cfgForm, setCfgForm] = useState({
    enabled: false,
    mode: "test" as "test" | "live",
    username: "",
    token: "",
    usd_to_php: "58",
    markup_pct: "15",
    markup_php: "100",
    default_nameservers: "",
  });

  const [showSettings, setShowSettings] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);

  // Order drawer state (for customers/resellers)
  const [orderTarget, setOrderTarget] = useState<SearchResult | null>(null);
  const [orderForm, setOrderForm] = useState({
    years: 1,
    payment_method: "GCash",
    reference_no: "",
    notes: "",
  });
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [cfgRes, ordRes] = await Promise.all([
        apiRequest<{ data: NameComConfig }>(isAdmin ? "/api/v1/domains/registrar/config" : "/api/v1/domains/registrar/status"),
        apiRequest<{ data: Array<Record<string, unknown>> }>("/api/v1/domains/registrar/orders").catch(() => ({ data: [] })),
      ]);
      const d = cfgRes?.data;
      if (d) {
        setStatus(d);
        if (isAdmin) {
          setCfgForm({
            enabled: Boolean(d.enabled),
            mode: d.mode === "live" ? "live" : "test",
            username: d.username || "",
            token: "",
            usd_to_php: String(d.usd_to_php || 58),
            markup_pct: String(d.markup_pct ?? 15),
            markup_php: String(d.markup_php ?? 100),
            default_nameservers: d.default_nameservers || "",
          });
          if (!d.enabled || !d.token_set) setShowSettings(true);
        }
      }
      setOrders(Array.isArray(ordRes?.data) ? ordRes.data : []);
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setLoading(false);
    }
  }, [demo, isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveConfig = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("save-cfg");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/domains/registrar/config", "PUT", {
        enabled: cfgForm.enabled,
        mode: cfgForm.mode,
        username: cfgForm.username.trim(),
        token: cfgForm.token.trim(),
        usd_to_php: parseFloat(cfgForm.usd_to_php || "58"),
        markup_pct: parseFloat(cfgForm.markup_pct || "15"),
        markup_php: parseFloat(cfgForm.markup_php || "100"),
        default_nameservers: cfgForm.default_nameservers.trim(),
      });
      setMsg({ kind: "ok", text: res?.message || "Name.com settings saved!" });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const testConfig = async () => {
    setBusy("test-cfg");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/domains/registrar/test", "POST", {});
      setMsg({ kind: "ok", text: res?.message || "Name.com API connection succeeded!" });
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const searchDomains = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy("search");
    setMsg(null);
    setOrderTarget(null);
    try {
      const res = await apiRequest<{ data?: { results?: SearchResult[] } }>("/api/v1/domains/registrar/search", "POST", {
        query: query.trim(),
      });
      setResults(res?.data?.results || []);
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
      setResults([]);
    } finally {
      setBusy("");
    }
  };

  const submitOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!orderTarget) return;
    setBusy("order");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/domains/registrar/orders", "POST", {
        domain: orderTarget.domain,
        years: orderForm.years,
        payment_method: orderForm.payment_method,
        reference_no: orderForm.reference_no.trim(),
        notes: orderForm.notes.trim(),
      });
      setMsg({ kind: "ok", text: res?.message || "Domain order submitted!" });
      setOrderTarget(null);
      setOrderForm({ years: 1, payment_method: "GCash", reference_no: "", notes: "" });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const directRegister = async (item: SearchResult) => {
    const ok = await confirmDialog(
      `Register ${item.domain} directly on Name.com (${status.mode.toUpperCase()} mode)?\n\nWholesale cost: $${(item.wholesale_usd ?? item.price_usd).toFixed(2)} (charged to your Name.com account balance).`
    );
    if (!ok) return;
    setBusy(`reg-${item.domain}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/domains/registrar/register-direct", "POST", {
        domain: item.domain,
        years: 1,
        purchase_price: item.wholesale_usd ?? item.price_usd,
      });
      setMsg({ kind: "ok", text: res?.message || `Registered ${item.domain}!` });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const approveOrder = async (ord: Record<string, unknown>) => {
    const dom = s(ord.domain);
    const ok = await confirmDialog(
      `Approve payment & register ${dom} on Name.com now?\n\nCustomer paid ₱${n(ord.price_php).toLocaleString()} (Ref: ${s(ord.reference_no)}).\nName.com wholesale cost: $${n(ord.wholesale_usd).toFixed(2)}.`
    );
    if (!ok) return;
    const id = s(ord.id);
    setBusy(`app-${id}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>(`/api/v1/domains/registrar/orders/${encodeURIComponent(id)}/approve`, "POST", {});
      setMsg({ kind: "ok", text: res?.message || `Registered ${dom}!` });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const rejectOrder = async (ord: Record<string, unknown>) => {
    const id = s(ord.id);
    if (!(await confirmDialog(`Reject domain order for ${s(ord.domain)}?`))) return;
    setBusy(`rej-${id}`);
    setMsg(null);
    try {
      await apiRequest(`/api/v1/domains/registrar/orders/${encodeURIComponent(id)}/reject`, "POST", {
        note: rejectNotes[id] || "Payment could not be verified",
      });
      setMsg({ kind: "ok", text: "Domain order rejected." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  if (loading) {
    return (
      <div className={`${card} flex items-center justify-center p-10`}>
        <Spinner />
      </div>
    );
  }

  const pendingOrders = orders.filter((o) => s(o.status) === "pending").length;

  return (
    <div className="space-y-5">
      {msg && (
        <div className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-[12.5px] font-medium ${
          msg.kind === "ok"
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
            : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)}>✕</button>
        </div>
      )}

      {/* Admin Name.com API Settings */}
      {isAdmin && (
        <section className={`${card} p-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
                <Settings size={15} /> Name.com Registrar API Settings (Admin Only)
                <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase ${
                  status.enabled
                    ? status.mode === "live"
                      ? "bg-emerald-500/15 text-emerald-500"
                      : "bg-amber-500/15 text-amber-400"
                    : "bg-slate-500/15 text-[var(--ds-gray-700)]"
                }`}>
                  {status.enabled ? status.mode : "disabled"}
                </span>
              </h3>
              <p className={`mt-0.5 ${noteCls}`}>
                Connect your Name.com API v4 account so customers can search &amp; order domains with your custom PHP/USD markup.
              </p>
            </div>
            <div className="flex gap-2">
              <button type="button" className={btnGhost} onClick={() => setShowSettings(!showSettings)}>
                {showSettings ? "Hide Settings" : "Configure API"}
              </button>
            </div>
          </div>

          {showSettings && (
            <form onSubmit={saveConfig} className="mt-4 grid gap-3 border-t border-[var(--ds-gray-alpha-400)] pt-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex items-center gap-2 sm:col-span-2 lg:col-span-3">
                <input type="checkbox" checked={cfgForm.enabled} onChange={(e) => setCfgForm({ ...cfgForm, enabled: e.target.checked })} />
                <span className="text-[13px] font-semibold text-[var(--ds-gray-1000)]">Enable Name.com Domain Search &amp; Orders</span>
              </label>
              <label>
                <span className={labelCls}>API Environment</span>
                <select value={cfgForm.mode} onChange={(e) => setCfgForm({ ...cfgForm, mode: e.target.value as "test" | "live" })} className={inputCls}>
                  <option value="test">Test / Sandbox (api.dev.name.com)</option>
                  <option value="live">Live / Production (api.name.com)</option>
                </select>
              </label>
              <label>
                <span className={labelCls}>Name.com Username</span>
                <input value={cfgForm.username} onChange={(e) => setCfgForm({ ...cfgForm, username: e.target.value })}
                  className={inputCls} placeholder="e.g. myuser-test or myuser" />
              </label>
              <label>
                <span className={labelCls}>API Token {status.token_set ? `(saved: ${status.token_masked})` : ""}</span>
                <input type="password" value={cfgForm.token} onChange={(e) => setCfgForm({ ...cfgForm, token: e.target.value })}
                  className={inputCls} placeholder={status.token_set ? "Leave blank to keep existing token" : "Paste Name.com API Token"} />
              </label>
              <label>
                <span className={labelCls}>USD → PHP Rate</span>
                <input type="number" step="0.5" min="1" value={cfgForm.usd_to_php} onChange={(e) => setCfgForm({ ...cfgForm, usd_to_php: e.target.value })} className={inputCls} />
              </label>
              <label>
                <span className={labelCls}>Markup (%)</span>
                <input type="number" step="1" min="0" max="500" value={cfgForm.markup_pct} onChange={(e) => setCfgForm({ ...cfgForm, markup_pct: e.target.value })} className={inputCls} />
              </label>
              <label>
                <span className={labelCls}>Fixed Profit Markup (₱)</span>
                <input type="number" step="10" min="0" value={cfgForm.markup_php} onChange={(e) => setCfgForm({ ...cfgForm, markup_php: e.target.value })} className={inputCls} />
              </label>
              <label className="sm:col-span-2 lg:col-span-3">
                <span className={labelCls}>Default Nameservers (Optional, comma-separated)</span>
                <input value={cfgForm.default_nameservers} onChange={(e) => setCfgForm({ ...cfgForm, default_nameservers: e.target.value })}
                  className={inputCls} placeholder="e.g. ns1.cloudflare.com, ns2.cloudflare.com (leave blank for Name.com defaults)" />
              </label>
              <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
                <button type="submit" className={btnPrimary} disabled={busy === "save-cfg"}>
                  {busy === "save-cfg" ? "Saving…" : "Save Name.com Settings"}
                </button>
                <button type="button" className={btnGhost} disabled={busy === "test-cfg"} onClick={() => void testConfig()}>
                  {busy === "test-cfg" ? "Testing…" : "Test Connection"}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Domain Search Box */}
      <section className={`${card} p-5`}>
        <div className="mb-4">
          <h3 className="flex flex-wrap items-center gap-2 text-[16px] font-bold text-[var(--ds-gray-1000)]">
            <Globe size={17} className="text-emerald-500" /> Search &amp; Buy a Domain
            {status.enabled && status.mode === "test" && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold uppercase text-amber-400">
                Test / Sandbox Mode
              </span>
            )}
          </h3>
          <p className={`mt-0.5 ${noteCls}`}>
            Find your perfect domain name (.com, .net, .org, .tech, .site, .online, .xyz, .shop) with live availability and pricing.
          </p>
        </div>

        {!status.enabled ? (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-900 dark:text-amber-200">
            {isAdmin
              ? "Name.com API is not enabled yet. Enter your Name.com Username & API Token above and click Save to activate live domain search."
              : "Domain registration is not enabled yet by the host administrator. Contact Support if you need help registering a domain."}
          </div>
        ) : (
          <>
            <form onSubmit={searchDomains} className="flex flex-wrap gap-2">
              <div className="relative min-w-[240px] flex-1">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ds-gray-700)]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Enter domain name (e.g. myshop.com or mybrand)"
                  className={`${inputCls} pl-9`}
                />
              </div>
              <button type="submit" className={btnPrimary} disabled={busy === "search" || !query.trim()}>
                {busy === "search" ? "Searching…" : "Search Availability"}
              </button>
            </form>

            {results.length > 0 && (
              <div className="mt-4 divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
                {results.map((item) => (
                  <div key={item.domain} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.available ? (
                        <CheckCircle2 size={16} className="text-emerald-500" />
                      ) : (
                        <XCircle size={16} className="text-[var(--ds-gray-700)]" />
                      )}
                      <span className="font-mono text-[14px] font-bold text-[var(--ds-gray-1000)]">{item.domain}</span>
                      {item.available ? (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-500">Available</span>
                      ) : (
                        <span className="rounded-full bg-slate-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ds-gray-700)]">Taken</span>
                      )}
                      {item.premium && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-400">Premium</span>
                      )}
                    </div>

                    {item.available && (
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="text-right">
                          <div className="font-mono text-[14px] font-bold text-[var(--ds-gray-1000)]">
                            ₱{item.price_php.toLocaleString()}<span className="text-[11px] font-normal text-[var(--ds-gray-700)]">/yr</span>
                          </div>
                          <div className="font-mono text-[11px] text-[var(--ds-gray-700)]">
                            ≈ ${item.price_usd.toFixed(2)}
                            {isAdmin && item.wholesale_usd != null ? ` (Cost: $${item.wholesale_usd.toFixed(2)})` : ""}
                          </div>
                        </div>
                        {isAdmin ? (
                          <button type="button" className={btnPrimary} disabled={busy === `reg-${item.domain}`} onClick={() => void directRegister(item)}>
                            <ShoppingCart size={13} /> {busy === `reg-${item.domain}` ? "Registering…" : "Register Now"}
                          </button>
                        ) : (
                          <button type="button" className={btnPrimary} onClick={() => setOrderTarget(item)}>
                            <ShoppingCart size={13} /> Order Domain
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Customer / Reseller Order Checkout Box */}
            {orderTarget && !isAdmin && (
              <form onSubmit={submitOrder} className="mt-4 rounded-lg border border-emerald-500/35 bg-emerald-500/5 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-[14px] font-bold text-[var(--ds-gray-1000)]">
                      Order Domain: <span className="font-mono text-emerald-500">{orderTarget.domain}</span>
                    </h4>
                    <p className="text-[12px] text-[var(--ds-gray-700)]">
                      Send payment to the host&apos;s GCash/Maya details in{" "}
                      <button type="button" onClick={() => go("billing")} className="font-semibold text-emerald-500 underline">
                        Billing &amp; Payments
                      </button>
                      , then enter your reference number below.
                    </p>
                  </div>
                  <button type="button" className={btnGhost} onClick={() => setOrderTarget(null)}>Cancel</button>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <label>
                    <span className={labelCls}>Registration Period</span>
                    <select value={orderForm.years} onChange={(e) => setOrderForm({ ...orderForm, years: Number(e.target.value) })} className={inputCls}>
                      {[1, 2, 3, 5].map((y) => (
                        <option key={y} value={y}>{y} Year{y > 1 ? "s" : ""} — ₱{Math.round(orderTarget.price_php + (y - 1) * (orderTarget.renewal_php || orderTarget.price_php)).toLocaleString()}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className={labelCls}>Payment Method</span>
                    <select value={orderForm.payment_method} onChange={(e) => setOrderForm({ ...orderForm, payment_method: e.target.value })} className={inputCls}>
                      <option value="GCash">GCash</option>
                      <option value="Maya">Maya</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                    </select>
                  </label>
                  <label>
                    <span className={labelCls}>Payment Reference #</span>
                    <input required value={orderForm.reference_no} onChange={(e) => setOrderForm({ ...orderForm, reference_no: e.target.value })}
                      className={inputCls} placeholder="e.g. 9012 3456 7890" />
                  </label>
                </div>
                <button type="submit" className={btnPrimary} disabled={busy === "order"}>
                  {busy === "order"
                    ? "Submitting Order…"
                    : `Submit Order for ${orderTarget.domain} (₱${Math.round(orderTarget.price_php + (orderForm.years - 1) * (orderTarget.renewal_php || orderTarget.price_php)).toLocaleString()})`}
                </button>
              </form>
            )}
          </>
        )}
      </section>

      {/* Domain Orders Queue / History */}
      <section className={`${card} p-5`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
              {isAdmin ? "Domain Orders Queue" : "My Domain Orders"} ({orders.length})
              {isAdmin && pendingOrders > 0 && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
                  {pendingOrders} pending
                </span>
              )}
            </h3>
            <p className={noteCls}>
              {isAdmin
                ? "Verify the customer's payment reference first, then click Approve & Register to register automatically on Name.com."
                : "Track your domain registration orders and Name.com confirmation details."}
            </p>
          </div>
          <button type="button" className={btnGhost} onClick={() => void load()}>
            <RefreshCw size={12} /> Refresh
          </button>
        </div>

        {orders.length === 0 ? (
          <p className={noteCls}>No domain orders yet.</p>
        ) : (
          <div className="divide-y divide-[var(--ds-gray-alpha-400)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
            {orders.map((ord) => {
              const id = s(ord.id);
              const st = s(ord.status);
              return (
                <div key={id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-[12.5px]">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[14px] font-bold text-[var(--ds-gray-1000)]">{s(ord.domain)}</span>
                      <span className="text-[11.5px] text-[var(--ds-gray-700)]">({n(ord.years)} yr)</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold capitalize ${
                        st === "registered" ? "bg-emerald-500/15 text-emerald-500"
                          : st === "rejected" ? "bg-red-500/15 text-red-400"
                            : "bg-amber-500/15 text-amber-400"
                      }`}>{st}</span>
                    </div>
                    <div className="text-[var(--ds-gray-900)]">
                      {isAdmin && <><b>{s(ord.customer_name)}</b> ({s(ord.customer_email)}) · </>}
                      <b>₱{n(ord.price_php).toLocaleString()}</b> via {s(ord.payment_method)} · Ref: <code className="font-mono">{s(ord.reference_no)}</code>
                      {isAdmin && n(ord.wholesale_usd) > 0 && <span className="text-[var(--ds-gray-700)]"> · Cost: ${n(ord.wholesale_usd).toFixed(2)}</span>}
                    </div>
                    {s(ord.namecom_order_id) && (
                      <div className="font-mono text-[11px] text-emerald-500">
                        Name.com Order #{s(ord.namecom_order_id)} {s(ord.expire_date) ? `· Expires ${new Date(s(ord.expire_date)).toLocaleDateString()}` : ""}
                      </div>
                    )}
                    {s(ord.admin_note) && <div className="text-[11px] text-amber-400">Note: {s(ord.admin_note)}</div>}
                  </div>

                  {isAdmin && st === "pending" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={rejectNotes[id] || ""} onChange={(e) => setRejectNotes({ ...rejectNotes, [id]: e.target.value })}
                        className={`${inputCls} !w-40 !py-1.5 text-[12px]`} placeholder="Reject reason…" />
                      <button type="button" className={btnPrimary} disabled={busy === `app-${id}`} onClick={() => void approveOrder(ord)}>
                        <Check size={12} /> {busy === `app-${id}` ? "Registering…" : "Approve & Register"}
                      </button>
                      <button type="button" className={btnDanger} disabled={busy === `rej-${id}`} onClick={() => void rejectOrder(ord)}>
                        <X size={12} /> Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
