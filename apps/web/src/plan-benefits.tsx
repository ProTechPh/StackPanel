// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Database,
  Globe,
  HardDrive,
  HelpCircle,
  Layers,
  Shield,
  Sparkles,
} from "lucide-react";
import { api, apiRequest, type Account, type Plan, type UserDashboard } from "./api";
import { Spinner, btnGhost, btnPrimary, card, errText, noteCls } from "./ui";

function fmtDisk(mb: number): string {
  if (!mb || mb <= 0) return "Unlimited SSD storage";
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB SSD storage`;
  }
  return `${mb} MB SSD storage`;
}

function fmtTransfer(mb: number): string {
  if (!mb || mb <= 0) return "Unlimited monthly transfer";
  if (mb >= 1024 * 1024) return `${(mb / (1024 * 1024)).toFixed(1)} TB monthly transfer`;
  if (mb >= 1024) return `${Math.round(mb / 1024).toLocaleString()} GB monthly transfer`;
  return `${mb} MB monthly transfer`;
}

function fmtCount(n: number | undefined, singular: string, plural: string): string {
  if (!n || n <= 0) return `Unlimited ${plural}`;
  return `${n.toLocaleString()} ${n === 1 ? singular : plural}`;
}

function fmtRequests(n: number | undefined): string {
  if (!n || n <= 0) return "Unlimited requests / 30 days";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M requests / 30 days`;
  if (n >= 1_000) return `${Math.round(n / 1_000).toLocaleString()}K requests / 30 days`;
  return `${n.toLocaleString()} requests / 30 days`;
}

function planTagline(p: Plan): string {
  const n = p.name.toLowerCase();
  if (n.includes("reseller pro")) return "Scale your own hosting agency with high capacity";
  if (n.includes("reseller")) return "Start hosting and managing your own client accounts";
  if (n.includes("unlimited")) return "Maximum freedom for demanding sites (Fair Use applies)";
  if (n.includes("business")) return "For high-traffic stores, SaaS apps, and growing teams";
  if (n.includes("growth")) return "For growing websites, apps, and higher traffic";
  if (n.includes("starter")) return "Perfect for launching your first website or project";
  return "Managed web hosting with SSL, backups, and security included";
}

function planPricing(p: Plan): {
  php: number;
  usd: number;
  phpAnnual: number;
  usdAnnual: number;
  hook: string;
} {
  const n = p.name.toLowerCase();
  const base = n.includes("reseller pro")
    ? { php: 2199, usd: 39.99, phpAnnual: 1759, usdAnnual: 31.99, hook: "Save ~56% (~₱44/client)" }
    : n.includes("reseller")
      ? { php: 899, usd: 15.99, phpAnnual: 719, usdAnnual: 12.99, hook: "Start Your Agency (~₱90/client)" }
      : n.includes("unlimited")
        ? { php: 1299, usd: 22.99, phpAnnual: 999, usdAnnual: 17.99, hook: "Max Power" }
        : n.includes("business")
          ? { php: 699, usd: 12.99, phpAnnual: 549, usdAnnual: 9.99, hook: "Best Value" }
          : n.includes("growth")
            ? { php: 299, usd: 5.49, phpAnnual: 239, usdAnnual: 4.49, hook: "Best Seller" }
            : n.includes("starter")
              ? { php: 99, usd: 1.99, phpAnnual: 79, usdAnnual: 1.49, hook: "Best for Beginners" }
              : { php: 199, usd: 3.99, phpAnnual: 159, usdAnnual: 2.99, hook: "Managed Hosting" };

  const php = (p.price_php ?? 0) > 0 ? p.price_php! : base.php;
  const usd = (p.price_usd ?? 0) > 0 ? p.price_usd! : base.usd;
  const phpAnnual = (p.annual_price_php ?? 0) > 0
    ? p.annual_price_php!
    : (p.price_php ?? 0) > 0 ? Math.round(php * 0.8) : base.phpAnnual;
  const usdAnnual = (p.annual_price_usd ?? 0) > 0
    ? p.annual_price_usd!
    : (p.price_usd ?? 0) > 0 ? +(usd * 0.8).toFixed(2) : base.usdAnnual;

  return { php, usd, phpAnnual, usdAnnual, hook: base.hook };
}

