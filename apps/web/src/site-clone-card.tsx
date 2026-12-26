// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type FormEvent } from "react";
import { Copy, CheckCircle2 } from "lucide-react";
import { apiRequest } from "./api";

type DBOption = { id: string; name: string };

export function SiteCloneCard({
  websiteId,
  domain,
  demo,
  onCloned,
}: {
  websiteId: string;
  domain: string;
  demo?: boolean;
  onCloned?: () => void;
}) {
  const [targetDomain, setTargetDomain] = useState(`staging.${domain}`);
  const [dbs, setDbs] = useState<DBOption[]>([]);
  const [dbId, setDbId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setTargetDomain(`staging.${domain}`);
  }, [domain]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (demo) return;
      try {
        const res = await apiRequest<{ data?: Array<{ id: string; name?: string; fields?: { name?: string } }> }>("/api/v1/databases");
        const list = (res?.data || [])
          .map((d) => ({ id: d.id, name: d.name || d.fields?.name || "" }))
          .filter((d) => d.name);
        if (alive) setDbs(list);
      } catch {
        /* ignore */
      }
    })();
    return () => { alive = false; };
  }, [demo]);

  const onClone = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) { setMsg({ kind: "err", text: "Demo mode — live server required." }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>(
        `/api/v1/websites/${encodeURIComponent(websiteId)}/staging-clone`,
        "POST",
        {
          target_domain: targetDomain.trim().toLowerCase(),
          database_id: dbId,
        },
      );
      setMsg({ kind: "ok", text: res?.message || `Staging site ${targetDomain} created!` });
      onCloned?.();
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to clone website." });
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    "mt-1 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 text-[13px] text-[var(--ds-gray-1000)] focus:border-[var(--ds-gray-1000)] focus:outline-none";

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div>
        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--ds-gray-1000)]">
          <Copy size={15} /> 1-Click Staging / Clone Site
        </h3>
        <p className="mt-1 text-[12px] text-[var(--ds-gray-700)]">
          Duplicate <code className="font-mono">{domain}</code> into a separate staging domain (and optionally clone a MariaDB database) so you can safely test updates before touching production.
        </p>
      </div>

      {msg && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-[12.5px] font-medium ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
              : "border-rose-500/30 bg-rose-500/10 text-rose-500"
          }`}
        >
          {msg.text}
        </div>
      )}

      <form onSubmit={onClone} className="grid gap-3 sm:grid-cols-2 items-end">
        <label className="block text-[12px] font-semibold text-[var(--ds-gray-900)]">
          Staging / Target Domain
          <input
            required
            value={targetDomain}
            onChange={(e) => setTargetDomain(e.target.value)}
            placeholder={`staging.${domain}`}
            className={`${inputCls} font-mono`}
          />
        </label>

        <label className="block text-[12px] font-semibold text-[var(--ds-gray-900)]">
          Also Clone Database (optional)
          <select value={dbId} onChange={(e) => setDbId(e.target.value)} className={inputCls}>
            <option value="">Files only (no database clone)</option>
            {dbs.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </label>

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={busy || !targetDomain.trim()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
          >
            <CheckCircle2 size={13.5} /> {busy ? "Cloning site & files…" : "Create Staging Clone"}
          </button>
        </div>
      </form>
    </section>
  );
}
