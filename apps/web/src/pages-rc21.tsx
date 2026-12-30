// SPDX-License-Identifier: AGPL-3.0-only
// rc21/rc22: stylish modern login screens — PanelLogin + WebmailLogin.
//
// Salman (rc21): the panel login page must be more stylish/modern, with a
// clear Webmail Login link on it, and the webmail login page must look
// like a proper hosting-panel login (matching design), not a bare form.
//
// Routing (wired in App.tsx): while unauthenticated, hash #webmail-login
// (or #webmail) shows WebmailLogin; anything else shows PanelLogin.
//
// Backend contracts:
//   POST /api/v1/auth/login            {email,password,totp_code?}
//     -> {token,user}; error code "totp_required" asks for the 2FA code.
//   GET  /api/v1/public/webmail        -> installed/status note (rc21 backend)
//   POST /api/v1/public/webmail/login  {email,password}
//     -> {ok,redirect_url} or an error envelope {error:{message,code}}.
//   GET  /api/v1/branding              -> white-label name / login message.
// Salman rc21: NO forgot-password link and NO 2FA field on the clean
// login page (email + password + Webmail link only). 2FA is enabled
// inside the panel; only after credentials submit, if the account has
// 2FA on, does the next step ask for the code.
//
// rc22 (Salman): NO demo preview on the login page at all — no
// demo section, no demo role buttons. If the API is offline,
// sign-in simply shows an honest connection error.
//
// rc24 (Salman): admin signs in only on HTTPS port 2087, customer /
// reseller only on HTTPS port 2083. PanelLogin reads window.location.port
// to label itself and link to the other port; a backend
// "wrong_panel_port" error is rendered with a clickable link to the
// correct sign-in URL (parsed from the backend message when present).
//
// Light/day theme is the default everywhere (hero included — no mixed
// theme); dark applies to the whole screen only when the user selects it.
// No CDN / external assets: icons come from the self-hosted sprite,
// the logo and small glyphs are handwritten inline SVG.
import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Eye, EyeOff, Moon, Sun } from "lucide-react";
import { api, ApiError, apiRequest, setToken } from "./api";
import { brand, normalizePanelVersion } from "./config/brand";
import { LanguageSelector, useI18n } from "./i18n";
import { StockIcon } from "./stock-icons";
import { Spinner, errText } from "./ui";

/* ===================================================================== */
/* Shared bits                                                           */
/* ===================================================================== */

const REMEMBER_PANEL_KEY = "stackpanel-remember-email";
const REMEMBER_WEBMAIL_KEY = "stackpanel-remember-webmail-email";

function rememberedEmail(key: string): string {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function storeRememberedEmail(key: string, email: string | null) {
  try {
    if (email) localStorage.setItem(key, email);
    else localStorage.removeItem(key);
  } catch { /* private mode: remembering is best-effort, email only */ }
}

/** White-label branding for the login screens (name + login message).
 *  Falls back to the build-time brand when the API is offline; a backend
 *  still reporting the old working name must not resurrect it. */
function useLoginBrand(): { name: string; loginMessage: string; version: string } {
  const [state, setState] = useState({ name: brand.name, loginMessage: "", version: brand.version });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/v1/branding");
        if (!res.ok) return;
        const d = ((await res.json()) as { data?: Record<string, unknown> })?.data ?? {};
        const clean = (v: unknown) => {
          const s = typeof v === "string" ? v.trim() : "";
          return s === "VeloPanel" ? brand.name : s;
        };
        if (cancelled) return;
        setState({
          name: clean(d.logo_text) || clean(d.panel_name) || brand.name,
          loginMessage: typeof d.login_message === "string" ? d.login_message.trim() : "",
          // Same single version source as the panel (API panel_version,
          // validated, brand.version fallback).
          version: normalizePanelVersion(d.panel_version),
        });
      } catch { /* offline/demo: keep build-time brand */ }
    })();
    return () => { cancelled = true; };
  }, []);
  return state;
}

