// SPDX-License-Identifier: AGPL-3.0-only
// Outbound SMTP Relay (CGNAT-ready email delivery) + External Inbox Guide — Vercel Geist style.
import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Check, ExternalLink, Mail, Send } from "lucide-react";
import { api, type PanelRole, type SMTPRelayConfig } from "./api";
import { Badge, Spinner, btnGhost, btnPrimary, card, errText, inputCls, labelCls, noteCls } from "./ui";

const PRESETS = [
  { id: "brevo", label: "Brevo", note: "300/day free", host: "smtp-relay.brevo.com", port: 587 },
  { id: "resend", label: "Resend", note: "3,000/mo free", host: "smtp.resend.com", port: 587 },
  { id: "ses", label: "Amazon SES", note: "Low cost", host: "email-smtp.us-east-1.amazonaws.com", port: 587 },
  { id: "gmail", label: "Gmail App PW", note: "500/day free", host: "smtp.gmail.com", port: 587 },
] as const;

export function CgnatEmailBanner({
  demo,
  go,
}: {
  demo: boolean;
  go: (page: string) => void;
}) {
  const [ip, setIp] = useState("");

  useEffect(() => {
    if (demo) return;
    let alive = true;
    api
      .smtpRelay()
      .then((r) => {
        if (!alive || !r.data?.is_private_ip || r.data.enabled) return;
        setIp(r.data.server_ip);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [demo]);

  if (!ip) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-start gap-3 rounded-lg border border-amber-500/30 bg-[var(--ds-amber-100)] px-4 py-3 text-[13px] text-[var(--ds-amber-900)]"
    >
      <AlertTriangle size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          Private / CGNAT IP detected ({ip}) — direct SMTP port 25 is blocked by ISPs
        </p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed opacity-90">
          Configure an <strong>Outbound SMTP Relay</strong> (port 587 — Brevo, Resend, SES, or Gmail)
          for website/WordPress emails, and use <strong>Cloudflare Email Routing</strong> or{" "}
          <strong>Zoho Mail Free</strong> for client inboxes.
        </p>
      </div>
      <button type="button" className={btnPrimary} onClick={() => go("email:relay")}>
        Setup SMTP Relay →
      </button>
    </div>
  );
}

export function SmtpRelayPanel({
  demo,
  role,
  go,
}: {
  demo: boolean;
  role: PanelRole;
  go: (page: string) => void;
}) {
  const isAdmin = role === "super_admin";
  const [cfg, setCfg] = useState<SMTPRelayConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("587");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fromAddress, setFromAddress] = useState("");
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (demo) {
      setCfg({
        enabled: false,
        host: "",
        port: 587,
        username: "",
        password_configured: false,
        password_masked: "",
        from_address: "",
        server_ip: "172.29.82.63",
        is_private_ip: true,
      });
      return;
    }
    api
      .smtpRelay()
      .then((r) => {
        const d = r.data;
        setCfg(d);
        setEnabled(d.enabled);
        setHost(d.host);
        setPort(String(d.port || 587));
        setUsername(d.username);
        setFromAddress(d.from_address);
      })
      .catch((e) => setMsg({ kind: "err", text: errText(e) }));
  }, [demo]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) {
      setMsg({ kind: "err", text: "Demo mode — sign in on a real install to save SMTP relay settings." });
      return;
    }
    setBusy("save");
    setMsg(null);
    try {
      const res = await api.updateSMTPRelay({
        enabled,
        host: host.trim().toLowerCase(),
        port: parseInt(port, 10) || 587,
        username: username.trim(),
        ...(password.trim() ? { password: password.trim() } : {}),
        from_address: fromAddress.trim(),
      });
      setCfg(res.data);
      setPassword("");
      setMsg({
        kind: "ok",
        text: res.data.postfix_note || "SMTP relay settings saved.",
      });
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  const sendTest = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setBusy("test");
    setMsg(null);
    try {
      const res = await api.testSMTPRelay(testTo.trim());
      setMsg({
        kind: "ok",
        text: `Test email sent to ${res.data.to} via ${res.data.host}:${res.data.port}. Check your inbox!`,
      });
    } catch (err) {
      setMsg({ kind: "err", text: errText(err) });
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      {msg && (
        <p
          role={msg.kind === "err" ? "alert" : "status"}
          className={`rounded-lg border px-4 py-3 text-[13px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/25 bg-[var(--ds-green-100)] text-[var(--ds-green-900)]"
              : "border-red-500/25 bg-[var(--ds-red-100)] text-[var(--ds-red-900)]"
          }`}
        >
          {msg.text}
        </p>
      )}

      <section className={`${card} space-y-4 p-5`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
                <Mail size={16} strokeWidth={1.75} />
                Outbound SMTP Relay (CGNAT-Ready)
              </h3>
              <Badge tone={cfg?.enabled ? "green" : "slate"}>
                {cfg?.enabled ? `Active · ${cfg.host}:${cfg.port}` : "Not configured"}
              </Badge>
            </div>
            <p className={`mt-1 max-w-[700px] ${noteCls}`}>
              Route outgoing PHP <code>mail()</code>, WordPress, and contact form emails through a
              trusted relay over port <code>587</code> / <code>465</code> — works 100% behind CGNAT
              and avoids Gmail/Outlook spam folders.
            </p>
          </div>
        </div>

        {isAdmin ? (
          <form onSubmit={save} className="space-y-4">
            <div>
              <span className={labelCls}>Quick presets</span>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {PRESETS.map((p) => {
                  const active = host === p.host;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setHost(p.host);
                        setPort(String(p.port));
                        setEnabled(true);
                      }}
                      className={`flex items-center justify-between rounded-md border px-3 py-2 text-left transition-colors ${
                        active
                          ? "border-[var(--ds-gray-1000)] bg-[var(--ds-gray-100)]"
                          : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] hover:border-[var(--ds-gray-500)]"
                      }`}
                    >
                      <span>
                        <span className="block text-[13px] font-semibold text-[var(--ds-gray-1000)]">
                          {p.label}
                        </span>
                        <span className="block text-[11.5px] text-[var(--ds-gray-900)]">{p.note}</span>
                      </span>
                      {active && <Check size={14} strokeWidth={2} />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="sm:col-span-2">
                <span className={labelCls}>SMTP Relay Host</span>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="smtp-relay.brevo.com"
                  className={`${inputCls} font-mono`}
                />
              </label>
              <label>
                <span className={labelCls}>Port</span>
                <select value={port} onChange={(e) => setPort(e.target.value)} className={inputCls}>
                  <option value="587">587 (STARTTLS — recommended)</option>
                  <option value="465">465 (SMTPS / TLS)</option>
                  <option value="2525">2525 (Alternative TLS)</option>
                  <option value="25">25 (Standard SMTP)</option>
                </select>
              </label>
              <label>
                <span className={labelCls}>SMTP Username</span>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="resend or login@domain.com"
                  className={`${inputCls} font-mono`}
                />
              </label>
              <label>
                <span className={labelCls}>
                  SMTP Password / API Key
                  {cfg?.password_configured ? ` (${cfg.password_masked})` : ""}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={cfg?.password_configured ? "Leave blank to keep saved" : "Paste SMTP key"}
                  className={`${inputCls} font-mono`}
                />
              </label>
              <label>
                <span className={labelCls}>Default From address</span>
                <input
                  type="email"
                  value={fromAddress}
                  onChange={(e) => setFromAddress(e.target.value)}
                  placeholder="noreply@yourdomain.com"
                  className={inputCls}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ds-gray-alpha-400)] pt-4">
              <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-[var(--ds-gray-1000)]">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                Enable Postfix outbound SMTP relay
              </label>
              <button type="submit" className={btnPrimary} disabled={busy === "save"}>
                {busy === "save" ? <Spinner /> : null}
                {busy === "save" ? "Saving…" : "Save & apply to Postfix"}
              </button>
            </div>
          </form>
        ) : (
          <p className={noteCls}>
            {cfg?.enabled
              ? `Outbound website emails on this server are routed through ${cfg.host}:${cfg.port}.`
              : "Ask your server administrator to configure an outbound SMTP relay for CGNAT email delivery."}
          </p>
        )}
      </section>

      {isAdmin && cfg?.enabled && (
        <section className={`${card} p-5`}>
          <h3 className="text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
            Send test email
          </h3>
          <p className={`mt-0.5 ${noteCls}`}>
            Verify your SMTP relay credentials directly over port {cfg.port}.
          </p>
          <form onSubmit={sendTest} className="mt-3 flex flex-wrap items-end gap-2">
            <label className="min-w-[240px] flex-1">
              <span className={labelCls}>Recipient email</span>
              <input
                type="email"
                required
                value={testTo}
                onChange={(e) => setTestTo(e.target.value)}
                placeholder="you@gmail.com"
                className={inputCls}
              />
            </label>
            <button type="submit" className={btnPrimary} disabled={busy === "test"}>
              {busy === "test" ? <Spinner /> : <Send size={13} strokeWidth={1.75} />}
              {busy === "test" ? "Sending…" : "Send test"}
            </button>
          </form>
        </section>
      )}

      {/* Free External Client Inboxes Guide */}
      <section className={`${card} space-y-3 p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--ds-gray-1000)]">
              Free Custom-Domain Inboxes (for CGNAT Servers)
            </h3>
            <p className={noteCls}>
              Since inbound port 25 is blocked behind CGNAT, pair your DNS zones (deSEC / Cloudflare)
              with a free external mail host:
            </p>
          </div>
          <button type="button" className={btnGhost} onClick={() => go("dns:records")}>
            Open DNS Records →
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">
                Cloudflare Email Routing
              </span>
              <Badge tone="green">100% Free</Badge>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-900)]">
              Unlimited custom addresses (<code>info@client.com</code>) forwarded straight to Gmail or
              Outlook.
            </p>
            <a
              href="https://dash.cloudflare.com/"
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ds-blue-700)] hover:underline dark:text-[var(--ds-blue-900)]"
            >
              Configure in Cloudflare <ExternalLink size={11} />
            </a>
          </div>
          <div className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">
                Zoho Mail Forever Free
              </span>
              <Badge tone="green">Up to 5 Users</Badge>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--ds-gray-900)]">
              Full custom-domain webmail + mobile app. Add Zoho&apos;s MX, SPF, and DKIM records in
              DNS → Records and sync to deSEC or Cloudflare.
            </p>
            <a
              href="https://www.zoho.com/mail/zohomail-pricing.html"
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ds-blue-700)] hover:underline dark:text-[var(--ds-blue-900)]"
            >
              Open Zoho Mail <ExternalLink size={11} />
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
