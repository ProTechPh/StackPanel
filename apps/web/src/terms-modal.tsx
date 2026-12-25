// SPDX-License-Identifier: AGPL-3.0-only
// Terms of Service & Fair Use Policy modal for hosting plans & panel users.

import { Shield, X } from "lucide-react";

export function TermsModal({ open, onClose, brandName = "StackPanel" }: {
  open: boolean;
  onClose: () => void;
  brandName?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Terms of Service and Fair Use Policy"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] text-[var(--ds-gray-1000)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--ds-gray-alpha-400)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]">
              <Shield size={15} />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold">Terms of Service &amp; Fair Use Policy</h2>
              <p className="text-[11.5px] text-[var(--ds-gray-700)]">{brandName} Hosting Platform · Effective 2026</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Terms of Service"
            className="grid h-8 w-8 place-items-center rounded-md border border-[var(--ds-gray-alpha-400)] text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-100)]"
          >
            <X size={14} />
          </button>
        </div>

        <div className="nice-scroll space-y-4 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed text-[var(--ds-gray-900)]">
          <section className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">1. Acceptable Use Policy (AUP)</h3>
            <p>
              Hosted websites, applications, databases, and email accounts must comply with applicable laws. The following are
              strictly prohibited and may result in immediate suspension without refund:
            </p>
            <ul className="list-disc space-y-1 pl-5 text-[12.5px]">
              <li>Cryptocurrency mining, proof-of-work farming, or unauthorized distributed computing.</li>
              <li>Launching DDoS/DoS attacks, port scanning, brute-force attacks, or hosting botnets/malware.</li>
              <li>Phishing pages, credential harvesting, fraud, or unsolicited bulk email (spam).</li>
              <li>Hosting pirated media, public file-sharing/mirror lockers, or open proxies.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">2. Fair Use Policy (Unlimited &amp; Shared Plans)</h3>
            <p>
              Plans marked as <strong>Unlimited</strong> (disk, transfer, websites, or apps) are designed for normal web hosting
              and application workloads — not archival backups, media CDN storage, or abusive resource consumption.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-[12.5px]">
              <li>Every deployed application runs under isolated systemd resource limits (CPU, memory, and process caps) to protect neighboring tenants.</li>
              <li>Excessive HTTP floods or sustained abuse may trigger automated Layer-7 rate limiting (HTTP 429) or temporary throttling.</li>
              <li>Reseller accounts may only assign customer plans within their reseller plan ceiling and customer account limit.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">3. Backups &amp; Data Responsibility</h3>
            <p>
              Manual backups follow your plan&apos;s rolling backup limit (oldest manual backup is replaced once the limit is reached).
              Automated scheduled backups are retained up to your plan&apos;s finite Auto Backup limit (never unlimited). While we provide
              backup tools, customers remain responsible for maintaining off-site copies of critical data.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">4. Billing Grace Period, Suspension &amp; Termination</h3>
            <p>
              Accounts receive a renewal reminder 7 days before their due date and a <strong>3-day grace period</strong> after expiration.
              On <strong>Day 4 overdue</strong>, accounts are automatically suspended (all hosted PHP websites and Apps serve an HTTP 503
              suspended page while files and databases remain intact). Accounts overdue for <strong>30+ days</strong> become eligible for
              permanent termination and data deletion. Settling payment immediately reactivates suspended services.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--ds-gray-1000)]">5. Security, Logs &amp; Privacy</h3>
            <p>
              Application environment variables and external provider tokens are encrypted at rest (AES-256-GCM). Nginx access and
              error logs are processed locally for real-time Traffic Analytics and automated DDoS/attack detection.
            </p>
          </section>
        </div>

        <div className="flex items-center justify-end border-t border-[var(--ds-gray-alpha-400)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center justify-center rounded-md bg-[var(--ds-gray-1000)] px-4 text-[12.5px] font-medium text-[var(--ds-background-100)] transition hover:opacity-85"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
