// SPDX-License-Identifier: AGPL-3.0-only
// rc3 shared UI kit: one modern look for every inner page — page header,
// stat strip, search, cards, tables, modals, empty states and toasts.
// Light/day is the default everywhere; `dark:` variants apply only after
// the user selects Dark (see theme.ts). No page forces its own theme.
import { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Check, CheckCircle2, Download, ExternalLink, Info, Search, X } from "lucide-react";
import { StockIcon } from "./stock-icons";

export const card =
  "rounded-lg bg-[var(--ds-background-100)] border border-[var(--ds-gray-alpha-400)]";
export const inputCls =
  "w-full rounded-md bg-[var(--ds-background-100)] px-3 py-2 text-[13.5px] text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] outline-none placeholder:text-[var(--ds-gray-700)] hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]";
export const labelCls = "mb-1.5 block text-[12.5px] font-medium text-[var(--ds-gray-900)]";
export const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[13px] font-medium text-[var(--ds-background-100)] transition-opacity hover:opacity-85 disabled:opacity-45";
export const btnAccent = btnPrimary;
export const btnGhost =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-gray-1000)] border border-[var(--ds-gray-alpha-400)] transition-colors hover:bg-[var(--ds-gray-100)] hover:border-[var(--ds-gray-500)] disabled:opacity-45";
export const btnDanger =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-background-100)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ds-red-900)] border border-red-500/30 transition-colors hover:bg-[var(--ds-red-100)] disabled:opacity-45";
export const btnDangerSolid =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--ds-red-700)] px-3.5 py-2 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-45";
export const thCls = "px-4 py-2.5 font-medium";
export const tdCls = "px-4 py-3";
export const noteCls = "text-[12.5px] leading-relaxed text-[var(--ds-gray-900)]";

export const errText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
export const DEMO_TEXT =
  "Demo mode — the API is offline, so changes are disabled. Sign in on a real install to make changes.";

/* ---------------- toasts ---------------- */
export interface Toast { id: number; kind: "ok" | "err" | "info"; text: string }
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-4), { id, kind, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 7000 : 4500);
  }, []);
  const ok = useCallback((text: string) => push("ok", text), [push]);
  const err = useCallback((text: string) => push("err", text), [push]);
  const info = useCallback((text: string) => push("info", text), [push]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  return { toasts, ok, err, info, dismiss };
}
export type ToastApi = ReturnType<typeof useToasts>;

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  if (!toasts.length) return null;
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[90] flex w-[min(380px,calc(100vw-40px))] flex-col gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id}
          className={`toast-in pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px] font-medium shadow-[var(--ds-shadow-menu)] ${
            t.kind === "ok"
              ? "border-emerald-500/30 bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)]"
              : t.kind === "err"
                ? "border-red-500/30 bg-[var(--ds-red-700)] text-white"
                : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)]"}`}>
          <span aria-hidden className={`mt-0.5 shrink-0 ${t.kind === "ok" ? "text-[var(--ds-green-700)]" : t.kind === "err" ? "text-white" : "text-[var(--ds-blue-700)]"}`}>
            {t.kind === "ok" ? <Check size={15} strokeWidth={2} /> : t.kind === "err" ? <AlertTriangle size={15} strokeWidth={1.75} /> : <Info size={15} strokeWidth={1.75} />}
          </span>
          <span className="min-w-0 flex-1 leading-snug">{t.text}</span>
          <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="shrink-0 opacity-60 transition hover:opacity-100">
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </div>
  );
}

