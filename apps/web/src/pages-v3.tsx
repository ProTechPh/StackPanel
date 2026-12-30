import { confirmDialog } from "./confirm-dialog";
// SPDX-License-Identifier: AGPL-3.0-only
// v0.3.0 pages: Accounts/Plans, Domains, WordPress, Settings
// (password, panel hostname/SSL, per-site PHP settings, logs, usage).
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  api, apiRequest, demoAccounts, demoPlans, impersonateAccount,
  type Account, type PanelRole, type Plan, type Website,
} from "./api";
import { SearchInput, StatStrip } from "./ui";
import { StockIcon } from "./stock-icons";
import { TermsModal } from "./terms-modal";
import {
  PanelDomainCard, WebsiteAccessPanel, changeLoginEmail, extractWebsiteAccess,
  type WebsiteAccess, type WordPressState,
} from "./pages-rc6";

const card = "rounded-lg bg-[var(--ds-background-100)] border border-[var(--ds-gray-alpha-400)]";
const inputCls = "w-full rounded-md bg-[var(--ds-background-100)] px-3 py-2 text-[13.5px] text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] outline-none placeholder:text-[var(--ds-gray-700)] hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]";
const labelCls = "mb-1.5 block text-[12.5px] font-medium text-[var(--ds-gray-900)]";
const btnPrimary = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[13px] font-medium text-[var(--ds-background-100)] transition-opacity hover:opacity-85 disabled:opacity-45";
const btnGhost = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] transition-colors hover:bg-[var(--ds-gray-100)] hover:border-[var(--ds-gray-500)] disabled:opacity-45";
const btnDanger = "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-red-900)] border border-red-500/30 transition-colors hover:bg-[var(--ds-red-100)] disabled:opacity-45";
const thCls = "px-4 py-2.5 font-medium";
const tdCls = "px-4 py-3";

