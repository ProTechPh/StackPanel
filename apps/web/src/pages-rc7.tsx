// SPDX-License-Identifier: AGPL-3.0-only
// rc7 professional File Manager (cPanel / Plesk / Filebrowser standard):
// left sidebar (websites, shortcuts, bookmarks, trash), toolbar,
// breadcrumb with path editing, recursive search, grid/list, sortable
// columns, multi-select (shift/ctrl), right-click menu, keyboard
// shortcuts, clipboard copy/cut/paste, trash + restore, zip/unzip,
// chmod, upload queue with progress, code editor (line numbers,
// syntax colours, find, Ctrl+S, unsaved warning), image/text preview,
// properties panel and a disk-usage bar. Light/day default; dark only
// when the user selects it.
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type FormEvent, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowUp, FilePlus, FolderPlus, FolderUp, Home, MoreHorizontal,
  Pencil, RefreshCw, Search, Star, Trash2, Upload,
} from "lucide-react";
import {
  api, demoFiles,
  type FileEntry, type FileProperties, type TrashItem, type Website,
} from "./api";
import { StockIcon } from "./stock-icons";
import {
  Badge, ConfirmModal, DEMO_TEXT, EmptyState, Modal, Toasts,
  btnAccent, btnDanger, btnGhost, btnPrimary, card, errText, fmtBytes,
  fmtDate, inputCls, labelCls, noteCls, useToasts,
} from "./ui";

/* ---------------- helpers ---------------- */

const TEXT_EXT = ["php", "html", "htm", "css", "js", "ts", "tsx", "jsx", "json", "txt", "md", "xml", "yml", "yaml", "ini", "conf", "htaccess", "sql", "sh", "py", "rb", "go", "env", "log", "csv", "svg"];
const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"];
const ext = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
const isText = (e: FileEntry) => !e.is_dir && (TEXT_EXT.includes(ext(e.name)) || e.name.startsWith("."));
const isImage = (e: FileEntry) => !e.is_dir && IMAGE_EXT.includes(ext(e.name));
const isZip = (e: FileEntry) => !e.is_dir && ext(e.name) === "zip";
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const joinPath = (dir: string, name: string) => (dir ? (name ? `${dir}/${name}` : dir) : name);

interface UploadEntry { file: File; relDir: string }
interface FsEntry { isFile: boolean; isDirectory: boolean; name: string }
interface FsFileEntry extends FsEntry { file: (ok: (f: File) => void, err?: (e: unknown) => void) => void }
interface FsDirReader { readEntries: (ok: (entries: FsEntry[]) => void, err?: (e: unknown) => void) => void }
interface FsDirEntry extends FsEntry { createReader: () => FsDirReader }

function relDirFromFile(file: File): string {
  const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!rel.includes("/")) return "";
  return rel.slice(0, rel.lastIndexOf("/"));
}

function readAllDirEntries(reader: FsDirReader): Promise<FsEntry[]> {
  return new Promise((resolve, reject) => {
    const out: FsEntry[] = [];
    const next = () => {
      reader.readEntries((batch) => {
        if (!batch.length) { resolve(out); return; }
        out.push(...batch);
        next();
      }, reject);
    };
    next();
  });
}

async function walkFsEntry(entry: FsEntry, parentDir: string, files: UploadEntry[], emptyDirs: string[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FsFileEntry).file(resolve, reject));
    files.push({ file, relDir: parentDir });
    return;
  }
  if (entry.isDirectory) {
    const dirPath = joinPath(parentDir, entry.name);
    const children = await readAllDirEntries((entry as FsDirEntry).createReader());
    if (!children.length) {
      emptyDirs.push(dirPath);
      return;
    }
    for (const child of children) {
      await walkFsEntry(child, dirPath, files, emptyDirs);
    }
  }
}

async function collectDroppedItems(dt: DataTransfer): Promise<{ files: UploadEntry[]; emptyDirs: string[] }> {
  const files: UploadEntry[] = [];
  const emptyDirs: string[] = [];
  // Must grab webkitGetAsEntry() synchronously before any await, because
  // browsers clear DataTransferItemList once the drop event returns.
  const entries: FsEntry[] = [];
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      const getEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry;
      const entry = typeof getEntry === "function" ? getEntry.call(item) : null;
      if (entry) entries.push(entry);
    }
  }
  if (entries.length) {
    for (const entry of entries) {
      await walkFsEntry(entry, "", files, emptyDirs);
    }
    return { files, emptyDirs };
  }
  for (const file of Array.from(dt.files ?? [])) {
    files.push({ file, relDir: relDirFromFile(file) });
  }
  return { files, emptyDirs };
}

function typeLabel(e: FileEntry): string {
  if (e.is_dir) return "Folder";
  const x = ext(e.name);
  const map: Record<string, string> = {
    php: "PHP script", html: "Web page", htm: "Web page", css: "Stylesheet",
    js: "JavaScript", ts: "TypeScript", json: "JSON data", txt: "Text file",
    md: "Markdown", zip: "Zip archive", gz: "Archive", tar: "Archive",
    png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", gif: "GIF image",
    webp: "WebP image", svg: "SVG image", pdf: "PDF document", sql: "SQL dump",
    mp4: "Video", mp3: "Audio", log: "Log file", htaccess: "Apache config",
  };
  return map[x] ?? (x ? `${x.toUpperCase()} file` : "File");
}

function iconFor(e: FileEntry): string {
  if (e.is_dir) return "folder";
  const x = ext(e.name);
  if (x === "php") return "php";
  if (["zip", "gz", "tar", "rar", "7z"].includes(x)) return "package";
  if (IMAGE_EXT.includes(x) || x === "svg") return "palette";
  if (["sql"].includes(x)) return "database";
  if (["mp4", "mov", "webm"].includes(x)) return "desktop";
  if (["mp3", "wav", "ogg"].includes(x)) return "bell";
  if (["html", "htm"].includes(x)) return "globe";
  if (["css", "scss"].includes(x)) return "palette";
  if (["js", "ts", "tsx", "jsx", "py", "rb", "go", "sh"].includes(x)) return "terminal";
  if (["pdf", "doc", "docx"].includes(x)) return "scroll";
  if (["key", "pem", "crt"].includes(x) || e.name.includes("config")) return "flat-key";
  return "page";
}

function modeText(e: FileEntry): string {
  if (e.permissions) return e.permissions;
  if (typeof e.mode === "string") return e.mode;
  if (typeof e.mode === "number") return `0${e.mode.toString(8).padStart(3, "0")}`;
  return "—";
}

/** Tiny syntax colouriser for the editor overlay (strings, comments,
 *  keywords, numbers, HTML tags). Escapes HTML first — display only. */
function highlight(code: string): string {
  const esc = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(
    /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|&lt;!--[\s\S]*?--&gt;)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(function|return|if|else|elseif|foreach|for|while|class|public|private|protected|static|new|echo|require|include|const|let|var|import|from|export|default|async|await|try|catch|throw|switch|case|break|continue|true|false|null|undefined|this|extends|implements|namespace|use|fn|def|print)\b|(&lt;\/?[a-zA-Z][^&]*?&gt;)|\b(\d+(?:\.\d+)?)\b|(\$[a-zA-Z_]\w*)/g,
    (m, comment, str, kw, tag, num, variable) => {
      if (comment) return `<span class="tok-com">${comment}</span>`;
      if (str) return `<span class="tok-str">${str}</span>`;
      if (kw) return `<span class="tok-kw">${kw}</span>`;
      if (tag) return `<span class="tok-tag">${tag}</span>`;
      if (num) return `<span class="tok-num">${num}</span>`;
      if (variable) return `<span class="tok-var">${variable}</span>`;
      return m;
    },
  );
}

type SortKey = "name" | "size" | "type" | "date" | "mode";
type Prompt =
  | { kind: "new-file" } | { kind: "new-folder" }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "zip"; entries: FileEntry[] }
  | { kind: "unzip"; entry: FileEntry }
  | { kind: "chmod"; entry: FileEntry }
  | { kind: "move-to"; entries: FileEntry[] }
  | null;