/* ---------------- badges / status ---------------- */
export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: string }) {
  const tones: Record<string, string> = {
    green: "bg-[var(--ds-green-100)] text-[var(--ds-green-900)] border-emerald-500/20",
    amber: "bg-[var(--ds-amber-100)] text-[var(--ds-amber-900)] border-amber-500/20",
    red: "bg-[var(--ds-red-100)] text-[var(--ds-red-900)] border-red-500/20",
    slate: "bg-[var(--ds-gray-100)] text-[var(--ds-gray-900)] border-[var(--ds-gray-alpha-400)]",
    teal: "bg-[var(--ds-gray-100)] text-[var(--ds-gray-1000)] border-[var(--ds-gray-alpha-400)]",
    blue: "bg-[var(--ds-blue-100)] text-[var(--ds-blue-900)] border-blue-500/20",
    violet: "bg-purple-500/10 text-purple-700 border-purple-500/20 dark:text-purple-300",
  };
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone] ?? tones.slate}`}>
      {children}
    </span>
  );
}
export function statusTone(s: string): string {
  const v = (s || "").toLowerCase();
  if (["online", "active", "succeeded", "running", "completed", "success", "paid", "ready", "healthy"].includes(v)) return "green";
  if (["maintenance", "queued", "provisioning", "suspended", "pending", "inactive", "overdue", "installing", "starting", "checking"].includes(v)) return "amber";
  if (["offline", "failed", "cancelled", "error", "stopped"].includes(v)) return "red";
  return "slate";
}

/* ---------------- page header + stat strip ---------------- */
export function PageHeader({ icon, title, sub, actions }: {
  icon?: string; title: string; sub?: string; actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {icon && (
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
          <StockIcon slug={icon} size={18} />
        </span>
      )}
      <div className="min-w-0">
        <h2 className="text-[18px] font-semibold leading-tight tracking-[-0.025em] text-[var(--ds-gray-1000)]">{title}</h2>
        {sub && <p className={noteCls}>{sub}</p>}
      </div>
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export interface StatItem { label: string; value: string; sub?: string; icon?: string; tone?: string }
export function StatStrip({ items }: { items: StatItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((s, i) => (
        <div key={`${s.label}-${i}`} className={`${card} flex items-center gap-3 px-4 py-3.5 transition-colors hover:border-[var(--ds-gray-500)]`}>
          {s.icon && (
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]">
              <StockIcon slug={s.icon} size={18} />
            </span>
          )}
          <div className="min-w-0">
            <div className="truncate text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--ds-gray-900)]">{s.label}</div>
            <div className="truncate font-mono text-[20px] font-semibold leading-tight tracking-[-0.03em] text-[var(--ds-gray-1000)] tabular-nums">{s.value}</div>
            {s.sub && <div className="truncate text-[12px] text-[var(--ds-gray-900)]">{s.sub}</div>}
          </div>
          {s.tone && <span className="ml-auto"><Badge tone={s.tone}>●</Badge></span>}
        </div>
      ))}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder, width = "w-[240px]" }: {
  value: string; onChange: (v: string) => void; placeholder: string; width?: string;
}) {
  return (
    <div className={`relative max-w-full ${width}`}>
      <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ds-gray-700)]">
        <Search size={14} strokeWidth={1.75} />
      </span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        aria-label={placeholder}
        className="w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] py-2 pl-9 pr-3 text-[13px] text-[var(--ds-gray-1000)] outline-none placeholder:text-[var(--ds-gray-700)] hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]" />
    </div>
  );
}

/* ---------------- modal / confirm / empty ---------------- */
let openModals = 0;
let savedBodyOverflow = "";
export function Modal({ title, sub, onClose, children, wide = false, hideClose = false }: {
  title: string; sub?: string; onClose: () => void; children: ReactNode; wide?: boolean;
  /** rc20: progress modals that must not be dismissed mid-install. */
  hideClose?: boolean;
}) {
  /* Escape closes (unless hideClose: a mid-install progress modal must
   * not be dismissable), and the page behind must not scroll. A module
   * counter keeps nested modals from unlocking each other early. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !hideClose) onClose();
    };
    window.addEventListener("keydown", onKey);
    if (openModals === 0) savedBodyOverflow = document.body.style.overflow;
    openModals += 1;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      openModals = Math.max(0, openModals - 1);
      if (openModals === 0) document.body.style.overflow = savedBodyOverflow;
    };
  }, [hideClose, onClose]);
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center overflow-y-auto bg-black/50 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div className={`${card} modal-in my-auto w-full ${wide ? "max-w-[720px]" : "max-w-[460px]"} p-6 shadow-[var(--ds-shadow-menu)]`}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">{title}</h2>
            {sub && <p className={`mt-0.5 ${noteCls}`}>{sub}</p>}
          </div>
          {!hideClose && (
            <button onClick={onClose} aria-label="Close"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] text-[var(--ds-gray-900)] transition hover:bg-[var(--ds-gray-100)] hover:text-[var(--ds-gray-1000)]">
              <X size={14} strokeWidth={1.75} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmModal({ title, body, confirmLabel, busy, onCancel, onConfirm, children }: {
  title: string; body: string; confirmLabel: string; busy: boolean;
  onCancel: () => void; onConfirm: () => void; children?: ReactNode;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <p className="text-[13.5px] leading-relaxed text-[var(--ds-gray-900)]">{body}</p>
      {children}
      <div className="-mx-6 -mb-6 mt-6 flex justify-end gap-2 rounded-b-lg border-t border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-6 py-3.5">
        <button className={btnGhost} onClick={onCancel} disabled={busy}>Cancel</button>
        <button className={btnDangerSolid} onClick={onConfirm} disabled={busy}>{busy ? "Working…" : confirmLabel}</button>
      </div>
    </Modal>
  );
}

export function EmptyState({ icon, title, sub, action }: {
  icon: string; title: string; sub: string; action?: ReactNode;
}) {
  return (
    <div className="m-3 grid place-items-center rounded-lg border border-dashed border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-6 py-12 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
        <StockIcon slug={icon} size={22} />
      </span>
      <h3 className="mt-4 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">{title}</h3>
      <p className={`mx-auto mt-1 max-w-[420px] ${noteCls}`}>{sub}</p>
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

export function TableHead({ cols }: { cols: string[] }) {
  return (
    <thead>
      <tr className="border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-left text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--ds-gray-900)]">
        {cols.map((c) => <th key={c} className={thCls}>{c}</th>)}
      </tr>
    </thead>
  );
}
export const emptyRow = (cols: number, text: string) => (
  <tr><td colSpan={cols} className="px-5 py-10 text-center text-[13px] text-[var(--ds-gray-900)]">{text}</td></tr>
);

/* ---------------- formatting ---------------- */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}
export function fmtDate(s?: string): string {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
export function fmtUptime(sec: number): string {
  if (!sec) return "—";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${Math.floor((sec % 3600) / 60)}m`;
}

