// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type FormEvent } from "react";
import { Cloud, CloudUpload, CheckCircle2, Plug } from "lucide-react";
import { apiRequest, type Website } from "./api";

type CloudBackupRecord = {
  uploaded_at: string;
  key: string;
  target: string;
  size_bytes: number;
  status: "ok" | "failed";
  error?: string;
};

type CloudBackupView = {
  enabled: boolean;
  provider: "r2" | "s3" | "b2" | "custom";
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key_set: boolean;
  access_key_masked: string;
  secret_key_set: boolean;
  secret_key_masked: string;
  schedule: "off" | "daily" | "weekly";
  include_dbs: boolean;
  last_upload_at?: string;
  last_upload_key?: string;
  last_upload_size?: number;
  last_error?: string;
  history: CloudBackupRecord[];
};

export function CloudBackupCard({ websites, demo }: { websites: Website[]; demo?: boolean }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"" | "save" | "test" | "upload">("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [view, setView] = useState<CloudBackupView | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<"r2" | "s3" | "b2" | "custom">("r2");
  const [endpoint, setEndpoint] = useState("");
  const [region, setRegion] = useState("auto");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("stackpanel");
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [schedule, setSchedule] = useState<"off" | "daily" | "weekly">("off");
  const [includeDBs, setIncludeDBs] = useState(true);
  const [uploadSiteId, setUploadSiteId] = useState("");

  const applyView = (v: CloudBackupView) => {
    setView(v);
    setEnabled(Boolean(v.enabled));
    setProvider(v.provider || "r2");
    setEndpoint(v.endpoint || "");
    setRegion(v.region || "auto");
    setBucket(v.bucket || "");
    setPrefix(v.prefix || "stackpanel");
    setSchedule(v.schedule || "off");
    setIncludeDBs(Boolean(v.include_dbs));
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      if (demo) {
        setLoading(false);
        return;
      }
      try {
        const res = await apiRequest<{ data?: CloudBackupView }>("/api/v1/backups/cloud/config");
        if (alive && res?.data) applyView(res.data);
      } catch {
        /* ignore */
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [demo]);

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) { setMsg({ kind: "err", text: "Demo mode — live server required." }); return; }
    setBusy("save");
    setMsg(null);
    try {
      const payload: Record<string, unknown> = {
        enabled,
        provider,
        endpoint: endpoint.trim(),
        region: region.trim() || "auto",
        bucket: bucket.trim(),
        prefix: prefix.trim(),
        schedule,
        include_dbs: includeDBs,
      };
      if (accessKey.trim()) payload.access_key_id = accessKey.trim();
      if (secretKey.trim()) payload.secret_access_key = secretKey.trim();
      const res = await apiRequest<{ data?: CloudBackupView; message?: string }>("/api/v1/backups/cloud/config", "PUT", payload);
      if (res?.data) applyView(res.data);
      setAccessKey("");
      setSecretKey("");
      setMsg({ kind: "ok", text: res?.message || "Cloud backup settings saved." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to save cloud backup settings." });
    } finally {
      setBusy("");
    }
  };

  const onTest = async () => {
    if (demo) return;
    setBusy("test");
    setMsg(null);
    try {
      const res = await apiRequest<{ message?: string }>("/api/v1/backups/cloud/test", "POST", {});
      setMsg({ kind: "ok", text: res?.message || "Connection succeeded!" });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Connection test failed." });
    } finally {
      setBusy("");
    }
  };

  const onUploadNow = async () => {
    if (demo) return;
    setBusy("upload");
    setMsg(null);
    try {
      const res = await apiRequest<{ data?: CloudBackupView; message?: string }>("/api/v1/backups/cloud/upload-now", "POST", {
        website_id: uploadSiteId,
      });
      if (res?.data) applyView(res.data);
      setMsg({ kind: "ok", text: res?.message || "Backup uploaded to cloud bucket!" });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Cloud upload failed." });
    } finally {
      setBusy("");
    }
  };

  const inputCls =
    "mt-1 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-2 text-[13px] text-[var(--ds-gray-1000)] focus:border-[var(--ds-gray-1000)] focus:outline-none";
  const labelCls = "block text-[12px] font-semibold text-[var(--ds-gray-900)]";
  const configured = Boolean(view?.bucket && view?.endpoint && view?.access_key_set && view?.secret_key_set);

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-tight text-[var(--ds-gray-1000)]">
              <Cloud size={16} /> Off-Site Cloud Backups (Cloudflare R2 / S3)
            </h2>
            {configured && enabled ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-500">
                Connected · {schedule === "off" ? "Manual" : `Auto ${schedule}`}
              </span>
            ) : (
              <span className="rounded-full bg-[var(--ds-gray-200)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ds-gray-800)]">
                Not configured
              </span>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--ds-gray-700)]">
            Automatically archive your websites &amp; MariaDB databases and upload off-site to <b>Cloudflare R2 (Free 10 GB)</b>, AWS S3, or Backblaze B2.
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-emerald-500"
          />
          Enable Cloud Backup
        </label>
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

      {loading ? (
        <p className="text-[12.5px] text-[var(--ds-gray-700)]">Loading cloud backup settings…</p>
      ) : (
        <form onSubmit={onSave} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className={labelCls}>
              Provider
              <select
                value={provider}
                onChange={(e) => {
                  const v = e.target.value as "r2" | "s3" | "b2" | "custom";
                  setProvider(v);
                  if (v === "r2" && !region) setRegion("auto");
                }}
                className={inputCls}
              >
                <option value="r2">Cloudflare R2 (Free 10 GB)</option>
                <option value="s3">AWS S3</option>
                <option value="b2">Backblaze B2 (S3)</option>
                <option value="custom">Custom S3-Compatible</option>
              </select>
            </label>

            <label className={`${labelCls} sm:col-span-2`}>
              S3 Endpoint URL
              <input
                type="url"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder="https://<account_id>.r2.cloudflarestorage.com"
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className={labelCls}>
              Region
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder="auto"
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className={labelCls}>
              Bucket Name
              <input
                type="text"
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                placeholder="stackpanel-backups"
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className={labelCls}>
              Folder Prefix
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="stackpanel"
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className={labelCls}>
              Access Key ID {view?.access_key_masked && <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">({view.access_key_masked})</span>}
              <input
                type="password"
                value={accessKey}
                onChange={(e) => setAccessKey(e.target.value)}
                placeholder={view?.access_key_set ? "Leave blank to keep saved key" : "R2 / S3 Access Key ID"}
                autoComplete="off"
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className={labelCls}>
              Secret Access Key {view?.secret_key_masked && <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">({view.secret_key_masked})</span>}
              <input
                type="password"
                value={secretKey}
                onChange={(e) => setSecretKey(e.target.value)}
                placeholder={view?.secret_key_set ? "Leave blank to keep saved secret" : "R2 / S3 Secret Access Key"}
                autoComplete="off"
                className={`${inputCls} font-mono`}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-3">
            <label className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">
              <span>Auto-Upload Schedule:</span>
              <select
                value={schedule}
                onChange={(e) => setSchedule(e.target.value as "off" | "daily" | "weekly")}
                className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1 text-[12px] text-[var(--ds-gray-1000)]"
              >
                <option value="off">Manual only</option>
                <option value="daily">Daily (every 24h)</option>
                <option value="weekly">Weekly (every 7d)</option>
              </select>
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">
              <input
                type="checkbox"
                checked={includeDBs}
                onChange={(e) => setIncludeDBs(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              Include MariaDB SQL dumps
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={busy !== ""}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-background-100)] hover:opacity-90 disabled:opacity-50"
            >
              <CheckCircle2 size={13.5} /> {busy === "save" ? "Saving…" : "Save Cloud Settings"}
            </button>
            <button
              type="button"
              disabled={busy !== "" || !configured}
              onClick={() => void onTest()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-gray-1000)] hover:bg-[var(--ds-gray-200)] disabled:opacity-50"
            >
              <Plug size={13.5} /> {busy === "test" ? "Testing…" : "Test Connection"}
            </button>
          </div>
        </form>
      )}

      {/* 1-Click Upload Now */}
      {configured && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">Upload Now:</span>
            <select
              value={uploadSiteId}
              onChange={(e) => setUploadSiteId(e.target.value)}
              className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1.5 text-[12.5px] text-[var(--ds-gray-1000)]"
            >
              <option value="">All accessible websites ({websites.length})</option>
              {websites.map((w) => (
                <option key={w.id} value={w.id}>{w.domain}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={busy !== ""}
            onClick={() => void onUploadNow()}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <CloudUpload size={14} /> {busy === "upload" ? "Archiving & Uploading…" : "Backup to Cloud Now"}
          </button>
        </div>
      )}

      {/* Recent Cloud Uploads */}
      {view && view.history && view.history.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[12px] font-bold text-[var(--ds-gray-900)]">Recent Cloud Uploads</div>
          <div className="divide-y divide-[var(--ds-gray-alpha-200)] rounded-lg border border-[var(--ds-gray-alpha-400)]">
            {view.history.slice(0, 6).map((h, idx) => (
              <div key={`${h.uploaded_at}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]">
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-[var(--ds-gray-1000)]">{h.key}</span>
                  {h.error && <div className="text-[11px] text-rose-400">{h.error}</div>}
                </div>
                <div className="flex items-center gap-2 font-mono text-[11.5px]">
                  <span className="text-[var(--ds-gray-700)]">{(h.size_bytes / 1024 / 1024).toFixed(2)} MB</span>
                  <span className={h.status === "ok" ? "text-emerald-500 font-semibold" : "text-rose-400 font-semibold"}>
                    {h.status === "ok" ? "Uploaded" : "Failed"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