interface UploadItem { id: number; name: string; pct: number; error?: string }

/* ===================================================================== */

export function FileManagerPage({ websites, demo, initialWebsiteId, go }: {
  websites: Website[]; demo: boolean; initialWebsiteId?: string; go: (page: string) => void;
}) {
  const toast = useToasts();
  const [websiteId, setWebsiteId] = useState(initialWebsiteId || websites[0]?.id || "");
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>(demo ? demoFiles.entries : []);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<"list" | "grid">(() => {
    try { return localStorage.getItem("stack-fm-view") === "grid" ? "grid" : "list"; }
    catch { return "list"; }
  });
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string>("");
  const [clipboard, setClipboard] = useState<{ paths: string[]; mode: "copy" | "cut" } | null>(null);
  const [showHidden, setShowHidden] = useState(true);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<FileEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [trashMode, setTrashMode] = useState(false);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [trashSel, setTrashSel] = useState<Set<string>>(new Set());
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [promptValue, setPromptValue] = useState("");
  const [promptOverwrite, setPromptOverwrite] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; body: string; action: () => Promise<void> } | null>(null);
  const [editing, setEditing] = useState<{ path: string; content: string; original: string } | null>(null);
  const [preview, setPreview] = useState<{ entry: FileEntry; url: string } | null>(null);
  const [props, setProps] = useState<FileProperties | null>(null);
  const [menu, setMenu] = useState<{ entry: FileEntry | null; x: number; y: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [pathEditing, setPathEditing] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  /* Bookmarks are per-website: a path bookmarked on one site must not
   * be offered (and acted on) inside another site. */
  const [bookmarkMap, setBookmarkMap] = useState<Record<string, string[]>>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem("stack-fm-bookmarks-v2") || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string[]>) : {};
    } catch { return {}; }
  });
  const bookmarks = bookmarkMap[websiteId] ?? [];
  const setBookmarks = (next: string[]) =>
    setBookmarkMap((m) => ({ ...m, [websiteId]: next }));
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const uploadSeq = useRef(0);
  const site = websites.find((w) => w.id === websiteId);

  useEffect(() => { try { localStorage.setItem("stack-fm-view", view); } catch { /* ignore */ } }, [view]);
  useEffect(() => { try { localStorage.setItem("stack-fm-bookmarks-v2", JSON.stringify(bookmarkMap)); } catch { /* ignore */ } }, [bookmarkMap]);
  useEffect(() => { if (initialWebsiteId) setWebsiteId(initialWebsiteId); }, [initialWebsiteId]);
  useEffect(() => {
    if (websites.length && !websites.some((w) => w.id === websiteId)) {
      setWebsiteId(websites[0].id);
    }
  }, [websites, websiteId]);

  const loadSeq = useRef(0);
  const load = useCallback(async (target = path, siteId = websiteId) => {
    if (!siteId) return;
    if (demo) { setEntries(demoFiles.entries); return; }
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const r = await api.listFiles(siteId, target);
      if (loadSeq.current !== seq) return; /* a newer navigation won */
      setEntries((r.data.entries ?? []).filter((e) => e.name !== ".stack-trash"));
      setPath(r.data.path === "/" ? "" : r.data.path);
    } catch (e) {
      if (loadSeq.current !== seq) return;
      /* Only clear entries if root load failed (e.g. switched sites);
       * failed subfolder navigation keeps the user safely in their current folder. */
      if (target === "") setEntries([]);
      toast.err(errText(e));
    } finally { if (loadSeq.current === seq) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [websiteId, demo]);

  useEffect(() => {
    setSelected(new Set()); setSearchResults(null); setTrashMode(false); setProps(null);
    setClipboard(null); setEntries(demo ? demoFiles.entries : []); setPath("");
    void load("", websiteId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [websiteId]);

  const loadTrash = useCallback(async () => {
    if (demo) {
      setTrash([{ id: "demo1", name: "old-banner.png", original_path: "uploads/old-banner.png", deleted_at: new Date().toISOString(), size: 48200, is_dir: false }]);
      return;
    }
    try { const r = await api.listTrash(websiteId); const d = r.data as unknown as { items?: TrashItem[]; entries?: TrashItem[] } | TrashItem[]; setTrash(Array.isArray(d) ? d : (d.items ?? d.entries ?? [])); }
    catch (e) { toast.err(errText(e)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [websiteId, demo]);

  function navigate(target: string) {
    setTrashMode(false); setSearchResults(null); setSearchQ("");
    setSelected(new Set()); setProps(null);
    void load(target.replace(/^\/+/, ""));
  }

  const shown = useMemo(() => {
    const base = searchResults ?? entries;
    const list = base.filter((e) => showHidden || !e.name.startsWith("."));
    const dir = sortAsc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      switch (sortKey) {
        case "size": return dir * (a.size - b.size);
        case "date": return dir * String(a.modified_at || a.modified || "").localeCompare(String(b.modified_at || b.modified || ""));
        case "type": return dir * typeLabel(a).localeCompare(typeLabel(b));
        case "mode": return dir * modeText(a).localeCompare(modeText(b));
        default: return dir * a.name.localeCompare(b.name, undefined, { numeric: true });
      }
    });
  }, [entries, searchResults, showHidden, sortKey, sortAsc]);

  const selectedEntries = useMemo(() => shown.filter((e) => selected.has(e.path)), [shown, selected]);
  const totalSize = useMemo(() => entries.reduce((n, e) => n + (e.is_dir ? 0 : e.size), 0), [entries]);

  async function act(key: string, fn: () => Promise<unknown>, okText: string, reload = true): Promise<boolean> {
    if (demo) { toast.err(DEMO_TEXT); return false; }
    setBusy(key);
    try {
      await fn();
      toast.ok(okText);
      if (reload) { setSelected(new Set()); await load(path); }
      return true;
    } catch (e) { toast.err(errText(e)); return false; }
    finally { setBusy(""); }
  }

  function toggleSelect(e: FileEntry, ev: ReactMouseEvent) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (ev.shiftKey && anchor) {
        const idx = shown.map((x) => x.path);
        const [a, b] = [idx.indexOf(anchor), idx.indexOf(e.path)].sort((x, y) => x - y);
        if (!ev.ctrlKey && !ev.metaKey) next.clear();
        for (let i = a; i <= b; i++) next.add(idx[i]);
      } else if (ev.ctrlKey || ev.metaKey) {
        if (next.has(e.path)) next.delete(e.path); else next.add(e.path);
        setAnchor(e.path);
      } else {
        next.clear(); next.add(e.path); setAnchor(e.path);
      }
      return next;
    });
  }

  async function openEntry(e: FileEntry) {
    if (e.is_dir) { navigate(e.path); return; }
    if (isImage(e)) {
      if (demo) { toast.info("Demo mode — image preview needs a real install."); return; }
      try {
        const blob = await api.downloadFile(websiteId, e.path);
        setPreview({ entry: e, url: URL.createObjectURL(blob) });
      } catch (err) { toast.err(errText(err)); }
      return;
    }
    if (isText(e)) {
      if (demo) { setEditing({ path: e.path, content: `<?php\n// Demo file: ${e.name}\n// Sign in on a real install to edit real files.\n`, original: "" }); return; }
      try {
        const r = await api.getFileContent(websiteId, e.path);
        setEditing({ path: e.path, content: r.data.content, original: r.data.content });
      } catch (err) { toast.err(errText(err)); }
      return;
    }
    void download(e);
  }

  async function download(e: FileEntry) {
    if (demo) { toast.err(DEMO_TEXT); return; }
    try {
      const blob = e.is_dir
        ? await api.downloadFolderZip(websiteId, e.path)
        : await api.downloadFile(websiteId, e.path);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = e.is_dir ? `${e.name}.zip` : e.name;
      document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (err) { toast.err(errText(err)); }
  }

  async function uploadEntries(items: UploadEntry[], emptyDirs: string[] = []) {
    if (!items.length && !emptyDirs.length) return;
    if (demo) { toast.err(DEMO_TEXT); return; }

    for (const dir of emptyDirs) {
      try {
        await api.mkdir(websiteId, joinPath(path, dir));
      } catch {
        /* ignore if folder already exists */
      }
    }

    const total = items.length;
    let okCount = 0;
    let failCount = 0;
    const queue = items.map((item) => ({
      ...item,
      id: ++uploadSeq.current,
      label: item.relDir ? `${item.relDir}/${item.file.name}` : item.file.name,
    }));

    setUploads((u) => [...u, ...queue.map((q) => ({ id: q.id, name: q.label, pct: 0 }))]);

    let cursor = 0;
    const concurrency = Math.min(3, queue.length);
    const worker = async () => {
      while (cursor < queue.length) {
        const current = queue[cursor++];
        const destDir = joinPath(path, current.relDir);
        try {
          await api.uploadFileProgress(websiteId, destDir, current.file, (pct) =>
            setUploads((u) => u.map((x) => (x.id === current.id ? { ...x, pct } : x))));
          okCount++;
        } catch (e) {
          failCount++;
          setUploads((u) => u.map((x) => (x.id === current.id ? { ...x, error: errText(e) } : x)));
          if (total <= 3) toast.err(`${current.label}: ${errText(e)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (total === 1 && okCount === 1) {
      toast.ok(`Uploaded ${queue[0].label}`);
    } else if (total > 1) {
      if (failCount === 0) toast.ok(`Uploaded ${okCount} files`);
      else toast.err(`Uploaded ${okCount}/${total} files (${failCount} failed)`);
    } else if (emptyDirs.length > 0) {
      toast.ok(`Created ${emptyDirs.length} folder${emptyDirs.length > 1 ? "s" : ""}`);
    }

    await load(path);
    window.setTimeout(() => setUploads((u) => u.filter((x) => x.error)), 2500);
  }

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files).map((file) => ({ file, relDir: relDirFromFile(file) }));
    await uploadEntries(list);
  }

  async function handleDrop(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragOver(false);
    try {
      const { files, emptyDirs } = await collectDroppedItems(e.dataTransfer);
      await uploadEntries(files, emptyDirs);
    } catch (err) {
      toast.err(errText(err));
    }
  }

  const searchSeq = useRef(0);
  const searchTimer = useRef<number | undefined>(undefined);
  function runSearch(q: string) {
    setSearchQ(q);
    const seq = ++searchSeq.current;
    window.clearTimeout(searchTimer.current);
    if (!q.trim()) { setSearchResults(null); setSearching(false); return; }
    if (demo) {
      setSearchResults(demoFiles.entries.filter((e) => e.name.toLowerCase().includes(q.toLowerCase())));
      return;
    }
    setSearching(true);
    searchTimer.current = window.setTimeout(async () => {
      try {
        const r = await api.searchFiles(websiteId, q.trim(), path);
        if (searchSeq.current !== seq) return; /* stale query */
        const d = r.data as unknown as { entries?: FileEntry[]; results?: FileEntry[] } | FileEntry[];
        setSearchResults(Array.isArray(d) ? d : (d.entries ?? d.results ?? []));
        setSelected(new Set());
      } catch (e) { if (searchSeq.current === seq) toast.err(errText(e)); }
      finally { if (searchSeq.current === seq) setSearching(false); }
    }, 250);
  }

  function copyCut(mode: "copy" | "cut", list = selectedEntries) {
    if (!list.length) return;
    setClipboard({ paths: list.map((e) => e.path), mode });
    toast.info(`${list.length} item${list.length > 1 ? "s" : ""} ${mode === "copy" ? "copied" : "cut"} — open a folder and Paste.`);
  }

  async function paste() {
    if (!clipboard) return;
    const ok = await act("paste",
      () => api.pasteFiles(websiteId, clipboard.paths, path, clipboard.mode, "rename"),
      `Pasted ${clipboard.paths.length} item${clipboard.paths.length > 1 ? "s" : ""} here.`);
    if (ok && clipboard.mode === "cut") setClipboard(null);
  }

  function trashSelected(list = selectedEntries) {
    if (!list.length) return;
    setConfirm({
      title: `Move ${list.length} item${list.length > 1 ? "s" : ""} to Trash?`,
      body: "Items go to Trash and can be restored. Nothing is permanently deleted yet.",
      action: async () => {
        await act("trash", () => api.trashFiles(websiteId, list.map((e) => e.path)),
          `Moved ${list.length} item${list.length > 1 ? "s" : ""} to Trash.`);
        setConfirm(null);
      },
    });
  }

  async function showProps(e: FileEntry) {
    if (demo) {
      setProps({ name: e.name, path: e.path, is_dir: e.is_dir, size: e.size, modified_at: e.modified_at, mode: e.mode, type: typeLabel(e) });
      return;
    }
    try { const r = await api.fileProperties(websiteId, e.path); setProps(r.data); }
    catch (err) { toast.err(errText(err)); }
  }

  async function submitPrompt(ev: FormEvent) {
    ev.preventDefault();
    if (!prompt) return;
    const value = promptValue.trim();
    const close = () => { setPrompt(null); setPromptValue(""); };
    if ((prompt.kind === "new-file" || prompt.kind === "new-folder" || prompt.kind === "rename")
      && (value.includes("/") || value.includes("\\") || value === "." || value === "..")) {
      toast.err("Name only — no slashes or .. (use Move to… to change folder).");
      return;
    }
    if (prompt.kind === "chmod" && !/^0?[0-7]{3}$/.test(value)) {
      toast.err("Permissions must be octal like 0644 or 0755.");
      return;
    }
    if ((prompt.kind === "move-to" || prompt.kind === "unzip") && value.split("/").includes("..")) {
      toast.err("Destination must stay inside this website (no ..).");
      return;
    }
    switch (prompt.kind) {
      case "new-file": {
        if (!value) return;
        const target = joinPath(path, value);
        if (await act("create", () => api.createFile(websiteId, target, ""), `Created ${value}.`)) {
          close();
          setEditing({ path: target, content: "", original: "" });
        }
        break;
      }
      case "new-folder":
        if (value && await act("mkdir", () => api.mkdir(websiteId, joinPath(path, value)), `Folder ${value} created.`)) close();
        break;
      case "rename":
        if (value && await act("rename", () => api.renameFile(websiteId, prompt.entry.path, value), `Renamed to ${value}.`)) close();
        break;
      case "zip":
        if (await act("zip", () => api.zipFiles(websiteId, prompt.entries.map((x) => x.path), value || "archive.zip"), "Archive created.")) close();
        break;
      case "unzip": {
        const dest = value.replace(/^\/+|\/+$/g, "");
        if (await act("unzip", () => api.unzipFile(websiteId, prompt.entry.path, dest, promptOverwrite), `Extracted ${prompt.entry.name}.`)) close();
        break;
      }
      case "chmod":
        if (value && await act("chmod", () => api.chmodFile(websiteId, prompt.entry.path, value), `Permissions set to ${value}.`)) close();
        break;
      case "move-to": {
        const dest = value.replace(/^\/+/, "");
        let okCount = 0;
        for (const e of prompt.entries) {
          if (await act("move", () => api.moveFile(websiteId, e.path, dest), `Moved ${e.name}.`, false)) okCount++;
        }
        if (okCount) { toast.ok(`Moved ${okCount} item${okCount > 1 ? "s" : ""}.`); setSelected(new Set()); await load(path); close(); }
        break;
      }
    }
  }

  function onKeyDown(ev: ReactKeyboardEvent) {
    if (editing || prompt || confirm) return;
    /* Never hijack keys while typing (search box!): Delete/Backspace/
     * Ctrl+A there must edit text, not trash/navigate/select files. */
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA"
      || t.tagName === "SELECT" || t.isContentEditable)) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === "a") { ev.preventDefault(); setSelected(new Set(shown.map((e) => e.path))); }
    else if (mod && ev.key.toLowerCase() === "c") copyCut("copy");
    else if (mod && ev.key.toLowerCase() === "x") copyCut("cut");
    else if (mod && ev.key.toLowerCase() === "v") void paste();
    else if (ev.key === "Delete" && selectedEntries.length) trashSelected();
    else if (ev.key === "F2" && selectedEntries.length === 1) {
      ev.preventDefault();
      setPrompt({ kind: "rename", entry: selectedEntries[0] });
      setPromptValue(selectedEntries[0].name);
    } else if (ev.key === "Enter" && selectedEntries.length === 1) void openEntry(selectedEntries[0]);
    else if (ev.key === "Backspace" && path) { ev.preventDefault(); navigate(parentOf(path)); }
    else if (ev.key === "Escape") { setSelected(new Set()); setMenu(null); }
  }

  const crumbs = path ? path.split("/") : [];
  const toolbarBtn = "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ds-gray-900)] transition hover:bg-[var(--ds-gray-100)] hover:text-[var(--ds-gray-1000)] disabled:opacity-40";
  const sideItem = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-[13px] transition ${active
      ? "bg-[var(--ds-gray-100)] font-medium text-[var(--ds-gray-1000)]"
      : "font-normal text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-alpha-100)] hover:text-[var(--ds-gray-1000)]"}`;

  const menuItems = (e: FileEntry): { label: string; danger?: boolean; run: () => void }[] => [
    { label: e.is_dir ? "Open folder" : isText(e) ? "Edit" : isImage(e) ? "Preview" : "Open", run: () => void openEntry(e) },
    { label: e.is_dir ? "Download as .zip" : "Download", run: () => void download(e) },
    { label: "Copy", run: () => copyCut("copy", [e]) },
    { label: "Cut", run: () => copyCut("cut", [e]) },
    { label: "Rename", run: () => { setPrompt({ kind: "rename", entry: e }); setPromptValue(e.name); } },
    { label: "Move to…", run: () => { setPrompt({ kind: "move-to", entries: [e] }); setPromptValue(path); } },
    { label: "Compress to zip", run: () => { setPrompt({ kind: "zip", entries: [e] }); setPromptValue(`${e.name.replace(/\.[^.]+$/, "")}.zip`); } },
    ...(isZip(e) ? [
      { label: "Extract here", run: () => void act("unzip", () => api.unzipFile(websiteId, e.path, path), `Extracted ${e.name}.`) },
      { label: "Extract to…", run: () => { setPrompt({ kind: "unzip", entry: e }); setPromptValue(path); setPromptOverwrite(false); } },
    ] : []),
    { label: "Permissions (chmod)", run: () => { setPrompt({ kind: "chmod", entry: e }); setPromptValue(modeText(e) === "—" ? "0644" : modeText(e)); } },
    { label: "Bookmark folder", run: () => { if (e.is_dir && !bookmarks.includes(e.path)) setBookmarks([...bookmarks, e.path]); toast.ok("Bookmarked."); } },
    { label: "Properties", run: () => void showProps(e) },
    { label: "Move to Trash", danger: true, run: () => trashSelected([e]) },
  ];

  if (!websites.length && !demo) {
    return (
      <div className={`${card} rise p-8`}>
        <EmptyState icon="folder" title="No website yet"
          sub="Create a website first, then its files will appear here in the File Manager."
          action={<button className={btnPrimary} onClick={() => go("websites:add")}>Create website</button>} />
      </div>
    );
  }

  return (
    <div className="rise" onKeyDown={onKeyDown} tabIndex={0}>
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <StockIcon slug="folder" size={44} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[22px] font-extrabold tracking-tight">File Manager</h2>
          <p className={noteCls}>{site ? `${site.domain} · public_html` : "Website files"} — upload, edit, organise. Delete goes to Trash first.</p>
        </div>
        <button className={btnAccent} onClick={() => fileInput.current?.click()}><Upload size={14} strokeWidth={1.75} /> Upload files</button>
        <button className={btnGhost} onClick={() => folderInput.current?.click()}><FolderUp size={14} strokeWidth={1.75} /> Upload folder</button>
        <button className={btnGhost} onClick={() => { setPrompt({ kind: "new-file" }); setPromptValue(""); }}><FilePlus size={14} strokeWidth={1.75} /> New file</button>
        <button className={btnGhost} onClick={() => { setPrompt({ kind: "new-folder" }); setPromptValue(""); }}><FolderPlus size={14} strokeWidth={1.75} /> New folder</button>
        <input ref={fileInput} type="file" multiple hidden
          onChange={(e) => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ""; }} />
        <input ref={folderInput} type="file" multiple hidden
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ""; }} />
      </div>

      <div className={`${card} overflow-hidden`}>
        <div className="flex min-h-[560px]">
          {/* Sidebar */}
          <aside className="hidden w-[218px] shrink-0 flex-col gap-1 border-r border-slate-900/[.06] bg-sand-50/70 p-3 dark:border-white/10 dark:bg-white/[.02] md:flex">
            <p className="px-2 pb-1 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">Websites</p>
            {websites.map((w) => (
              <button key={w.id} className={sideItem(w.id === websiteId && !trashMode)}
                onClick={() => { setWebsiteId(w.id); }}>
                <StockIcon slug="globe" size={18} />
                <span className="min-w-0 flex-1 truncate">{w.domain}</span>
              </button>
            ))}
            <p className="px-2 pb-1 pt-4 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">Shortcuts</p>
            <button className={sideItem(!trashMode && path === "")} onClick={() => navigate("")}>
              <StockIcon slug="folder-open" size={18} /> Home (public_html)
            </button>
            {(websites.find((w) => w.id === websiteId)?.wordpress || entries.some((e) => e.is_dir && e.name === "wp-content")) && (
              <>
                <button className={sideItem(!trashMode && path === "wp-content")} onClick={() => navigate("wp-content")}>
                  <StockIcon slug="folder" size={18} /> wp-content
                </button>
                <button className={sideItem(!trashMode && path === "wp-content/uploads")} onClick={() => navigate("wp-content/uploads")}>
                  <StockIcon slug="folder" size={18} /> Uploads
                </button>
              </>
            )}
            {bookmarks.map((b) => (
              <div key={b} className="group flex items-center">
                <button className={sideItem(!trashMode && path === b)} onClick={() => navigate(b)}>
                  <StockIcon slug="folder" size={18} />
                  <span className="min-w-0 flex-1 truncate">{b}</span>
                </button>
                <button aria-label={`Remove bookmark ${b}`} title="Remove bookmark"
                  className="px-1 text-slate-400 opacity-0 transition group-hover:opacity-100 hover:text-red-500"
                  onClick={() => setBookmarks(bookmarks.filter((x) => x !== b))}>✕</button>
              </div>
            ))}
            <button className={sideItem(trashMode)} onClick={() => { setTrashMode(true); setTrashSel(new Set()); void loadTrash(); }}>
              <StockIcon slug="data-recovery" size={18} /> Trash
              {trash.length > 0 && <Badge tone="amber">{trash.length}</Badge>}
            </button>
            <div className="mt-auto rounded-xl bg-white p-3 ring-1 ring-slate-900/[.06] dark:bg-white/[.04] dark:ring-white/10">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">Disk used</p>
              <p className="mt-1 text-[15px] font-extrabold">{site ? ((site.disk_mb ?? 0) >= 1024 ? `${((site.disk_mb ?? 0) / 1024).toFixed(2)} GB` : `${site.disk_mb ?? 0} MB`) : fmtBytes(totalSize)}</p>
              {/* No quota is reported for the site here, so no
                  percentage bar — an invented denominator would lie. */}
              <p className="mt-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">{entries.length} items here · {fmtBytes(totalSize)}</p>
            </div>
          </aside>

          {/* Main */}
          <section className="min-w-0 flex-1"
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
            onDrop={(e) => { void handleDrop(e); }}
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              if ((e.target as HTMLElement).closest("[data-fm-entry]")) return;
              e.preventDefault();
              setMenu({ entry: null, x: e.clientX, y: e.clientY });
            }}>
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-900/[.06] px-3 py-2 dark:border-white/10">
              <button className={toolbarBtn} disabled={!path || trashMode} onClick={() => navigate(parentOf(path))} title="Up one folder (Backspace)"><ArrowUp size={13} strokeWidth={1.75} /> Up</button>
              <button className={toolbarBtn} onClick={() => (trashMode ? void loadTrash() : void load(path))} title="Refresh"><RefreshCw size={13} strokeWidth={1.75} /> Refresh</button>
              <span className="mx-1 h-5 w-px bg-slate-900/10 dark:bg-white/15" />
              <button className={toolbarBtn} disabled={!selectedEntries.length} onClick={() => copyCut("copy")}>Copy</button>
              <button className={toolbarBtn} disabled={!selectedEntries.length} onClick={() => copyCut("cut")}>Cut</button>
              <button className={toolbarBtn} disabled={!clipboard || trashMode} onClick={() => void paste()}>
                Paste{clipboard ? ` (${clipboard.paths.length})` : ""}
              </button>
              <button className={toolbarBtn} disabled={selectedEntries.length !== 1}
                onClick={() => { const e = selectedEntries[0]; setPrompt({ kind: "rename", entry: e }); setPromptValue(e.name); }}>Rename</button>
              <button className={toolbarBtn} disabled={selectedEntries.length !== 1}
                onClick={() => void download(selectedEntries[0])}>
                {selectedEntries.length === 1 && selectedEntries[0].is_dir ? "Download .zip" : "Download"}
              </button>
              <button className={toolbarBtn} disabled={!selectedEntries.length}
                onClick={() => { setPrompt({ kind: "zip", entries: selectedEntries }); setPromptValue("archive.zip"); }}>Compress</button>
              <button className={toolbarBtn} disabled={selectedEntries.length !== 1 || !isZip(selectedEntries[0])}
                onClick={() => { setPrompt({ kind: "unzip", entry: selectedEntries[0] }); setPromptValue(path); setPromptOverwrite(false); }}>Extract</button>
              <button className={`${toolbarBtn} !text-red-600 dark:!text-red-300`} disabled={!selectedEntries.length}
                onClick={() => trashSelected()}>Trash</button>
              <div className="ml-auto flex items-center gap-2">
                <label className="hidden items-center gap-1.5 text-[12px] font-semibold text-slate-500 lg:flex">
                  <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} className="accent-teal-600" />
                  Hidden files
                </label>
                <div className="relative">
                  <input value={searchQ} onChange={(e) => runSearch(e.target.value)}
                    placeholder="Search all files…" aria-label="Search files recursively"
                    className="w-[190px] rounded-lg bg-white py-1.5 pl-8 pr-3 text-[13px] ring-1 ring-slate-900/10 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-mint-500 dark:bg-white/[.05] dark:ring-white/15" />
                  <Search size={13} strokeWidth={1.75} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ds-gray-700)]" />
                  {searching && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">…</span>}
                </div>
                <div className="flex overflow-hidden rounded-md border border-[var(--ds-gray-alpha-400)]">
                  {(["list", "grid"] as const).map((v) => (
                    <button key={v} onClick={() => setView(v)} aria-pressed={view === v}
                      className={`px-3 py-1.5 text-[12.5px] font-medium capitalize transition ${view === v ? "bg-[var(--ds-gray-1000)] text-[var(--ds-background-100)]" : "bg-[var(--ds-background-100)] text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-100)] hover:text-[var(--ds-gray-1000)]"}`}>
                      {v === "list" ? "List" : "Grid"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Breadcrumb */}
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-900/[.06] bg-sand-50/60 px-4 py-2 text-[13px] dark:border-white/10 dark:bg-white/[.02]">
              {trashMode ? (
                <span className="inline-flex items-center gap-1.5 font-semibold"><Trash2 size={14} strokeWidth={1.75} /> Trash — restore or delete permanently</span>
              ) : searchResults ? (
                <span className="font-bold">Search results for “{searchQ}” <span className="font-semibold text-slate-500">({searchResults.length} found in all folders)</span>
                  <button className="ml-2 font-bold text-pine-700 hover:underline dark:text-mint-400" onClick={() => { setSearchQ(""); setSearchResults(null); }}>Clear</button>
                </span>
              ) : pathEditing ? (
                <form className="flex flex-1 items-center gap-2" onSubmit={(e) => { e.preventDefault(); setPathEditing(false); navigate(pathDraft); }}>
                  <span className="font-mono text-slate-400">/</span>
                  <input autoFocus value={pathDraft} onChange={(e) => setPathDraft(e.target.value)}
                    className="flex-1 rounded-lg bg-white px-3 py-1.5 font-mono text-[13px] ring-1 ring-slate-900/10 outline-none focus:ring-2 focus:ring-mint-500 dark:bg-white/[.05] dark:ring-white/15"
                    placeholder="wp-content/uploads" aria-label="Go to path" />
                  <button className={btnGhost} type="submit">Go</button>
                  <button className={btnGhost} type="button" onClick={() => setPathEditing(false)}>Cancel</button>
                </form>
              ) : (
                <>
                  <button className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-semibold hover:bg-[var(--ds-gray-alpha-100)]" onClick={() => navigate("")}>
                    <Home size={13} strokeWidth={1.75} /> {site?.domain ?? "Home"}
                  </button>
                  {crumbs.map((c, i) => (
                    <span key={i} className="flex items-center gap-1">
                      <span className="text-slate-300 dark:text-slate-600">/</span>
                      <button className={`rounded-md px-1.5 py-0.5 hover:bg-slate-900/[.05] dark:hover:bg-white/10 ${i === crumbs.length - 1 ? "font-bold" : "font-semibold text-slate-500 dark:text-slate-400"}`}
                        onClick={() => navigate(crumbs.slice(0, i + 1).join("/"))}>{c}</button>
                    </span>
                  ))}
                  <button className="ml-2 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]"
                    title="Type a path" onClick={() => { setPathDraft(path); setPathEditing(true); }}><Pencil size={12} strokeWidth={1.75} /> path</button>
                  {path && !bookmarks.includes(path) && (
                    <button className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-[var(--ds-gray-700)] hover:text-[var(--ds-gray-1000)]"
                      onClick={() => { setBookmarks([...bookmarks, path]); toast.ok("Folder bookmarked."); }}><Star size={12} strokeWidth={1.75} /> bookmark</button>
                  )}
                  <span className="ml-auto text-[12px] font-semibold text-slate-400">
                    {selected.size ? `${selected.size} selected` : `${shown.length} items`}
                  </span>
                </>
              )}
              {/* Mobile website picker */}
              <select className="ml-auto rounded-lg bg-white px-2 py-1.5 text-[13px] font-semibold ring-1 ring-slate-900/10 dark:bg-white/[.05] dark:ring-white/15 md:hidden"
                value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} aria-label="Website">
                {websites.map((w) => <option key={w.id} value={w.id}>{w.domain}</option>)}
              </select>
            </div>

            {/* Upload queue */}
            {uploads.length > 0 && (
              <div className="max-h-48 space-y-2 overflow-y-auto border-b border-slate-900/[.06] px-4 py-3 dark:border-white/10">
                {uploads.length > 1 && (
                  <div className="flex items-center justify-between text-[12px] font-semibold text-slate-500 dark:text-slate-400">
                    <span>Uploading {uploads.filter((u) => u.pct === 100 && !u.error).length} / {uploads.length} files</span>
                    {uploads.some((u) => u.error) && (
                      <button className="text-red-600 hover:underline dark:text-red-400" onClick={() => setUploads([])}>Clear</button>
                    )}
                  </div>
                )}
                {uploads.map((u) => (
                  <div key={u.id} className="flex items-center gap-3 text-[12.5px]">
                    <span className="w-56 truncate font-semibold" title={u.name}>{u.name}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-900/[.07] dark:bg-white/10">
                      <div className={`h-full rounded-full transition-all ${u.error ? "bg-red-500" : "bg-mint-500"}`} style={{ width: `${u.error ? 100 : u.pct}%` }} />
                    </div>
                    <span className={u.error ? "font-semibold text-red-600" : "text-slate-500"}>{u.error ?? `${u.pct}%`}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="relative">
              {dragOver && (
                <div className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-mint-500 bg-mint-500/[.07] text-[16px] font-extrabold text-pine-700 dark:text-mint-400">
                  Drop files or folders to upload here
                </div>
              )}
              {trashMode ? (
                <TrashView trash={trash} sel={trashSel} setSel={setTrashSel} busy={busy}
                  onRestore={(ids) => void act("restore", () => api.restoreTrash(websiteId, ids), "Restored from Trash.", false).then(async (ok) => { if (ok) { setTrashSel(new Set()); await loadTrash(); await load(path); } })}
                  onDelete={(ids) => setConfirm({
                    title: `Permanently delete ${ids.length} item${ids.length > 1 ? "s" : ""}?`,
                    body: "This cannot be undone. The files will be gone forever.",
                    action: async () => {
                      await act("del-trash", () => api.deleteTrash(websiteId, ids), "Permanently deleted.", false);
                      setTrashSel(new Set()); await loadTrash(); setConfirm(null);
                    },
                  })}
                  onEmpty={() => setConfirm({
                    title: "Empty Trash?",
                    body: "Every item in Trash will be permanently deleted. This cannot be undone.",
                    action: async () => {
                      await act("empty-trash", () => api.emptyTrash(websiteId), "Trash emptied.", false);
                      setTrashSel(new Set()); await loadTrash(); setConfirm(null);
                    },
                  })} />
              ) : loading ? (
                <div className="space-y-2 p-4" aria-label="Loading files">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div key={i} className="flex animate-pulse items-center gap-3 rounded-xl bg-slate-900/[.03] px-4 py-3 dark:bg-white/[.04]">
                      <div className="h-8 w-8 rounded-lg bg-slate-900/[.07] dark:bg-white/10" />
                      <div className="h-3.5 flex-1 rounded bg-slate-900/[.07] dark:bg-white/10" />
                      <div className="h-3.5 w-20 rounded bg-slate-900/[.07] dark:bg-white/10" />
                    </div>
                  ))}
                </div>
              ) : shown.length === 0 ? (
                <div className="p-8">
                  <EmptyState icon="folder-open"
                    title={searchResults ? "Nothing found" : "This folder is empty"}
                    sub={searchResults ? `No file or folder matches “${searchQ}”. Try a shorter search.` : "Drag & drop files or folders here, or use Upload / New file / New folder above."}
                    action={!searchResults ? (
                      <div className="flex flex-wrap justify-center gap-2">
                        <button className={btnPrimary} onClick={() => fileInput.current?.click()}><Upload size={14} strokeWidth={1.75} /> Upload files</button>
                        <button className={btnGhost} onClick={() => folderInput.current?.click()}><FolderUp size={14} strokeWidth={1.75} /> Upload folder</button>
                      </div>
                    ) : undefined} />
                </div>
              ) : view === "list" ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-[13.5px]">
                    <thead>
                      <tr className="border-b border-slate-900/[.06] text-[11.5px] uppercase tracking-wider text-slate-400 dark:border-white/10">
                        <th className="w-10 px-4 py-2.5">
                          <input type="checkbox" aria-label="Select all" className="accent-teal-600"
                            checked={shown.length > 0 && selected.size === shown.length}
                            onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((x) => x.path)) : new Set())} />
                        </th>
                        {([["name", "Name"], ["size", "Size"], ["type", "Type"], ["date", "Modified"], ["mode", "Permissions"]] as [SortKey, string][]).map(([k, label]) => (
                          <th key={k} className="px-3 py-2.5 font-semibold">
                            <button className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-ink dark:hover:text-white"
                              onClick={() => { if (sortKey === k) setSortAsc(!sortAsc); else { setSortKey(k); setSortAsc(true); } }}>
                              {label}{sortKey === k ? (sortAsc ? " ↑" : " ↓") : ""}
                            </button>
                          </th>
                        ))}
                        <th className="px-3 py-2.5 font-semibold">Owner</th>
                        <th className="w-12 px-3 py-2.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((e) => (
                        <tr key={e.path} data-fm-entry
                          className={`cursor-pointer border-b border-slate-900/[.04] transition dark:border-white/[.05] ${selected.has(e.path) ? "bg-mint-500/[.09]" : ""} ${clipboard?.mode === "cut" && clipboard.paths.includes(e.path) ? "opacity-45" : ""}`}
                          onClick={(ev) => toggleSelect(e, ev)}
                          onDoubleClick={() => void openEntry(e)}
                          onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); if (!selected.has(e.path)) setSelected(new Set([e.path])); setMenu({ entry: e, x: ev.clientX, y: ev.clientY }); }}>
                          <td className="px-4 py-2" onClick={(ev) => ev.stopPropagation()}>
                            <input type="checkbox" aria-label={`Select ${e.name}`} className="accent-teal-600"
                              checked={selected.has(e.path)}
                              onChange={() => setSelected((prev) => { const n = new Set(prev); if (n.has(e.path)) n.delete(e.path); else n.add(e.path); return n; })} />
                          </td>
                          <td className="px-3 py-2">
                            <span className="flex items-center gap-2.5">
                              <StockIcon slug={iconFor(e)} size={26} />
                              <span className="min-w-0">
                                <span className={`block truncate font-semibold ${e.is_dir ? "text-pine-800 dark:text-mint-300" : ""}`}>{e.name}</span>
                                {searchResults && <span className="block truncate text-[11.5px] text-slate-400">/{parentOf(e.path) || ""}</span>}
                              </span>
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-500 dark:text-slate-400">{e.is_dir ? "—" : fmtBytes(e.size)}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-500 dark:text-slate-400">{typeLabel(e)}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-500 dark:text-slate-400">{fmtDate(e.modified_at || e.modified)}</td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[12.5px] text-slate-500 dark:text-slate-400">{modeText(e)}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-500 dark:text-slate-400">—</td>
                          <td className="px-3 py-2">
                            <button aria-label={`Actions for ${e.name}`} className="rounded-md px-2 py-1 text-[var(--ds-gray-700)] hover:bg-[var(--ds-gray-alpha-100)] hover:text-[var(--ds-gray-1000)]"
                              onClick={(ev) => { ev.stopPropagation(); setMenu({ entry: e, x: ev.clientX - 190, y: ev.clientY }); }}><MoreHorizontal size={15} strokeWidth={1.75} /></button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2 p-4 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7">
                  {shown.map((e) => (
                    <button key={e.path} data-fm-entry
                      className={`group flex flex-col items-center gap-1.5 rounded-2xl px-2 py-4 text-center ring-1 transition ${selected.has(e.path)
                        ? "bg-mint-500/[.1] ring-mint-500/50"
                        : "ring-transparent hover:bg-slate-900/[.03] hover:ring-slate-900/[.06] dark:hover:bg-white/[.04] dark:hover:ring-white/10"} ${clipboard?.mode === "cut" && clipboard.paths.includes(e.path) ? "opacity-45" : ""}`}
                      onClick={(ev) => toggleSelect(e, ev)}
                      onDoubleClick={() => void openEntry(e)}
                      onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); if (!selected.has(e.path)) setSelected(new Set([e.path])); setMenu({ entry: e, x: ev.clientX, y: ev.clientY }); }}>
                      <StockIcon slug={iconFor(e)} size={46} />
                      <span className="w-full truncate text-[12.5px] font-semibold" title={e.name}>{e.name}</span>
                      <span className="text-[11px] text-slate-400">{e.is_dir ? "Folder" : fmtBytes(e.size)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Status bar */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-900/[.06] px-4 py-2 text-[12px] font-semibold text-slate-400 dark:border-white/10">
              <span>{shown.length} items</span>
              {selected.size > 0 && <span className="text-pine-700 dark:text-mint-400">{selected.size} selected · {fmtBytes(selectedEntries.reduce((n, e) => n + e.size, 0))}</span>}
              {clipboard && <span>Clipboard: {clipboard.paths.length} {clipboard.mode}</span>}
              <span className="ml-auto hidden lg:inline">Double-click open · Right-click menu · Ctrl+C/X/V · Del = Trash · F2 rename</span>
            </div>
          </section>

          {/* Properties panel */}
          {props && (
            <aside className="hidden w-[248px] shrink-0 border-l border-slate-900/[.06] bg-sand-50/70 p-4 dark:border-white/10 dark:bg-white/[.02] xl:block">
              <div className="flex items-start justify-between gap-2">
                <StockIcon slug={iconFor({ name: props.name, path: props.path, is_dir: props.is_dir, size: props.size })} size={52} />
                <button aria-label="Close properties" className="rounded-md px-1.5 text-slate-400 hover:text-ink dark:hover:text-white" onClick={() => setProps(null)}>✕</button>
              </div>
              <h3 className="mt-2 break-all text-[15px] font-extrabold leading-snug">{props.name}</h3>
              <dl className="mt-3 space-y-2.5 text-[12.5px]">
                {([
                  ["Type", props.type || (props.is_dir ? "Folder" : typeLabel({ name: props.name, path: props.path, is_dir: props.is_dir, size: props.size }))],
                  ["Path", `/${props.path}`],
                  ["Size", fmtBytes(props.size)],
                  ...(props.children !== undefined ? [["Items inside", String(props.children)] as [string, string]] : []),
                  ["Modified", fmtDate(props.modified_at || props.modified)],
                  ["Permissions", props.permissions || (typeof props.mode === "number" ? `0${props.mode.toString(8)}` : String(props.mode ?? "—"))],
                  ["Owner", props.owner || (props.uid !== undefined ? String(props.uid) : "—")],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt className="shrink-0 font-semibold text-slate-400">{k}</dt>
                    <dd className="break-all text-right font-semibold">{v}</dd>
                  </div>
                ))}
              </dl>
            </aside>
          )}
        </div>
      </div>

      {/* Context menu */}
      {menu && (
        <div className="dropdown-in fixed z-[80] w-[212px] overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] py-1 shadow-[var(--ds-shadow-menu)]"
          style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 224)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 380)) }}
          onClick={(e) => e.stopPropagation()}>
          {(menu.entry ? menuItems(menu.entry) : [
            { label: "Upload files", run: () => fileInput.current?.click() },
            { label: "Upload folder", run: () => folderInput.current?.click() },
            { label: "New file", run: () => { setPrompt({ kind: "new-file" }); setPromptValue(""); } },
            { label: "New folder", run: () => { setPrompt({ kind: "new-folder" }); setPromptValue(""); } },
            ...(clipboard ? [{ label: `Paste (${clipboard.paths.length})`, run: () => void paste() }] : []),
            { label: "Refresh", run: () => void load(path) },
            { label: "Select all", run: () => setSelected(new Set(shown.map((e) => e.path))) },
          ]).map((item) => (
            <button key={item.label}
              className={`flex w-full items-center px-3.5 py-2 text-left text-[13px] font-semibold transition hover:bg-slate-900/[.04] dark:hover:bg-white/[.06] ${"danger" in item && item.danger ? "text-red-600 dark:text-red-300" : ""}`}
              onClick={() => { setMenu(null); item.run(); }}>
              {item.label}
            </button>
          ))}
        </div>
      )}

      {/* Prompt modal */}
      {prompt && (
        <Modal title={
          prompt.kind === "new-file" ? "New file" : prompt.kind === "new-folder" ? "New folder"
            : prompt.kind === "rename" ? `Rename ${prompt.entry.name}`
              : prompt.kind === "zip" ? "Compress to zip"
                : prompt.kind === "unzip" ? `Extract ${prompt.entry.name}`
                  : prompt.kind === "chmod" ? `Permissions — ${prompt.entry.name}` : "Move to folder"
        } onClose={() => setPrompt(null)}>
          <form onSubmit={submitPrompt} className="space-y-4">
            <div>
              <label className={labelCls} htmlFor="fm-prompt">
                {prompt.kind === "move-to" || prompt.kind === "unzip" ? "Destination folder (blank = public_html root)" : prompt.kind === "chmod" ? "Octal permissions" : "Name"}
              </label>
              <input id="fm-prompt" autoFocus className={inputCls} value={promptValue}
                onChange={(e) => setPromptValue(e.target.value)}
                placeholder={prompt.kind === "new-file" ? "page.php" : prompt.kind === "new-folder" ? "images" : prompt.kind === "move-to" || prompt.kind === "unzip" ? "wp-content/uploads" : ""} />
              {prompt.kind === "chmod" && <p className={`${noteCls} mt-2`}>Common: 0644 files, 0755 folders, 0600 private config. Setuid/sticky are blocked.</p>}
              {prompt.kind === "move-to" && <p className={`${noteCls} mt-2`}>Moving {prompt.entries.length} item{prompt.entries.length > 1 ? "s" : ""}. Existing names are never overwritten.</p>}
              {prompt.kind === "unzip" && (
                <div className="mt-3 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="rounded-md border border-[var(--ds-gray-alpha-400)] px-2 py-1 text-[12px] font-medium text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-100)]"
                      onClick={() => setPromptValue(path)}>
                      Current folder ({path ? `/${path}` : "/"})
                    </button>
                    <button type="button" className="rounded-md border border-[var(--ds-gray-alpha-400)] px-2 py-1 text-[12px] font-medium text-[var(--ds-gray-900)] hover:bg-[var(--ds-gray-100)]"
                      onClick={() => setPromptValue(joinPath(path, prompt.entry.name.replace(/\.zip$/i, "")))}>
                      New folder ({prompt.entry.name.replace(/\.zip$/i, "")}/)
                    </button>
                  </div>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] p-3 text-[13px]">
                    <input type="checkbox" className="mt-0.5 accent-teal-600" checked={promptOverwrite}
                      onChange={(e) => setPromptOverwrite(e.target.checked)} />
                    <span>
                      <span className="block font-semibold text-[var(--ds-gray-1000)]">Overwrite existing files</span>
                      <span className={noteCls}>Replace files with the same name (useful when extracting over default index.php). New destination folders are created automatically.</span>
                    </span>
                  </label>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setPrompt(null)}>Cancel</button>
              <button type="submit" className={btnPrimary} disabled={!!busy}>{busy ? "Working…" : prompt.kind === "unzip" ? "Extract" : "Save"}</button>
            </div>
          </form>
        </Modal>
      )}

      {confirm && (
        <ConfirmModal title={confirm.title} body={confirm.body} confirmLabel="Yes, continue"
          busy={!!busy} onCancel={() => setConfirm(null)} onConfirm={() => void confirm.action()} />
      )}

      {preview && (
        <Modal title={preview.entry.name} onClose={() => { URL.revokeObjectURL(preview.url); setPreview(null); }} wide>
          <img src={preview.url} alt={preview.entry.name} className="mx-auto max-h-[65vh] rounded-xl object-contain" />
          <p className={`${noteCls} mt-3 text-center`}>{fmtBytes(preview.entry.size)} · /{preview.entry.path}</p>
        </Modal>
      )}

      {editing && (
        <CodeEditor path={editing.path} content={editing.content} dirty={editing.content !== editing.original}
          busy={busy === "save"}
          onChange={(content) => setEditing({ ...editing, content })}
          onClose={() => {
            if (editing.content !== editing.original) {
              setConfirm({
                title: "Discard unsaved changes?",
                body: `${editing.path} has unsaved changes. Close without saving?`,
                action: async () => { setEditing(null); setConfirm(null); },
              });
            } else setEditing(null);
          }}
          onSave={async () => {
            const ok = await act("save", () => api.saveFileContent(websiteId, editing.path, editing.content),
              `Saved ${editing.path}.`, false);
            if (ok) { setEditing({ ...editing, original: editing.content }); await load(path); }
          }} />
      )}

      <Toasts toasts={toast.toasts} dismiss={toast.dismiss} />
    </div>
  );
}