function BrandMark({ name }: { name: string; light?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/favicon.svg" alt="" aria-hidden className="h-8 w-8 shrink-0 rounded-md object-contain" />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[15px] font-semibold tracking-[-0.025em] text-[var(--ds-gray-1000)]">
          {name}
        </span>
        <span className="block text-[9.5px] font-medium uppercase tracking-[.14em] text-[var(--ds-gray-700)]">
          {brand.subtitle}
        </span>
      </span>
    </span>
  );
}

function ThemeToggle({ dark, setDark }: { dark: boolean; setDark: (d: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => setDark(!dark)}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] text-[var(--ds-gray-900)] transition-colors hover:bg-[var(--ds-gray-100)] hover:text-[var(--ds-gray-1000)]"
    >
      {dark ? <Sun size={15} strokeWidth={1.75} aria-hidden /> : <Moon size={15} strokeWidth={1.75} aria-hidden />}
    </button>
  );
}

function EyeIcon({ open }: { open: boolean }) {
  return open ? <Eye size={16} strokeWidth={1.75} aria-hidden /> : <EyeOff size={16} strokeWidth={1.75} aria-hidden />;
}

const fieldCls =
  "h-11 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] pl-10 pr-10 text-[14px] text-[var(--ds-gray-1000)] outline-none placeholder:text-[var(--ds-gray-700)] transition-colors hover:border-[var(--ds-gray-500)] focus:border-[var(--ds-gray-1000)]";
const labelCls = "mb-1.5 block text-[12.5px] font-medium text-[var(--ds-gray-900)]";
const primaryBtnCls =
  "flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[var(--ds-gray-1000)] text-[14px] font-medium text-[var(--ds-background-100)] transition-opacity hover:opacity-85 disabled:opacity-50";
const secondaryBtnCls =
  "flex h-11 w-full items-center justify-center gap-2.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-transparent px-4 text-[14px] font-medium text-[var(--ds-gray-1000)] transition-colors hover:bg-[var(--ds-gray-100)] hover:border-[var(--ds-gray-500)]";

function FieldIcon({ slug }: { slug: string }) {
  return (
    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ds-gray-700)]" aria-hidden>
      <StockIcon slug={slug} size={16} />
    </span>
  );
}

function PasswordField({
  id, label, value, onChange, autoComplete = "current-password", placeholder,
  headerRight, hint,
}: {
  id: string; label: string; value: string; onChange: (v: string) => void;
  autoComplete?: string; placeholder?: string; headerRight?: ReactNode; hint?: ReactNode;
}) {
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const checkCaps = (e: KeyboardEvent<HTMLInputElement>) => {
    try { setCaps(e.getModifierState("CapsLock")); } catch { /* older browser */ }
  };
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-[13px] font-bold text-ink dark:text-slate-200">{label}</label>
        {headerRight}
      </div>
      <div className="relative">
        <FieldIcon slug="locked" />
        <input
          id={id} name={id} type={show ? "text" : "password"} required value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={checkCaps} onKeyUp={checkCaps} onBlur={() => setCaps(false)}
          autoComplete={autoComplete} placeholder={placeholder} className={fieldCls}
        />
        <button
          type="button" onClick={() => setShow((v) => !v)}
          aria-label={show ? "Hide password" : "Show password"}
          aria-pressed={show} title={show ? "Hide password" : "Show password"}
          className="absolute right-1.5 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 transition hover:bg-sand-100 hover:text-ink dark:hover:bg-white/10 dark:hover:text-white"
        >
          <EyeIcon open={show} />
        </button>
      </div>
      {caps && (
        <p className="mt-1.5 text-[12px] font-semibold text-amber-700 dark:text-amber-300">
          Caps Lock is on — passwords are case-sensitive.
        </p>
      )}
      {hint}
    </div>
  );
}

function Alert({ kind, children }: { kind: "err" | "info" | "ok"; children: ReactNode }) {
  const tones = {
    err: "bg-red-500/10 text-red-700 ring-red-600/25 dark:text-red-300",
    info: "bg-teal-500/10 text-teal-800 ring-teal-600/25 dark:text-teal-200",
    ok: "bg-emerald-500/10 text-emerald-800 ring-emerald-600/25 dark:text-emerald-200",
  } as const;
  return (
    <p role={kind === "err" ? "alert" : "status"} className={`rounded-xl px-4 py-3 text-[13px] font-medium leading-relaxed ring-1 ${tones[kind]}`}>
      {children}
    </p>
  );
}

