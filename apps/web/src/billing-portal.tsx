// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Image as ImageIcon,
  QrCode,
  RefreshCw,
  Upload,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { apiRequest, type Account, type PanelRole, type Plan, type Resource } from "./api";
import { confirmDialog } from "./confirm-dialog";
import { ExpiryAutomationCard } from "./expiry-automation";
import { ProfitWithdrawalsCard } from "./profit-withdrawals";
import { PromoCodesCard } from "./promo-codes";
import { Spinner, btnDanger, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

interface PaymentMethods {
  provider_id?: string;
  provider_name?: string;
  gcash_name?: string;
  gcash_number?: string;
  maya_name?: string;
  maya_number?: string;
  bank_info?: string;
  instructions?: string;
  qr_image?: string;
}

interface PayMongoConfig {
  enabled: boolean;
  mode: string;
  secret_masked?: string;
  webhook_masked?: string;
  secret_set?: boolean;
  webhook_set?: boolean;
  payment_methods: string[];
}

const PM_METHOD_LABELS: [string, string][] = [
  ["gcash", "GCash"],
  ["paymaya", "Maya"],
  ["qrph", "QRPh"],
  ["grab_pay", "GrabPay"],
  ["card", "Credit / Debit Card"],
];

function fStr(r: Resource, k: string): string {
  const v = r.fields?.[k];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function fNum(r: Resource, k: string): number {
  const v = r.fields?.[k];
  return typeof v === "number" ? v : Number(v || 0);
}

function readImageAsDataURL(file: File, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      reject(new Error("Please upload a PNG, JPG, or WebP image."));
      return;
    }
    if (file.size > maxBytes) {
      reject(new Error(`Image is too large (max ${(maxBytes / (1024 * 1024)).toFixed(1)} MB).`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });
}

function defaultPriceFor(p: Plan, cycle: "monthly" | "yearly", currency: "PHP" | "USD"): number {
  const n = p.name.toLowerCase();
  const basePhp = n.includes("reseller pro") ? 2199 : n.includes("reseller") ? 899 : n.includes("unlimited") ? 1299 : n.includes("business") ? 699 : n.includes("growth") ? 299 : n.includes("starter") ? 99 : 199;
  const baseUsd = n.includes("reseller pro") ? 39.99 : n.includes("reseller") ? 15.99 : n.includes("unlimited") ? 22.99 : n.includes("business") ? 12.99 : n.includes("growth") ? 5.49 : n.includes("starter") ? 1.99 : 3.99;
  const php = (p.price_php ?? 0) > 0 ? p.price_php! : basePhp;
  const usd = (p.price_usd ?? 0) > 0 ? p.price_usd! : baseUsd;
  if (cycle === "yearly") {
    if (currency === "USD") {
      const yr = (p.annual_price_usd ?? 0) > 0 ? p.annual_price_usd! : +(usd * 0.8).toFixed(2);
      return +(yr * 12).toFixed(2);
    }
    const yr = (p.annual_price_php ?? 0) > 0 ? p.annual_price_php! : Math.round(php * 0.8);
    return Math.round(yr * 12);
  }
  return currency === "USD" ? usd : php;
}

export function BillingPortalPage({
  demo,
  role,
  me,
}: {
  demo: boolean;
  role: PanelRole;
  me: Account | null;
}) {
  const isProvider = role === "super_admin" || role === "reseller";
  const canSubmit = role === "customer" || role === "reseller";

  const [viewTab, setViewTab] = useState<"manage" | "pay">(isProvider ? "manage" : "pay");
  const [filterStatus, setFilterStatus] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [lightboxImg, setLightboxImg] = useState<string>("");

  // Provider own payment methods form (Admin / Reseller)
  const [ownForm, setOwnForm] = useState<PaymentMethods>({
    provider_name: "",
    gcash_name: "",
    gcash_number: "",
    maya_name: "",
    maya_number: "",
    bank_info: "",
    instructions: "",
    qr_image: "",
  });

  // Upstream provider payment details (shown to Customer or Reseller paying Admin)
  const [payTo, setPayTo] = useState<PaymentMethods | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [proofs, setProofs] = useState<Resource[]>([]);

  // Customer/Reseller payment submission form
  const [submitForm, setSubmitForm] = useState({
    kind: "renewal" as "renewal" | "upgrade",
    plan_id: me?.plan_id || "",
    billing_cycle: (me?.billing_cycle === "yearly" ? "yearly" : "monthly") as "monthly" | "yearly",
    method: "GCash",
    currency: "PHP" as "PHP" | "USD",
    amount: "",
    reference_no: "",
    notes: "",
    receipt_image: "",
  });

  const [rejectId, setRejectId] = useState<string>("");
  const [rejectNote, setRejectNote] = useState<string>("");

  // PayMongo (Admin-only config; Customer/Reseller checkout)
  const [pmStatus, setPmStatus] = useState<PayMongoConfig>({ enabled: false, mode: "unconfigured", payment_methods: ["gcash", "paymaya", "qrph", "grab_pay", "card"] });
  const [pmForm, setPmForm] = useState({ enabled: false, secret_key: "", webhook_secret: "", payment_methods: ["gcash", "paymaya", "qrph", "grab_pay", "card"] });
  // Reseller client billing routing toggle (Admin-controlled: direct to Admin w/ manual verify vs Reseller handles)
  const [directToAdmin, setDirectToAdmin] = useState(false);

  const load = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [mRes, pRes, plRes, pmRes, rmRes] = await Promise.all([
        apiRequest("/api/v1/billing/payment-methods"),
        apiRequest("/api/v1/billing/proofs"),
        apiRequest("/api/v1/plans?catalog=1").catch(() => ({ data: [] })),
        role === "super_admin"
          ? apiRequest("/api/v1/billing/paymongo/config").catch(() => ({ data: null }))
          : apiRequest("/api/v1/billing/paymongo/status").catch(() => ({ data: null })),
        apiRequest("/api/v1/billing/reseller-mode").catch(() => ({ data: { direct_to_admin: false } })),
      ]);
      const rmData = (rmRes as unknown as { data?: { direct_to_admin?: boolean } })?.data;
      if (rmData && typeof rmData.direct_to_admin === "boolean") {
        setDirectToAdmin(rmData.direct_to_admin);
      }
      const pmData = (pmRes as unknown as { data?: PayMongoConfig })?.data;
      if (pmData) {
        setPmStatus(pmData);
        if (role === "super_admin") {
          setPmForm({
            enabled: Boolean(pmData.enabled),
            secret_key: "",
            webhook_secret: "",
            payment_methods: pmData.payment_methods?.length ? pmData.payment_methods : ["gcash", "paymaya", "qrph", "grab_pay", "card"],
          });
        }
      }
      const mObj = mRes as unknown as { data?: PaymentMethods; own?: PaymentMethods; upstream?: PaymentMethods };
      if (mObj.own) {
        setOwnForm({
          provider_name: mObj.own.provider_name || "",
          gcash_name: mObj.own.gcash_name || "",
          gcash_number: mObj.own.gcash_number || "",
          maya_name: mObj.own.maya_name || "",
          maya_number: mObj.own.maya_number || "",
          bank_info: mObj.own.bank_info || "",
          instructions: mObj.own.instructions || "",
          qr_image: mObj.own.qr_image || "",
        });
      }
      setPayTo(mObj.upstream || mObj.data || null);

      const pList = (pRes as unknown as { data?: Resource[] })?.data;
      setProofs(Array.isArray(pList) ? pList : []);

      const plList = (plRes as unknown as { data?: Plan[] })?.data;
      const loadedPlans = Array.isArray(plList) ? plList : [];
      setPlans(loadedPlans);

      setSubmitForm((prev) => {
        const pid = prev.plan_id || me?.plan_id || loadedPlans[0]?.id || "";
        const selected = loadedPlans.find((x) => x.id === pid);
        const amt = prev.amount || (selected ? String(defaultPriceFor(selected, prev.billing_cycle, prev.currency)) : "");
        return { ...prev, plan_id: pid, amount: amt };
      });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setLoading(false);
    }
  }, [demo, me?.plan_id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Auto-verify returning PayMongo checkout session if stored in sessionStorage
  useEffect(() => {
    if (demo || role === "super_admin") return;
    let pendingSid = "";
    try { pendingSid = sessionStorage.getItem("sp_pm_session") || ""; } catch { /* ignore */ }
    if (!pendingSid) return;
    try { sessionStorage.removeItem("sp_pm_session"); } catch { /* ignore */ }
    void apiRequest(`/api/v1/billing/paymongo/verify/${encodeURIComponent(pendingSid)}`, "POST", {})
      .then((res) => {
        const r = res as unknown as { paid?: boolean; message?: string };
        if (r?.paid) {
          setMsg({ kind: "ok", text: `Payment verified! ${r.message || "Your plan is now active."}` });
          void load();
        }
      })
      .catch(() => undefined);
  }, [demo, role, load]);

  const savePayMongo = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("save-pm");
    setMsg(null);
    try {
      const body: Record<string, unknown> = {
        enabled: pmForm.enabled,
        payment_methods: pmForm.payment_methods,
      };
      if (pmForm.secret_key.trim()) body.secret_key = pmForm.secret_key.trim();
      if (pmForm.webhook_secret.trim()) body.webhook_secret = pmForm.webhook_secret.trim();
      await apiRequest("/api/v1/billing/paymongo/config", "PUT", body);
      setMsg({ kind: "ok", text: "PayMongo Auto-Checkout settings saved." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const [promoInput, setPromoInput] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<{ code: string; label: string; final_amount: number } | null>(null);

  const applyPromoCode = async () => {
    if (demo || !promoInput.trim()) return;
    setBusy("promo");
    setMsg(null);
    try {
      const base = Number(recalcAmount(submitForm.plan_id, submitForm.billing_cycle, "PHP") || 0);
      const res = await apiRequest<{ data?: { code: string; label: string; final_amount: number } }>(
        "/api/v1/billing/promos/validate",
        "POST",
        { code: promoInput.trim().toUpperCase(), amount: base },
      );
      if (res?.data) {
        setAppliedPromo(res.data);
        setSubmitForm((prev) => ({ ...prev, amount: String(res.data!.final_amount) }));
        setMsg({ kind: "ok", text: `Promo ${res.data.code} applied (${res.data.label})! New total: ₱${res.data.final_amount.toLocaleString()}` });
      }
    } catch (err) {
      setAppliedPromo(null);
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const startPayMongoCheckout = async () => {
    if (demo) return;
    setBusy("pm-checkout");
    setMsg(null);
    try {
      const res = await apiRequest("/api/v1/billing/paymongo/checkout", "POST", {
        plan_id: submitForm.plan_id,
        billing_cycle: submitForm.billing_cycle,
        kind: submitForm.kind,
        promo_code: appliedPromo?.code || "",
      });
      const d = (res as unknown as { data?: { checkout_url?: string; session_id?: string } })?.data;
      if (!d?.checkout_url) {
        setMsg({ kind: "err", text: "PayMongo did not return a checkout URL." });
        return;
      }
      if (d.session_id) {
        try { sessionStorage.setItem("sp_pm_session", d.session_id); } catch { /* ignore */ }
      }
      window.location.href = d.checkout_url;
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const verifyPayMongoRow = async (sid: string) => {
    setBusy(`verify-${sid}`);
    setMsg(null);
    try {
      const res = await apiRequest(`/api/v1/billing/paymongo/verify/${encodeURIComponent(sid)}`, "POST", {});
      const r = res as unknown as { paid?: boolean; message?: string };
      setMsg({ kind: r?.paid ? "ok" : "err", text: r?.message || (r?.paid ? "Payment verified!" : "Still pending on PayMongo.") });
      if (r?.paid) void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const recalcAmount = (planId: string, cycle: "monthly" | "yearly", currency: "PHP" | "USD") => {
    const pl = plans.find((x) => x.id === planId);
    return pl ? String(defaultPriceFor(pl, cycle, currency)) : "";
  };

  const handleQRUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readImageAsDataURL(file, 1_100_000);
      setOwnForm((prev) => ({ ...prev, qr_image: dataUrl }));
      setMsg(null);
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    }
  };

  const handleReceiptUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readImageAsDataURL(file, 1_800_000);
      setSubmitForm((prev) => ({ ...prev, receipt_image: dataUrl }));
      setMsg(null);
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    }
  };

  const saveMethods = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("save-methods");
    setMsg(null);
    try {
      await apiRequest("/api/v1/billing/payment-methods", "PUT", ownForm);
      setMsg({ kind: "ok", text: "Payment methods & QR code saved. Customers will see these details immediately." });
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const submitProof = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("submit-proof");
    setMsg(null);
    try {
      await apiRequest("/api/v1/billing/proofs", "POST", {
        kind: submitForm.kind,
        plan_id: submitForm.plan_id,
        billing_cycle: submitForm.billing_cycle,
        method: submitForm.method,
        promo_code: appliedPromo?.code || "",
        currency: submitForm.currency,
        amount: parseFloat(submitForm.amount || "0"),
        reference_no: submitForm.reference_no.trim(),
        notes: submitForm.notes.trim(),
        receipt_image: submitForm.receipt_image,
      });
      setMsg({ kind: "ok", text: "Payment proof submitted! Your host will verify and activate your plan shortly." });
      setSubmitForm((prev) => ({ ...prev, reference_no: "", notes: "", receipt_image: "" }));
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const reviewProof = async (pr: Resource, action: "approve" | "reject", note = "") => {
    const email = fStr(pr, "customer_email");
    const planName = fStr(pr, "plan_name") || "current plan";
    const cycle = fStr(pr, "billing_cycle") || "monthly";
    if (action === "approve") {
      const ok = await confirmDialog(
        `Approve payment from ${email}?\n\nThis will set their plan to ${planName} (${cycle}), extend their renewal date by +1 ${cycle === "yearly" ? "year" : "month"}, and reactivate any suspended sites.`
      );
      if (!ok) return;
    }
    setBusy(`review-${pr.id}`);
    setMsg(null);
    try {
      const res = await apiRequest(`/api/v1/billing/proofs/${encodeURIComponent(pr.id)}/review`, "POST", {
        action,
        admin_note: note,
      });
      setMsg({ kind: "ok", text: (res as { message?: string })?.message || `Payment ${action}d.` });
      setRejectId("");
      setRejectNote("");
      void load();
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const copyText = (val: string, label: string) => {
    void navigator.clipboard?.writeText(val);
    setMsg({ kind: "ok", text: `Copied ${label}.` });
  };

  const incomingProofs = proofs.filter((pr) =>
    role === "super_admin" ? true : fStr(pr, "provider_id") === me?.id
  );
  const myOwnProofs = proofs.filter((pr) => (pr as { owner_id?: string }).owner_id === me?.id);
  const filteredIncoming = incomingProofs.filter((pr) =>
    filterStatus === "all" ? true : fStr(pr, "status") === filterStatus
  );
  const pendingCount = incomingProofs.filter((pr) => fStr(pr, "status") === "pending").length;

  const hasPayMethods = Boolean(
    payTo && (payTo.gcash_number || payTo.maya_number || payTo.bank_info || payTo.qr_image || payTo.instructions)
  );

  return (
    <div className="space-y-5">
      {msg && (
        <div className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-[12.5px] font-medium ${
          msg.kind === "ok"
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
            : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} className="opacity-70 hover:opacity-100">✕</button>
        </div>
      )}

      {/* Reseller switcher: Manage my customers vs Pay my upstream host */}
      {isProvider && canSubmit && (
        <div className="inline-flex rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-1 text-[12.5px]">
          <button type="button" onClick={() => setViewTab("manage")}
            className={`rounded-md px-3.5 py-1.5 font-semibold transition ${
              viewTab === "manage"
                ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
            }`}>
            My Customers&apos; Payments {pendingCount > 0 ? `(${pendingCount})` : ""}
          </button>
          <button type="button" onClick={() => setViewTab("pay")}
            className={`rounded-md px-3.5 py-1.5 font-semibold transition ${
              viewTab === "pay"
                ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
            }`}>
            Pay My Reseller Plan
          </button>
        </div>
      )}

      {loading ? (
        <div className={`${card} flex items-center justify-center p-10`}><Spinner /></div>
      ) : viewTab === "manage" && isProvider ? (
        <div className="space-y-5">
          {role === "reseller" && directToAdmin && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-900 dark:text-amber-200">
              <strong className="font-bold text-amber-700 dark:text-amber-400">Direct-to-Admin Billing Active:</strong> The platform administrator is currently collecting and verifying payments directly from your customers. Your profit share is automatically credited below for withdrawal.
            </div>
          )}
          <ProfitWithdrawalsCard demo={demo} role={role} />
          {/* 0. PayMongo Auto-Checkout Gateway (Super Admin ONLY) */}
          {role === "super_admin" && (
            <section className={`${card} p-5`}>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
                    <Zap size={16} className="text-emerald-500" /> PayMongo Auto-Checkout (Admin Only)
                    {pmStatus.enabled && (
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase ${
                        pmStatus.mode === "live"
                          ? "bg-emerald-500/15 text-emerald-500"
                          : "bg-amber-500/15 text-amber-400"
                      }`}>
                        {pmStatus.mode}
                      </span>
                    )}
                  </h3>
                  <p className={`mt-0.5 ${noteCls}`}>
                    Accept automated GCash, Maya, QRPh, GrabPay &amp; Card payments. Approved payments automatically renew &amp; unsuspend accounts via signed HMAC webhook.
                  </p>
                </div>
              </div>

              <form className="grid gap-3 sm:grid-cols-2" onSubmit={savePayMongo}>
                <label className="flex items-center gap-2.5 text-[13px] font-medium text-[var(--ds-gray-1000)] sm:col-span-2">
                  <input type="checkbox" checked={pmForm.enabled}
                    onChange={(e) => setPmForm({ ...pmForm, enabled: e.target.checked })}
                    className="h-4 w-4 rounded border-[var(--ds-gray-alpha-400)]" />
                  Enable PayMongo online checkout for customers &amp; resellers
                </label>

                <label>
                  <span className={labelCls}>
                    PayMongo Secret Key {pmStatus.secret_set ? `(${pmStatus.secret_masked})` : ""}
                  </span>
                  <input type="password" value={pmForm.secret_key}
                    onChange={(e) => setPmForm({ ...pmForm, secret_key: e.target.value })}
                    className={inputCls}
                    placeholder={pmStatus.secret_set ? "Leave blank to keep saved key" : "sk_test_... or sk_live_..."} />
                </label>

                <label>
                  <span className={labelCls}>
                    Webhook Signing Secret {pmStatus.webhook_set ? `(${pmStatus.webhook_masked})` : ""}
                  </span>
                  <input type="password" value={pmForm.webhook_secret}
                    onChange={(e) => setPmForm({ ...pmForm, webhook_secret: e.target.value })}
                    className={inputCls}
                    placeholder={pmStatus.webhook_set ? "Leave blank to keep saved secret" : "whsk_..."} />
                </label>

                <div className="sm:col-span-2">
                  <span className={labelCls}>Accepted Payment Methods</span>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {PM_METHOD_LABELS.map(([id, label]) => {
                      const on = pmForm.payment_methods.includes(id);
                      return (
                        <button key={id} type="button"
                          onClick={() => setPmForm((prev) => ({
                            ...prev,
                            payment_methods: on
                              ? prev.payment_methods.filter((x) => x !== id)
                              : [...prev.payment_methods, id],
                          }))}
                          className={`rounded-md border px-3 py-1.5 text-[12px] font-medium transition ${
                            on
                              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                              : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-700)]"
                          }`}>
                          {on ? "✓ " : ""}{label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3 text-[12px] sm:col-span-2">
                  <div className="font-semibold text-[var(--ds-gray-1000)]">Webhook URL (paste in PayMongo Dashboard → Developers → Webhooks)</div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[12px] text-[var(--ds-gray-900)]">
                    <span className="break-all">{window.location.origin}/api/v1/billing/paymongo/webhook</span>
                    <button type="button" className={btnGhost}
                      onClick={() => copyText(`${window.location.origin}/api/v1/billing/paymongo/webhook`, "PayMongo Webhook URL")}>
                      <Copy size={12} /> Copy URL
                    </button>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--ds-gray-700)]">
                    Event to enable: <code className="font-mono text-[var(--ds-gray-1000)]">checkout_session.payment.paid</code>
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <button className={btnPrimary} disabled={busy === "save-pm"}>
                    {busy === "save-pm" ? "Saving…" : "Save PayMongo Settings"}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* 1. Payment Methods & QR Setup */}
          <section className={`${card} p-5`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
                  <QrCode size={16} /> Payment Methods &amp; QR Code
                </h3>
                <p className={`mt-0.5 ${noteCls}`}>
                  {role === "reseller"
                    ? "Your customers see these GCash, Maya, Bank details and QR code when renewing or upgrading."
                    : "Direct customers and resellers see these payment details and QR code when submitting payment."}
                </p>
              </div>
            </div>

            <form className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]" onSubmit={saveMethods}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="sm:col-span-2">
                  <span className={labelCls}>Billing / Business Display Name</span>
                  <input value={ownForm.provider_name || ""} onChange={(e) => setOwnForm({ ...ownForm, provider_name: e.target.value })}
                    className={inputCls} placeholder="e.g. Astrix Hosting Billing" />
                </label>
                <label>
                  <span className={labelCls}>GCash Account Name</span>
                  <input value={ownForm.gcash_name || ""} onChange={(e) => setOwnForm({ ...ownForm, gcash_name: e.target.value })}
                    className={inputCls} placeholder="Juan Dela Cruz" />
                </label>
                <label>
                  <span className={labelCls}>GCash Mobile Number</span>
                  <input value={ownForm.gcash_number || ""} onChange={(e) => setOwnForm({ ...ownForm, gcash_number: e.target.value })}
                    className={inputCls} placeholder="09XX XXX XXXX" />
                </label>
                <label>
                  <span className={labelCls}>Maya Account Name</span>
                  <input value={ownForm.maya_name || ""} onChange={(e) => setOwnForm({ ...ownForm, maya_name: e.target.value })}
                    className={inputCls} placeholder="Juan Dela Cruz" />
                </label>
                <label>
                  <span className={labelCls}>Maya Mobile Number</span>
                  <input value={ownForm.maya_number || ""} onChange={(e) => setOwnForm({ ...ownForm, maya_number: e.target.value })}
                    className={inputCls} placeholder="09XX XXX XXXX" />
                </label>
                <label className="sm:col-span-2">
                  <span className={labelCls}>Bank Transfer / PayPal / Other Details</span>
                  <textarea rows={2} value={ownForm.bank_info || ""} onChange={(e) => setOwnForm({ ...ownForm, bank_info: e.target.value })}
                    className={inputCls} placeholder="e.g. BPI Savings 1234-5678-90 · PayPal: billing@yourdomain.com" />
                </label>
                <label className="sm:col-span-2">
                  <span className={labelCls}>Instructions for Clients</span>
                  <textarea rows={2} value={ownForm.instructions || ""} onChange={(e) => setOwnForm({ ...ownForm, instructions: e.target.value })}
                    className={inputCls} placeholder="Send payment via GCash/Maya, then upload your screenshot and reference number below." />
                </label>
                <div className="sm:col-span-2">
                  <button className={btnPrimary} disabled={busy === "save-methods"}>
                    {busy === "save-methods" ? "Saving…" : "Save payment details"}
                  </button>
                </div>
              </div>

              {/* QR Upload Box */}
              <div className="flex flex-col items-center justify-between rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-4 text-center">
                <div className="text-[12px] font-semibold text-[var(--ds-gray-1000)]">Payment QR Code (GCash / Maya / QRPh)</div>
                {ownForm.qr_image ? (
                  <div className="my-3 overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-white p-2">
                    <img src={ownForm.qr_image} alt="Payment QR" className="h-40 w-40 object-contain" />
                  </div>
                ) : (
                  <div className="my-3 grid h-40 w-40 place-items-center rounded-lg border border-dashed border-[var(--ds-gray-alpha-400)] text-[var(--ds-gray-700)]">
                    <div className="space-y-1">
                      <QrCode size={28} className="mx-auto opacity-60" />
                      <div className="text-[11px]">No QR uploaded</div>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  <label className={`${btnGhost} cursor-pointer`}>
                    <Upload size={12} /> {ownForm.qr_image ? "Replace QR" : "Upload QR"}
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleQRUpload} />
                  </label>
                  {ownForm.qr_image && (
                    <button type="button" className={btnDanger} onClick={() => setOwnForm({ ...ownForm, qr_image: "" })}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            </form>
          </section>

          {/* 2. Incoming Payment Proofs Queue */}
          <section className={`${card} overflow-hidden`}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ds-gray-alpha-400)] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-bold text-[var(--ds-gray-1000)]">
                  Payment Proofs Queue {pendingCount > 0 ? `(${pendingCount} pending)` : ""}
                </h3>
                <p className={noteCls}>Approving a payment automatically renews the account, applies upgrades, and unsuspends sites.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-0.5 text-[11.5px]">
                  {(["pending", "approved", "rejected", "all"] as const).map((st) => (
                    <button key={st} type="button" onClick={() => setFilterStatus(st)}
                      className={`rounded px-2.5 py-1 font-medium capitalize transition ${
                        filterStatus === st
                          ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                          : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                      }`}>
                      {st}
                    </button>
                  ))}
                </div>
                <button type="button" className={btnGhost} onClick={() => void load()}>
                  <RefreshCw size={12} /> Refresh
                </button>
              </div>
            </div>

            {filteredIncoming.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[var(--ds-gray-700)]">
                No {filterStatus === "all" ? "" : filterStatus} payment proofs right now.
              </div>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-400)]">
                {filteredIncoming.map((pr) => {
                  const st = fStr(pr, "status") || "pending";
                  const receipt = fStr(pr, "receipt_image");
                  const amt = fNum(pr, "amount");
                  const cur = fStr(pr, "currency") || "PHP";
                  return (
                    <div key={pr.id} className="flex flex-wrap items-start justify-between gap-4 p-5">
                      <div className="flex min-w-0 flex-1 items-start gap-4">
                        {receipt ? (
                          <button type="button" onClick={() => setLightboxImg(receipt)}
                            className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-black">
                            <img src={receipt} alt="Receipt" className="h-full w-full object-cover transition group-hover:scale-105" />
                            <span className="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 text-[10px] font-medium text-white">Zoom</span>
                          </button>
                        ) : (
                          <div className="grid h-20 w-20 shrink-0 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-700)]">
                            <ImageIcon size={20} />
                          </div>
                        )}

                        <div className="min-w-0 space-y-1 text-[12.5px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-[var(--ds-gray-1000)]">{fStr(pr, "customer_name") || fStr(pr, "customer_email")}</span>
                            <span className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">{fStr(pr, "customer_email")}</span>
                            <StatusBadge status={st} />
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--ds-gray-900)]">
                            <span className="font-semibold text-[var(--ds-gray-1000)]">
                              {cur === "USD" ? `$${amt.toFixed(2)}` : `₱${amt.toLocaleString()}`}
                            </span>
                            <span>·</span>
                            <span>{fStr(pr, "method")}</span>
                            <span>·</span>
                            <span className="capitalize">{fStr(pr, "kind")} → <b>{fStr(pr, "plan_name") || "Current Plan"}</b> ({fStr(pr, "billing_cycle")})</span>
                          </div>
                          {fStr(pr, "reference_no") && (
                            <div className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                              Ref #: <span className="text-[var(--ds-gray-1000)]">{fStr(pr, "reference_no")}</span>
                            </div>
                          )}
                          {fStr(pr, "notes") && (
                            <p className="text-[12px] text-[var(--ds-gray-700)]">Note: {fStr(pr, "notes")}</p>
                          )}
                          {fStr(pr, "admin_note") && (
                            <p className="text-[12px] text-amber-400">Review note: {fStr(pr, "admin_note")}</p>
                          )}
                          <div className="text-[11px] text-[var(--ds-gray-700)]">
                            Submitted {pr.created_at ? new Date(pr.created_at).toLocaleString() : "—"}
                            {fStr(pr, "reviewed_by") ? ` · Reviewed by ${fStr(pr, "reviewed_by")}` : ""}
                          </div>
                        </div>
                      </div>

                      {st === "pending" && (
                        <div className="flex flex-col items-end gap-2">
                          <div className="flex flex-wrap gap-2">
                            <button type="button" className={btnPrimary} disabled={busy === `review-${pr.id}`}
                              onClick={() => void reviewProof(pr, "approve")}>
                              <Check size={13} /> {busy === `review-${pr.id}` ? "Processing…" : "Approve & Renew"}
                            </button>
                            <button type="button" className={btnDanger} disabled={busy === `review-${pr.id}`}
                              onClick={() => setRejectId(rejectId === pr.id ? "" : pr.id)}>
                              <X size={13} /> Reject
                            </button>
                          </div>
                          {rejectId === pr.id && (
                            <div className="flex items-center gap-2 pt-1">
                              <input value={rejectNote} onChange={(e) => setRejectNote(e.target.value)}
                                className={`${inputCls} !w-56 !py-1.5 text-[12px]`} placeholder="Reason (e.g. Unverified ref #)" />
                              <button type="button" className={btnDanger} disabled={busy === `review-${pr.id}`}
                                onClick={() => void reviewProof(pr, "reject", rejectNote)}>
                                Confirm
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          <ExpiryAutomationCard demo={demo} />
          <PromoCodesCard demo={demo} />
        </div>
      ) : (
        /* Customer / Reseller Payment Submission View */
        <div className="space-y-5">
          {/* Instant PayMongo Online Checkout Banner (when enabled by Admin) */}
          {pmStatus.enabled && (
            <section className={`${card} border-emerald-500/35 p-5`}>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-500">
                      <Zap size={11} /> Instant Auto-Activation
                    </span>
                    {pmStatus.mode === "test" && (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-400">
                        Test Mode
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1.5 text-[16px] font-bold text-[var(--ds-gray-1000)]">
                    Pay Online via PayMongo (GCash, Maya, QRPh, Card)
                  </h3>
                  <p className={`mt-0.5 ${noteCls}`}>
                    Instant renewal &amp; upgrade — your plan activates automatically seconds after payment, no waiting for manual approval.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={btnPrimary} disabled={busy === "pm-checkout" || !submitForm.plan_id}
                    onClick={() => void startPayMongoCheckout()}>
                    <Zap size={13} /> {busy === "pm-checkout" ? "Opening PayMongo…" : `Pay ₱${Number(appliedPromo ? appliedPromo.final_amount : (recalcAmount(submitForm.plan_id, submitForm.billing_cycle, "PHP") || 0)).toLocaleString()} Now`} <ExternalLink size={12} />
                  </button>
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-4">
                <label>
                  <span className={labelCls}>Purpose</span>
                  <select value={submitForm.kind} onChange={(e) => setSubmitForm({ ...submitForm, kind: e.target.value as "renewal" | "upgrade" })} className={inputCls}>
                    <option value="renewal">Plan Renewal</option>
                    <option value="upgrade">Plan Upgrade / Switch</option>
                  </select>
                </label>
                <label>
                  <span className={labelCls}>Plan</span>
                  <select value={submitForm.plan_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setAppliedPromo(null);
                      setSubmitForm({ ...submitForm, plan_id: pid, amount: recalcAmount(pid, submitForm.billing_cycle, submitForm.currency) });
                    }} className={inputCls}>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className={labelCls}>Billing Cycle</span>
                  <select value={submitForm.billing_cycle}
                    onChange={(e) => {
                      const cyc = e.target.value as "monthly" | "yearly";
                      setAppliedPromo(null);
                      setSubmitForm({ ...submitForm, billing_cycle: cyc, amount: recalcAmount(submitForm.plan_id, cyc, submitForm.currency) });
                    }} className={inputCls}>
                    <option value="monthly">Monthly (+1 month)</option>
                    <option value="yearly">Yearly (+1 year · Save 20%)</option>
                  </select>
                </label>
                <div>
                  <span className={labelCls}>Promo Code (optional)</span>
                  <div className="flex gap-1.5">
                    <input
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                      placeholder="LAUNCH20"
                      className={`${inputCls} font-mono uppercase`}
                    />
                    <button type="button" className={btnGhost} disabled={busy === "promo" || !promoInput.trim()} onClick={() => void applyPromoCode()}>
                      {busy === "promo" ? "…" : "Apply"}
                    </button>
                  </div>
                  {appliedPromo && (
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-500">
                      <span>{appliedPromo.code} ({appliedPromo.label})</span>
                      <button type="button" onClick={() => { setAppliedPromo(null); setPromoInput(""); }} className="text-rose-400 hover:underline">Remove</button>
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          <div className="grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
            {/* Left: Provider Payment Details + QR */}
            <section className={`${card} flex flex-col justify-between p-5`}>
              <div>
                <h3 className="flex items-center gap-2 text-[15px] font-bold text-[var(--ds-gray-1000)]">
                  <CreditCard size={16} /> Where to Send Payment
                </h3>
                <p className={`mt-1 ${noteCls}`}>
                  {payTo?.provider_name || "Hosting Billing"} — send your payment first, then submit your receipt on the right.
                </p>

                {!hasPayMethods ? (
                  <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-[12.5px] text-amber-300">
                    Payment details have not been configured by your hosting provider yet. Please contact Support.
                  </div>
                ) : (
                  <div className="mt-4 space-y-3 text-[12.5px]">
                    {payTo?.qr_image && (
                      <div className="flex flex-col items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-white p-3">
                        <img src={payTo.qr_image} alt="Scan to Pay QR" className="h-48 w-48 cursor-zoom-in object-contain"
                          onClick={() => setLightboxImg(payTo.qr_image || "")} />
                        <span className="mt-1.5 text-[11px] font-medium text-slate-600">Scan with GCash, Maya, or QRPh (click to zoom)</span>
                      </div>
                    )}

                    {payTo?.gcash_number && (
                      <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-blue-400">GCash</div>
                        {payTo.gcash_name && <div className="mt-0.5 font-semibold text-[var(--ds-gray-1000)]">{payTo.gcash_name}</div>}
                        <div className="mt-0.5 flex items-center justify-between font-mono text-[13px] text-[var(--ds-gray-1000)]">
                          <span>{payTo.gcash_number}</span>
                          <button type="button" onClick={() => copyText(payTo.gcash_number!, "GCash number")}
                            className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]" title="Copy">
                            <Copy size={12} />
                          </button>
                        </div>
                      </div>
                    )}

                    {payTo?.maya_number && (
                      <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Maya</div>
                        {payTo.maya_name && <div className="mt-0.5 font-semibold text-[var(--ds-gray-1000)]">{payTo.maya_name}</div>}
                        <div className="mt-0.5 flex items-center justify-between font-mono text-[13px] text-[var(--ds-gray-1000)]">
                          <span>{payTo.maya_number}</span>
                          <button type="button" onClick={() => copyText(payTo.maya_number!, "Maya number")}
                            className="text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]" title="Copy">
                            <Copy size={12} />
                          </button>
                        </div>
                      </div>
                    )}

                    {payTo?.bank_info && (
                      <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ds-gray-700)]">Bank / Other</div>
                        <p className="mt-1 whitespace-pre-line font-mono text-[12px] text-[var(--ds-gray-1000)]">{payTo.bank_info}</p>
                      </div>
                    )}

                    {payTo?.instructions && (
                      <p className="text-[12px] leading-relaxed text-[var(--ds-gray-700)]">{payTo.instructions}</p>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Right: Submit Payment Proof Form */}
            <section className={`${card} p-5`}>
              <h3 className="text-[15px] font-bold text-[var(--ds-gray-1000)]">Submit Payment Proof</h3>
              <p className={`mt-1 ${noteCls}`}>
                Upload your screenshot and reference number. Once approved, your renewal or upgrade activates automatically.
              </p>

              <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={submitProof}>
                <label>
                  <span className={labelCls}>Purpose</span>
                  <select value={submitForm.kind} onChange={(e) => setSubmitForm({ ...submitForm, kind: e.target.value as "renewal" | "upgrade" })} className={inputCls}>
                    <option value="renewal">Plan Renewal</option>
                    <option value="upgrade">Plan Upgrade / Switch</option>
                  </select>
                </label>

                <label>
                  <span className={labelCls}>Plan</span>
                  <select value={submitForm.plan_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setSubmitForm({ ...submitForm, plan_id: pid, amount: recalcAmount(pid, submitForm.billing_cycle, submitForm.currency) });
                    }} className={inputCls}>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>

                <label>
                  <span className={labelCls}>Billing Cycle</span>
                  <select value={submitForm.billing_cycle}
                    onChange={(e) => {
                      const cyc = e.target.value as "monthly" | "yearly";
                      setSubmitForm({ ...submitForm, billing_cycle: cyc, amount: recalcAmount(submitForm.plan_id, cyc, submitForm.currency) });
                    }} className={inputCls}>
                    <option value="monthly">Monthly (+1 month)</option>
                    <option value="yearly">Yearly (+1 year · Save 20%)</option>
                  </select>
                </label>

                <label>
                  <span className={labelCls}>Payment Method</span>
                  <select value={submitForm.method} onChange={(e) => setSubmitForm({ ...submitForm, method: e.target.value })} className={inputCls}>
                    <option value="GCash">GCash</option>
                    <option value="Maya">Maya</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="PayPal">PayPal</option>
                    <option value="Other">Other</option>
                  </select>
                </label>

                <label>
                  <span className={labelCls}>Currency</span>
                  <select value={submitForm.currency}
                    onChange={(e) => {
                      const cur = e.target.value as "PHP" | "USD";
                      setSubmitForm({ ...submitForm, currency: cur, amount: recalcAmount(submitForm.plan_id, submitForm.billing_cycle, cur) });
                    }} className={inputCls}>
                    <option value="PHP">₱ PHP</option>
                    <option value="USD">$ USD</option>
                  </select>
                </label>

                <label>
                  <span className={labelCls}>Amount Paid</span>
                  <input required type="number" step="0.01" min="0" value={submitForm.amount}
                    onChange={(e) => setSubmitForm({ ...submitForm, amount: e.target.value })} className={inputCls} placeholder="299" />
                </label>

                <div className="sm:col-span-2">
                  <span className={labelCls}>Promo Code / Voucher (optional)</span>
                  <div className="mt-1 flex gap-2">
                    <input
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                      placeholder="e.g. NEWYEAR2027"
                      className={`${inputCls} font-mono uppercase`}
                    />
                    <button type="button" className={btnGhost} disabled={busy === "promo" || !promoInput.trim()} onClick={() => void applyPromoCode()}>
                      {busy === "promo" ? "Applying…" : "Apply Promo"}
                    </button>
                  </div>
                  {appliedPromo && (
                    <div className="mt-1 flex items-center gap-2 text-[11.5px] font-semibold text-emerald-500">
                      <span>Applied: {appliedPromo.code} ({appliedPromo.label}) — Discounted total: ₱{appliedPromo.final_amount.toLocaleString()}</span>
                      <button type="button" onClick={() => {
                        setAppliedPromo(null);
                        setPromoInput("");
                        setSubmitForm((prev) => ({ ...prev, amount: recalcAmount(prev.plan_id, prev.billing_cycle, prev.currency) }));
                      }} className="text-rose-400 hover:underline">Remove</button>
                    </div>
                  )}
                </div>

                <label className="sm:col-span-2">
                  <span className={labelCls}>Reference / Transaction Number</span>
                  <input required value={submitForm.reference_no}
                    onChange={(e) => setSubmitForm({ ...submitForm, reference_no: e.target.value })}
                    className={inputCls} placeholder="e.g. GCash Ref 9012 3456 7890" />
                </label>

                <div className="sm:col-span-2">
                  <span className={labelCls}>Receipt Screenshot (PNG / JPG / WebP, max 1.8 MB)</span>
                  <div className="mt-1 flex flex-wrap items-center gap-3">
                    <label className={`${btnGhost} cursor-pointer`}>
                      <Upload size={13} /> {submitForm.receipt_image ? "Change receipt image" : "Upload receipt screenshot"}
                      <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleReceiptUpload} />
                    </label>
                    {submitForm.receipt_image && (
                      <div className="flex items-center gap-2">
                        <img src={submitForm.receipt_image} alt="Receipt preview"
                          className="h-12 w-12 cursor-zoom-in rounded border border-[var(--ds-gray-alpha-400)] object-cover"
                          onClick={() => setLightboxImg(submitForm.receipt_image)} />
                        <button type="button" className="text-[11.5px] text-red-400 hover:underline"
                          onClick={() => setSubmitForm({ ...submitForm, receipt_image: "" })}>Remove</button>
                      </div>
                    )}
                  </div>
                </div>

                <label className="sm:col-span-2">
                  <span className={labelCls}>Notes (optional)</span>
                  <input value={submitForm.notes} onChange={(e) => setSubmitForm({ ...submitForm, notes: e.target.value })}
                    className={inputCls} placeholder="Any extra note for billing" />
                </label>

                <div className="pt-1 sm:col-span-2">
                  <button className={btnPrimary} disabled={busy === "submit-proof"}>
                    {busy === "submit-proof" ? "Submitting…" : "Submit Payment Proof"}
                  </button>
                </div>
              </form>
            </section>
          </div>

          {/* My Payment History */}
          <section className={`${card} overflow-hidden`}>
            <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-3.5">
              <h3 className="text-[14.5px] font-bold text-[var(--ds-gray-1000)]">My Payment History ({myOwnProofs.length})</h3>
              <button type="button" className={btnGhost} onClick={() => void load()}>
                <RefreshCw size={12} /> Refresh
              </button>
            </div>
            {myOwnProofs.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[var(--ds-gray-700)]">No payment proofs submitted yet.</div>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-400)]">
                {myOwnProofs.map((pr) => {
                  const st = fStr(pr, "status") || "pending";
                  const amt = fNum(pr, "amount");
                  const cur = fStr(pr, "currency") || "PHP";
                  const receipt = fStr(pr, "receipt_image");
                  return (
                    <div key={pr.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-[12.5px]">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[var(--ds-gray-1000)]">
                            {cur === "USD" ? `$${amt.toFixed(2)}` : `₱${amt.toLocaleString()}`}
                          </span>
                          <span className="text-[var(--ds-gray-900)]">{fStr(pr, "method")}</span>
                          <span className="capitalize text-[var(--ds-gray-700)]">· {fStr(pr, "plan_name")} ({fStr(pr, "billing_cycle")})</span>
                          <StatusBadge status={st} />
                        </div>
                        <div className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                          Ref: {fStr(pr, "reference_no") || "—"} · {pr.created_at ? new Date(pr.created_at).toLocaleString() : "—"}
                        </div>
                        {fStr(pr, "admin_note") && (
                          <div className="text-[11.5px] text-amber-400">Note from billing: {fStr(pr, "admin_note")}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {st === "pending" && fStr(pr, "checkout_session_id") && (
                          <button type="button" className={btnPrimary}
                            disabled={busy === `verify-${fStr(pr, "checkout_session_id")}`}
                            onClick={() => void verifyPayMongoRow(fStr(pr, "checkout_session_id"))}>
                            {busy === `verify-${fStr(pr, "checkout_session_id")}` ? "Checking…" : "Verify Payment"}
                          </button>
                        )}
                        {receipt && (
                          <button type="button" className={btnGhost} onClick={() => setLightboxImg(receipt)}>
                            View Receipt
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Fullscreen Lightbox for QR / Receipt Zoom */}
      {lightboxImg && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setLightboxImg("")}>
          <div className="relative max-h-[90vh] max-w-2xl overflow-hidden rounded-xl border border-white/20 bg-black p-2"
            onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setLightboxImg("")}
              className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full bg-black/70 text-white hover:bg-black">
              <X size={16} />
            </button>
            <img src={lightboxImg} alt="Preview" className="max-h-[84vh] w-auto rounded-lg object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === "approved") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-500">
        <CheckCircle2 size={11} /> Approved
      </span>
    );
  }
  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-red-400">
        <XCircle size={11} /> Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-400">
      <Clock size={11} /> Pending
    </span>
  );
}
