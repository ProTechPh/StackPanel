// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"fmt"
	"html"
)

// defaultSiteIndexPHP returns a self-contained, Vercel Geist-inspired
// landing page written to public_html/index.php when a new website is
// provisioned and has no existing index.php or index.html.
func defaultSiteIndexPHP(domain string) string {
	safe := html.EscapeString(domain)
	return fmt.Sprintf(`<?php
// Created by StackPanel. Replace this file with your website.
$scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'HTTPS' : 'HTTP';
$phpVer = htmlspecialchars(PHP_VERSION, ENT_QUOTES, 'UTF-8');
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>%s — Ready</title>
  <style>
    :root {
      --bg: #fafafa;
      --surface: #ffffff;
      --ink: #171717;
      --muted: #666666;
      --border: rgba(0, 0, 0, 0.08);
      --border-strong: rgba(0, 0, 0, 0.16);
      --pill-bg: #f2f2f2;
      --green: #45a557;
      --green-bg: #effbef;
      --green-ink: #297a3a;
      --grid: rgba(0, 0, 0, 0.045);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #000000;
        --surface: #0a0a0a;
        --ink: #ededed;
        --muted: #a1a1a1;
        --border: rgba(255, 255, 255, 0.14);
        --border-strong: rgba(255, 255, 255, 0.24);
        --pill-bg: #1a1a1a;
        --green: #45a557;
        --green-bg: #0f291e;
        --green-ink: #62c073;
        --grid: rgba(255, 255, 255, 0.06);
      }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      background-color: var(--bg);
      background-image: radial-gradient(var(--grid) 1px, transparent 1px);
      background-size: 24px 24px;
      color: var(--ink);
      font-family: "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .shell {
      width: 100%%;
      max-width: 720px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }
    .hero {
      padding: 40px 36px 32px;
      border-bottom: 1px solid var(--border);
    }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--green-bg);
      color: var(--green-ink);
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 18px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%%;
      background: var(--green);
      box-shadow: 0 0 0 3px rgba(69, 165, 87, 0.22);
    }
    h1 {
      font-size: clamp(24px, 4vw, 34px);
      font-weight: 600;
      letter-spacing: -0.04em;
      line-height: 1.15;
      word-break: break-word;
    }
    .sub {
      margin-top: 10px;
      font-size: 14.5px;
      line-height: 1.6;
      color: var(--muted);
      max-width: 540px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
    }
    .cell {
      padding: 22px 24px;
      border-right: 1px solid var(--border);
    }
    .cell:last-child { border-right: 0; }
    .icon {
      width: 32px;
      height: 32px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--bg);
      display: grid;
      place-items: center;
      color: var(--ink);
      margin-bottom: 12px;
    }
    .cell h2 {
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      margin-bottom: 5px;
    }
    .cell p {
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--muted);
    }
    code {
      font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--pill-bg);
      border: 1px solid var(--border);
      color: var(--ink);
    }
    .foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 24px;
      background: var(--bg);
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
    }
    .chip {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
    }
    @media (max-width: 640px) {
      .hero { padding: 28px 22px 24px; }
      .grid { grid-template-columns: 1fr; }
      .cell { border-right: 0; border-bottom: 1px solid var(--border); }
      .cell:last-child { border-bottom: 0; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="hero">
      <div class="status"><span class="dot" aria-hidden="true"></span>Site is live</div>
      <h1>%s</h1>
      <p class="sub">
        Your website has been provisioned and is ready to serve traffic.
        Replace <code>public_html/index.php</code> with your own code or deploy an app from the panel.
      </p>
    </section>

    <section class="grid" aria-label="Next steps">
      <div class="cell">
        <div class="icon" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
        </div>
        <h2>Upload your files</h2>
        <p>Drop HTML, PHP, or static assets into <code>public_html</code> via File Manager or FTP.</p>
      </div>
      <div class="cell">
        <div class="icon" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
        </div>
        <h2>Install an app</h2>
        <p>Launch WordPress, Ghost, or custom Git &amp; Docker apps in one click from StackPanel.</p>
      </div>
      <div class="cell">
        <div class="icon" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        </div>
        <h2>Secure with SSL</h2>
        <p>Issue a free Let's Encrypt certificate anytime under <code>Websites → SSL</code>.</p>
      </div>
    </section>

    <footer class="foot">
      <div class="meta">
        <span class="chip">PHP <?php echo $phpVer; ?></span>
        <span class="chip"><?php echo $scheme; ?></span>
        <span class="chip">public_html</span>
      </div>
      <span>Hosted with StackPanel</span>
    </footer>
  </main>
</body>
</html>
`, safe, safe)
}

// suspendedSiteHTML returns a self-contained, Vercel Geist-inspired HTTP 503
// page written to <siteDir>/suspended.html (outside public_html) when a
// website is suspended.
func suspendedSiteHTML(domain string) string {
	safe := html.EscapeString(domain)
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>%s — Suspended</title>
  <style>
    :root {
      --bg: #fafafa;
      --surface: #ffffff;
      --ink: #171717;
      --muted: #666666;
      --border: rgba(0, 0, 0, 0.08);
      --amber-bg: #fff6e5;
      --amber-ink: #a35200;
      --amber-dot: #ffb224;
      --grid: rgba(0, 0, 0, 0.045);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #000000;
        --surface: #0a0a0a;
        --ink: #ededed;
        --muted: #a1a1a1;
        --border: rgba(255, 255, 255, 0.14);
        --amber-bg: #291800;
        --amber-ink: #ff990a;
        --amber-dot: #ffb224;
        --grid: rgba(255, 255, 255, 0.06);
      }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      background-color: var(--bg);
      background-image: radial-gradient(var(--grid) 1px, transparent 1px);
      background-size: 24px 24px;
      color: var(--ink);
      font-family: "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      width: 100%%;
      max-width: 540px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }
    .body { padding: 36px 32px 28px; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--amber-bg);
      color: var(--amber-ink);
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 16px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%%;
      background: var(--amber-dot);
    }
    h1 {
      font-size: clamp(22px, 4vw, 28px);
      font-weight: 600;
      letter-spacing: -0.035em;
      line-height: 1.2;
      word-break: break-word;
    }
    p {
      margin-top: 10px;
      font-size: 14px;
      line-height: 1.6;
      color: var(--muted);
    }
    .foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 13px 32px;
      background: var(--bg);
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
      font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
  </style>
</head>
<body>
  <main class="card">
    <section class="body">
      <div class="pill"><span class="dot" aria-hidden="true"></span>503 · Website Suspended</div>
      <h1>%s</h1>
      <p>
        This website is temporarily unavailable. If you are the site owner, sign in to your
        hosting control panel or contact your administrator to reactivate this account.
      </p>
    </section>
    <footer class="foot">
      <span>HTTP 503</span>
      <span>StackPanel</span>
    </footer>
  </main>
</body>
</html>
`, safe, safe)
}