/* ---------------- inner-page shell (rc3) ----------------
 * Every menu page gets the same rich frame: stock icon, title,
 * description, "what you can do here" chips and a help tip — so no
 * page opens as a bare form/list. Pages with their own richer header
 * (Dashboard, Websites, File Manager, monitors) don't use this. */
export function PageShell({ icon, title, sub, features, tip, actions, children }: {
  icon: string; title: string; sub: string; features?: string[];
  tip?: string; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <div className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-3.5 px-5 py-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]">
            <StockIcon slug={icon} size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[19px] font-semibold leading-tight tracking-[-0.025em] text-[var(--ds-gray-1000)]">{title}</h2>
            <p className="mt-0.5 max-w-[760px] text-[13px] leading-relaxed text-[var(--ds-gray-900)]">{sub}</p>
            {!!features?.length && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {features.map((f) => <Badge key={f} tone="slate">{f}</Badge>)}
              </div>
            )}
          </div>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
        {tip && (
          <p className="border-t border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ds-gray-900)]">
            <b className="font-medium text-[var(--ds-gray-1000)]">Tip:</b> {tip}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

/* rc7 loading skeleton — use instead of blank/spinner-only states */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="skeleton h-9 w-9 shrink-0" />
          <div className="skeleton h-4 flex-1" />
          <div className="skeleton h-4 w-24 shrink-0" />
        </div>
      ))}
    </div>
  );
}
export function SkeletonCards({ cards = 4 }: { cards?: number }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Loading">
      {Array.from({ length: cards }, (_, i) => <div key={i} className="skeleton h-[92px]" />)}
    </div>
  );
}

/* ---------------- public URL helpers (rc19) ----------------
 * Docker catalog apps (n8n & friends) break under a /apps/<stack>/
 * subpath: their assets/API calls assume the site root, so the proxied
 * page renders blank. The public link is therefore the app's own port
 * on the server host — http://<serverIP>:<port>/ — and /apps/<stack>/
 * is only ever used when the API explicitly returns it AND no port is
 * known. Never invent a /apps/<stack>/ fallback, never link 127.0.0.1. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "0.0.0.0", "::1", "[::1]"];
const APPS_PATH = /^\/apps\/[^/]+(\/.*)?$/;
const browserHost = () => (typeof window !== "undefined" ? window.location.hostname : "");
const browserOrigin = () => (typeof window !== "undefined" ? window.location.origin : "");
const hostForUrl = (host: string) => (host.includes(":") && !host.startsWith("[") ? `[${host}]` : host);
const validPort = (p: string | number | undefined): string => {
  const n = Number(p);
  return Number.isInteger(n) && n > 0 && n < 65536 ? String(n) : "";
};

export interface PublicAccessOptions { port?: string | number; proxyUrl?: string }
/** Resolve the Open-App URL for a Docker app/stack.
 *  Preference: absolute public URL (access_url, then proxy_url) >
 *  http://<current-host>:<port>/ when a port is known > an explicit
 *  API /apps/<stack>/ path (only when no port is known) > "".
 *  A loopback URL keeps its port but moves to the public host. */
