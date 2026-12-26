// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type FormEvent } from "react";
import { Code2, ShieldCheck, CheckCircle2 } from "lucide-react";
import { apiRequest } from "./api";

type NginxPresets = {
  block_dotfiles: boolean;
  security_headers: boolean;
  cors_enabled: boolean;
  cors_origin: string;
  client_max_body_mb: number;
  spa_fallback: boolean;
  api_prefix_php: boolean;
  gzip_static: boolean;
};

type NginxRulesResp = {
  data: {
    project_id: string;
    kind: string;
    domain: string;
    presets: NginxPresets;
    raw_nginx: string;
    can_edit_raw: boolean;
    extra_files?: string[];
  };
};

const defaultPresets: NginxPresets = {
  block_dotfiles: false,
  security_headers: false,
  cors_enabled: false,
  cors_origin: "*",
  client_max_body_mb: 0,
  spa_fallback: false,
  api_prefix_php: false,
  gzip_static: false,
};

export function NginxRulesPanel({
  projectId,
  domain,
  kind,
  demo,
}: {
  projectId: string;
  domain: string;
  kind: "app" | "php";
  demo?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [presets, setPresets] = useState<NginxPresets>(defaultPresets);
  const [rawNginx, setRawNginx] = useState("");
  const [canEditRaw, setCanEditRaw] = useState(false);
  const [extraFiles, setExtraFiles] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (demo) {
        setLoading(false);
        return;
      }
      try {
        const res = await apiRequest<NginxRulesResp>(`/api/v1/projects/${encodeURIComponent(projectId)}/nginx-rules`);
        if (alive && res?.data) {
          setPresets({ ...defaultPresets, ...(res.data.presets || {}) });
          setRawNginx(res.data.raw_nginx || "");
          setCanEditRaw(Boolean(res.data.can_edit_raw));
          setExtraFiles(Array.isArray(res.data.extra_files) ? res.data.extra_files : []);
        }
      } catch (e) {
        if (alive) setMsg({ kind: "err", text: e instanceof Error ? e.message : "Failed to load Nginx rules." });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [projectId, demo]);

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (demo) {
      setMsg({ kind: "err", text: "Demo mode — live server required." });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const payload: Record<string, unknown> = { presets };
      if (canEditRaw) payload.raw_nginx = rawNginx;
      const res = await apiRequest<{ ok?: boolean; message?: string }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/nginx-rules`,
        "PUT",
        payload,
      );
      setMsg({ kind: "ok", text: res?.message || "Nginx rules validated (nginx -t) and applied!" });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed to apply Nginx rules." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-xl border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold text-[var(--ds-gray-1000)] flex items-center gap-1.5">
              <Code2 size={15} /> Custom Nginx Rules &amp; Presets
            </h3>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-500">
              <ShieldCheck size={11} /> Auto nginx -t Rollback
            </span>
          </div>
          <p className="mt-1 text-[12px] text-[var(--ds-gray-700)]">
            Configure safe Nginx rules for <code className="font-mono">{domain}</code> without SSH. Invalid configs are automatically rolled back before reload.
          </p>
        </div>
      </div>

      {msg && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-[12.5px] font-medium whitespace-pre-wrap ${
            msg.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
              : "border-rose-500/30 bg-rose-500/10 text-rose-500"
          }`}
        >
          {msg.text}
        </div>
      )}

      {loading ? (
        <div className="py-4 text-[12.5px] text-[var(--ds-gray-700)]">Loading Nginx rules…</div>
      ) : (
        <form onSubmit={onSave} className="space-y-4">
          {/* Safe Presets (All Roles) */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
              <input
                type="checkbox"
                checked={presets.block_dotfiles}
                onChange={(e) => setPresets({ ...presets, block_dotfiles: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-emerald-500"
              />
              <span>
                <b className="block text-[var(--ds-gray-1000)]">Block Sensitive Files</b>
                <span className="text-[11.5px] text-[var(--ds-gray-700)]">Deny `.env`, `.git`, `.sql`, `.bak` (HTTP 403)</span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
              <input
                type="checkbox"
                checked={presets.security_headers}
                onChange={(e) => setPresets({ ...presets, security_headers: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-emerald-500"
              />
              <span>
                <b className="block text-[var(--ds-gray-1000)]">Security Headers</b>
                <span className="text-[11.5px] text-[var(--ds-gray-700)]">X-Frame-Options, nosniff, Referrer-Policy</span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
              <input
                type="checkbox"
                checked={presets.gzip_static}
                onChange={(e) => setPresets({ ...presets, gzip_static: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-emerald-500"
              />
              <span>
                <b className="block text-[var(--ds-gray-1000)]">Gzip Compression</b>
                <span className="text-[11.5px] text-[var(--ds-gray-700)]">Compress HTML, CSS, JS, JSON, SVG</span>
              </span>
            </label>

            {kind === "php" && (
              <>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
                  <input
                    type="checkbox"
                    checked={presets.api_prefix_php}
                    onChange={(e) => setPresets({ ...presets, api_prefix_php: e.target.checked })}
                    className="mt-0.5 h-4 w-4 accent-emerald-500"
                  />
                  <span>
                    <b className="block text-[var(--ds-gray-1000)]">PHP /api/ Front Router</b>
                    <span className="text-[11.5px] text-[var(--ds-gray-700)]">Route `/api/*` → `/api/index.php`</span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
                  <input
                    type="checkbox"
                    checked={presets.spa_fallback}
                    onChange={(e) => setPresets({ ...presets, spa_fallback: e.target.checked })}
                    className="mt-0.5 h-4 w-4 accent-emerald-500"
                  />
                  <span>
                    <b className="block text-[var(--ds-gray-1000)]">SPA 404 Fallback</b>
                    <span className="text-[11.5px] text-[var(--ds-gray-700)]">Serve `/index.html` for client-side routes</span>
                  </span>
                </label>
              </>
            )}

            <div className="rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/50 p-3 text-[12.5px]">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={presets.cors_enabled}
                  onChange={(e) => setPresets({ ...presets, cors_enabled: e.target.checked })}
                  className="h-4 w-4 accent-emerald-500"
                />
                <b className="text-[var(--ds-gray-1000)]">Enable CORS Headers</b>
              </label>
              {presets.cors_enabled && (
                <input
                  type="text"
                  value={presets.cors_origin}
                  onChange={(e) => setPresets({ ...presets, cors_origin: e.target.value })}
                  placeholder="* or https://app.example.com"
                  className="mt-2 w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--ds-gray-1000)]"
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-3">
            <label className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-[var(--ds-gray-1000)]">
              <span>Max Upload Body Size (`client_max_body_size`):</span>
              <select
                value={presets.client_max_body_mb}
                onChange={(e) => setPresets({ ...presets, client_max_body_mb: Number(e.target.value) || 0 })}
                className="rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-2.5 py-1 text-[12px] text-[var(--ds-gray-1000)]"
              >
                <option value={0}>Server Default</option>
                <option value={32}>32 MB</option>
                <option value={64}>64 MB</option>
                <option value={128}>128 MB</option>
                <option value={256}>256 MB</option>
                <option value={512}>512 MB</option>
                <option value={1024}>1024 MB (1 GB)</option>
              </select>
            </label>
          </div>

          {/* Super Admin Only: Raw Nginx Directives */}
          {canEditRaw && (
            <div className="space-y-2 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)]/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] font-bold text-[var(--ds-gray-1000)]">
                  Raw Nginx Server-Block Directives <span className="ml-1 rounded bg-[var(--ds-gray-200)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--ds-gray-800)]">Super Admin Only</span>
                </div>
                {extraFiles.length > 0 && (
                  <span className="font-mono text-[11px] text-[var(--ds-gray-700)]">
                    Also loaded: {extraFiles.join(", ")}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--ds-gray-700)]">
                Included inside this site&apos;s <code className="font-mono">server &#123; ... &#125;</code> block via <code className="font-mono">nginx-extras-custom.conf</code>. Tested with <code className="font-mono">nginx -t</code> before reload.
              </p>
              <textarea
                rows={7}
                value={rawNginx}
                onChange={(e) => setRawNginx(e.target.value)}
                spellCheck={false}
                placeholder={"# Example:\n# location /custom/ {\n#     try_files $uri $uri/ /custom/index.php?$query_string;\n# }"}
                className="w-full rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] p-3 font-mono text-[12px] text-[var(--ds-gray-1000)] focus:border-[var(--ds-gray-1000)] focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--ds-gray-1000)] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--ds-background-100)] transition hover:opacity-90 disabled:opacity-50"
            >
              <CheckCircle2 size={13.5} /> {saving ? "Validating (nginx -t)…" : "Validate & Apply Nginx Rules"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
