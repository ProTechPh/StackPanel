// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from "react";
import { Database, FolderSearch, Globe, RefreshCw, PlusCircle } from "lucide-react";
import { apiRequest } from "./api";

type UnmanagedSite = {
  domain: string;
  path: string;
  document_root: string;
  has_nginx_vhost: boolean;
  has_ssl: boolean;
  php_version: string;
  is_wordpress: boolean;
};

type UnmanagedDB = {
  name: string;
  engine: string;
  tables_count: number;
  size_mb: number;
};

type AccountOpt = {
  id: string;
  name: string;
  email: string;
  role: string;
};

export function AdoptExistingCard({ demo }: { demo?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [sites, setSites] = useState<UnmanagedSite[]>([]);
  const [dbs, setDbs] = useState<UnmanagedDB[]>([]);
  const [accounts, setAccounts] = useState<AccountOpt[]>([]);
  const [ownerId, setOwnerId] = useState("");

  const scan = useCallback(async () => {
    if (demo) {
      setLoading(false);
      return;
    }
    setBusy("scan");
    try {
      const res = await apiRequest<{
        data?: { sites?: UnmanagedSite[]; databases?: UnmanagedDB[]; accounts?: AccountOpt[] };
      }>("/api/v1/admin/adopt/scan");
      setSites(res?.data?.sites || []);
      setDbs(res?.data?.databases || []);
      const accts = res?.data?.accounts || [];
      setAccounts(accts);
      if (!ownerId && accts.length > 0) {
        setOwnerId(accts[0].id);
      }
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to scan server." });
    } finally {
      setLoading(false);
      setBusy("");
    }
  }, [demo, ownerId]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const adoptSite = async (site: UnmanagedSite) => {
    setBusy(`site:${site.domain}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/admin/adopt/site", "POST", {
        domain: site.domain,
        owner_id: ownerId,
        php_version: site.php_version,
      });
      setMsg({ kind: "ok", text: res?.message || `Adopted ${site.domain}!` });
      await scan();
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to adopt website." });
    } finally {
      setBusy("");
    }
  };

  const adoptDB = async (db: UnmanagedDB) => {
    setBusy(`db:${db.name}`);
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/admin/adopt/database", "POST", {
        name: db.name,
        owner_id: ownerId,
      });
      setMsg({ kind: "ok", text: res?.message || `Adopted database ${db.name}!` });
      await scan();
    } catch (e) {
      setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to adopt database." });
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)] flex items-center gap-1.5">
              <FolderSearch size={16} /> 1-Click Adopt Existing Sites &amp; Databases
            </h3>
            <span className="rounded bg-[var(--ds-gray-200)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--ds-gray-800)]">
              Super Admin
            </span>
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--ds-gray-800)]">
            Auto-detect websites in <code className="font-mono">/var/www</code> and MariaDB databases not yet registered in StackPanel, then import &amp; assign them to any account without touching files or data.
          </p>
        </div>
        <button
          type="button"
          disabled={busy !== ""}
          onClick={() => void scan()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
        >
          <RefreshCw size={12.5} className={busy === "scan" ? "animate-spin" : ""} />
          {busy === "scan" ? "Scanning…" : "Scan Server"}
        </button>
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

      {accounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-3">
          <span className="text-[12px] font-semibold text-[var(--ds-gray-900)]">Assign adopted items to account:</span>
          <select
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1.5 text-[12.5px] text-[var(--ds-gray-1000)]"
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.email}) · {a.role}
              </option>
            ))}
          </select>
        </div>
      )}

      {loading ? (
        <p className="text-[12.5px] text-[var(--ds-gray-700)]">Scanning server for unmanaged sites and databases…</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Unmanaged Websites */}
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between text-[13px] font-bold text-[var(--ds-gray-1000)]">
              <span className="flex items-center gap-1.5"><Globe size={14} /> Unmanaged Websites ({sites.length})</span>
            </div>
            {sites.length === 0 ? (
              <p className="text-[12px] text-[var(--ds-gray-700)]">All websites in /var/www are already managed by StackPanel.</p>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
                {sites.map((s) => (
                  <div key={s.domain} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="font-mono text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{s.domain}</div>
                      <div className="text-[11px] text-[var(--ds-gray-700)]">
                        PHP {s.php_version} · {s.has_nginx_vhost ? "Nginx vhost found" : "No vhost"}
                        {s.is_wordpress ? " · WordPress" : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => void adoptSite(s)}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--ds-gray-1000)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
                    >
                      <PlusCircle size={12} /> {busy === `site:${s.domain}` ? "Adopting…" : "Adopt"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Unmanaged Databases */}
          <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between text-[13px] font-bold text-[var(--ds-gray-1000)]">
              <span className="flex items-center gap-1.5"><Database size={14} /> Unmanaged MariaDB Databases ({dbs.length})</span>
            </div>
            {dbs.length === 0 ? (
              <p className="text-[12px] text-[var(--ds-gray-700)]">All non-system MariaDB databases are already managed by StackPanel.</p>
            ) : (
              <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)]">
                {dbs.map((d) => (
                  <div key={d.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="font-mono text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">{d.name}</div>
                      <div className="text-[11px] text-[var(--ds-gray-700)]">
                        {d.tables_count} tables · {d.size_mb.toFixed(2)} MB
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => void adoptDB(d)}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--ds-gray-1000)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
                    >
                      <PlusCircle size={12} /> {busy === `db:${d.name}` ? "Adopting…" : "Adopt"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