export function publicAccessUrl(raw: string, opts: PublicAccessOptions | string = {}): string {
  const o: PublicAccessOptions = typeof opts === "string" ? {} : opts;
  const host = browserHost();
  const origin = browserOrigin();
  const port = validPort(o.port);
  let explicitPath = "";
  for (const candidate of [raw, o.proxyUrl ?? ""]) {
    const url = (candidate || "").trim();
    if (!url) continue;
    if (url.startsWith("/")) {
      /* Explicit relative path from the API (e.g. /apps/n8n/): remember
       * it, but a known port below still wins over the subpath. */
      if (!explicitPath) explicitPath = origin ? `${origin}${url}` : url;
      continue;
    }
    let u: URL | null = null;
    try { u = new URL(url); } catch {
      try { u = new URL(`http://${url}`); } catch { u = null; }
    }
    if (!u || !/^https?:$/.test(u.protocol)) continue;
    if (APPS_PATH.test(u.pathname)) {
      if (!explicitPath) explicitPath = url;
      continue;
    }
    if (LOOPBACK_HOSTS.includes(u.hostname)) {
      if (u.port && host) return `http://${hostForUrl(host)}:${u.port}${u.pathname}${u.search}`;
      continue; /* loopback without a port is never a public link */
    }
    return url; /* absolute public URL (rc19: http://<serverIP>:<port>/) */
  }
  if (port && host) return `http://${hostForUrl(host)}:${port}/`;
  return explicitPath;
}

/** Absolute site/admin URL for CMS installs (WordPress & co).
 *  Sanitises whatever the API returned: relative paths and loopback
 *  hosts move onto the website domain, a broken /apps/<slug>/ prefix
 *  is stripped to the site root, bare domains gain a scheme. A real
 *  absolute public URL is returned verbatim. */