interface HeroFeature { icon: string; title: string; text: string }
interface HeroBadge { icon: string; text: string }

/** Vercel-style centered single-column login shell: top-left logo,
 *  top-right controls, dead-center form column, minimal footer. */
function AuthShell({
  dark, setDark, brandName, version = brand.version, children,
}: {
  dark: boolean; setDark: (d: boolean) => void; variant: "panel" | "webmail";
  brandName: string; version?: string; eyebrow: string; headline: ReactNode; copy: string;
  features: HeroFeature[]; badges: HeroBadge[]; children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)]">
      {/* Top bar — logo on left, language & theme toggle on right */}
      <header className="flex items-center justify-between px-6 py-4">
        <BrandMark name={brandName} />
        <div className="flex items-center gap-2">
          <LanguageSelector compact />
          <ThemeToggle dark={dark} setDark={setDark} />
        </div>
      </header>

      {/* Centered narrow auth column (matches vercel.com/login) */}
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="rise w-full max-w-[360px]">
          {children}
        </div>
      </main>

      {/* Minimal footer */}
      <footer className="px-6 py-5 text-center text-[12px] text-[var(--ds-gray-700)]">
        {brandName} {brand.subtitle} v{version} · AGPL-3.0 open source
      </footer>
    </div>
  );
}

function CardHeader({ title, sub }: { icon: string; title: string; sub: string }) {
  return (
    <div className="mb-2 text-center">
      <h2 className="text-[28px] font-semibold leading-tight tracking-[-0.04em] text-[var(--ds-gray-1000)]">{title}</h2>
      <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ds-gray-900)]">{sub}</p>
    </div>
  );
}

function RememberRow({
  id, checked, onChange, label, children,
}: {
  id: string; checked: boolean; onChange: (v: boolean) => void; label: string; children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--ds-gray-900)]">
        <input
          id={id} type="checkbox" checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="h-4 w-4 shrink-0 accent-[var(--ds-gray-1000)]"
        />
        {label}
      </label>
      {children}
    </div>
  );
}

/* ===================================================================== */
/* Panel login                                                           */
/* ===================================================================== */

/** rc24 port split: admin = 2087, customer/reseller = 2083 (both HTTPS).
 *  Any other port (demo, panel domain on 443, dev server) is "generic":
 *  no role is assumed and both sign-in links are offered. */
const ADMIN_PORT = "2087";
const USER_PORT = "2083";
type PanelPortKind = "admin" | "user" | "generic";

function panelPortKind(): PanelPortKind {
  if (typeof window === "undefined") return "generic";
  if (window.location.port === ADMIN_PORT) return "admin";
  if (window.location.port === USER_PORT) return "user";
  return "generic";
}

/** https://<current hostname>:<port>/ — hostname only, never the path,
 *  query or hash, so the cross-port link lands on that port's login. */
function panelPortUrl(port: string): string {
  if (typeof window === "undefined" || !window.location.hostname) return "";
  const host = window.location.hostname;
  const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `https://${bracketed}:${port}/`;
}

/** Correct sign-in URL for a "wrong_panel_port" error: prefer the URL the
 *  backend put in its message; on a known panel port the account belongs
 *  on the opposite one; on a generic port fall back to the port the
 *  message names. "" if none is known. */
function wrongPortUrl(message: string, kind: PanelPortKind): string {
  const match = message.match(/https?:\/\/[^\s"'<>]+/i);
  if (match) {
    const candidate = match[0].replace(/[).,;:]+$/, "");
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
    } catch { /* fall through to constructing the URL */ }
  }
  if (kind === "admin") return panelPortUrl(USER_PORT);
  if (kind === "user") return panelPortUrl(ADMIN_PORT);
  if (message.includes(ADMIN_PORT)) return panelPortUrl(ADMIN_PORT);
  if (message.includes(USER_PORT)) return panelPortUrl(USER_PORT);
  return "";
}

