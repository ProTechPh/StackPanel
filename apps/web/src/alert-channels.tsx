// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest, type PanelRole } from "./api";

type AlertChannelsView = {
  enabled: boolean;
  telegram_set: boolean;
  telegram_masked: string;
  telegram_chat_id: string;
  discord_set: boolean;
  discord_masked: string;
  notify_attacks: boolean;
  notify_billing: boolean;
  notify_tickets: boolean;
  attack_cooldown_min?: number;
};

export function AlertChannelsCard({ demo, role }: { demo?: boolean; role?: PanelRole }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"" | "save" | "test" | "clear_tg" | "clear_dc">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [view, setView] = useState<AlertChannelsView>({
    enabled: false,
    telegram_set: false,
    telegram_masked: "",
    telegram_chat_id: "",
    discord_set: false,
    discord_masked: "",
    notify_attacks: true,
    notify_billing: true,
    notify_tickets: true,
  });

  const [enabled, setEnabled] = useState(false);
  const [tgToken, setTgToken] = useState("");
  const [tgChatId, setTgChatId] = useState("");
  const [dcWebhook, setDcWebhook] = useState("");
  const [notifyAttacks, setNotifyAttacks] = useState(true);
  const [notifyBilling, setNotifyBilling] = useState(true);
  const [notifyTickets, setNotifyTickets] = useState(true);
  const [attackCooldownMin, setAttackCooldownMin] = useState(60);

  const applyView = (v: AlertChannelsView) => {
    setView(v);
    setEnabled(Boolean(v.enabled));
    setTgChatId(v.telegram_chat_id || "");
    setNotifyAttacks(Boolean(v.notify_attacks));
    setNotifyBilling(Boolean(v.notify_billing));
    setNotifyTickets(Boolean(v.notify_tickets));
    setAttackCooldownMin(v.attack_cooldown_min && v.attack_cooldown_min >= 15 ? v.attack_cooldown_min : 60);
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      if (demo) {
        setLoading(false);
        return;
      }
      try {
        const res = await apiRequest<{ data: AlertChannelsView }>("/api/v1/alerts/channels");
        if (alive && res?.data) applyView(res.data);
      } catch (e) {
        if (alive) setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to load alert settings." });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [demo]);

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) { setMsg({ kind: "err", text: "Demo mode — sign in to a live server to save." }); return; }
    setBusy("save");
    setMsg(null);
    try {
      const payload: Record<string, unknown> = {
        enabled,
        telegram_chat_id: tgChatId.trim(),
        notify_attacks: notifyAttacks,
        notify_billing: notifyBilling,
        notify_tickets: notifyTickets,
        attack_cooldown_min: attackCooldownMin,
      };
      if (tgToken.trim() !== "") payload.telegram_bot_token = tgToken.trim();
      if (dcWebhook.trim() !== "") payload.discord_webhook_url = dcWebhook.trim();

      const res = await apiRequest<{ data: AlertChannelsView }>("/api/v1/alerts/channels", "PUT", payload);
      if (res?.data) applyView(res.data);
      setTgToken("");
      setDcWebhook("");
      setMsg({ kind: "ok", text: "Telegram & Discord alert settings saved." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to save alert settings." });
    } finally {
      setBusy("");
    }
  };

  const onTest = async () => {
    if (demo) { setMsg({ kind: "err", text: "Demo mode — live server required." }); return; }
    setBusy("test");
    setMsg(null);
    try {
      const res = await apiRequest<{ ok?: boolean; message?: string }>("/api/v1/alerts/channels/test", "POST", {});
      setMsg({ kind: "ok", text: res?.message || "Test alert sent! Check your Telegram / Discord." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Test alert failed." });
    } finally {
      setBusy("");
    }
  };

  const onClear = async (channel: "telegram" | "discord") => {
    if (demo) return;
    setBusy(channel === "telegram" ? "clear_tg" : "clear_dc");
    setMsg(null);
    try {
      const res = await apiRequest<{ data: AlertChannelsView }>(
        "/api/v1/alerts/channels",
        "PUT",
        channel === "telegram" ? { clear_telegram: true } : { clear_discord: true },
      );
      if (res?.data) applyView(res.data);
      if (channel === "telegram") setTgToken("");
      else setDcWebhook("");
      setMsg({ kind: "ok", text: `${channel === "telegram" ? "Telegram" : "Discord"} channel removed.` });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to clear channel." });
    } finally {
      setBusy("");
    }
  };

  const roleDesc =
    role === "super_admin"
      ? "Receive real-time server alerts for site attacks, customer/reseller payments, and support tickets."
      : role === "reseller"
        ? "Receive real-time alerts for your customers' site attacks, payment proofs, and support tickets."
        : "Receive real-time alerts for your own websites' attack spikes, payment confirmations, and support replies.";

  const cardCls = "rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5";
  const inputCls =
    "mt-1 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 text-[13px] text-[var(--ds-gray-1000)] placeholder:text-[var(--ds-gray-700)] focus:border-[var(--ds-gray-1000)] focus:outline-none";
  const labelCls = "block text-[12px] font-semibold text-[var(--ds-gray-900)]";
  const btnPrimary =
    "inline-flex items-center justify-center rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-background-100)] transition hover:opacity-90 disabled:opacity-50";
  const btnGhost =
    "inline-flex items-center justify-center rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-gray-1000)] transition hover:bg-[var(--ds-gray-200)] disabled:opacity-50";

  return (
    <section className={cardCls}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
              Telegram &amp; Discord Alerts
            </h3>
            {view.enabled && (view.telegram_set || view.discord_set) ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-500">
                Active
              </span>
            ) : (
              <span className="rounded-full bg-[var(--ds-gray-200)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ds-gray-800)]">
                Inactive
              </span>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--ds-gray-800)]">{roleDesc}</p>
        </div>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-emerald-500"
          />
          Enable Alerts
        </label>
      </div>

      {msg && (
        <div
          className={`mb-4 rounded-lg border px-3.5 py-2.5 text-[12.5px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
              : "border-rose-500/30 bg-rose-500/10 text-rose-500"
          }`}
        >
          {msg.text}
        </div>
      )}

      {loading ? (
        <p className="text-[12.5px] text-[var(--ds-gray-800)]">Loading alert channels…</p>
      ) : (
        <form onSubmit={onSave} className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Telegram */}
            <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-bold text-[var(--ds-gray-1000)]">Telegram Bot</div>
                {view.telegram_set && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold text-emerald-500">Connected</span>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => onClear("telegram")}
                      className="text-[11px] font-semibold text-rose-500 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--ds-gray-800)]">
                Create a bot via <b>@BotFather</b>, start a chat with it (or add to a group), and get your Chat ID via <b>@userinfobot</b>.
              </p>
              <label className={labelCls}>
                Bot Token {view.telegram_masked && <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">(saved: {view.telegram_masked})</span>}
                <input
                  type="password"
                  value={tgToken}
                  onChange={(e) => setTgToken(e.target.value)}
                  className={inputCls}
                  placeholder={view.telegram_set ? "Leave blank to keep existing token" : "123456789:ABCdefGHI..."}
                  autoComplete="off"
                />
              </label>
              <label className={labelCls}>
                Chat ID
                <input
                  type="text"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                  className={inputCls}
                  placeholder="e.g. 123456789 or -1001234567890"
                  autoComplete="off"
                />
              </label>
            </div>

            {/* Discord */}
            <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-bold text-[var(--ds-gray-1000)]">Discord Webhook</div>
                {view.discord_set && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold text-emerald-500">Connected</span>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => onClear("discord")}
                      className="text-[11px] font-semibold text-rose-500 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--ds-gray-800)]">
                In Discord, open <b>Channel Settings → Integrations → Webhooks → New Webhook</b> and paste the URL below.
              </p>
              <label className={labelCls}>
                Webhook URL {view.discord_masked && <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">(saved: {view.discord_masked})</span>}
                <input
                  type="password"
                  value={dcWebhook}
                  onChange={(e) => setDcWebhook(e.target.value)}
                  className={inputCls}
                  placeholder={view.discord_set ? "Leave blank to keep existing webhook" : "https://discord.com/api/webhooks/..."}
                  autoComplete="off"
                />
              </label>
            </div>
          </div>

          {/* Event Toggles */}
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-4">
            <div className="mb-2.5 text-[12.5px] font-bold text-[var(--ds-gray-1000)]">Notify me about</div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={notifyAttacks}
                  onChange={(e) => setNotifyAttacks(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span>
                  <b className="block text-[var(--ds-gray-1000)]">Attack &amp; Traffic Spikes</b>
                  <span className="text-[11.5px] text-[var(--ds-gray-800)]">High-RPS / 429 / 403 spikes (with cooldown gap)</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={notifyBilling}
                  onChange={(e) => setNotifyBilling(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span>
                  <b className="block text-[var(--ds-gray-1000)]">Billing &amp; Payments</b>
                  <span className="text-[11.5px] text-[var(--ds-gray-800)]">New payment proofs, PayMongo paid, approvals</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={notifyTickets}
                  onChange={(e) => setNotifyTickets(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span>
                  <b className="block text-[var(--ds-gray-1000)]">Support Tickets</b>
                  <span className="text-[11.5px] text-[var(--ds-gray-800)]">New tickets &amp; replies</span>
                </span>
              </label>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-3 border-t border-[var(--ds-gray-alpha-200)] pt-3">
              <label className="flex flex-wrap items-center gap-2 text-[12px] font-semibold text-[var(--ds-gray-900)]">
                <span>Attack Alert Gap (Cooldown):</span>
                <select
                  value={attackCooldownMin}
                  onChange={(e) => setAttackCooldownMin(Number(e.target.value) || 60)}
                  className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1 text-[12px] text-[var(--ds-gray-1000)]"
                >
                  <option value={30}>Every 30 minutes</option>
                  <option value={60}>Every 1 hour (Recommended)</option>
                  <option value={180}>Every 3 hours</option>
                  <option value={360}>Every 6 hours</option>
                  <option value={720}>Every 12 hours</option>
                  <option value={1440}>Once per 24 hours</option>
                </select>
              </label>
              <span className="text-[11.5px] text-[var(--ds-gray-700)]">
                Persists even across server restarts so Telegram/Discord won&apos;t get spammed.
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button type="submit" className={btnPrimary} disabled={busy !== ""}>
              {busy === "save" ? "Saving…" : "Save Alert Settings"}
            </button>
            <button
              type="button"
              className={btnGhost}
              disabled={busy !== "" || (!view.telegram_set && !view.discord_set)}
              onClick={onTest}
              title={!view.telegram_set && !view.discord_set ? "Save a Telegram Bot or Discord Webhook first" : "Send a live test notification"}
            >
              {busy === "test" ? "Sending test…" : "Send Test Alert"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
