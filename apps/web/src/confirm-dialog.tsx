// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from "react";
import { AlertTriangle, ShieldAlert, Sparkles } from "lucide-react";
import { btnDanger, btnGhost, btnPrimary } from "./ui";

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface PendingConfirm {
  message: string;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

let listener: ((req: PendingConfirm | null) => void) | null = null;
let queue: PendingConfirm[] = [];
let active: PendingConfirm | null = null;

function inferConfirmMeta(message: string, opts?: ConfirmOptions) {
  const trimmed = message.trim();
  const paragraphs = trimmed.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let title = opts?.title ?? "";
  let body = "";

  if (!title) {
    if (paragraphs.length > 1) {
      title = paragraphs[0];
      body = paragraphs.slice(1).join("\n\n");
    } else {
      const qIdx = trimmed.indexOf("?");
      if (qIdx > 0 && qIdx < trimmed.length - 1 && qIdx <= 90) {
        title = trimmed.slice(0, qIdx + 1).trim();
        body = trimmed.slice(qIdx + 1).trim();
      } else {
        title = "Confirm action";
        body = trimmed;
      }
    }
  } else {
    body = trimmed;
  }

  const lower = trimmed.toLowerCase();
  const inferredDanger =
    opts?.danger ??
    /\b(delete|remove|permanently|stop|disable|disconnect|denying|destroy|wipe|revoke)\b/.test(lower);

  let confirmLabel = opts?.confirmLabel ?? "";
  if (!confirmLabel) {
    if (/\bpermanently delete\b|\bdelete\b/.test(lower)) confirmLabel = "Delete";
    else if (/\bremove\b/.test(lower)) confirmLabel = "Remove";
    else if (/\bdisconnect\b/.test(lower)) confirmLabel = "Disconnect";
    else if (/\bdisable\b/.test(lower)) confirmLabel = "Disable";
    else if (/\bstop\b/.test(lower)) confirmLabel = "Stop";
    else if (/\blog in as\b/.test(lower)) confirmLabel = "Sign in as user";
    else if (/\broll back\b/.test(lower)) confirmLabel = "Roll back";
    else if (/\bupdate\b/.test(lower)) confirmLabel = "Update now";
    else if (/\binstall\b/.test(lower)) confirmLabel = "Install";
    else if (/\bapply\b/.test(lower)) confirmLabel = "Apply";
    else if (/\bswitch\b/.test(lower)) confirmLabel = "Switch";
    else if (/\bregenerate\b|\bgenerate\b/.test(lower)) confirmLabel = "Generate";
    else if (/\bencrypt\b/.test(lower)) confirmLabel = "Encrypt";
    else confirmLabel = "Continue";
  }

  return {
    title,
    body,
    danger: inferredDanger,
    confirmLabel,
    cancelLabel: opts?.cancelLabel ?? "Cancel",
  };
}

function pump() {
  if (active || queue.length === 0) return;
  active = queue.shift() ?? null;
  listener?.(active);
}

/** Styled global replacement for window.confirm(). */
export function confirmDialog(message: string, opts?: ConfirmOptions): Promise<boolean> {
  if (!listener) {
    return Promise.resolve(window.confirm(message));
  }
  const meta = inferConfirmMeta(message, opts);
  return new Promise<boolean>((resolve) => {
    queue.push({ message, ...meta, resolve });
    pump();
  });
}

export function GlobalConfirmHost() {
  const [req, setReq] = useState<PendingConfirm | null>(null);

  useEffect(() => {
    listener = (next) => setReq(next);
    pump();
    return () => {
      listener = null;
    };
  }, []);

  const finish = (ok: boolean) => {
    const cur = active;
    active = null;
    setReq(null);
    cur?.resolve(ok);
    pump();
  };

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      } else if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [req]);

  if (!req) return null;

  const isImpersonate = /\blog in as\b/i.test(req.message);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sp-confirm-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={() => finish(false)}
    >
      <div
        className="w-full max-w-[440px] overflow-hidden rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5">
          <div className="flex items-start gap-3.5">
            <div
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg border ${
                req.danger
                  ? "border-red-500/30 bg-red-500/10 text-red-400"
                  : isImpersonate
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-400"
                    : "border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] text-[var(--ds-gray-1000)]"
              }`}
            >
              {req.danger ? (
                <AlertTriangle size={18} />
              ) : isImpersonate ? (
                <ShieldAlert size={18} />
              ) : (
                <Sparkles size={18} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h3
                id="sp-confirm-title"
                className="text-[15px] font-bold leading-snug tracking-tight text-[var(--ds-gray-1000)]"
              >
                {req.title}
              </h3>
              {req.body && (
                <p className="mt-2 whitespace-pre-line text-[13px] leading-relaxed text-[var(--ds-gray-900)]">
                  {req.body}
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-5 py-3.5">
          <button
            type="button"
            className={btnGhost}
            onClick={() => finish(false)}
          >
            {req.cancelLabel}
          </button>
          <button
            type="button"
            autoFocus
            className={req.danger ? btnDanger : btnPrimary}
            onClick={() => finish(true)}
          >
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