export function PanelLogin({ dark, setDark, onLogin }: {
  dark: boolean; setDark: (d: boolean) => void;
  onLogin: () => void;
}) {
  const { t } = useI18n();
  const { name: brandName, loginMessage, version: panelVersion } = useLoginBrand();
  const [email, setEmail] = useState(() => rememberedEmail(REMEMBER_PANEL_KEY));
  const [remember, setRemember] = useState(() => rememberedEmail(REMEMBER_PANEL_KEY) !== "");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [forgotStep, setForgotStep] = useState<"none" | "email" | "otp">("none");
  const [resetOtp, setResetOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [error, setError] = useState("");
  /* rc24: account tried the wrong port — keep the backend message plus a
   * clickable correct-port URL instead of a plain error string. */
  const [wrongPort, setWrongPort] = useState<{ message: string; href: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const portKind = panelPortKind();
  const adminUrl = panelPortUrl(ADMIN_PORT);
  const userUrl = panelPortUrl(USER_PORT);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setInfoMsg(""); setWrongPort(null);
    try {
      if (forgotStep === "email") {
        const res = await apiRequest<{ message?: string }>("/api/v1/auth/forgot-password", "POST", {
          email: email.trim(),
        });
        setInfoMsg(res?.message || "A 6-digit verification code has been sent to your email.");
        setForgotStep("otp");
        return;
      }
      if (forgotStep === "otp") {
        if (newPassword.length < 8) {
          setError("New password must be at least 8 characters.");
          return;
        }
        if (newPassword !== confirmPassword) {
          setError("Passwords do not match.");
          return;
        }
        const res = await apiRequest<{ message?: string }>("/api/v1/auth/reset-password", "POST", {
          email: email.trim(),
          otp: resetOtp.trim(),
          new_password: newPassword,
        });
        setForgotStep("none");
        setResetOtp("");
        setNewPassword("");
        setConfirmPassword("");
        setPassword("");
        setInfoMsg(res?.message || "Password updated! Sign in with your new password.");
        return;
      }
      const res = await api.login(email.trim(), password, needsTotp ? totp.trim() : undefined);
      storeRememberedEmail(REMEMBER_PANEL_KEY, remember ? email.trim() : null);
      setToken(res.token);
      onLogin();
    } catch (err) {
      if (err instanceof ApiError && err.code === "wrong_panel_port") {
        const message = errText(err);
        setWrongPort({ message, href: wrongPortUrl(message, portKind) });
      } else if (err instanceof ApiError && err.code === "totp_required") {
        setNeedsTotp(true);
        setError("Enter the 6-digit code from your authenticator app, or a saved recovery code.");
      } else {
        setError(errText(err));
      }
    } finally { setBusy(false); }
  }


  return (
    <AuthShell
      dark={dark} setDark={setDark} variant="panel" brandName={brandName} version={panelVersion}
      eyebrow={portKind === "admin" ? "Admin sign in"
        : portKind === "user" ? "Customer / reseller sign in"
        : "Hosting control panel"}
      headline={<>Your server.<br />One dashboard.<br /><span className="text-white/45">Under your control.</span></>}
      copy={`${brandName} is the open-source hosting control panel — websites, PHP, SSL, databases, email, files, backups and monitoring for your VPS, managed from a single dashboard.`}
      features={[
        { icon: "laptop", title: "Websites, PHP & SSL", text: "Nginx sites, PHP versions and free certificates" },
        { icon: "mailbox", title: "Email & webmail", text: "Mailboxes, DKIM/SPF/DMARC and WebMail" },
        { icon: "database", title: "Files & databases", text: "File manager, MariaDB and phpMyAdmin" },
        { icon: "chart-up", title: "Backups & monitoring", text: "Scheduled backups, cron and service health" },
      ]}
      badges={[
        { icon: "key", text: "Two-factor (2FA) ready" },
        { icon: "locked-key", text: "Argon2id password hashing" },
        { icon: "scroll", text: "AGPL-3.0 open source" },
      ]}
    >
      <CardHeader
        icon="shield"
        title={
          forgotStep === "email"
            ? "Forgot password"
            : forgotStep === "otp"
              ? "Verify email OTP"
              : needsTotp
                ? "Two-factor verification"
                : t("dash.welcomeBack")
        }
        sub={
          forgotStep === "email"
            ? "Enter your account email and we'll send a 6-digit verification code."
            : forgotStep === "otp"
              ? `Enter the 6-digit code sent to ${email.trim()} and choose a new password.`
              : needsTotp
                ? "Your account has 2FA enabled inside the panel. Enter the code to finish signing in."
                : portKind === "admin"
                  ? `Admin sign in — the ${brandName} server admin only, on port ${ADMIN_PORT}.`
                  : portKind === "user"
                    ? `Customer / reseller sign in — your hosting account, on port ${USER_PORT}.`
                    : `Sign in to your ${brandName} panel — admin, reseller or customer.`
        }
      />

      {loginMessage && <div className="mt-5"><Alert kind="info">{loginMessage}</Alert></div>}

      <form onSubmit={submit} className="mt-5 space-y-4">
        {forgotStep === "email" && (
          <div>
            <label htmlFor="forgot-email" className={labelCls}>Account email address</label>
            <div className="relative">
              <FieldIcon slug="email-at" />
              <input
                id="forgot-email" type="email" required autoFocus value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@yourdomain.com"
                autoComplete="email"
                className={fieldCls}
              />
            </div>
          </div>
        )}

        {forgotStep === "otp" && (
          <>
            <div>
              <label htmlFor="reset-otp" className={labelCls}>6-Digit Email OTP</label>
              <div className="relative">
                <FieldIcon slug="key" />
                <input
                  id="reset-otp" type="text" inputMode="numeric" maxLength={6} required autoFocus value={resetOtp}
                  onChange={(e) => setResetOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="123456"
                  autoComplete="one-time-code"
                  className={`${fieldCls} font-mono tracking-[0.25em]`}
                />
              </div>
            </div>
            <PasswordField
              id="reset-new-pw" label="New password" value={newPassword} onChange={setNewPassword}
              placeholder="At least 8 characters"
            />
            <PasswordField
              id="reset-confirm-pw" label="Confirm new password" value={confirmPassword} onChange={setConfirmPassword}
              placeholder="Re-enter your new password"
            />
          </>
        )}

        {forgotStep === "none" && !needsTotp && (<>
        <div>
          <label htmlFor="panel-email" className={labelCls}>Username or email</label>
          <div className="relative">
            <FieldIcon slug="email-at" />
            <input
              id="panel-email" name="email" type="text" required value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={portKind === "user" ? "you@yourdomain.com" : "admin"}
              autoComplete="username" autoFocus={!email}
              className={fieldCls}
            />
          </div>
        </div>

        <PasswordField
          id="panel-password" label="Password" value={password} onChange={setPassword}
          placeholder="Your panel password"
        />

        <div className="flex items-center justify-between gap-2">
          <RememberRow
            id="panel-remember" checked={remember} onChange={setRemember}
            label="Remember me"
          />
          <button
            type="button"
            onClick={() => { setForgotStep("email"); setError(""); setInfoMsg(""); setWrongPort(null); }}
            className="text-[12.5px] font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
          >
            Forgot password?
          </button>
        </div>

        </>)}
        {forgotStep === "none" && needsTotp && (
          <div>
            <label htmlFor="panel-totp" className={labelCls}>Two-factor code</label>
            <div className="relative">
              <FieldIcon slug="key" />
              <input
                id="panel-totp" name="totp" required value={totp} autoFocus
                onChange={(e) => setTotp(e.target.value)}
                placeholder="123456 or recovery code" autoComplete="one-time-code"
                className={`${fieldCls} font-mono tracking-widest`}
              />
            </div>
            <p className="mt-1.5 text-[12px] text-slate-500 dark:text-slate-400">
              From your authenticator app. A saved recovery code works too.
            </p>
          </div>
        )}

        {infoMsg && <Alert kind="info">{infoMsg}</Alert>}
        {error && <Alert kind={needsTotp && error.startsWith("Enter the 6-digit") ? "info" : "err"}>{error}</Alert>}
        {wrongPort && (
          <Alert kind="err">
            <span className="block">
              {wrongPort.href
                ? wrongPort.message.replace(/https?:\/\/[^\s"'<>]+/gi, "")
                    .replace(/\s+/g, " ").replace(/\s*[:\-–—]\s*$/, "").trim()
                  || "This account must sign in on the other panel port."
                : wrongPort.message}
            </span>
            {wrongPort.href && (
              <a href={wrongPort.href}
                className="mt-1.5 inline-block break-all font-extrabold text-pine-800 underline underline-offset-2 hover:text-pine-700 dark:text-mint-400 dark:hover:text-mint-300">
                Sign in here: {wrongPort.href} →
              </a>
            )}
          </Alert>
        )}

        <button type="submit" disabled={busy} className={primaryBtnCls}>
          {busy && <Spinner />}
          {busy
            ? (forgotStep === "email" ? "Sending OTP…" : forgotStep === "otp" ? "Updating password…" : `${t("common.signIn")}…`)
            : forgotStep === "email"
              ? "Send 6-Digit OTP to Email"
              : forgotStep === "otp"
                ? "Verify OTP & Reset Password"
                : needsTotp
                  ? "✓ Verify code & sign in"
                  : t("common.signIn")}
        </button>
        {(needsTotp || forgotStep !== "none") && (
          <button type="button" className="w-full text-center text-[13px] font-bold text-pine-700 hover:underline dark:text-mint-400"
            onClick={() => { setNeedsTotp(false); setForgotStep("none"); setTotp(""); setResetOtp(""); setError(""); setInfoMsg(""); setWrongPort(null); }}>
            ← Back to sign in
          </button>
        )}
      </form>

      <p className="mt-4 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
        {portKind === "admin"
          ? <>Admin only on this port ({ADMIN_PORT}): use the credentials printed by the installer.
              Customer and reseller accounts cannot sign in here.</>
          : portKind === "user"
            ? <>Customers and resellers only on this port ({USER_PORT}): use the email/password
                from your host. The server admin cannot sign in here.</>
            : <>Customers and resellers: use the email/password from your host.
                Admin: the credentials printed by the installer.</>}
      </p>

      {/* rc24: cross-port sign-in link(s) */}
      {portKind === "admin" && userUrl && (
        <p className="mt-3 text-center">
          <a href={userUrl}
            className="inline-block rounded-xl bg-sand-50 px-4 py-2.5 text-[13.5px] font-extrabold text-pine-800 ring-1 ring-pine-700/25 transition hover:bg-mint-400/10 hover:ring-pine-700/45 dark:bg-white/[.04] dark:text-mint-400 dark:ring-mint-400/30 dark:hover:bg-white/[.08]">
            Customer / reseller? Sign in on port {USER_PORT} →
          </a>
        </p>
      )}
      {portKind === "user" && adminUrl && (
        <p className="mt-3 text-center">
          <a href={adminUrl}
            className="inline-block rounded-xl bg-sand-50 px-4 py-2.5 text-[13.5px] font-extrabold text-pine-800 ring-1 ring-pine-700/25 transition hover:bg-mint-400/10 hover:ring-pine-700/45 dark:bg-white/[.04] dark:text-mint-400 dark:ring-mint-400/30 dark:hover:bg-white/[.08]">
            Admin? Sign in on port {ADMIN_PORT} →
          </a>
        </p>
      )}
      {portKind === "generic" && (adminUrl || userUrl) && (
        <p className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-center text-[12.5px] font-bold">
          {adminUrl && (
            <a href={adminUrl} className="text-pine-700 underline-offset-2 hover:underline dark:text-mint-400">
              Admin? Sign in on port {ADMIN_PORT} →
            </a>
          )}
          {userUrl && (
            <a href={userUrl} className="text-pine-700 underline-offset-2 hover:underline dark:text-mint-400">
              Customer / reseller? Sign in on port {USER_PORT} →
            </a>
          )}
        </p>
      )}

      <div className="my-4 flex items-center gap-3" aria-hidden>
        <span className="h-px flex-1 bg-slate-900/[.07] dark:bg-white/10" />
        <span className="text-[11px] font-extrabold uppercase tracking-[.18em] text-slate-400">or</span>
        <span className="h-px flex-1 bg-slate-900/[.07] dark:bg-white/10" />
      </div>

      <a href="#webmail-login" className={secondaryBtnCls}>
        <StockIcon slug="mailbox" size={26} />
        Open WebMail
        <span aria-hidden className="text-[16px] leading-none">→</span>
      </a>
      <p className="mt-2 text-center text-[12px] text-slate-400 dark:text-slate-500">
        Just need your email? Sign in to webmail with your mailbox address — no panel login needed.
      </p>

    </AuthShell>
  );
}

/* ===================================================================== */
/* Webmail login                                                         */
/* ===================================================================== */

type WebmailStatus =
  | { state: "checking"; note: string }
  | { state: "ready" | "not-installed" | "unknown"; note: string };

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const pickStr = (r: Rec, ...keys: string[]): string => {
  for (const k of keys) {
    const v = r[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return "";
};

export function WebmailLogin({ dark, setDark, onBack }: {
  dark: boolean; setDark: (d: boolean) => void; onBack: () => void;
}) {
  const { name: brandName, version: panelVersion } = useLoginBrand();
  const [email, setEmail] = useState(() => rememberedEmail(REMEMBER_WEBMAIL_KEY));
  const [remember, setRemember] = useState(() => rememberedEmail(REMEMBER_WEBMAIL_KEY) !== "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [status, setStatus] = useState<WebmailStatus>({
    state: "checking", note: "Checking webmail status on this server…",
  });

  /* Installed/status note from the rc21 public endpoint. Defensive: the
   * note is advisory only — signing in (or opening WebMail directly)
   * stays available whatever this check says. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/v1/public/webmail", { headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const body = asRec(await res.json().catch(() => ({})));
        const d = { ...body, ...asRec(body.data) };
        const installed = d.installed;
        const statusText = pickStr(d, "status", "state");
        const serverNote = pickStr(d, "note", "message");
        if (cancelled) return;
        if (installed === false || /not.?installed|missing|disabled/i.test(statusText)) {
          setStatus({
            state: "not-installed",
            note: serverNote
              || "Webmail does not look installed on this server yet. Ask the server admin to enable WebMail, or try opening it directly below.",
          });
        } else if (installed === true || /ready|active|installed|online|ok/i.test(statusText)) {
          setStatus({
            state: "ready",
            note: serverNote || "WebMail is installed on this server — sign in with your mailbox below.",
          });
        } else {
          setStatus({
            state: "unknown",
            note: serverNote || "Sign in with your full mailbox address and mailbox password below.",
          });
        }
      } catch {
        if (!cancelled) {
          setStatus({
            state: "unknown",
            note: "Could not check webmail status from the panel API. You can still try signing in here, or open WebMail directly below.",
          });
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || opening) return;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/v1/public/webmail/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const body = asRec(await res.json().catch(() => ({})));
      const data = asRec(body.data);
      const redirect = pickStr(body, "redirect_url") || pickStr(data, "redirect_url");
      if (res.ok && body.ok !== false) {
        storeRememberedEmail(REMEMBER_WEBMAIL_KEY, remember ? email.trim() : null);
        setOpening(true);
        /* Only http(s)/same-origin redirects: a javascript:/data:
         * redirect_url from a compromised/misconfigured backend must
         * never execute in the panel origin. */
        let target = "/webmail/";
        if (redirect) {
          try {
            const parsed = new URL(redirect, window.location.origin);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") target = parsed.href;
          } catch { /* keep /webmail/ */ }
        }
        window.location.href = target;
        return; // keep the button busy while the browser navigates away
      }
      const serverMessage = pickStr(asRec(body.error), "message") || pickStr(body, "message");
      setError(
        serverMessage
        || (res.status === 404 || res.status === 501
          ? "Webmail sign-in is not available on this server yet. Try “Open WebMail” below, or ask your host/admin."
          : res.status === 429
            ? "Too many sign-in attempts — please wait a moment and try again."
            : `Webmail sign-in failed (${res.status}). Check your full mailbox address and password, then try again.`),
      );
    } catch {
      setError("Could not reach the panel API to sign you in to webmail. Check your connection, or use “Open WebMail” below.");
    } finally {
      setBusy(false);
    }
  }

  const domain = email.includes("@") ? email.split("@").pop()?.trim() : "";
  const statusDot = {
    checking: "bg-slate-400", ready: "bg-emerald-500",
    "not-installed": "bg-amber-500", unknown: "bg-slate-400",
  }[status.state];

  return (
    <AuthShell
      dark={dark} setDark={setDark} variant="webmail" brandName={brandName} version={panelVersion}
      eyebrow="WebMail"
      headline={<>Your mail.<br />Anywhere you<br /><span className="text-white/45">sign in.</span></>}
      copy={`Read and send email for your domain from any browser with ${brandName} WebMail — no mail app to install, nothing to configure.`}
      features={[
        { icon: "inbox", title: "Read & reply", text: "Your inbox, folders and attachments in the browser" },
        { icon: "mail-incoming", title: "Send from your domain", text: "Mail goes out as your own mailbox address" },
        { icon: "magnifier", title: "Search your mail", text: "Find old messages across folders in seconds" },
        { icon: "shield", title: "Mailbox password", text: "The same password your mail app uses" },
      ]}
      badges={[
        { icon: "mailbox", text: "WebMail" },
        { icon: "email-at", text: "Full mailbox address" },
        { icon: "locked-key", text: "Same mailbox password" },
      ]}
    >
      <CardHeader
        icon="mailbox"
        title="WebMail Login"
        sub="Sign in to your mailbox to read and send email."
      />

      <p role="status" className="mt-5 flex items-start gap-2.5 rounded-xl bg-sand-50 px-4 py-3 text-[12.5px] font-medium leading-relaxed text-slate-600 ring-1 ring-slate-900/[.06] dark:bg-white/[.04] dark:text-slate-300 dark:ring-white/10">
        <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDot}`} />
        {status.note}
      </p>

      <form onSubmit={submit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="webmail-email" className={labelCls}>Mailbox email address</label>
          <div className="relative">
            <FieldIcon slug="email-at" />
            <input
              id="webmail-email" name="email" type="email" required value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourdomain.com" autoComplete="username" autoFocus={!email}
              className={fieldCls}
            />
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
            Use your <b>full mailbox address</b> (for example you@yourdomain.com) — not just
            the username, and not your panel login unless they are the same address.
            {domain ? (
              <> Domain: <span className="font-bold text-pine-700 dark:text-mint-400">{domain}</span></>
            ) : null}
          </p>
        </div>

        <PasswordField
          id="webmail-password" label="Mailbox password" value={password} onChange={setPassword}
          placeholder="Your mailbox password"
        />


        <RememberRow
          id="webmail-remember" checked={remember} onChange={setRemember}
          label="Remember my mailbox on this device"
        />

        {error && <Alert kind="err">{error}</Alert>}
        {opening && <Alert kind="ok">Signed in — opening your mailbox…</Alert>}

        <button type="submit" disabled={busy || opening} className={primaryBtnCls}>
          {(busy || opening) && <Spinner />}
          {opening ? "Opening your mailbox…" : busy ? "Signing in…" : "Sign in to WebMail"}
        </button>
      </form>

      <div className="my-5 flex items-center gap-3" aria-hidden>
        <span className="h-px flex-1 bg-slate-900/[.07] dark:bg-white/10" />
        <span className="text-[11px] font-extrabold uppercase tracking-[.18em] text-slate-400">or</span>
        <span className="h-px flex-1 bg-slate-900/[.07] dark:bg-white/10" />
      </div>

      <a href="/webmail/" className={secondaryBtnCls}>
        <StockIcon slug="mailbox" size={26} />
        Open WebMail
        <span aria-hidden className="text-[16px] leading-none">→</span>
      </a>
      <p className="mt-2 text-center text-[12px] leading-relaxed text-slate-400 dark:text-slate-500">
        Opens WebMail at /webmail/ — you will sign in there with the same mailbox address and password.
      </p>

      <div className="mt-6 border-t border-slate-900/[.06] pt-5 text-center dark:border-white/10">
        <button
          type="button" onClick={onBack}
          className="inline-flex items-center gap-2 text-[13.5px] font-extrabold text-pine-700 underline-offset-2 transition hover:underline dark:text-mint-400"
        >
          <span aria-hidden>←</span> Back to panel login
        </button>
        <p className="mt-1.5 text-[12px] text-slate-400 dark:text-slate-500">
          For websites, domains, databases and server settings.
        </p>
      </div>
    </AuthShell>
  );
}