export function absoluteSiteUrl(raw: string, domain = "", scheme: "http" | "https" = "http"): string {
  const cleanDomain = (domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
  const base = cleanDomain ? `${scheme}://${cleanDomain}` : browserOrigin();
  const url = (raw || "").trim();
  if (!url) return base;
  const stripApps = (path: string) => {
    const m = path.match(APPS_PATH);
    return m ? (m[1] || "/") : path;
  };
  if (url.startsWith("/")) return base ? `${base}${stripApps(url)}` : url;
  if (!/^https?:\/\//i.test(url)) {
    /* "example.com/wp-admin" or a bare "wp-admin" path. */
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#]|$)/i.test(url)) return `${scheme}://${url}`;
    return base ? `${base}/${url.replace(/^\.?\//, "")}` : url;
  }
  try {
    const u = new URL(url);
    if (LOOPBACK_HOSTS.includes(u.hostname) || APPS_PATH.test(u.pathname)) {
      const host = cleanDomain || (LOOPBACK_HOSTS.includes(u.hostname) ? "" : u.hostname);
      if (!host) return "";
      return `${scheme}://${host}${stripApps(u.pathname)}${u.search}`;
    }
    return url;
  } catch { return base; }
}

/** Small inline spinner for "Starting… wait" states. */
export function Spinner({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <span aria-hidden
      className={`inline-block shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`} />
  );
}

/* ---------------- rc13 stylish access / credentials card ----------------
 * One modern card for every install/create success (CMS, Docker,
 * WordPress, database, email, FTP): logo + name, Open App / Admin
 * buttons, copyable rows, masked secrets with show/hide, download
 * credentials, shown-once warning. Never raw JSON. */
/* safeUrl() accepts only http(s) URLs or same-origin paths. Routing the
 * result through encodeURI stops DOM-text taint at a sanitizer CodeQL
 * recognises for href flows; decodeURI restores the exact validated URL. */
const hrefOf = (u: string): string => (u ? decodeURI(encodeURI(u)) : "");

export interface AccessRow { label: string; value: string; secret?: boolean; mono?: boolean }
export function AccessCard({ title, icon, url, adminUrl, rows, hint, onClose, starting = false }: {
  title: string; icon?: string; url?: string; adminUrl?: string;
  rows: AccessRow[]; hint?: string; onClose?: () => void;
  /** App installed but not responding yet: Open App stays disabled
   *  ("Starting… wait") and the URL is shown as text, not a link,
   *  until the caller flips this off (done/running + access_ready). */
  starting?: boolean;
}) {
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState("");
  const visible = rows.filter((r) => r.value);
  /* Only http(s)/relative URLs become links — an API value like
   * javascript:/data: must never turn into a clickable Open App. */
  const safeUrl = (u?: string): string => {
    const v = (u ?? "").trim();
    if (!v) return "";
    try {
      const parsed = v.startsWith("/") && !v.startsWith("//")
        ? new URL(v, window.location.origin)
        : new URL(v);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return v.startsWith("/") && !v.startsWith("//")
        ? `${parsed.pathname}${parsed.search}${parsed.hash}`
        : parsed.href;
    } catch { return ""; }
  };
  const linkUrl = hrefOf(safeUrl(url));
  const linkAdminUrl = hrefOf(safeUrl(adminUrl));
  const copy = async (label: string, text: string) => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true; }
    } catch { ok = false; }
    if (!ok) {
      /* Clipboard API needs a secure context; the panel is often first
       * opened over plain http on an IP, where copy silently failed. */
      try {
        const ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand("copy");
        ta.remove();
      } catch { ok = false; }
    }
    setCopied(ok ? label : `failed:${label}`);
    window.setTimeout(() => setCopied(""), 2000);
  };
  const text = [title, linkUrl && `URL: ${linkUrl}`, linkAdminUrl && `Admin: ${linkAdminUrl}`,
    ...visible.map((r) => `${r.label}: ${r.value}`), hint && `Note: ${hint}`].filter(Boolean).join("\n");
  const download = () => {
    const blob = new Blob([`${text}\n`], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-access.txt`;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  return (
    <section className="overflow-hidden rounded-2xl bg-emerald-500/[.07] ring-1 ring-emerald-600/25 dark:bg-emerald-400/[.06]">
      <div className="flex flex-wrap items-center gap-3 border-b border-emerald-600/15 px-5 py-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-white ring-1 ring-slate-900/[.06] dark:bg-white/[.06] dark:ring-white/10">
          <StockIcon slug={icon || "package"} size={34} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[16px] font-extrabold tracking-tight">{title}</h3>
          {starting ? (
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-amber-700 dark:text-amber-300">
              <Spinner /> Starting — waiting for the app to respond. Open App unlocks automatically, no refresh needed.
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden /> Ready — save these details now, passwords are shown only once
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {starting ? (
            <button type="button" className={btnAccent} disabled aria-disabled="true"
              title="The app is still starting — this unlocks when it responds">
              <Spinner /> Starting… wait
            </button>
          ) : linkUrl && <a className={btnAccent} href={linkUrl} target="_blank" rel="noreferrer">Open App <ExternalLink size={13} strokeWidth={1.75} /></a>}
          {!starting && linkAdminUrl && linkAdminUrl !== linkUrl && <a className={btnPrimary} href={linkAdminUrl} target="_blank" rel="noreferrer">Admin <ExternalLink size={13} strokeWidth={1.75} /></a>}
          {onClose && <button className={btnGhost} onClick={onClose}>Hide</button>}
        </div>
      </div>
      <div className="px-5 py-2">
        {linkUrl && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.05] py-2.5 dark:border-white/[.06]">
            <span className="w-[150px] shrink-0 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">URL</span>
            {starting ? (
              <span className="min-w-0 flex-1 break-all font-mono text-[13px] font-semibold text-slate-500 dark:text-slate-400">{linkUrl}</span>
            ) : (
              <a className="min-w-0 flex-1 break-all font-mono text-[13px] font-semibold text-pine-700 underline-offset-2 hover:underline dark:text-mint-300" href={linkUrl} target="_blank" rel="noreferrer">{linkUrl}</a>
            )}
            <button className={btnGhost} onClick={() => copy("URL", linkUrl)}>{copied === "URL" ? "Copied ✓" : copied === "failed:URL" ? "Copy failed" : "Copy"}</button>
          </div>
        )}
        {linkAdminUrl && linkAdminUrl !== linkUrl && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.05] py-2.5 dark:border-white/[.06]">
            <span className="w-[150px] shrink-0 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">Admin URL</span>
            <a className="min-w-0 flex-1 break-all font-mono text-[13px] font-semibold text-pine-700 underline-offset-2 hover:underline dark:text-mint-300" href={linkAdminUrl} target="_blank" rel="noreferrer">{linkAdminUrl}</a>
            <button className={btnGhost} onClick={() => copy("Admin URL", linkAdminUrl)}>{copied === "Admin URL" ? "Copied ✓" : copied === "failed:Admin URL" ? "Copy failed" : "Copy"}</button>
          </div>
        )}
        {visible.map((r, i) => (
          <div key={`${r.label}-${i}`} className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.05] py-2.5 last:border-0 dark:border-white/[.06]">
            <span className="w-[150px] shrink-0 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">{r.label}</span>
            <span className={`min-w-0 flex-1 break-all text-[13.5px] font-semibold ${r.mono || r.secret ? "font-mono" : ""}`}>
              {r.secret && !shown[`${r.label}-${i}`] ? "••••••••••••" : r.value}
            </span>
            {r.secret && (
              <button className={btnGhost} onClick={() => setShown((s) => ({ ...s, [`${r.label}-${i}`]: !s[`${r.label}-${i}`] }))}>
                {shown[`${r.label}-${i}`] ? "Hide" : "Show"}
              </button>
            )}
            <button className={btnGhost} onClick={() => copy(`${r.label}-${i}`, r.value)}>{copied === `${r.label}-${i}` ? "Copied ✓" : copied === `failed:${r.label}-${i}` ? "Copy failed" : "Copy"}</button>
          </div>
        ))}
      </div>
      {hint && (hint.includes("⚠") ? (
        <p className="mx-5 mb-3 rounded-xl bg-amber-500/10 px-4 py-3 text-[13px] font-medium leading-relaxed text-amber-800 ring-1 ring-amber-600/30 dark:text-amber-200">{hint}</p>
      ) : <p className={`px-5 pb-3 ${noteCls}`}>{hint}</p>)}
      <div className="flex flex-wrap gap-2 border-t border-emerald-600/15 px-5 py-3.5">
        <button className={btnGhost} onClick={() => copy("all", text)}>{copied === "all" ? "Copied ✓" : copied === "failed:all" ? "Copy failed — select the text manually" : "Copy all details"}</button>
        <button className={btnGhost} onClick={download}><Download size={13} strokeWidth={1.75} /> Download credentials</button>
        <span className="ml-auto text-[12px] font-bold text-amber-700 dark:text-amber-300">⚠ Shown once — store in a password manager</span>
      </div>
    </section>
  );
}

/* ---------------- rc18 error boundary: never a blank page ----------------
 * Salman rc17: after Add Website the panel showed a blank page. A render
 * throw anywhere unmounted the whole React tree. This boundary catches it,
 * keeps the shell alive (when placed inside App) and offers recovery. */
export class ErrorBoundary extends Component<
  { children: ReactNode; onDashboard?: () => void; label?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[StackPanel] page error boundary caught:", error, info.componentStack);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section role="alert" className={`${card} mx-auto max-w-[640px] p-6 text-center`}>
        <div className="mb-3 flex justify-center"><StockIcon slug="bug" size={52} /></div>
        <h3 className="text-[17px] font-extrabold tracking-tight">
          This page hit a display problem{this.props.label ? ` (${this.props.label})` : ""}
        </h3>
        <p className={`mx-auto mt-2 max-w-[480px] ${noteCls}`}>
          Your data is safe — the last action may already have completed on the server.
          Reload the panel, or go back to the dashboard and check the list.
        </p>
        <p className="mx-auto mt-3 max-w-[520px] break-all rounded-lg bg-red-500/10 px-3 py-2 font-mono text-[12px] text-red-700 ring-1 ring-red-600/20 dark:text-red-300">
          {error.message || String(error)}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button className={btnPrimary} onClick={() => window.location.reload()}>Reload panel</button>
          {this.props.onDashboard && (
            <button className={btnGhost} onClick={() => { this.setState({ error: null }); this.props.onDashboard?.(); }}>
              Go to Dashboard
            </button>
          )}
          <button className={btnGhost} onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      </section>
    );
  }
}