function isResellerPlan(p: Plan): boolean {
  return p.name.toLowerCase().includes("reseller") || (p.max_customers ?? 0) > 0;
}

export function PlanBenefitsPage({
  demo,
  me,
  dashboard,
  go,
}: {
  demo: boolean;
  me: Account | null;
  dashboard: UserDashboard | null;
  go: (page: string) => void;
}) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(!demo);
  const [tab, setTab] = useState<"standard" | "reseller">("standard");
  const [currency, setCurrency] = useState<"PHP" | "USD">("PHP");
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const [busyPlan, setBusyPlan] = useState("");
  const [requestedPlans, setRequestedPlans] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [goal, setGoal] = useState<"" | "single" | "growing" | "business" | "reseller">("");

  useEffect(() => {
    if (demo) {
      setPlans([
        { id: "plan_starter", name: "Starter", disk_mb: 5120, bandwidth_mb: 51200, max_requests_30d: 100000, max_websites: 1, max_apps: 2, max_databases: 2, max_email: 5, max_backups: 5, auto_backup_limit: 2 },
        { id: "plan_growth", name: "Growth", disk_mb: 25600, bandwidth_mb: 256000, max_requests_30d: 1000000, max_websites: 10, max_apps: 10, max_databases: 20, max_email: 50, max_backups: 25, auto_backup_limit: 5 },
        { id: "plan_business", name: "Business", disk_mb: 102400, bandwidth_mb: 1024000, max_requests_30d: 5000000, max_websites: 50, max_apps: 25, max_databases: 100, max_email: 250, max_backups: 100, auto_backup_limit: 10 },
        { id: "plan_unlimited", name: "Unlimited", disk_mb: 0, bandwidth_mb: 0, max_requests_30d: 0, max_websites: 0, max_apps: 0, max_databases: 0, max_email: 0, max_backups: 0, auto_backup_limit: 14 },
      ]);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    Promise.all([
      apiRequest("/api/v1/plans?catalog=1"),
      api.tickets().catch(() => ({ data: [] })),
    ])
      .then(([res, tRes]) => {
        if (!alive) return;
        const r = res as unknown as { data?: Plan[] };
        const list = Array.isArray(r?.data) ? r.data : [];
        setPlans(list);
        const tickets = Array.isArray(tRes?.data) ? tRes.data : [];
        const sent: Record<string, boolean> = {};
        for (const tk of tickets) {
          const st = String(tk?.fields?.status ?? "").toLowerCase();
          if (st === "closed" || st === "resolved") continue;
          const subj = String(tk?.fields?.subject ?? "");
          const prefix = "Plan upgrade request: ";
          if (subj.toLowerCase().startsWith(prefix.toLowerCase())) {
            const pName = subj.slice(prefix.length).trim().toLowerCase();
            if (pName) sent[pName] = true;
          }
        }
        setRequestedPlans(sent);
      })
      .catch((e) => {
        if (alive) setMsg({ kind: "err", text: errText(e) });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [demo]);

  const currentPlanId = dashboard?.plan?.id || me?.plan_id || "";
  const currentPlan = plans.find((p) => p.id === currentPlanId) ?? dashboard?.plan ?? null;
  const standardPlans = plans.filter((p) => !isResellerPlan(p));
  const resellerPlans = plans.filter((p) => isResellerPlan(p));
  const visiblePlans = tab === "reseller" && resellerPlans.length > 0 ? resellerPlans : standardPlans;

  const usage = dashboard?.usage;
  const usageRows = usage ? [
    { label: "Websites", used: usage.websites, limit: usage.websites_limit },
    { label: "Apps", used: usage.apps ?? 0, limit: usage.apps_limit ?? 0 },
    { label: "Databases", used: usage.databases, limit: usage.databases_limit },
    { label: "Email accounts", used: usage.email_accounts, limit: usage.email_limit },
    { label: "Disk (MB)", used: Math.round(usage.disk_mb), limit: usage.disk_limit_mb },
    { label: "Backups", used: usage.backups, limit: usage.backups_limit ?? 0 },
  ] : [];

  const recommendedPlan = (() => {
    if (!goal || plans.length === 0) return null;
    if (goal === "reseller") return resellerPlans[0] ?? plans[plans.length - 1];
    if (goal === "single") return standardPlans[0] ?? plans[0];
    if (goal === "growing") return standardPlans.find((p) => p.name.toLowerCase().includes("growth")) ?? standardPlans[1] ?? standardPlans[0];
    return standardPlans.find((p) => p.name.toLowerCase().includes("business")) ?? standardPlans[standardPlans.length - 1];
  })();

  const requestUpgrade = async (plan: Plan) => {
    if (demo) {
      setMsg({ kind: "ok", text: `Demo mode: upgrade request for ${plan.name} would open a Billing ticket.` });
      return;
    }
    setBusyPlan(plan.id);
    setMsg(null);
    try {
      await api.createTicket({
        subject: `Plan upgrade request: ${plan.name}`,
        priority: "normal",
        message: `Hi Billing team,\n\nI would like to switch/upgrade my account (${me?.email || ""}) from ${currentPlan?.name || "my current plan"} to the ${plan.name} plan (${cycle === "yearly" ? "Yearly" : "Monthly"}).\n\nPlease let me know the next steps.`,
      });
      setRequestedPlans((prev) => ({ ...prev, [plan.name.toLowerCase()]: true }));
      setMsg({ kind: "ok", text: `Upgrade request for ${plan.name} sent! Track it anytime in Support.` });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusyPlan("");
    }
  };

  return (
    <div className="space-y-6">
      {msg && (
        <div className={`rounded-lg border px-4 py-2.5 text-[12.5px] font-medium ${
          msg.kind === "ok"
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
            : "border-red-500/30 bg-red-500/10 text-red-400"
        }`}>
          {msg.text}
        </div>
      )}

      {/* 1. Active Plan & Quota Summary */}
      <section className={`${card} p-5`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-500">
                <Sparkles size={11} /> Active Plan
              </span>
              {me?.billing_cycle && (
                <span className="rounded-full border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-2.5 py-0.5 text-[11px] capitalize text-[var(--ds-gray-900)]">
                  {me.billing_cycle} billing
                </span>
              )}
              {me?.expires_at && (
                <span className="font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                  Renews {new Date(me.expires_at).toLocaleDateString()}
                </span>
              )}
            </div>
            <h2 className="mt-2 text-[22px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
              {currentPlan ? `${currentPlan.name} Plan` : "Your Hosting Plan"}
            </h2>
            <p className={`mt-1 ${noteCls}`}>
              {currentPlan ? planTagline(currentPlan) : "View your current quotas, included benefits, and available upgrades below."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} onClick={() => go("billing")}>Submit Payment / Renew →</button>
            <a href="#plan-compare" className={btnGhost}>Compare all plans</a>
            <button type="button" className={btnGhost} onClick={() => go("support")}>Support →</button>
          </div>
        </div>

        {usageRows.length > 0 && (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {usageRows.map((u) => {
              const unlimited = !u.limit || u.limit <= 0;
              const pct = unlimited ? 0 : Math.min(100, Math.round((u.used / u.limit) * 100));
              const warn = !unlimited && pct >= 85;
              return (
                <div key={u.label} className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-[var(--ds-gray-900)]">{u.label}</span>
                    <span className="font-mono text-[11.5px] font-semibold text-[var(--ds-gray-1000)]">
                      {u.used.toLocaleString()} / {unlimited ? "∞" : u.limit.toLocaleString()}
                    </span>
                  </div>
                  {unlimited ? (
                    <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-emerald-500">
                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Unlimited · Fair Use
                    </div>
                  ) : (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--ds-gray-alpha-400)]">
                      <div
                        className={`h-full rounded-full transition-all ${warn ? "bg-amber-500" : "bg-emerald-500"}`}
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Explore What Your Plan Can Do (Z.com-inspired benefit cards) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h3 className="text-[16px] font-bold tracking-tight text-[var(--ds-gray-1000)]">
              Explore what your hosting plan includes
            </h3>
            <p className={noteCls}>Every plan comes with built-in security, automated SSL, and developer tools.</p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <a href="#plan-compare" className={`${card} group flex flex-col justify-between p-4 transition hover:border-[var(--ds-gray-1000)]`}>
            <div>
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]">
                <Layers size={16} />
              </div>
              <div className="mt-3 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Compare Our Plans</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-700)]">
                Hosting, apps, domains, email, SSL, and backup limits side by side.
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--ds-gray-1000)] group-hover:underline">
              View Plans <ArrowUpRight size={12} />
            </span>
          </a>

          <button type="button" onClick={() => setGoal(goal ? "" : "growing")}
            className={`${card} group flex flex-col justify-between p-4 text-left transition hover:border-[var(--ds-gray-1000)]`}>
            <div>
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]">
                <Check size={16} />
              </div>
              <div className="mt-3 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Find the Right Plan</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-700)]">
                Get a quick plan recommendation based on your website goal.
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--ds-gray-1000)] group-hover:underline">
              {goal ? "Hide Finder" : "Recommend Plan"} <ArrowUpRight size={12} />
            </span>
          </button>

          <button type="button" onClick={() => go("security")}
            className={`${card} group flex flex-col justify-between p-4 text-left transition hover:border-[var(--ds-gray-1000)]`}>
            <div>
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]">
                <Shield size={16} />
              </div>
              <div className="mt-3 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Protect Your Website</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-700)]">
                Free HTTPS SSL, Layer-7 DDoS rate limits, IP blocklist, and 2FA login.
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--ds-gray-1000)] group-hover:underline">
              Open Security <ArrowUpRight size={12} />
            </span>
          </button>

          <button type="button" onClick={() => go("backups")}
            className={`${card} group flex flex-col justify-between p-4 text-left transition hover:border-[var(--ds-gray-1000)]`}>
            <div>
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]">
                <HardDrive size={16} />
              </div>
              <div className="mt-3 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Automated Backups</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-700)]">
                Scheduled auto backups and instant 1-click restores for peace of mind.
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--ds-gray-1000)] group-hover:underline">
              Manage Backups <ArrowUpRight size={12} />
            </span>
          </button>

          <button type="button" onClick={() => go("support")}
            className={`${card} group flex flex-col justify-between p-4 text-left transition hover:border-[var(--ds-gray-1000)]`}>
            <div>
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]">
                <HelpCircle size={16} />
              </div>
              <div className="mt-3 text-[13.5px] font-bold text-[var(--ds-gray-1000)]">Help & Billing Support</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-700)]">
                Questions about plans, renewals, SSL, or custom migrations? Open a ticket.
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--ds-gray-1000)] group-hover:underline">
              Contact Support <ArrowUpRight size={12} />
            </span>
          </button>
        </div>

        {/* Interactive Plan Finder */}
        {goal && (
          <div className={`${card} p-4`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-bold text-[var(--ds-gray-1000)]">What are you building?</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {([
                    ["single", "1 simple website"],
                    ["growing", "Multiple sites / apps"],
                    ["business", "High-traffic store / SaaS"],
                    ...(resellerPlans.length > 0 ? [["reseller", "Resell hosting to clients"] as const] : []),
                  ] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setGoal(id)}
                      className={`rounded-md border px-3 py-1.5 text-[12px] font-medium transition ${
                        goal === id
                          ? "border-[var(--ds-gray-1000)] bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                          : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                      }`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {recommendedPlan && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-[12.5px]">
                  <span className="text-[var(--ds-gray-900)]">Recommended for you: </span>
                  <strong className="text-emerald-500">{recommendedPlan.name}</strong>
                  <span className="ml-2 text-[var(--ds-gray-700)]">
                    ({fmtCount(recommendedPlan.max_websites, "website", "websites")} · {fmtDisk(recommendedPlan.disk_mb)})
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 3. Full Plan Comparison Cards */}
      <section id="plan-compare" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-bold tracking-tight text-[var(--ds-gray-1000)]">
              Choose what you want to build
            </h3>
            <p className={noteCls}>
              Transparent pricing in PHP (₱) &amp; USD ($) — renews at the exact same rate, zero surprise hikes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Monthly / Yearly Toggle */}
            <div className="inline-flex rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-1 text-[12px]">
              <button type="button" onClick={() => setCycle("monthly")}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  cycle === "monthly"
                    ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                    : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                }`}>
                Monthly
              </button>
              <button type="button" onClick={() => setCycle("yearly")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${
                  cycle === "yearly"
                    ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                    : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                }`}>
                Yearly <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-500">Save 20%</span>
              </button>
            </div>

            {/* PHP / USD Currency Toggle */}
            <div className="inline-flex rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-1 text-[12px]">
              <button type="button" onClick={() => setCurrency("PHP")}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  currency === "PHP"
                    ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                    : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                }`}>
                ₱ PHP
              </button>
              <button type="button" onClick={() => setCurrency("USD")}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  currency === "USD"
                    ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                    : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                }`}>
                $ USD
              </button>
            </div>

            {resellerPlans.length > 0 && (
              <div className="inline-flex rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-1 text-[12px]">
                <button type="button" onClick={() => setTab("standard")}
                  className={`rounded-md px-3 py-1 font-semibold transition ${
                    tab === "standard"
                      ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                      : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                  }`}>
                  Hosting ({standardPlans.length})
                </button>
                <button type="button" onClick={() => setTab("reseller")}
                  className={`rounded-md px-3 py-1 font-semibold transition ${
                    tab === "reseller"
                      ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                      : "text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                  }`}>
                  Reseller ({resellerPlans.length})
                </button>
              </div>
            )}
          </div>
        </div>

        {loading ? (
          <div className={`${card} flex items-center justify-center p-10`}><Spinner /></div>
        ) : visiblePlans.length === 0 ? (
          <div className={`${card} p-6 text-center text-[13px] text-[var(--ds-gray-700)]`}>
            No hosting plans available yet.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {visiblePlans.map((p) => {
              const isCurrent = p.id === currentPlanId;
              const isPopular = p.name.toLowerCase().includes("growth") || p.name.toLowerCase().includes("reseller pro");
              const autoLimit = p.auto_backup_limit ?? 0;
              const pricing = planPricing(p);
              const phpMo = cycle === "yearly" ? pricing.phpAnnual : pricing.php;
              const usdMo = (cycle === "yearly" ? pricing.usdAnnual : pricing.usd).toFixed(2);
              const primaryPrice = currency === "PHP" ? `₱${phpMo.toLocaleString()}` : `$${usdMo}`;
              const secondaryPrice = currency === "PHP" ? `$${usdMo}/mo` : `₱${phpMo.toLocaleString()}/mo`;
              return (
                <div
                  key={p.id}
                  className={`${card} flex flex-col justify-between p-5 ${
                    isCurrent
                      ? "border-emerald-500/60 ring-1 ring-emerald-500/30"
                      : isPopular
                        ? "border-[var(--ds-gray-1000)]/40"
                        : ""
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold ${
                        isCurrent
                          ? "bg-emerald-500/15 text-emerald-500"
                          : isPopular
                            ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                            : "border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-900)]"
                      }`}>
                        {isCurrent ? "Current Plan" : pricing.hook}
                      </span>
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                        Free Domain Included
                      </span>
                    </div>

                    <h4 className="mt-2.5 text-[19px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
                      {p.name}
                    </h4>
                    <p className="mt-1 min-h-[34px] text-[12px] leading-snug text-[var(--ds-gray-700)]">
                      {planTagline(p)}
                    </p>

                    {/* Price Block (PHP + USD) */}
                    <div className="mt-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3.5 py-3">
                      <div className="flex items-baseline gap-1">
                        <span className="text-[26px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
                          {primaryPrice}
                        </span>
                        <span className="text-[12px] text-[var(--ds-gray-700)]">/mo</span>
                        <span className="ml-auto font-mono text-[11.5px] text-[var(--ds-gray-700)]">
                          ≈ {secondaryPrice}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--ds-gray-700)]">
                        {cycle === "yearly"
                          ? `Billed annually · Save 20% · Renews at ${primaryPrice}/mo`
                          : `Renews at ${primaryPrice}/mo · Switch to yearly to save 20%`}
                      </div>
                    </div>

                    <div className="mt-4">
                      {isCurrent ? (
                        <button type="button" disabled
                          className="w-full rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12.5px] font-semibold text-emerald-500">
                          Your Current Plan
                        </button>
                      ) : requestedPlans[p.name.toLowerCase()] ? (
                        <div className="space-y-1.5">
                          <button type="button" onClick={() => go("support")}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-[12.5px] font-semibold text-emerald-400 transition hover:bg-emerald-500/25">
                            <Check size={14} /> Request Sent — View in Support →
                          </button>
                          <p className="text-center text-[11px] text-emerald-500/90">
                            Pending billing review · Ticket opened
                          </p>
                        </div>
                      ) : (
                        <button type="button" disabled={busyPlan === p.id}
                          onClick={() => void requestUpgrade(p)}
                          className={`${btnPrimary} w-full justify-center`}>
                          {busyPlan === p.id ? "Sending request…" : `Select ${p.name} →`}
                        </button>
                      )}
                    </div>

                    {/* Categorized Benefits */}
                    <div className="mt-5 space-y-4 border-t border-[var(--ds-gray-alpha-400)] pt-4 text-[12px]">
                      <div>
                        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[var(--ds-gray-700)]">
                          <HardDrive size={11} /> Core Features
                        </div>
                        <ul className="space-y-1.5 text-[var(--ds-gray-900)]">
                          <BenefitItem text={fmtCount(p.max_websites, "website", "websites")} />
                          <BenefitItem text={fmtCount(p.max_apps, "Node/Python/Go app", "Node/Python/Go apps")} />
                          <BenefitItem text={fmtDisk(p.disk_mb)} />
                          <BenefitItem text={fmtTransfer(p.bandwidth_mb)} />
                          <BenefitItem text={fmtRequests(p.max_requests_30d)} />
                          <BenefitItem text={autoLimit > 0 ? `Automatic backups (up to ${autoLimit} slots)` : "Automatic backups included"} />
                          <BenefitItem text={fmtCount(p.max_backups, "manual backup", "manual backups")} />
                        </ul>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[var(--ds-gray-700)]">
                          <Database size={11} /> Email &amp; Database
                        </div>
                        <ul className="space-y-1.5 text-[var(--ds-gray-900)]">
                          <BenefitItem text={fmtCount(p.max_databases, "MariaDB database", "MariaDB databases")} />
                          <BenefitItem text={fmtCount(p.max_email, "email account", "email accounts")} />
                          <BenefitItem text="phpMyAdmin & Webmail access" />
                        </ul>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[var(--ds-gray-700)]">
                          <Globe size={11} /> Domain &amp; SSL
                        </div>
                        <ul className="space-y-1.5 text-[var(--ds-gray-900)]">
                          <BenefitItem text="Free Domain included (permanent while plan is active)" />
                          <BenefitItem text="Free automatic SSL (HTTPS)" />
                          <BenefitItem text="Custom domains & live DNS checker" />
                          <BenefitItem text="1-click staging & maintenance mode" />
                        </ul>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[var(--ds-gray-700)]">
                          <Shield size={11} /> Security &amp; Control
                        </div>
                        <ul className="space-y-1.5 text-[var(--ds-gray-900)]">
                          <BenefitItem text="Layer-7 DDoS rate limiter & IP blocklist" />
                          <BenefitItem text="Traffic spike alerts & analytics" />
                          <BenefitItem text="Git deploy, Cron jobs, Terminal & AI" />
                          {(p.max_customers ?? 0) > 0 && (
                            <BenefitItem text={`Manage up to ${p.max_customers} client accounts`} />
                          )}
                        </ul>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Floating toast so confirmation is always visible even when scrolled down */}
      {msg && (
        <div className={`fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-3 rounded-lg border px-4 py-3 text-[12.5px] font-medium shadow-xl backdrop-blur-md ${
          msg.kind === "ok"
            ? "border-emerald-500/40 bg-emerald-950/90 text-emerald-200"
            : "border-red-500/40 bg-red-950/90 text-red-200"
        }`}>
          <span className="min-w-0 flex-1">{msg.text}</span>
          {msg.kind === "ok" && (
            <button type="button" onClick={() => go("support")}
              className="shrink-0 rounded bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30">
              Support →
            </button>
          )}
          <button type="button" onClick={() => setMsg(null)}
            className="shrink-0 text-[12px] opacity-70 hover:opacity-100" aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

function BenefitItem({ text }: { text: string }) {
  return (
    <li className="flex items-start gap-2">
      <Check size={13} className="mt-0.5 shrink-0 text-emerald-500" />
      <span>{text}</span>
    </li>
  );
}