type Msg = { kind: "ok" | "err"; text: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const DEMO_MSG: Msg = { kind: "err", text: "Demo mode — the API is offline, so changes are disabled. Sign in on a real install to make changes." };

function Banner({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role="status" className={`rounded-xl px-4 py-3 text-[13.5px] font-medium ring-1 ${
      msg.kind === "ok"
        ? "bg-emerald-500/10 text-emerald-800 ring-emerald-600/25 dark:text-emerald-200"
        : "bg-red-500/10 text-red-700 ring-red-600/25 dark:text-red-300"}`}>{msg.text}</p>
  );
}
function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: string }) {
  const tones: Record<string, string> = {
    green: "bg-emerald-500/10 text-emerald-700 ring-emerald-600/25 dark:text-emerald-300",
    amber: "bg-amber-500/10 text-amber-700 ring-amber-600/25 dark:text-amber-300",
    red: "bg-red-500/10 text-red-700 ring-red-600/25 dark:text-red-300",
    slate: "bg-slate-500/10 text-slate-600 ring-slate-500/25 dark:text-slate-300",
    teal: "bg-teal-500/10 text-teal-700 ring-teal-600/25 dark:text-teal-300",
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${tones[tone]}`}>{children}</span>;
}
const tableHead = (cols: string[]) => (
  <thead><tr className="border-b border-slate-900/[.06] bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400 dark:border-white/10 dark:bg-white/[.03]">
    {cols.map((c) => <th key={c} className={thCls}>{c}</th>)}
  </tr></thead>
);
const emptyRow = (cols: number, text: string) => (
  <tr><td colSpan={cols} className="px-5 py-8 text-center text-[13.5px] text-slate-500 dark:text-slate-400">{text}</td></tr>
);
const quota = (n: number) => (n === 0 ? "∞" : String(n));
const gb = (mb: number) => (mb === 0 ? "∞" : `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`);

function useRunner(demo: boolean, setMsg: (m: Msg) => void) {
  const [busy, setBusy] = useState("");
  async function run<T extends { message?: string }>(key: string, fn: () => Promise<T>, okText: string): Promise<T | null> {
    if (demo) { setMsg(DEMO_MSG); return null; }
    setBusy(key); setMsg(null);
    try {
      const res = await fn();
      setMsg({ kind: "ok", text: res?.message || okText });
      return res;
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
      return null;
    } finally { setBusy(""); }
  }
  return { busy, run };
}

/* ---------------- Accounts + Plans ---------------- */

export function AccountsPage({ demo, roleFilter, currentUser }: {
  demo: boolean; roleFilter?: string;
  /** Signed-in account, so "Login as user" is never offered for yourself. */
  currentUser?: Account | null;
}) {
  const [accounts, setAccounts] = useState<Account[]>(demo ? demoAccounts : []);
  const [plans, setPlans] = useState<Plan[]>(demo ? demoPlans : []);
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, run } = useRunner(demo, setMsg);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: roleFilter === "reseller" ? "reseller" : "customer", plan_id: roleFilter === "reseller" ? "plan_reseller_starter" : "plan_starter", billing_cycle: "monthly" });
  const [planForm, setPlanForm] = useState({ name: "", price_php: "99", price_usd: "1.99", annual_php: "79", annual_usd: "1.49", disk_gb: "5", bw_gb: "50", req_30d: "100000", websites: "1", apps: "2", databases: "2", email: "5", backups: "5", auto_backups: "1", customers: "0" });
  const [editPlan, setEditPlan] = useState<Plan | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  const [editPlanForm, setEditPlanForm] = useState({ name: "", price_php: "0", price_usd: "0", annual_php: "0", annual_usd: "0", disk_gb: "0", bw_gb: "0", req_30d: "0", websites: "0", apps: "0", databases: "0", email: "0", backups: "0", auto_backups: "1", customers: "0" });
  const [secret, setSecret] = useState("");
  const [query, setQuery] = useState("");
  const [roleTab, setRoleTab] = useState<string>(roleFilter || "all");
  const [loginAsBusy, setLoginAsBusy] = useState("");
  const [directByReseller, setDirectByReseller] = useState<Record<string, boolean>>({});
  // rc5: plans are super_admin-only on the backend (POST/PATCH/DELETE
  // /plans) and a reseller may create customers only — hide those controls.
  const actorIsReseller = currentUser?.role === "reseller";

  // rc5 "Login as user" (impersonation): parks the admin token in
  // sessionStorage, switches to the user's token and reloads. The
  // banner's "Return to admin" restores it. Audit-logged server-side.
  async function loginAs(a: Account) {
    if (!await confirmDialog(
      `Log in as ${a.name} (${a.email})?\n\nYou will see the panel exactly as this ${a.role.replace("_", " ")}. ` +
      `This is recorded in the audit log. Use "Return to admin" in the top banner to come back.`)) return;
    setLoginAsBusy(a.id); setMsg(null);
    try {
      await impersonateAccount(a, {
        demo,
        actor: currentUser ? { id: currentUser.id, email: currentUser.email, name: currentUser.name } : null,
      });
    } catch (e) {
      setMsg({ kind: "err", text: errText(e) });
      setLoginAsBusy("");
    }
  }

  const load = useCallback(async () => {
    if (demo) return;
    const [a, p, rm] = await Promise.allSettled([
      api.accounts(),
      api.plans(),
      !actorIsReseller
        ? apiRequest<{ data?: { by_reseller?: Record<string, boolean> } }>("/api/v1/billing/reseller-mode")
        : Promise.resolve<{ data?: { by_reseller?: Record<string, boolean> } }>({ data: {} }),
    ]);
    if (a.status === "fulfilled") setAccounts(a.value.data ?? []);
    if (rm.status === "fulfilled" && rm.value?.data?.by_reseller) {
      setDirectByReseller(rm.value.data.by_reseller);
    }
    if (p.status === "fulfilled") {
      const list = p.value.data ?? [];
      setPlans(list);
      if (list.length > 0) {
        setForm((prev) => (list.some((pl) => pl.id === prev.plan_id) ? prev : { ...prev, plan_id: list[0].id }));
      }
    }
  }, [demo, actorIsReseller]);
  useEffect(() => { void load(); }, [load]);

  const planName = (id?: string) => plans.find((p) => p.id === id)?.name ?? "—";
  const activeRoleFilter = actorIsReseller ? "customer" : roleTab;
  const shown = (activeRoleFilter !== "all" ? accounts.filter((a) => a.role === activeRoleFilter) : accounts)
    .filter((a) => !query.trim() || `${a.name} ${a.email} ${a.role} ${a.status}`.toLowerCase().includes(query.trim().toLowerCase()));

  async function create(e: FormEvent) {
    e.preventDefault();
    const res = await run("create", () => api.createAccount({
      name: form.name.trim(), email: form.email.trim(),
      ...(form.password ? { password: form.password } : {}),
      role: actorIsReseller ? "customer" : form.role, plan_id: form.plan_id,
      billing_cycle: form.billing_cycle,
    }), `Account ${form.email} created.`);
    if (res) {
      if (res.generated_password) setSecret(`Password for ${form.email}: ${res.generated_password}  (shown once — user must change it at first login)`);
      setForm({ ...form, name: "", email: "", password: "" });
      void load();
    }
  }

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      <StatStrip items={[
        { label: roleFilter === "reseller" ? "Resellers" : "Accounts", value: String(shown.length), sub: `${shown.filter((a) => a.status === "active").length} active`, icon: roleFilter === "reseller" ? "reseller" : "customers" },
        { label: "Hosting plans", value: String(plans.length), sub: plans.map((pl) => pl.name).join(" · ") || "create one below", icon: "package" },
        { label: "Websites (shown)", value: String(shown.reduce((n, a) => n + (a.websites_count ?? 0), 0)), sub: "across these accounts", icon: "laptop" },
        { label: "Databases (shown)", value: String(shown.reduce((n, a) => n + (a.databases_count ?? 0), 0)), sub: "across these accounts", icon: "database" },
      ]} />
      {secret && (
        <p className="rounded-xl bg-amber-500/10 px-4 py-3 font-mono text-[13px] text-amber-800 ring-1 ring-amber-600/25 dark:text-amber-200">{secret}</p>
      )}
      <section className={`${card} p-5`}>
        <h2 className="mb-1 text-[15px] font-bold">Add {actorIsReseller ? "customer" : roleFilter === "reseller" ? "reseller" : "account"}</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">
          {actorIsReseller
            ? "New customers belong to you and only see their own websites and databases. Leave password blank to generate one (shown once)."
            : "Customers only see their own websites and databases. Resellers manage their own customers. Leave password blank to generate one (shown once)."}
        </p>
        <form onSubmit={create} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label><span className={labelCls}>Name</span>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} placeholder="Customer name" /></label>
          <label><span className={labelCls}>Email (login)</span>
            <input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputCls} placeholder="customer@example.com" /></label>
          <label><span className={labelCls}>Password</span>
            <input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={inputCls} placeholder="Blank = generate" autoComplete="off" /></label>
          <label><span className={labelCls}>Role</span>
            <select value={actorIsReseller ? "customer" : form.role} disabled={actorIsReseller}
              onChange={(e) => {
                const nextRole = e.target.value;
                const suggestedPlan = nextRole === "reseller" && plans.some((p) => p.id === "plan_reseller_starter")
                  ? "plan_reseller_starter"
                  : nextRole === "customer" && plans.some((p) => p.id === "plan_starter")
                    ? "plan_starter"
                    : form.plan_id;
                setForm({ ...form, role: nextRole, plan_id: suggestedPlan });
              }} className={inputCls}>
              <option value="customer">Customer</option>
              {!actorIsReseller && <option value="reseller">Reseller</option>}
            </select></label>
          <label><span className={labelCls}>Hosting plan</span>
            <select value={form.plan_id} onChange={(e) => setForm({ ...form, plan_id: e.target.value })} className={inputCls}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
          <label><span className={labelCls}>Billing cycle</span>
            <select value={form.billing_cycle} onChange={(e) => setForm({ ...form, billing_cycle: e.target.value })} className={inputCls}>
              <option value="monthly">Monthly (+1 month)</option>
              <option value="yearly">Yearly (+1 year)</option>
            </select></label>
          <div className="flex items-end sm:col-span-2 lg:col-span-3"><button className={btnPrimary} disabled={busy === "create"}>{busy === "create" ? "Creating…" : "Add account"}</button></div>
        </form>
      </section>

      <section className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.06] px-4 py-3 dark:border-white/10">
          <StockIcon slug={roleTab === "reseller" ? "reseller" : "customers"} size={24} />
          <h2 className="text-[15px] font-extrabold tracking-tight">{actorIsReseller ? "Your customers" : "Accounts"}</h2>
          {!actorIsReseller && (
            <div className="flex flex-wrap gap-1">
              {([
                ["all", `All (${accounts.length})`],
                ["customer", `Customers (${accounts.filter((a) => a.role === "customer").length})`],
                ["reseller", `Resellers (${accounts.filter((a) => a.role === "reseller").length})`],
                ["super_admin", `Admins (${accounts.filter((a) => a.role === "super_admin").length})`],
              ] as const).map(([key, lbl]) => (
                <button key={key} type="button" onClick={() => setRoleTab(key)}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${
                    roleTab === key
                      ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]"
                      : "border border-[var(--ds-gray-alpha-400)] text-[var(--ds-gray-900)] hover:text-[var(--ds-gray-1000)]"
                  }`}>
                  {lbl}
                </button>
              ))}
            </div>
          )}
          <span className="ml-auto"><SearchInput value={query} onChange={setQuery} placeholder="Search name, email, role…" /></span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-[13.5px]">
            {tableHead(["Account", "Role", "Plan", "Renewal / Due", "Websites", "Databases", "Status", "Actions"])}
            <tbody>
              {shown.length ? shown.map((a) => {
                const expDate = a.expires_at ? new Date(a.expires_at) : null;
                const daysLeft = expDate && !Number.isNaN(expDate.getTime())
                  ? Math.ceil((expDate.getTime() - Date.now()) / 86400000)
                  : null;
                const dueTone = daysLeft === null ? "slate" : daysLeft <= 0 ? "red" : daysLeft <= 7 ? "amber" : "green";
                const dueBadge = daysLeft === null
                  ? "No due date"
                  : daysLeft <= -30
                    ? `Termination Eligible (${Math.abs(daysLeft)}d)`
                    : daysLeft <= -4
                      ? `Overdue ${Math.abs(daysLeft)}d (Suspended)`
                      : daysLeft <= 0
                        ? `Grace (${Math.abs(daysLeft)}d overdue)`
                        : daysLeft <= 7
                          ? `Due in ${daysLeft}d`
                          : `${daysLeft}d left`;
                return (
                <tr key={a.id} className="border-b border-slate-900/5 last:border-0 hover:bg-sand-50 dark:border-white/5 dark:hover:bg-white/[.03]">
                  <td className={tdCls}><div className="font-semibold">{a.name}</div>
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">{a.email}</div></td>
                  <td className={tdCls}><Badge tone={a.role === "super_admin" ? "teal" : "slate"}>{a.role.replace("_", " ")}</Badge></td>
                  <td className={tdCls}>
                    {a.role === "super_admin" ? "—" : (
                      <select
                        aria-label={`Change hosting plan for ${a.email}`}
                        disabled={busy === `plan-${a.id}`}
                        value={a.plan_id ?? ""}
                        onChange={async (e) => {
                          const nextPlanId = e.target.value;
                          const nextName = plans.find((p) => p.id === nextPlanId)?.name ?? nextPlanId;
                          if (await run(`plan-${a.id}`, () => api.patchAccount(a.id, { plan_id: nextPlanId }), `${a.email} moved to ${nextName} plan.`)) {
                            void load();
                          }
                        }}
                        className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--ds-gray-1000)] outline-none hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]">
                        {!plans.some((p) => p.id === a.plan_id) && a.plan_id && (
                          <option value={a.plan_id}>{planName(a.plan_id)}</option>
                        )}
                        {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    )}
                  </td>
                  <td className={tdCls}>
                    {a.role === "super_admin" ? "—" : (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <Badge tone={dueTone}>{dueBadge}</Badge>
                          {a.billing_cycle && <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">{a.billing_cycle}</span>}
                        </div>
                        <input
                          type="date"
                          aria-label={`Custom expiry date for ${a.email}`}
                          disabled={busy === `exp-${a.id}` || (actorIsReseller && a.id === currentUser?.id)}
                          value={expDate && !Number.isNaN(expDate.getTime()) ? expDate.toISOString().slice(0, 10) : ""}
                          onChange={async (e) => {
                            const val = e.target.value;
                            if (await run(`exp-${a.id}`, () => api.patchAccount(a.id, { expires_at: val, billing_cycle: val ? "custom" : "" }), val ? `Due date for ${a.email} set to ${val}.` : `Cleared due date for ${a.email}.`)) {
                              void load();
                            }
                          }}
                          className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--ds-gray-1000)] outline-none hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]"
                        />
                      </div>
                    )}
                  </td>
                  <td className={`${tdCls} tabular-nums`}>{a.websites_count ?? 0}</td>
                  <td className={`${tdCls} tabular-nums`}>{a.databases_count ?? 0}</td>
                  <td className={tdCls}><Badge tone={a.status === "active" ? "green" : "amber"}>{a.status}</Badge></td>
                  <td className={tdCls}>
                    <div className="flex flex-wrap gap-1.5">
                      {a.role !== "super_admin" && a.id !== currentUser?.id && (
                        <>
                          <button className={btnGhost} disabled={busy === `ren-m-${a.id}`}
                            title="Mark paid & extend by +1 month"
                            onClick={async () => {
                              if (await run(`ren-m-${a.id}`, () => api.renewAccount(a.id, "monthly"), `Extended ${a.email} by +1 month.`)) void load();
                            }}>+1 Mo</button>
                          <button className={btnGhost} disabled={busy === `ren-y-${a.id}`}
                            title="Mark paid & extend by +1 year"
                            onClick={async () => {
                              if (await run(`ren-y-${a.id}`, () => api.renewAccount(a.id, "yearly"), `Extended ${a.email} by +1 year.`)) void load();
                            }}>+1 Yr</button>
                        </>
                      )}
                      {a.role === "reseller" && !actorIsReseller && (
                        <button
                          type="button"
                          disabled={busy === `dir-${a.id}`}
                          title={directByReseller[a.id]
                            ? "Clients of this reseller currently pay Admin directly (manual verify). Click to let reseller collect."
                            : "Clients of this reseller currently pay the reseller. Click to route payments directly to Admin."}
                          onClick={async () => {
                            const nextVal = !directByReseller[a.id];
                            if (await run(`dir-${a.id}`, () => apiRequest("/api/v1/billing/reseller-mode", "PUT", { reseller_id: a.id, direct_to_admin: nextVal }), `${a.name} billing mode updated.`)) {
                              setDirectByReseller((prev) => ({ ...prev, [a.id]: nextVal }));
                            }
                          }}
                          className={`inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition disabled:opacity-45 ${
                            directByReseller[a.id]
                              ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25"
                              : "border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-100)]"
                          }`}
                        >
                          {directByReseller[a.id] ? "✓ Direct to Admin" : "Direct Pay: Off"}
                        </button>
                      )}
                      {(a.role === "customer" || (a.role === "reseller" && !actorIsReseller)) && a.id !== currentUser?.id && (
                        <button className={btnGhost} disabled={loginAsBusy === a.id}
                          title={`See the panel as ${a.email} (audit-logged)`}
                          onClick={() => void loginAs(a)}>
                          {loginAsBusy === a.id ? "Switching…" : "Login as user"}
                        </button>
                      )}
                      {a.role !== "super_admin" && (a.status === "suspended" ? (
                        <button className={btnGhost} onClick={async () => { if (await run(`act-${a.id}`, () => api.activateAccount(a.id), `${a.email} activated.`)) void load(); }}>Activate</button>
                      ) : (
                        <button className={btnGhost} onClick={async () => { if (await run(`sus-${a.id}`, () => api.suspendAccount(a.id), `${a.email} suspended (their websites too).`)) void load(); }}>Suspend</button>
                      ))}
                      {!(actorIsReseller && a.role === "super_admin") && (
                      <button className={btnGhost} onClick={async () => {
                        const res = await run(`rst-${a.id}`, () => api.resetAccountPassword(a.id), `Password reset for ${a.email}.`);
                        if (res?.generated_password) setSecret(`New password for ${a.email}: ${res.generated_password}  (shown once)`);
                      }}>Reset password</button>)}
                      {a.role !== "super_admin" && (
                        <button className={btnDanger} onClick={async () => {
                          if (await confirmDialog(`Delete account ${a.email}?`)) {
                            if (await run(`del-${a.id}`, () => api.deleteAccount(a.id), `${a.email} deleted.`)) void load();
                          }
                        }}>Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              );
              }) : emptyRow(8, query ? `No account matches “${query.trim()}”.` : "No accounts yet. Add the first customer above.")}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-start justify-between gap-2 p-5 pb-3">
          <div>
            <h2 className="text-[15px] font-bold">Hosting plans</h2>
            <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">Website/database/email limits are enforced. Disk and bandwidth are measured per website (Websites → Usage). 0 = unlimited (subject to Fair Use).{actorIsReseller ? " Plans are managed by the server admin — you can assign them to your customers above." : ""}</p>
          </div>
          <button type="button" onClick={() => setTermsOpen(true)} className={btnGhost}>
            Terms &amp; Fair Use Policy
          </button>
        </div>
        <TermsModal open={termsOpen} onClose={() => setTermsOpen(false)} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1260px] text-left text-[13.5px]">
            {tableHead(["Plan", "Price (₱ / $)", "Accounts", "Disk", "Transfer", "Req / 30d", "Websites", "Apps", "Databases", "Email", "Backups", "Auto Backup", "Max Customers", ""])}
            <tbody>
              {plans.map((p) => {
                const accCount = accounts.filter((u) => u.plan_id === p.id).length;
                const ab = p.auto_backup_limit ?? 0;
                const n = p.name.toLowerCase();
                const defPhp = n.includes("reseller pro") ? 2199 : n.includes("reseller") ? 899 : n.includes("unlimited") ? 1299 : n.includes("business") ? 699 : n.includes("growth") ? 299 : n.includes("starter") ? 99 : 199;
                const defUsd = n.includes("reseller pro") ? 39.99 : n.includes("reseller") ? 15.99 : n.includes("unlimited") ? 22.99 : n.includes("business") ? 12.99 : n.includes("growth") ? 5.49 : n.includes("starter") ? 1.99 : 3.99;
                const defAnnPhp = n.includes("reseller pro") ? 1759 : n.includes("reseller") ? 719 : n.includes("unlimited") ? 999 : n.includes("business") ? 549 : n.includes("growth") ? 239 : n.includes("starter") ? 79 : Math.round(defPhp * 0.8);
                const defAnnUsd = n.includes("reseller pro") ? 31.99 : n.includes("reseller") ? 12.99 : n.includes("unlimited") ? 17.99 : n.includes("business") ? 9.99 : n.includes("growth") ? 4.49 : n.includes("starter") ? 1.49 : +(defUsd * 0.8).toFixed(2);
                const phpVal = (p.price_php ?? 0) > 0 ? p.price_php! : defPhp;
                const usdVal = (p.price_usd ?? 0) > 0 ? p.price_usd! : defUsd;
                const annPhpVal = (p.annual_price_php ?? 0) > 0 ? p.annual_price_php! : defAnnPhp;
                const annUsdVal = (p.annual_price_usd ?? 0) > 0 ? p.annual_price_usd! : defAnnUsd;
                return (
                <tr key={p.id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                  <td className={`${tdCls} font-semibold`}>{p.name}</td>
                  <td className={`${tdCls} whitespace-nowrap font-mono text-[12px]`}>
                    <div className="font-semibold text-[var(--ds-gray-1000)]">₱{phpVal.toLocaleString()} / ${usdVal.toFixed(2)}</div>
                    <div className="text-[11px] text-[var(--ds-gray-700)]">Yr: ₱{annPhpVal.toLocaleString()} / ${annUsdVal.toFixed(2)}</div>
                  </td>
                  <td className={`${tdCls} tabular-nums`}>
                    <Badge tone={accCount > 0 ? "green" : "slate"}>{accCount}</Badge>
                  </td>
                  <td className={tdCls}>{gb(p.disk_mb)}</td>
                  <td className={tdCls}>{gb(p.bandwidth_mb)}</td>
                  <td className={tdCls}>{(p.max_requests_30d ?? 0) === 0 ? "∞" : (p.max_requests_30d ?? 0).toLocaleString()}</td>
                  <td className={tdCls}>{quota(p.max_websites)}</td>
                  <td className={tdCls}>{quota(p.max_apps ?? 0)}</td>
                  <td className={tdCls}>{quota(p.max_databases)}</td>
                  <td className={tdCls}>{quota(p.max_email)}</td>
                  <td className={tdCls}>{quota(p.max_backups ?? 0)}</td>
                  <td className={tdCls}>{ab > 0 ? `${ab} max` : "Off"}</td>
                  <td className={tdCls}>{quota(p.max_customers ?? 0)}</td>
                  <td className={tdCls}>
                    {!actorIsReseller && (
                    <div className="flex gap-1.5">
                      <button type="button" className={btnGhost} onClick={() => {
                        setEditPlan(p);
                        setEditPlanForm({
                          name: p.name,
                          price_php: String(phpVal),
                          price_usd: String(usdVal),
                          annual_php: String(annPhpVal),
                          annual_usd: String(annUsdVal),
                          disk_gb: String(p.disk_mb ? +(p.disk_mb / 1024).toFixed(2) : 0),
                          bw_gb: String(p.bandwidth_mb ? +(p.bandwidth_mb / 1024).toFixed(2) : 0),
                          req_30d: String(p.max_requests_30d ?? 0),
                          websites: String(p.max_websites ?? 0),
                          apps: String(p.max_apps ?? 0),
                          databases: String(p.max_databases ?? 0),
                          email: String(p.max_email ?? 0),
                          backups: String(p.max_backups ?? 0),
                          auto_backups: String(p.auto_backup_limit ?? 0),
                          customers: String(p.max_customers ?? 0),
                        });
                      }}>Edit</button>
                      <button type="button" className={btnDanger} onClick={async () => {
                        if (await confirmDialog(`Delete plan ${p.name}?`)) {
                          if (await run(`delplan-${p.id}`, () => api.deletePlan(p.id), `Plan ${p.name} deleted.`)) void load();
                        }
                      }}>Delete</button>
                    </div>)}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!actorIsReseller && (
        <form className="grid gap-3 border-t border-slate-900/5 p-5 dark:border-white/10 sm:grid-cols-4 lg:grid-cols-6"
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await run("plan", () => api.createPlan({
              name: planForm.name.trim(),
              disk_mb: Math.round(parseFloat(planForm.disk_gb || "0") * 1024),
              bandwidth_mb: Math.round(parseFloat(planForm.bw_gb || "0") * 1024),
              max_requests_30d: parseInt(planForm.req_30d || "0", 10),
              max_websites: parseInt(planForm.websites || "0", 10),
              max_apps: parseInt(planForm.apps || "0", 10),
              max_databases: parseInt(planForm.databases || "0", 10),
              max_email: parseInt(planForm.email || "0", 10),
              max_backups: parseInt(planForm.backups || "0", 10),
              auto_backup_limit: Math.min(30, Math.max(0, parseInt(planForm.auto_backups || "0", 10))),
              max_customers: parseInt(planForm.customers || "0", 10),
              price_php: Math.max(0, parseFloat(planForm.price_php || "0")),
              price_usd: Math.max(0, parseFloat(planForm.price_usd || "0")),
              annual_price_php: Math.max(0, parseFloat(planForm.annual_php || "0")),
              annual_price_usd: Math.max(0, parseFloat(planForm.annual_usd || "0")),
            }), `Plan ${planForm.name} created.`);
            if (res) { setPlanForm({ ...planForm, name: "" }); void load(); }
          }}>
          <label><span className={labelCls}>Plan name</span>
            <input required value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} className={inputCls} placeholder="Pro / Reseller" /></label>
          {([["price_php", "Price ₱/mo"], ["price_usd", "Price $/mo"], ["annual_php", "Yearly ₱/mo"], ["annual_usd", "Yearly $/mo"], ["disk_gb", "Disk GB"], ["bw_gb", "Transfer GB"], ["req_30d", "Req / 30d"], ["websites", "Websites"], ["apps", "Apps"], ["databases", "Databases"], ["email", "Email"], ["backups", "Backups"], ["auto_backups", "Auto Backup (0-30)"], ["customers", "Max Customers"]] as const).map(([k, label]) => (
            <label key={k}><span className={labelCls}>{label}</span>
              <input type="number" step={k.includes("usd") ? "0.01" : "any"} min="0" max={k === "auto_backups" ? "30" : undefined} value={planForm[k]} onChange={(e) => setPlanForm({ ...planForm, [k]: e.target.value })} className={inputCls} /></label>
          ))}
          <div className="flex items-end"><button className={btnPrimary} disabled={busy === "plan"}>Add plan</button></div>
        </form>)}
      </section>

      {editPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setEditPlan(null)}>
          <div className={`${card} w-full max-w-2xl overflow-hidden shadow-2xl`} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-bold">Edit plan — {editPlan.name}</h3>
                <p className="text-[12.5px] text-[var(--ds-gray-900)]">0 = unlimited (except Auto Backup: 0 = Off, max 30). Changes apply immediately.</p>
              </div>
              <button type="button" className={btnGhost} onClick={() => setEditPlan(null)}>×</button>
            </div>
            <form className="grid gap-3 p-5 sm:grid-cols-3" onSubmit={async (e) => {
              e.preventDefault();
              const res = await run(`editplan-${editPlan.id}`, () => api.patchPlan(editPlan.id, {
                name: editPlanForm.name.trim(),
                disk_mb: Math.round(parseFloat(editPlanForm.disk_gb || "0") * 1024),
                bandwidth_mb: Math.round(parseFloat(editPlanForm.bw_gb || "0") * 1024),
                max_requests_30d: parseInt(editPlanForm.req_30d || "0", 10),
                max_websites: parseInt(editPlanForm.websites || "0", 10),
                max_apps: parseInt(editPlanForm.apps || "0", 10),
                max_databases: parseInt(editPlanForm.databases || "0", 10),
                max_email: parseInt(editPlanForm.email || "0", 10),
                max_backups: parseInt(editPlanForm.backups || "0", 10),
                auto_backup_limit: Math.min(30, Math.max(0, parseInt(editPlanForm.auto_backups || "0", 10))),
                max_customers: parseInt(editPlanForm.customers || "0", 10),
                price_php: Math.max(0, parseFloat(editPlanForm.price_php || "0")),
                price_usd: Math.max(0, parseFloat(editPlanForm.price_usd || "0")),
                annual_price_php: Math.max(0, parseFloat(editPlanForm.annual_php || "0")),
                annual_price_usd: Math.max(0, parseFloat(editPlanForm.annual_usd || "0")),
              }), `Plan ${editPlanForm.name} updated.`);
              if (res) { setEditPlan(null); void load(); }
            }}>
              <label className="sm:col-span-3"><span className={labelCls}>Plan name</span>
                <input required value={editPlanForm.name} onChange={(e) => setEditPlanForm({ ...editPlanForm, name: e.target.value })} className={inputCls} /></label>
              {([["price_php", "Price ₱/mo"], ["price_usd", "Price $/mo"], ["annual_php", "Yearly ₱/mo"], ["annual_usd", "Yearly $/mo"], ["disk_gb", "Disk GB"], ["bw_gb", "Transfer GB"], ["req_30d", "Req / 30d"], ["websites", "Websites"], ["apps", "Apps"], ["databases", "Databases"], ["email", "Email"], ["backups", "Backups"], ["auto_backups", "Auto Backup (0-30)"], ["customers", "Max Customers"]] as const).map(([k, label]) => (
                <label key={k}><span className={labelCls}>{label}</span>
                  <input type="number" step={k.includes("usd") ? "0.01" : "any"} min="0" max={k === "auto_backups" ? "30" : undefined} value={editPlanForm[k]} onChange={(e) => setEditPlanForm({ ...editPlanForm, [k]: e.target.value })} className={inputCls} /></label>
              ))}
              <div className="flex justify-end gap-2 pt-2 sm:col-span-3">
                <button type="button" className={btnGhost} onClick={() => setEditPlan(null)}>Cancel</button>
                <button className={btnPrimary} disabled={busy === `editplan-${editPlan.id}`}>Save changes</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Domains ---------------- */

export function DomainsPage({ websites, demo, refresh, go }: { websites: Website[]; demo: boolean; refresh: () => Promise<void>; go?: (page: string) => void }) {
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, run } = useRunner(demo, setMsg);
  const [kind, setKind] = useState("addon");
  const [domain, setDomain] = useState("");
  const [websiteId, setWebsiteId] = useState("");
  const [subLabel, setSubLabel] = useState("");
  const [redirectTo, setRedirectTo] = useState("https://");
  const [code, setCode] = useState("301");
  const [query, setQuery] = useState("");
  const [created, setCreated] = useState<{ access: WebsiteAccess; wordpress: WordPressState } | null>(null);
  const shownSites = websites.filter((w) => !query.trim() || `${w.domain} ${w.kind || "primary"} ${w.status}`.toLowerCase().includes(query.trim().toLowerCase()));
  const primaries = websites.filter((w) => w.kind !== "redirect");

  async function submit(e: FormEvent) {
    e.preventDefault();
    let res: { message?: string } | null = null;
    if (kind === "subdomain") {
      res = await run("dom", () => api.createSubdomain(websiteId || primaries[0]?.id || "", subLabel.trim()), "Subdomain created.");
    } else if (kind === "alias") {
      res = await run("dom", () => api.createDomain({ domain: domain.trim(), kind, website_id: websiteId || primaries[0]?.id }), "Alias added.");
    } else if (kind === "redirect") {
      res = await run("dom", () => api.createDomain({ domain: domain.trim(), kind, redirect_to: redirectTo.trim(), redirect_code: parseInt(code, 10) }), "Redirect created.");
    } else {
      res = await run("dom", () => api.createDomain({ domain: domain.trim(), kind }), "Addon domain created.");
    }
    if (res) {
      const fullDomain = kind === "subdomain"
        ? `${subLabel.trim()}.${(primaries.find((w) => w.id === websiteId) ?? primaries[0])?.domain ?? ""}`
        : domain.trim();
      setCreated(extractWebsiteAccess(res, { domain: fullDomain }));
      setDomain(""); setSubLabel("");
      await refresh().catch(() => undefined);
    }
  }

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      {created && (
        <section className={`${card} p-5`}>
          <WebsiteAccessPanel access={created.access} wordpress={created.wordpress} go={go}
            title={`${created.access.domain || "Domain"} added — default DNS + mail records are created with it`}
            onDone={() => setCreated(null)} doneLabel="Hide access panel" />
        </section>
      )}
      <StatStrip items={[
        { label: "Domains", value: String(websites.length), sub: `${websites.filter((w) => !w.kind || w.kind === "primary").length} primary sites`, icon: "globe" },
        { label: "Sub / addon", value: String(websites.filter((w) => w.kind && w.kind !== "primary").length), sub: "extra web roots", icon: "tree" },
        { label: "Aliases", value: String(websites.reduce((n, w) => n + (w.aliases?.length ?? 0), 0)), sub: "parked domains", icon: "link" },
        { label: "With SSL", value: `${websites.filter((w) => w.ssl).length} / ${websites.length}`, sub: "HTTPS certificates", icon: "letsencrypt" },
      ]} />
      <section className={`${card} p-5`}>
        <h2 className="mb-1 text-[15px] font-bold">Add domain</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">
          Addon = separate website · Subdomain = own folder under a website · Alias = same website, another domain ·
          Redirect = forward to another URL. Point DNS A records to this server for each domain.
        </p>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label><span className={labelCls}>Type</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
              <option value="addon">Addon domain</option>
              <option value="subdomain">Subdomain</option>
              <option value="alias">Alias (parked)</option>
              <option value="redirect">Redirect</option>
            </select></label>
          {kind === "subdomain" ? (
            <>
              <label><span className={labelCls}>Parent website</span>
                <select value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} className={inputCls}>
                  {primaries.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
                </select></label>
              <label><span className={labelCls}>Subdomain label</span>
                <input required value={subLabel} onChange={(e) => setSubLabel(e.target.value)} className={inputCls} placeholder="blog" /></label>
            </>
          ) : (
            <label><span className={labelCls}>Domain</span>
              <input required value={domain} onChange={(e) => setDomain(e.target.value)} className={inputCls} placeholder="example.com" /></label>
          )}
          {kind === "alias" && (
            <label><span className={labelCls}>Points to website</span>
              <select value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} className={inputCls}>
                {primaries.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
              </select></label>
          )}
          {kind === "redirect" && (
            <>
              <label><span className={labelCls}>Redirect to</span>
                <input required value={redirectTo} onChange={(e) => setRedirectTo(e.target.value)} className={inputCls} placeholder="https://example.com" /></label>
              <label><span className={labelCls}>Code</span>
                <select value={code} onChange={(e) => setCode(e.target.value)} className={inputCls}>
                  <option value="301">301 permanent</option>
                  <option value="302">302 temporary</option>
                </select></label>
            </>
          )}
          <div className="flex items-end"><button className={btnPrimary} disabled={busy === "dom"}>{busy === "dom" ? "Working…" : "Add"}</button></div>
        </form>
      </section>

      <section className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.06] px-4 py-3 dark:border-white/10">
          <StockIcon slug="globe" size={24} />
          <h2 className="text-[15px] font-extrabold tracking-tight">All domains</h2>
          <span className="ml-auto"><SearchInput value={query} onChange={setQuery} placeholder="Search domain…" /></span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-[13.5px]">
            {tableHead(["Domain", "Type", "Aliases / Target", "SSL", "Status"])}
            <tbody>
              {shownSites.length ? shownSites.map((w) => (
                <tr key={w.id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                  <td className={`${tdCls} font-semibold`}>{w.domain}</td>
                  <td className={tdCls}><Badge tone="teal">{w.kind || "primary"}</Badge></td>
                  <td className={tdCls}>
                    {w.kind === "redirect" ? <span className="text-slate-500 dark:text-slate-400">→ {w.redirect_to} ({w.redirect_code})</span> :
                      (w.aliases?.length ? (
                        <span className="flex flex-wrap gap-1.5">
                          {w.aliases.map((al) => (
                            <span key={al} className="inline-flex items-center gap-1">
                              <Badge>{al}</Badge>
                              <button aria-label={`Remove alias ${al}`} className="text-red-500" onClick={async () => {
                                if (await run(`alias-${al}`, () => api.deleteAlias(w.id, al), "Alias removed.")) await refresh().catch(() => undefined);
                              }}>✕</button>
                            </span>
                          ))}
                        </span>
                      ) : <span className="text-slate-400">—</span>)}
                  </td>
                  <td className={tdCls}>{w.ssl ? <Badge tone="green">🔒 HTTPS</Badge> : <Badge tone="amber">No SSL</Badge>}</td>
                  <td className={tdCls}><Badge tone={w.status === "active" ? "green" : "amber"}>{w.status}</Badge></td>
                </tr>
              )) : emptyRow(5, query ? `No domain matches “${query.trim()}”.` : "No domains yet. Add a website first, then add subdomains and aliases here.")}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/* ---------------- WordPress ---------------- */

export function WordPressPage({ websites, demo, refresh, go }: { websites: Website[]; demo: boolean; refresh: () => Promise<void>; go?: (page: string) => void }) {
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, run } = useRunner(demo, setMsg);
  const [websiteId, setWebsiteId] = useState("");
  const [form, setForm] = useState({ title: "", admin_user: "admin", admin_email: "", admin_password: "" });
  const [result, setResult] = useState<{ access: WebsiteAccess; wordpress: WordPressState } | null>(null);
  const [wpError, setWpError] = useState("");
  const targets = websites.filter((w) => w.kind !== "redirect");
  const selected = targets.find((w) => w.id === websiteId) ?? targets[0];

  return (
    <div className="space-y-5">
      <Banner msg={msg} />
      <section className={`${card} p-5`}>
        <h2 className="mb-1 text-[15px] font-bold">Install WordPress (one click)</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">
          Downloads the latest WordPress from wordpress.org, creates a MariaDB database and user,
          writes wp-config.php and creates your admin account. The domain's DNS must point to this
          server to open the site. Existing files in the web root are kept; install is refused if
          WordPress is already there.
        </p>
        <form id="wp-install-form" className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => {
          e.preventDefault();
          if (!selected) { setMsg({ kind: "err", text: "Add a website first (Websites page)." }); return; }
          const res = await run("wp", () => api.installWordPress(selected.id, {
            title: form.title.trim() || selected.domain,
            admin_user: form.admin_user.trim(),
            admin_email: form.admin_email.trim(),
            ...(form.admin_password ? { admin_password: form.admin_password } : {}),
          }), `WordPress installed on ${selected.domain}.`);
          if (res) {
            const parsed = extractWebsiteAccess(res, {
              domain: selected.domain, phpVersion: selected.php_version,
              sslStatus: selected.ssl ? "active (HTTPS)" : "not issued yet",
              wpUsername: form.admin_user.trim(),
            });
            if (!parsed.wordpress.status) parsed.wordpress = { status: "installed", error: "" };
            setResult(parsed); setWpError("");
            await refresh().catch(() => undefined);
          } else if (!demo) {
            setWpError("WordPress install did not complete — see the error above, fix it, then use Retry. Your form entries are kept.");
          }
        }}>
          <label><span className={labelCls}>Website</span>
            <select value={selected?.id ?? ""} onChange={(e) => setWebsiteId(e.target.value)} className={inputCls}>
              {targets.map((w) => <option key={w.id} value={w.id}>{w.domain}{w.wordpress ? " (WordPress installed)" : ""}</option>)}
            </select></label>
          <label><span className={labelCls}>Site title</span>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inputCls} placeholder="My Website" /></label>
          <label><span className={labelCls}>Admin username</span>
            <input required value={form.admin_user} onChange={(e) => setForm({ ...form, admin_user: e.target.value })} className={inputCls} /></label>
          <label><span className={labelCls}>Admin email</span>
            <input required type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} className={inputCls} placeholder="you@example.com" /></label>
          <label><span className={labelCls}>Admin password</span>
            <input type="text" value={form.admin_password} onChange={(e) => setForm({ ...form, admin_password: e.target.value })} className={inputCls} placeholder="Blank = generate" autoComplete="off" /></label>
          <div className="flex items-end">
            <button className={btnPrimary} disabled={busy === "wp" || !selected}>
              {busy === "wp" ? "Installing WordPress… (can take a minute)" : "Install WordPress"}
            </button>
          </div>
        </form>
        {busy === "wp" && (
          <p role="status" className="mt-5 rounded-xl bg-teal-500/10 px-4 py-3 text-[13.5px] font-semibold text-pine-800 ring-1 ring-mint-500/30 dark:text-mint-200">
            ⏳ Installing WordPress on {selected?.domain}… downloading WordPress, creating the database and admin user. This can take a minute — do not reload.
          </p>
        )}
        {wpError && !result && (
          <div className="mt-5 rounded-xl bg-red-500/10 px-4 py-3 text-[13.5px] font-medium text-red-700 ring-1 ring-red-600/25 dark:text-red-300">
            <b>WordPress status: failed.</b> {wpError}
            <span className="mt-2 flex"><button type="submit" form="wp-install-form" className={btnPrimary} disabled={busy === "wp"}>
              {busy === "wp" ? "Retrying…" : "↻ Retry WordPress install"}</button></span>
          </div>
        )}
        {result && (
          <div className="mt-5">
            <WebsiteAccessPanel access={result.access} wordpress={result.wordpress} go={go}
              retryBusy={busy === "wp"}
              onRetryWordPress={() => (document.getElementById("wp-install-form") as HTMLFormElement | null)?.requestSubmit()}
              title={`WordPress installed on ${result.access.domain}`}
              onDone={() => setResult(null)} doneLabel="Hide access panel" />
          </div>
        )}
      </section>
      <section className={`${card} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-[13.5px]">
            {tableHead(["Website", "WordPress", "Status"])}
            <tbody>
              {targets.length ? targets.map((w) => (
                <tr key={w.id} className="border-b border-slate-900/5 last:border-0 dark:border-white/5">
                  <td className={`${tdCls} font-semibold`}>{w.domain}</td>
                  <td className={tdCls}>{w.wordpress ? <Badge tone="green">Installed</Badge> : <Badge>Not installed</Badge>}</td>
                  <td className={tdCls}><Badge tone={w.status === "active" ? "green" : "amber"}>{w.status}</Badge></td>
                </tr>
              )) : emptyRow(3, "No websites yet.")}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/* ---------------- Settings ---------------- */

export function SettingsPage({ websites, demo, refresh, role = "super_admin", serverIp = "", currentUser, onEmailChanged }: { websites: Website[]; demo: boolean; refresh: () => Promise<void>; role?: PanelRole; serverIp?: string; currentUser?: Account | null; onEmailChanged?: (email: string) => void }) {
  const isAdmin = role === "super_admin"; // panel hostname/SSL endpoints are admin-only
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, run } = useRunner(demo, setMsg);
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [newEmail, setNewEmail] = useState("");
  const [siteId, setSiteId] = useState("");
  const [php, setPhp] = useState({ memory_mb: "256", upload_mb: "64", max_execution_seconds: "120", phpinfo: false });
  const [logType, setLogType] = useState("error");
  const [logText, setLogText] = useState("");
  const [usage, setUsage] = useState("");
  const site = websites.find((w) => w.id === siteId) ?? websites[0];

  useEffect(() => {
    if (site) setPhp({
      memory_mb: String(site.php_memory_mb || 256),
      upload_mb: String(site.php_upload_mb || 64),
      max_execution_seconds: String(site.php_max_execution_seconds || 120),
      phpinfo: !!site.phpinfo,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site?.id]);

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-5 lg:col-span-2"><Banner msg={msg} /></div>

      <section className={`${card} p-5`}>
        <h2 className="mb-1 text-[15px] font-bold">Profile / login email</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">
          Signed in as <b>{currentUser?.name || "—"}</b> ({currentUser?.email || "—"}).
          {currentUser?.email?.toLowerCase() === "admin@example.com"
            ? " This is the default admin email — change it to your real email now."
            : " Change it here if needed; use the new email at next sign-in."}
        </p>
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          const value = newEmail.trim().toLowerCase();
          if (!currentUser) { setMsg({ kind: "err", text: "Your account has not loaded yet — reload the panel and try again." }); return; }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || value === "admin@example.com") {
            setMsg({ kind: "err", text: "Enter your real email address (not admin@example.com)." });
            return;
          }
          const res = await run("email", async () => {
            await changeLoginEmail(currentUser.id, value);
            return { message: `Login email changed to ${value}. Use it next time you sign in.` };
          }, `Login email changed to ${value}.`);
          if (res) { onEmailChanged?.(value); setNewEmail(""); }
        }}>
          <label className="block"><span className={labelCls}>New login email</span>
            <input required type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)}
              className={inputCls} placeholder="you@yourdomain.com" autoComplete="email" /></label>
          <button className={btnPrimary} disabled={busy === "email"}>{busy === "email" ? "Saving…" : "Change login email"}</button>
        </form>
      </section>

      <section className={`${card} p-5`}>
        <h2 className="mb-1 text-[15px] font-bold">Change my password</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">Other signed-in sessions will be signed out.</p>
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          if (pw.next !== pw.confirm) { setMsg({ kind: "err", text: "New passwords do not match." }); return; }
          const res = await run("pw", () => api.changePassword(pw.current, pw.next), "Password changed.");
          if (res) setPw({ current: "", next: "", confirm: "" });
        }}>
          <label className="block"><span className={labelCls}>Current password</span>
            <input required type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} className={inputCls} autoComplete="current-password" /></label>
          <label className="block"><span className={labelCls}>New password (min 8 characters)</span>
            <input required type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} className={inputCls} autoComplete="new-password" /></label>
          <label className="block"><span className={labelCls}>Confirm new password</span>
            <input required type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} className={inputCls} autoComplete="new-password" /></label>
          <button className={btnPrimary} disabled={busy === "pw"}>{busy === "pw" ? "Changing…" : "Change password"}</button>
        </form>
      </section>

      {isAdmin && <PanelDomainCard demo={demo} serverIp={serverIp} />}

      <section className={`${card} p-5 lg:col-span-2`}>
        <h2 className="mb-1 text-[15px] font-bold">Website PHP settings, logs &amp; usage</h2>
        <p className="mb-4 text-[12.5px] text-slate-500 dark:text-slate-400">
          Per-website PHP-FPM pool limits. Saving reloads PHP-FPM. Turn phpinfo off after checking.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label><span className={labelCls}>Website</span>
            <select value={site?.id ?? ""} onChange={(e) => setSiteId(e.target.value)} className={inputCls}>
              {websites.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
            </select></label>
          <label><span className={labelCls}>Memory (MB)</span>
            <input type="number" min="32" max="4096" value={php.memory_mb} onChange={(e) => setPhp({ ...php, memory_mb: e.target.value })} className={inputCls} /></label>
          <label><span className={labelCls}>Upload limit (MB)</span>
            <input type="number" min="1" max="1024" value={php.upload_mb} onChange={(e) => setPhp({ ...php, upload_mb: e.target.value })} className={inputCls} /></label>
          <label><span className={labelCls}>Max execution (sec)</span>
            <input type="number" min="5" max="3600" value={php.max_execution_seconds} onChange={(e) => setPhp({ ...php, max_execution_seconds: e.target.value })} className={inputCls} /></label>
          <label className="flex cursor-pointer items-center gap-2.5 self-end rounded-lg bg-sand-100 px-3.5 py-3 text-[13.5px] font-medium dark:bg-white/[.05]">
            <input type="checkbox" checked={php.phpinfo} onChange={(e) => setPhp({ ...php, phpinfo: e.target.checked })} className="h-4 w-4" />
            phpinfo page
          </label>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={btnPrimary} disabled={busy === "php" || !site} onClick={async () => {
            if (!site) return;
            const res = await run("php", () => api.phpSettings(site.id, {
              memory_mb: parseInt(php.memory_mb, 10), upload_mb: parseInt(php.upload_mb, 10),
              max_execution_seconds: parseInt(php.max_execution_seconds, 10), phpinfo: php.phpinfo,
            }), "PHP settings saved.");
            if (res) await refresh().catch(() => undefined);
          }}>{busy === "php" ? "Saving…" : "Save PHP settings"}</button>
          <select value={logType} onChange={(e) => setLogType(e.target.value)} className={`${inputCls} w-[150px]`} aria-label="Log type">
            <option value="error">Error log</option>
            <option value="access">Access log</option>
          </select>
          <button className={btnGhost} disabled={!site} title={!site ? "Disabled: add a website first" : undefined} onClick={async () => {
            if (!site) return;
            if (demo) { setMsg(DEMO_MSG); return; }
            try {
              const r = await api.websiteLogs(site.id, logType);
              setLogText(r.data.lines || "(empty)");
            } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
          }}>View logs</button>
          <button className={btnGhost} disabled={!site} title={!site ? "Disabled: add a website first" : undefined} onClick={async () => {
            if (!site) return;
            if (demo) { setMsg(DEMO_MSG); return; }
            try {
              const r = await api.websiteUsage(site.id);
              setUsage(`${r.data.domain}: disk ${r.data.disk_mb} MB · bandwidth ≈ ${r.data.bandwidth_mb.toFixed(2)} MB · ${r.data.requests} requests. ${r.data.note}`);
            } catch (e) { setMsg({ kind: "err", text: errText(e) }); }
          }}>Check usage</button>
        </div>
        {usage && <p className="mt-4 rounded-xl bg-sand-100 px-4 py-3 text-[13.5px] dark:bg-white/[.05]">{usage}</p>}
        {logText && (
          <pre className="nice-scroll mt-4 max-h-[380px] overflow-auto rounded-xl bg-pine-950 p-4 font-mono text-[12px] leading-relaxed text-emerald-100">{logText}</pre>
        )}
      </section>
    </div>
  );
}