/* ---------------- Trash ---------------- */

function TrashView({ trash, sel, setSel, busy, onRestore, onDelete, onEmpty }: {
  trash: TrashItem[]; sel: Set<string>; setSel: (s: Set<string>) => void; busy: string;
  onRestore: (ids: string[]) => void; onDelete: (ids: string[]) => void; onEmpty: () => void;
}) {
  if (!trash.length) {
    return (
      <div className="p-8">
        <EmptyState icon="data-recovery" title="Trash is empty"
          sub="Deleted files land here first, so mistakes can be undone with Restore." />
      </div>
    );
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-900/[.06] px-4 py-2.5 dark:border-white/10">
        <button className={btnGhost} disabled={!sel.size || !!busy} onClick={() => onRestore([...sel])}>↩ Restore selected</button>
        <button className={btnDanger} disabled={!sel.size || !!busy} onClick={() => onDelete([...sel])}>Delete permanently</button>
        <button className={`${btnDanger} ml-auto`} disabled={!!busy} onClick={onEmpty}>Empty Trash</button>
      </div>
      <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-[13.5px]">
        <thead>
          <tr className="border-b border-slate-900/[.06] text-[11.5px] uppercase tracking-wider text-slate-400 dark:border-white/10">
            <th className="w-10 px-4 py-2.5">
              <input type="checkbox" aria-label="Select all trash" className="accent-teal-600"
                checked={sel.size === trash.length}
                onChange={(e) => setSel(e.target.checked ? new Set(trash.map((t) => t.id)) : new Set())} />
            </th>
            <th className="px-3 py-2.5 font-semibold">Name</th>
            <th className="px-3 py-2.5 font-semibold">Original location</th>
            <th className="px-3 py-2.5 font-semibold">Size</th>
            <th className="px-3 py-2.5 font-semibold">Deleted</th>
            <th className="px-3 py-2.5" />
          </tr>
        </thead>
        <tbody>
          {trash.map((t) => (
            <tr key={t.id} className={`border-b border-slate-900/[.04] dark:border-white/[.05] ${sel.has(t.id) ? "bg-mint-500/[.09]" : ""}`}>
              <td className="px-4 py-2.5">
                <input type="checkbox" aria-label={`Select ${t.name}`} className="accent-teal-600" checked={sel.has(t.id)}
                  onChange={() => { const n = new Set(sel); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); setSel(n); }} />
              </td>
              <td className="px-3 py-2.5">
                <span className="flex items-center gap-2.5">
                  <StockIcon slug={t.is_dir ? "folder" : "page"} size={24} />
                  <span className="font-semibold">{t.name}</span>
                </span>
              </td>
              <td className="px-3 py-2.5 font-mono text-[12.5px] text-slate-500 dark:text-slate-400">/{t.original_path}</td>
              <td className="px-3 py-2.5 tabular-nums text-slate-500 dark:text-slate-400">{fmtBytes(t.size)}</td>
              <td className="px-3 py-2.5 text-slate-500 dark:text-slate-400">{fmtDate(t.deleted_at)}</td>
              <td className="whitespace-nowrap px-3 py-2.5">
                <button className={btnGhost} disabled={!!busy} onClick={() => onRestore([t.id])}>Restore</button>{" "}
                <button className={btnDanger} disabled={!!busy} onClick={() => onDelete([t.id])}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

/* ---------------- Code editor ---------------- */

function CodeEditor({ path, content, dirty, busy, onChange, onClose, onSave }: {
  path: string; content: string; dirty: boolean; busy: boolean;
  onChange: (c: string) => void; onClose: () => void; onSave: () => Promise<void>;
}) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  const [showFind, setShowFind] = useState(false);
  const lines = content.split("\n").length;
  const matches = find ? content.toLowerCase().split(find.toLowerCase()).length - 1 : 0;

  function syncScroll() {
    const ta = taRef.current; if (!ta) return;
    if (preRef.current) { preRef.current.scrollTop = ta.scrollTop; preRef.current.scrollLeft = ta.scrollLeft; }
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
  }
  function findNext() {
    const ta = taRef.current; if (!ta || !find) return;
    const from = (ta.selectionEnd ?? 0);
    let idx = content.toLowerCase().indexOf(find.toLowerCase(), from);
    if (idx < 0) idx = content.toLowerCase().indexOf(find.toLowerCase());
    if (idx >= 0) { ta.focus(); ta.setSelectionRange(idx, idx + find.length); }
  }

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-6" role="dialog" aria-modal="true" aria-label={`Editing ${path}`}>
      <div className="modal-in flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] shadow-[var(--ds-shadow-menu)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ds-gray-alpha-400)] px-4 py-3">
          <StockIcon slug="terminal" size={18} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[13px] font-semibold text-[var(--ds-gray-1000)]">/{path}{dirty && <span className="ml-2 text-[var(--ds-amber-900)]" title="Unsaved changes">● unsaved</span>}</p>
            <p className="font-mono text-[11px] text-[var(--ds-gray-900)]">{lines} lines · {fmtBytes(new Blob([content]).size)} · Ctrl+S save · Ctrl+F find · Tab indent</p>
          </div>
          <button className={btnGhost} onClick={() => setShowFind(!showFind)}>Find</button>
          <button className={btnGhost} onClick={onClose}>Close</button>
          <button className={btnPrimary} disabled={busy || !dirty} onClick={() => void onSave()}>{busy ? "Saving…" : "Save"}</button>
        </div>
        {showFind && (
          <div className="flex items-center gap-2 border-b border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-200)] px-4 py-2">
            <input autoFocus value={find} onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") findNext(); if (e.key === "Escape") setShowFind(false); }}
              placeholder="Find in file…" aria-label="Find in file"
              className="w-64 rounded-md border border-[var(--ds-gray-alpha-400)] bg-[var(--ds-background-100)] px-3 py-1.5 text-[13px] text-[var(--ds-gray-1000)] outline-none focus:border-[var(--ds-gray-1000)]" />
            <span className="font-mono text-[11.5px] text-[var(--ds-gray-900)]">{find ? `${matches} match${matches === 1 ? "" : "es"}` : ""}</span>
            <button className={btnGhost} onClick={findNext}>Next</button>
          </div>
        )}
        <div className="relative flex min-h-[420px] flex-1 overflow-hidden bg-[var(--ds-background-200)]">
          <div ref={gutterRef} aria-hidden
            className="w-12 shrink-0 select-none overflow-hidden border-r border-[var(--ds-gray-alpha-400)] py-3 text-right font-mono text-[12px] leading-5 text-[var(--ds-gray-700)]">
            {Array.from({ length: lines }, (_, i) => <div key={i} className="pr-2.5">{i + 1}</div>)}
          </div>
          <div className="relative flex-1">
            <pre ref={preRef} aria-hidden
              className="fm-code pointer-events-none absolute inset-0 overflow-hidden whitespace-pre p-3 font-mono text-[13px] leading-5"
              dangerouslySetInnerHTML={{ __html: `${highlight(content)}\n` }} />
            <textarea ref={taRef} value={content} spellCheck={false} aria-label={`Code editor for ${path}`}
              onChange={(e) => onChange(e.target.value)} onScroll={syncScroll}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void onSave(); }
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { e.preventDefault(); setShowFind(true); }
                if (e.key === "Tab") {
                  e.preventDefault();
                  const ta = e.currentTarget;
                  const { selectionStart: s, selectionEnd: en } = ta;
                  onChange(`${content.slice(0, s)}  ${content.slice(en)}`);
                  requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2));
                }
              }}
              className="absolute inset-0 resize-none whitespace-pre bg-transparent p-3 font-mono text-[13px] leading-5 text-transparent caret-slate-800 outline-none selection:bg-mint-500/30 dark:caret-slate-100" />
          </div>
        </div>
      </div>
    </div>
  );
}
