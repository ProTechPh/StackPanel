// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"os"
	"path/filepath"
	"strings"
)

// panelTemplateModernCSS applies the panel design system inspired by the
// light, blue-accented analytics dashboards found on the OpenUI gallery:
// #f6f6f8 canvas, floating translucent pill navbar with soft-blue active tabs,
// white 22px cards with #dfdfe5 hairlines, pastel gradient hero banner,
// ring gauge, stat tiles, filter chips, #1d1d1f ink and #0667d8 blue accent.
const panelTemplateModernCSS = `/* ==========================================================================
   StackPanel Panel Theme — OpenUI-inspired Apple-minimalist design system
   Canvas #f6f6f8 · Paper #ffffff · Ink #1d1d1f · Sub #65656d · Line #dfdfe5
   Royal blue #0667d8 · Gradient chip (110deg, #215bce → #5341bd)
   ========================================================================== */

:root,
[data-bs-theme="light"] {
  --oui-bg: #f6f6f8;
  --oui-paper: #ffffff;
  --oui-ink: #1d1d1f;
  --oui-sub: #65656d;
  --oui-faint: #8e8e93;
  --oui-line: #dfdfe5;
  --oui-line-soft: #ececf1;
  --oui-blue: #0667d8;
  --oui-blue-hover: #0071e3;
  --oui-blue-soft: rgba(6, 103, 216, 0.08);
  --oui-grad: linear-gradient(110deg, #215bce, #5341bd);
  --oui-red: #ff4264;
  --oui-red-ink: #d9264a;
  --oui-green: #0f9d6e;
  --oui-amber: #b45309;
  --oui-shadow-nav: 0 3px 12px rgba(0, 0, 0, 0.063), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  --oui-shadow-card: 0 2px 8px rgba(0, 0, 0, 0.04);
  --oui-shadow-pop: 0 15px 44px rgba(0, 0, 0, 0.13), 0 3px 9px rgba(0, 0, 0, 0.06);

  --bs-body-bg: #f6f6f8;
  --bs-body-color: #1d1d1f;
  --bs-border-color: #dfdfe5;
  --bs-card-bg: #ffffff;
  --bs-card-border-color: #dfdfe5;
  --bs-secondary-color: #65656d;
  --bs-primary: #0667d8;
  --bs-link-color: #0667d8;
  --bs-link-hover-color: #0071e3;
  --bs-border-radius: 14px;
}

* { box-sizing: border-box; }

html, body {
  background-color: var(--oui-bg) !important;
  color: var(--oui-ink) !important;
  font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Helvetica Neue', Arial, sans-serif !important;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  min-height: 100vh;
}

body { font-size: 0.9rem; line-height: 1.5; }

::selection { background: rgba(6, 103, 216, 0.18); }

a { color: var(--oui-blue); text-decoration: none; }
a:hover { color: var(--oui-blue-hover); }

h1, h2, h3, h4, h5, h6 {
  color: var(--oui-ink) !important;
  letter-spacing: -0.03em;
  font-weight: 650;
}

.text-muted { color: var(--oui-sub) !important; }
.text-success { color: var(--oui-green) !important; }
.text-danger { color: var(--oui-red-ink) !important; }
.text-primary { color: var(--oui-blue) !important; }
.text-dark { color: var(--oui-ink) !important; }

/* --------------------------------------------------------------------------
   Layout shell
   -------------------------------------------------------------------------- */
main {
  padding-top: 1rem !important;
  padding-bottom: 96px !important;
}

.container,
#content.container {
  max-width: 1320px;
  padding-left: 16px;
  padding-right: 16px;
}

#content { padding-top: 0.75rem !important; }

#content > .row,
main .row.g-3 { --bs-gutter-x: 1.25rem; --bs-gutter-y: 1.25rem; }

/* --------------------------------------------------------------------------
   Floating translucent pill navbar (OpenUI signature)
   -------------------------------------------------------------------------- */
header {
  position: sticky;
  top: 0;
  z-index: 1030;
  padding: 12px 16px 6px;
  background: linear-gradient(to bottom, rgba(246, 246, 248, 0.94) 62%, rgba(246, 246, 248, 0));
}

header .navbar,
.navbar.bg-dark {
  max-width: 1320px;
  min-height: 0;
  margin: 0 auto;
  background: rgba(255, 255, 255, 0.94) !important;
  backdrop-filter: blur(18px) saturate(1.5);
  -webkit-backdrop-filter: blur(18px) saturate(1.5);
  border: 1px solid var(--oui-line) !important;
  border-radius: 999px !important;
  box-shadow: var(--oui-shadow-nav) !important;
  padding: 5px 6px 5px 10px !important;
  gap: 0.5rem;
}

header .navbar > .container {
  max-width: none;
  padding: 0;
  flex-wrap: nowrap;
  gap: 0.35rem;
}

.navbar-brand {
  font-weight: 700 !important;
  font-size: 1.04rem !important;
  letter-spacing: -0.035em !important;
  color: var(--oui-ink) !important;
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  padding: 0.3rem 0.55rem 0.3rem 0.3rem !important;
  margin-right: 0.35rem;
  white-space: nowrap;
}

.navbar-brand:hover { color: var(--oui-ink) !important; }

.navbar-brand .brand-mark {
  width: 32px;
  height: 32px;
  border-radius: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--oui-grad);
  color: #ffffff;
  font-size: 0.95rem;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 2px 6px rgba(48, 44, 152, 0.25);
  flex: none;
}

.navbar-brand img.brand-logo {
  width: 30px;
  height: 30px;
  object-fit: contain;
  border-radius: 9px;
  border: 1px solid var(--oui-line);
  background: #fff;
  padding: 2px;
}

.navbar-brand i { color: var(--oui-blue) !important; }

.navbar-toggler {
  border: 1px solid var(--oui-line) !important;
  border-radius: 999px !important;
  width: 42px;
  height: 42px;
  padding: 0 !important;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #fff;
  box-shadow: none !important;
}

.navbar-toggler:focus { box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.15) !important; }

.navbar-dark .navbar-toggler-icon {
  filter: invert(1) brightness(0.2);
  width: 1.15em;
  height: 1.15em;
}

.navbar-nav .nav-link,
.navbar-nav .nav-link.text-white {
  color: var(--oui-ink) !important;
  font-size: 0.875rem !important;
  font-weight: 550 !important;
  letter-spacing: -0.015em;
  padding: 0.5rem 0.95rem !important;
  border-radius: 999px !important;
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  line-height: 1.2;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease;
}

.navbar-nav .nav-link i { font-size: 0.95rem; opacity: 0.85; }

.navbar-nav .nav-link:hover,
.navbar-nav .nav-link:focus {
  background: rgba(29, 29, 31, 0.06) !important;
  color: var(--oui-ink) !important;
}

.navbar-nav .nav-link.active {
  background: var(--oui-blue-soft) !important;
  color: var(--oui-blue) !important;
  font-weight: 620 !important;
}

.navbar-nav .nav-link.active i { opacity: 1; color: var(--oui-blue); }

/* Right-side pill actions (balance pill + user menu) */
.navbar-actions {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  margin-left: auto;
}

.balance-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  height: 40px;
  padding: 0 0.85rem;
  border-radius: 999px;
  border: 1px solid var(--oui-line);
  background: #ffffff;
  color: var(--oui-ink);
  font-size: 0.82rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.balance-pill i { color: var(--oui-blue); }

.navbar .dropdown-toggle.user-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  height: 42px;
  padding: 0 0.75rem 0 0.3rem !important;
  border-radius: 999px !important;
  border: 1px solid var(--oui-line) !important;
  background: #ffffff !important;
  color: var(--oui-ink) !important;
  font-size: 0.84rem !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.navbar .dropdown-toggle.user-pill:hover,
.navbar .dropdown-toggle.user-pill:focus {
  background: #fafafa !important;
  border-color: #cfcfd6 !important;
  color: var(--oui-ink) !important;
}

.navbar .dropdown-toggle.user-pill::after {
  margin-left: 0.1rem;
  opacity: 0.55;
  vertical-align: 0.12em;
}

.user-pill .avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--oui-grad);
  color: #ffffff;
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0;
  flex: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25);
}

.user-pill .user-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  line-height: 1.12;
  text-align: left;
}

.user-pill .user-role {
  color: var(--oui-sub);
  font-size: 0.67rem;
  font-weight: 550;
  letter-spacing: 0;
}

/* Guest pill on auth pages */
.guest-actions {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin-left: auto;
}

@media (min-width: 768px) {
  header .navbar .container,
  header .navbar-collapse,
  header .navbar-nav {
    display: flex !important;
    align-items: center !important;
  }
  header .navbar-collapse {
    flex: 1 1 auto;
    min-width: 0;
  }
  header .navbar-nav {
    flex-direction: row !important;
    gap: 0.15rem !important;
    margin-top: 0 !important;
    margin-bottom: 0 !important;
  }
  header .navbar .nav-item {
    display: flex !important;
    align-items: center !important;
    margin-top: 0 !important;
    margin-bottom: 0 !important;
  }
  header .navbar .navbar-actions { margin-left: auto; }
  header .navbar .navbar-actions .dropdown-menu { margin-top: 0.6rem !important; }
}

@media (max-width: 767.98px) {
  header { padding: 10px 10px 4px; }
  header .navbar,
  .navbar.bg-dark {
    border-radius: 24px !important;
    padding: 8px 8px 8px 10px !important;
    flex-wrap: wrap;
  }
  header .navbar-collapse:not(.show) { display: none; }
  header .navbar-collapse.show {
    flex-basis: 100%;
    width: 100%;
    padding: 0.5rem 0.15rem 0.35rem;
    border-top: 1px solid var(--oui-line-soft);
    margin-top: 0.4rem;
  }
  header .navbar-nav {
    flex-direction: column !important;
    align-items: stretch !important;
    gap: 0.15rem !important;
    margin: 0 !important;
  }
  header .navbar-nav .nav-link { width: 100%; padding: 0.6rem 0.9rem !important; }
  .navbar-actions {
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    margin-top: 0.45rem;
    padding-top: 0.55rem;
    border-top: 1px solid var(--oui-line-soft);
  }
  .balance-pill { justify-content: center; }
  .navbar .dropdown-toggle.user-pill { width: 100%; justify-content: flex-start; }
  .guest-actions { margin-left: auto; }
  .guest-actions .btn { padding: 0.45rem 0.85rem !important; font-size: 0.8rem !important; }
}

/* Floating 20px dropdown menus */
.dropdown-menu {
  background: var(--oui-paper) !important;
  border: 1px solid var(--oui-line) !important;
  border-radius: 20px !important;
  padding: 0.45rem !important;
  box-shadow: var(--oui-shadow-pop) !important;
  margin-top: 0.55rem !important;
  min-width: 236px;
  z-index: 1040;
}

.dropdown-item {
  color: var(--oui-ink) !important;
  font-size: 0.86rem !important;
  font-weight: 520 !important;
  letter-spacing: -0.012em;
  border-radius: 12px !important;
  padding: 0.52rem 0.8rem !important;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  line-height: 1.25;
  transition: background 0.15s ease, color 0.15s ease;
}

.dropdown-item i { font-size: 0.95rem; color: var(--oui-sub); flex: none; }

.dropdown-item:hover, .dropdown-item:focus {
  background: rgba(29, 29, 31, 0.06) !important;
  color: var(--oui-ink) !important;
}
.dropdown-item:hover i, .dropdown-item:focus i { color: var(--oui-ink); }

.dropdown-item.text-muted,
.dropdown-header {
  color: var(--oui-faint) !important;
  font-size: 0.66rem !important;
  font-weight: 700 !important;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  padding: 0.55rem 0.8rem 0.25rem !important;
  pointer-events: none;
}

.dropdown-item.text-danger { color: var(--oui-red-ink) !important; }
.dropdown-item.text-danger i { color: var(--oui-red-ink); }
.dropdown-item.text-danger:hover { background: rgba(255, 66, 100, 0.09) !important; }

.dropdown-divider { border-color: var(--oui-line-soft) !important; margin: 0.35rem 0.4rem !important; }

/* --------------------------------------------------------------------------
   Cards
   -------------------------------------------------------------------------- */
.card {
  background: var(--oui-paper) !important;
  border: 1px solid var(--oui-line) !important;
  border-radius: 22px !important;
  box-shadow: var(--oui-shadow-card) !important;
  overflow: hidden;
}

.card+.card { margin-top: 1.1rem; }

.card-header,
.card-header.bg-dark,
.card-header.bg-light {
  background: var(--oui-paper) !important;
  border-bottom: 1px solid var(--oui-line-soft) !important;
  color: var(--oui-ink) !important;
  font-weight: 650 !important;
  font-size: 0.98rem !important;
  letter-spacing: -0.025em;
  padding: 1.05rem 1.35rem !important;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.card-header h1, .card-header h2, .card-header h3,
.card-header h4, .card-header h5, .card-header h6 {
  margin: 0;
  font-size: 0.98rem;
  font-weight: 650;
  letter-spacing: -0.025em;
}

.card-header .card-sub {
  display: block;
  margin-top: 0.15rem;
  color: var(--oui-sub);
  font-size: 0.76rem;
  font-weight: 450;
  letter-spacing: 0;
}

.card-title-icon {
  width: 30px;
  height: 30px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--oui-blue-soft);
  color: var(--oui-blue);
  font-size: 0.9rem;
  flex: none;
}

.card-head-title {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.card-body {
  padding: 1.35rem !important;
  color: var(--oui-ink) !important;
}

.card-body.bg-light { background: var(--oui-paper) !important; }

.card-footer {
  background: #fafafa !important;
  border-top: 1px solid var(--oui-line-soft) !important;
  padding: 0.85rem 1.35rem !important;
}

.card-accent {
  background:
    radial-gradient(120% 140% at 100% 0%, rgba(6, 103, 216, 0.08), rgba(6, 103, 216, 0) 55%),
    linear-gradient(180deg, #ffffff, #fbfbfd) !important;
}

/* --------------------------------------------------------------------------
   Buttons — pill shaped
   -------------------------------------------------------------------------- */
.btn {
  --bs-btn-focus-shadow-rgb: 6, 103, 216;
  border-radius: 999px !important;
  font-weight: 600 !important;
  font-size: 0.84rem !important;
  letter-spacing: -0.012em;
  padding: 0.54rem 1.1rem !important;
  line-height: 1.2 !important;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease !important;
  white-space: nowrap;
}

.btn i { font-size: 0.95em; line-height: 1; }
.btn:focus-visible { box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.18) !important; }

.btn-primary {
  background: var(--oui-blue) !important;
  border: 1px solid var(--oui-blue) !important;
  color: #ffffff !important;
  box-shadow: 0 2px 6px rgba(6, 103, 216, 0.22);
}
.btn-primary:hover, .btn-primary:focus {
  background: var(--oui-blue-hover) !important;
  border-color: var(--oui-blue-hover) !important;
  color: #ffffff !important;
  transform: translateY(-1px);
}

.btn-dark, .btn-outline-dark {
  background: var(--oui-ink) !important;
  border: 1px solid var(--oui-ink) !important;
  color: #ffffff !important;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12);
}
.btn-dark:hover, .btn-outline-dark:hover,
.btn-dark:focus, .btn-outline-dark:focus {
  background: #333336 !important;
  border-color: #333336 !important;
  color: #ffffff !important;
  transform: translateY(-1px);
}
.btn-outline-dark:disabled, .btn-dark:disabled {
  background: #e9e9ee !important;
  border-color: #e9e9ee !important;
  color: #9a9aa2 !important;
  box-shadow: none;
  transform: none;
  opacity: 1;
}

.btn-secondary, .btn-outline-secondary, .btn-light, .btn-outline-light {
  background: var(--oui-paper) !important;
  border: 1px solid var(--oui-line) !important;
  color: var(--oui-ink) !important;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}
.btn-secondary:hover, .btn-outline-secondary:hover,
.btn-light:hover, .btn-outline-light:hover,
.btn-secondary:focus, .btn-outline-secondary:focus,
.btn-light:focus, .btn-outline-light:focus {
  border-color: #c9c9d1 !important;
  background: #fafafa !important;
  color: var(--oui-ink) !important;
  transform: translateY(-1px);
}

.btn-success {
  background: var(--oui-grad) !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 2px 6px rgba(48, 44, 152, 0.2);
}
.btn-success:hover {
  color: #ffffff !important;
  filter: brightness(1.07);
  transform: translateY(-1px);
}

.btn-danger, .btn-outline-danger {
  background: rgba(255, 66, 100, 0.08) !important;
  border: 1px solid rgba(255, 66, 100, 0.24) !important;
  color: var(--oui-red-ink) !important;
  box-shadow: none;
}
.btn-danger:hover, .btn-outline-danger:hover,
.btn-danger:focus, .btn-outline-danger:focus {
  background: var(--oui-red) !important;
  border-color: var(--oui-red) !important;
  color: #ffffff !important;
  transform: translateY(-1px);
}

.btn-outline-primary {
  background: var(--oui-blue-soft) !important;
  border: 1px solid rgba(6, 103, 216, 0.22) !important;
  color: var(--oui-blue) !important;
}
.btn-outline-primary:hover {
  background: var(--oui-blue) !important;
  border-color: var(--oui-blue) !important;
  color: #ffffff !important;
}

.btn-link { color: var(--oui-blue) !important; text-decoration: none; padding-left: 0.35rem !important; padding-right: 0.35rem !important; }
.btn-link:hover { color: var(--oui-blue-hover) !important; }

.btn-sm { padding: 0.36rem 0.8rem !important; font-size: 0.77rem !important; }
.btn-lg { padding: 0.72rem 1.3rem !important; font-size: 0.92rem !important; }

.btn-icon {
  width: 34px !important;
  height: 34px !important;
  padding: 0 !important;
  border-radius: 50% !important;
  flex: none;
}
.btn-icon.btn-sm { width: 30px !important; height: 30px !important; font-size: 0.8rem !important; }

.btn-icon-lg { width: 44px !important; height: 44px !important; padding: 0 !important; }

.btn-block, .w-100.btn { width: 100%; }

/* Button group / action bars */
.card-actions, .page-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

/* --------------------------------------------------------------------------
   Forms & inputs
   -------------------------------------------------------------------------- */
.form-label, label {
  color: var(--oui-ink) !important;
  font-size: 0.8rem !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em;
  margin-bottom: 0.4rem;
}

.form-label .fw-normal, .form-label small, .form-label .text-muted {
  font-weight: 450 !important;
  color: var(--oui-sub) !important;
}

.form-control, .form-select, textarea.form-control {
  background-color: var(--oui-paper) !important;
  border: 1px solid var(--oui-line) !important;
  color: var(--oui-ink) !important;
  border-radius: 14px !important;
  padding: 0.62rem 0.9rem !important;
  font-size: 0.88rem !important;
  line-height: 1.45 !important;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.form-select {
  padding-right: 2.35rem !important;
  background-position: right 0.85rem center !important;
}

textarea.form-control { min-height: 90px; }

.form-control::placeholder { color: var(--oui-faint) !important; opacity: 1; }

.form-control:hover:not(:focus):not(:disabled), .form-select:hover:not(:focus):not(:disabled) {
  border-color: #c9c9d1 !important;
}

.form-control:focus, .form-select:focus, textarea.form-control:focus {
  border-color: var(--oui-blue) !important;
  box-shadow: 0 0 0 4px rgba(6, 103, 216, 0.14) !important;
  background-color: #ffffff !important;
  color: var(--oui-ink) !important;
  outline: 0;
}

.form-control:disabled, .form-select:disabled, .form-control[readonly] {
  background-color: #f9f9fb !important;
  color: var(--oui-sub) !important;
  border-color: var(--oui-line-soft) !important;
  box-shadow: none;
  opacity: 1;
}

.form-control[readonly]#estimation {
  font-weight: 650;
  color: var(--oui-blue) !important;
  background-color: rgba(6, 103, 216, 0.05) !important;
  border-color: rgba(6, 103, 216, 0.18) !important;
}

/* Pill-shaped input groups (search / copy bars) */
.input-group {
  border-radius: 999px !important;
  flex-wrap: nowrap;
  align-items: stretch;
}

.input-group > .form-control,
.input-group > .form-select,
.input-group > .input-group-text,
.input-group > .btn,
.input-group > .input-group-append > .btn {
  border-radius: 999px !important;
}

.input-group > .input-group-append,
.input-group > .input-group-prepend {
  display: flex;
  margin-left: 0.4rem;
}

.input-group-text {
  background-color: #f6f6f8 !important;
  border: 1px solid var(--oui-line) !important;
  color: var(--oui-sub) !important;
  padding: 0.62rem 0.95rem !important;
  font-size: 0.86rem;
}

.input-group > .input-group-text + .form-control {
  margin-left: 0.4rem;
}

.form-text, .form-text.text-danger, small.text-danger {
  display: block;
  margin-top: 0.35rem;
  color: var(--oui-red-ink) !important;
  font-size: 0.76rem;
  font-weight: 500;
}

.form-check { padding-left: 1.7em; margin-bottom: 0; }
.form-check-input {
  width: 1.1em;
  height: 1.1em;
  margin-left: -1.7em;
  margin-top: 0.17em;
  border: 1px solid #c9c9d1;
  background-color: #fff;
  box-shadow: none !important;
}
.form-check-input:checked { background-color: var(--oui-blue); border-color: var(--oui-blue); }
.form-check-input:focus { border-color: var(--oui-blue); box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.14) !important; }
.form-check-label { font-size: 0.85rem; font-weight: 500; color: var(--oui-ink); cursor: pointer; }

/* Password visibility toggle */
.pw-wrap { position: relative; }
.pw-wrap .form-control { padding-right: 2.9rem !important; }
.pw-toggle {
  position: absolute;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--oui-sub);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.95rem;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.pw-toggle:hover { background: rgba(29, 29, 31, 0.06); color: var(--oui-ink); }

/* Custom toggle switches */
.switch {
  position: relative;
  display: inline-block;
  width: 44px;
  height: 24px;
  margin: 0;
  flex: none;
  float: none;
}
.switch input { opacity: 0; width: 0; height: 0; position: absolute; }
.slider {
  position: absolute;
  inset: 0;
  cursor: pointer;
  background-color: #e4e4ea;
  border-radius: 999px;
  transition: background 0.2s ease;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.06);
}
.slider:before {
  position: absolute;
  content: "";
  height: 18px;
  width: 18px;
  left: 3px;
  top: 3px;
  background-color: #ffffff;
  border-radius: 50%;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
  transition: transform 0.2s ease;
}
input:checked + .slider { background-color: var(--oui-blue); }
input:focus-visible + .slider { box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.2); }
input:checked + .slider:before { transform: translateX(20px); }
.slider.round { border-radius: 999px; }
.slider.round:before { border-radius: 50%; }

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.68rem 0.9rem;
  border: 1px solid var(--oui-line-soft);
  border-radius: 14px;
  background: var(--oui-paper);
  margin-bottom: 0.5rem;
  font-size: 0.86rem;
  font-weight: 550;
  color: var(--oui-ink);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.switch-row:hover { border-color: var(--oui-line); background: #fcfcfd; }
.switch-row small { display: block; color: var(--oui-sub); font-weight: 450; font-size: 0.74rem; margin-top: 0.1rem; }

/* Legacy .hacks label styling (kept compatible) */
.hacks {
  position: relative;
  display: flex !important;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  width: 100%;
  height: auto;
  float: none;
  margin: 0 0 0.5rem !important;
  padding: 0.68rem 0.9rem;
  border: 1px solid var(--oui-line-soft);
  border-radius: 14px;
  font-size: 0.86rem;
  font-weight: 550;
}

/* --------------------------------------------------------------------------
   Tables & DataTables
   -------------------------------------------------------------------------- */
.table-responsive { border-radius: 14px; }

.table {
  --bs-table-bg: transparent;
  color: var(--oui-ink) !important;
  border-color: var(--oui-line-soft) !important;
  font-size: 0.85rem;
  margin-bottom: 0;
  vertical-align: middle;
}

.table > :not(caption) > * > * {
  padding: 0.8rem 0.95rem !important;
  background-color: transparent !important;
  box-shadow: none !important;
}

.table thead th {
  background: #f9f9fb !important;
  color: var(--oui-sub) !important;
  font-size: 0.68rem !important;
  font-weight: 700 !important;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  border-bottom: 1px solid var(--oui-line) !important;
  border-top: 0 !important;
  padding: 0.78rem 0.95rem !important;
  white-space: nowrap;
}

.table tbody td {
  border-color: var(--oui-line-soft) !important;
  vertical-align: middle;
}

.table-bordered > :not(caption) > * > *,
.table-bordered th, .table-bordered td {
  border-left: 0 !important;
  border-right: 0 !important;
  border-top: 0 !important;
  border-bottom: 1px solid var(--oui-line-soft) !important;
}

.table-bordered thead th { border-bottom: 1px solid var(--oui-line) !important; }

.table tbody tr:last-child td { border-bottom: 0 !important; }

.table-hover > tbody > tr:hover > * {
  background-color: rgba(6, 103, 216, 0.035) !important;
}

.table-sm > :not(caption) > * > * { padding: 0.55rem 0.7rem !important; }

.table td .btn-icon { vertical-align: middle; }

/* DataTables chrome */
.dataTables_wrapper { padding-top: 0.15rem; }
.dataTables_wrapper .row:first-child,
.dataTables_wrapper .row:last-child { --bs-gutter-y: 0.6rem; align-items: center; }
div.dataTables_wrapper div.dataTables_length,
div.dataTables_wrapper div.dataTables_filter,
div.dataTables_wrapper div.dataTables_info,
div.dataTables_wrapper div.dataTables_paginate { font-size: 0.8rem; color: var(--oui-sub); }
div.dataTables_wrapper div.dataTables_length { padding: 0.35rem 0.25rem 0.6rem; }
div.dataTables_wrapper div.dataTables_filter { padding: 0.1rem 0.25rem 0.6rem; }
div.dataTables_wrapper div.dataTables_filter input {
  border: 1px solid var(--oui-line);
  border-radius: 999px;
  background: #fff;
  padding: 0.42rem 0.9rem;
  margin-left: 0.5rem;
  font-size: 0.82rem;
  color: var(--oui-ink);
  outline: none;
}
div.dataTables_wrapper div.dataTables_filter input:focus {
  border-color: var(--oui-blue);
  box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.14);
}
div.dataTables_wrapper div.dataTables_length select {
  border: 1px solid var(--oui-line);
  border-radius: 999px;
  background-color: #fff;
  padding: 0.3rem 1.7rem 0.3rem 0.8rem;
  font-size: 0.8rem;
  color: var(--oui-ink);
  margin: 0 0.3rem;
}
div.dataTables_wrapper div.dataTables_info { padding: 0.5rem 0.25rem 0; }
div.dataTables_wrapper div.dataTables_paginate { padding: 0.35rem 0 0; }

.pagination { margin-bottom: 0; gap: 2px; }
.pagination .page-link,
.page-link {
  border: 1px solid var(--oui-line) !important;
  background: #fff !important;
  color: var(--oui-ink) !important;
  border-radius: 999px !important;
  min-width: 34px;
  height: 34px;
  padding: 0 0.6rem !important;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.8rem;
  font-weight: 550;
  margin: 0 2px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}
.pagination .page-link:hover { border-color: #c9c9d1 !important; color: var(--oui-ink) !important; background: #fafafa !important; }
.pagination .page-item.active .page-link,
.page-item.active .page-link {
  background: var(--oui-ink) !important;
  border-color: var(--oui-ink) !important;
  color: #ffffff !important;
}
.pagination .page-item.disabled .page-link { opacity: 0.45; background: #fff !important; color: var(--oui-sub) !important; }

.dataTables_wrapper .dataTables_processing {
  border-radius: 16px;
  border: 1px solid var(--oui-line);
  box-shadow: var(--oui-shadow-pop);
  background: #fff;
  color: var(--oui-ink);
  font-size: 0.82rem;
  font-weight: 550;
  padding: 0.8rem 1rem;
  height: auto;
}

/* --------------------------------------------------------------------------
   Badges, chips & alerts
   -------------------------------------------------------------------------- */
.badge {
  border-radius: 999px !important;
  font-weight: 600 !important;
  font-size: 0.72rem !important;
  letter-spacing: 0;
  padding: 0.38em 0.72em !important;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.badge.text-dark, .badge.bg-light, .badge-soft {
  background: #f1f1f5 !important;
  color: var(--oui-ink) !important;
  border: 1px solid var(--oui-line-soft);
}
.badge.text-primary, .badge.bg-primary { background: var(--oui-blue-soft) !important; color: var(--oui-blue) !important; border: 1px solid rgba(6, 103, 216, 0.16); }
.badge.text-success, .badge.bg-success { background: rgba(15, 157, 110, 0.1) !important; color: #0b7a56 !important; border: 1px solid rgba(15, 157, 110, 0.2); }
.badge.text-danger, .badge.bg-danger { background: rgba(255, 66, 100, 0.09) !important; color: var(--oui-red-ink) !important; border: 1px solid rgba(255, 66, 100, 0.2); }
.badge.text-warning, .badge.bg-warning { background: rgba(245, 158, 11, 0.12) !important; color: #92400e !important; border: 1px solid rgba(245, 158, 11, 0.22); }
.badge.text-white, .badge.bg-dark { background: var(--oui-ink) !important; color: #fff !important; }

.chip-row { display: flex; flex-wrap: wrap; gap: 0.4rem; }

.chip {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  height: 32px;
  padding: 0 0.8rem;
  border-radius: 999px;
  border: 1px solid var(--oui-line);
  background: #ffffff;
  color: var(--oui-ink);
  font-size: 0.78rem;
  font-weight: 560;
  letter-spacing: -0.01em;
  box-shadow: 0 1px 3px rgba(18, 21, 44, 0.06);
  white-space: nowrap;
}

.chip .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--oui-faint); }
.chip.chip-on .dot { background: var(--oui-green); box-shadow: 0 0 0 3px rgba(15, 157, 110, 0.14); }
.chip.chip-off { color: var(--oui-sub); background: #f6f6f8; box-shadow: none; border-color: transparent; }
.chip.chip-off .dot { background: #c4c4cc; }
.chip.chip-accent {
  background: var(--oui-grad);
  border-color: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 2px 5px rgba(48, 44, 152, 0.125);
}
.chip.chip-accent .dot { background: #fff; box-shadow: none; }

.alert {
  border-radius: 16px !important;
  border: 1px solid var(--oui-line) !important;
  background: var(--oui-paper) !important;
  color: var(--oui-ink) !important;
  font-size: 0.86rem;
  padding: 0.85rem 1.05rem !important;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
  margin-bottom: 0.9rem;
}

.alert-success { border-color: rgba(15, 157, 110, 0.3) !important; background: #ecfdf5 !important; color: #065f46 !important; }
.alert-danger  { border-color: rgba(255, 66, 100, 0.3) !important; background: #fff1f2 !important; color: #be123c !important; }
.alert-warning { border-color: rgba(245, 158, 11, 0.35) !important; background: #fffbeb !important; color: #92400e !important; }
.alert-info    { border-color: rgba(6, 103, 216, 0.22) !important; background: #eff6ff !important; color: #1e40af !important; }
.alert-secondary, .alert-dark {
  background: var(--oui-paper) !important;
  border-color: var(--oui-line) !important;
  color: var(--oui-ink) !important;
}

/* Pastel gradient welcome banner (dashboard-hero accent) */
.welcome-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.9rem;
  padding: 1rem 1.15rem;
  background:
    radial-gradient(90% 140% at 100% 0%, rgba(255, 255, 255, 0.55), rgba(255, 255, 255, 0) 60%),
    linear-gradient(115deg, #e7f1ff 0%, #eef0ff 48%, #f8ecff 100%);
  border: 1px solid rgba(6, 103, 216, 0.14);
  border-radius: 20px;
  box-shadow: 0 2px 10px rgba(6, 103, 216, 0.05);
  margin-bottom: 0.9rem;
  overflow: hidden;
}

.welcome-bar .welcome-icon {
  width: 42px;
  height: 42px;
  border-radius: 14px;
  background: var(--oui-grad);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 1.05rem;
  flex: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 4px 12px rgba(48, 44, 152, 0.22);
}

.welcome-bar .welcome-title { font-size: 0.95rem; font-weight: 680; letter-spacing: -0.025em; line-height: 1.25; color: var(--oui-ink); }
.welcome-bar .welcome-sub { font-size: 0.79rem; color: #55556b; }

.welcome-bars {
  margin-left: auto;
  display: flex;
  align-items: flex-end;
  gap: 5px;
  height: 34px;
  padding-right: 0.35rem;
  flex: none;
}
.welcome-bars span {
  width: 7px;
  border-radius: 4px;
  background: linear-gradient(180deg, #4f8ff7, #0667d8);
  opacity: 0.8;
}
.welcome-bars span:nth-child(1) { height: 35%; opacity: 0.45; }
.welcome-bars span:nth-child(2) { height: 60%; opacity: 0.6; }
.welcome-bars span:nth-child(3) { height: 45%; opacity: 0.5; }
.welcome-bars span:nth-child(4) { height: 85%; opacity: 0.85; }
.welcome-bars span:nth-child(5) { height: 100%; }

@media (max-width: 575.98px) { .welcome-bars { display: none; } }

/* Generic list groups */
.list-group { --bs-list-group-bg: transparent; --bs-list-group-border-color: var(--oui-line-soft); border-radius: 14px; }
.list-group-item {
  background: transparent !important;
  border-color: var(--oui-line-soft) !important;
  color: var(--oui-ink) !important;
  font-size: 0.86rem;
  padding: 0.72rem 0.25rem !important;
}
.list-group-item:first-child { border-top-left-radius: 0; border-top-right-radius: 0; }
.list-group-item:last-child { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }

/* Info rows (Profile / Information card) */
.info-list { display: flex; flex-direction: column; gap: 0.5rem; }
.info-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.65rem 0.8rem;
  border: 1px solid var(--oui-line-soft);
  border-radius: 14px;
  background: #fff;
  font-size: 0.84rem;
}
.info-key { display: inline-flex; align-items: center; gap: 0.55rem; color: var(--oui-sub); font-weight: 520; }
.info-key i { color: var(--oui-faint); font-size: 0.92rem; }
.info-val { font-weight: 650; color: var(--oui-ink); font-variant-numeric: tabular-nums; }

/* --------------------------------------------------------------------------
   Stat tiles & dashboard hero
   -------------------------------------------------------------------------- */
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 0.75rem;
}

.stat-tile {
  background: var(--oui-paper);
  border: 1px solid var(--oui-line);
  border-radius: 16px;
  padding: 0.9rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
}

.stat-tile:hover {
  border-color: #cfcfd6;
  box-shadow: 0 8px 24px rgba(13, 21, 37, 0.07);
  transform: translateY(-1px);
}

.stat-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  color: var(--oui-sub);
  font-size: 0.75rem;
  font-weight: 560;
  letter-spacing: -0.01em;
  line-height: 1.25;
}

.stat-icon {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.82rem;
  flex: none;
}

.tint-blue   { background: rgba(6, 103, 216, 0.09); color: var(--oui-blue); }
.tint-green  { background: rgba(15, 157, 110, 0.11); color: #0b7a56; }
.tint-red    { background: rgba(255, 66, 100, 0.1); color: var(--oui-red-ink); }
.tint-amber  { background: rgba(245, 158, 11, 0.13); color: #9a5b06; }
.tint-violet { background: rgba(83, 65, 189, 0.1); color: #4d3cb3; }
.tint-gray   { background: #f1f1f5; color: var(--oui-sub); }

.stat-value {
  font-size: 1.5rem;
  font-weight: 700;
  letter-spacing: -0.035em;
  font-variant-numeric: tabular-nums;
  color: var(--oui-ink);
  line-height: 1.05;
}

/* Expiration countdown */
#exp {
  font-family: inherit !important;
  font-variant-numeric: tabular-nums !important;
  font-size: clamp(1.8rem, 3.6vw, 2.9rem) !important;
  font-weight: 750 !important;
  letter-spacing: -0.04em !important;
  line-height: 1.05 !important;
  color: var(--oui-ink) !important;
  text-shadow: none !important;
  margin: 0 !important;
  padding: 0.35rem 0 !important;
}

.exp-panel {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1.25rem;
  border-radius: 18px;
  border: 1px solid rgba(6, 103, 216, 0.14);
  background:
    radial-gradient(120% 150% at 100% 0%, rgba(83, 65, 189, 0.1), rgba(83, 65, 189, 0) 55%),
    linear-gradient(135deg, rgba(6, 103, 216, 0.07), rgba(6, 103, 216, 0.015));
  padding: 1.35rem 1.5rem;
  text-align: left;
}

.exp-main { min-width: 0; }

.exp-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--oui-blue);
  margin-bottom: 0.35rem;
}

.exp-sub {
  color: var(--oui-sub);
  font-size: 0.8rem;
  margin: 0.15rem 0 0;
}

.exp-sub strong { color: var(--oui-ink); font-weight: 600; }

.exp-ring {
  flex: none;
  width: 108px;
  height: 108px;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.exp-ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
.exp-ring .ring-track { fill: none; stroke: rgba(6, 103, 216, 0.12); stroke-width: 8; }
.exp-ring .ring-value {
  fill: none;
  stroke: url(#expRingGrad);
  stroke-width: 8;
  stroke-linecap: round;
  stroke-dasharray: 251.2;
  stroke-dashoffset: 63;
}
.exp-ring .ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--oui-blue);
  font-size: 1.35rem;
  line-height: 1;
}
.exp-ring .ring-center small {
  font-size: 0.58rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--oui-sub);
  margin-top: 0.25rem;
}

@media (max-width: 575.98px) {
  .exp-panel { flex-direction: column; text-align: center; }
  .exp-ring { width: 92px; height: 92px; }
}

/* --------------------------------------------------------------------------
   Auth pages
   -------------------------------------------------------------------------- */
.auth-wrap {
  min-height: calc(100vh - 200px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.25rem 0 2.5rem;
}

.auth-card {
  width: 100%;
  max-width: 440px;
  background: var(--oui-paper);
  border: 1px solid var(--oui-line);
  border-radius: 26px;
  box-shadow: 0 16px 50px rgba(13, 21, 37, 0.08), 0 2px 6px rgba(13, 21, 37, 0.03);
  padding: 2rem 1.85rem 1.7rem;
}

.auth-logo {
  width: 48px;
  height: 48px;
  border-radius: 15px;
  background: var(--oui-grad);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 1.3rem;
  margin-bottom: 1.1rem;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 6px 16px rgba(48, 44, 152, 0.22);
}

.auth-title {
  font-size: 1.5rem !important;
  font-weight: 700 !important;
  letter-spacing: -0.035em !important;
  margin-bottom: 0.3rem !important;
  line-height: 1.15;
}

.auth-sub { color: var(--oui-sub); font-size: 0.86rem; margin-bottom: 1.4rem; }

.auth-alt {
  text-align: center;
  color: var(--oui-sub);
  font-size: 0.82rem;
  margin: 1.2rem 0 0;
}
.auth-alt a { font-weight: 600; color: var(--oui-ink); }
.auth-alt a:hover { color: var(--oui-blue); }

.auth-card .btn[type="submit"] { padding-top: 0.68rem !important; padding-bottom: 0.68rem !important; font-size: 0.88rem !important; }

/* --------------------------------------------------------------------------
   Misc components
   -------------------------------------------------------------------------- */
.page-title {
  font-size: 1.35rem;
  font-weight: 700;
  letter-spacing: -0.035em;
  margin: 0 0 0.25rem;
}
.page-sub { color: var(--oui-sub); font-size: 0.84rem; margin: 0; }

.field-note {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
  font-size: 0.78rem;
  color: var(--oui-sub);
}

.divider-soft { height: 1px; background: var(--oui-line-soft); margin: 0.9rem 0; border: 0; }

.file-drop {
  display: flex;
  align-items: center;
  gap: 0.9rem;
  padding: 0.9rem;
  border: 1px dashed #cfcfd6;
  border-radius: 16px;
  background: #fafafc;
}
.file-drop input[type="file"] { font-size: 0.82rem; color: var(--oui-sub); width: 100%; }

/* Footer */
footer.fixed-bottom {
  background: rgba(246, 246, 248, 0.9) !important;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-top: 1px solid var(--oui-line) !important;
  padding-top: 0.7rem !important;
  padding-bottom: 0.7rem !important;
  z-index: 1020;
}
footer.fixed-bottom .container {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.78rem;
  color: var(--oui-sub);
}
footer .footer-brand { display: inline-flex; align-items: center; gap: 0.4rem; font-weight: 550; color: var(--oui-sub); }
footer .footer-brand i { color: var(--oui-blue); }

/* SweetAlert2 */
.swal2-popup {
  background: #ffffff !important;
  color: var(--oui-ink) !important;
  border: 1px solid var(--oui-line) !important;
  border-radius: 24px !important;
  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.16) !important;
  font-family: inherit !important;
  padding: 1.6rem 1.4rem 1.35rem !important;
}
.swal2-title { font-size: 1.18rem !important; font-weight: 680 !important; letter-spacing: -0.03em !important; color: var(--oui-ink) !important; }
.swal2-html-container { font-size: 0.86rem !important; color: var(--oui-sub) !important; }
.swal2-styled { border-radius: 999px !important; font-weight: 600 !important; font-size: 0.84rem !important; padding: 0.55rem 1.2rem !important; box-shadow: none !important; }
.swal2-styled.swal2-confirm { background: var(--oui-blue) !important; }
.swal2-styled.swal2-cancel { background: #ffffff !important; color: var(--oui-ink) !important; border: 1px solid var(--oui-line) !important; }
.swal2-styled:focus { box-shadow: 0 0 0 3px rgba(6, 103, 216, 0.18) !important; }
.swal2-input { border-radius: 14px !important; border: 1px solid var(--oui-line) !important; font-size: 0.9rem !important; box-shadow: none !important; }
.swal2-input:focus { border-color: var(--oui-blue) !important; box-shadow: 0 0 0 4px rgba(6, 103, 216, 0.14) !important; }

/* Toast */
.swal2-container.swal2-top-end .swal2-toast {
  border-radius: 16px !important;
  border: 1px solid var(--oui-line) !important;
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.12) !important;
}

/* Key blur utility */
.key-sensi { filter: blur(3px); }

/* Utility spacing tweaks */
.pt-5 { padding-top: 1.5rem !important; }
.mb-5 { margin-bottom: 1.5rem !important; }
.row > .col-lg-6 > .card, .row > [class*="col-"] > .card { margin-bottom: 0; }
.row.mb-3 { margin-bottom: 0.25rem !important; }

@media (max-width: 575.98px) {
  .card-header, .card-body { padding-left: 1rem !important; padding-right: 1rem !important; }
  .card-header { padding-top: 0.9rem !important; padding-bottom: 0.9rem !important; }
  .auth-card { padding: 1.6rem 1.25rem 1.4rem; border-radius: 22px; }
  .stat-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
}
`

// applyPanelTemplateModernTheme writes panel-modern.css into the extracted
// Panel Template, removes legacy third-party x10.mx links, rewrites upload.php
// with the themed page, and links panel-modern.css in Starter.php when an
// older template archive is installed.
func applyPanelTemplateModernTheme(doc, domain string) {
	// Clean broken third-party x10.mx link ("Lua Panel System") from Header.php
	headerPath := filepath.Join(doc, "app", "Views", "Layout", "Header.php")
	if hb, err := os.ReadFile(headerPath); err == nil {
		lines := strings.Split(string(hb), "\n")
		kept := make([]string, 0, len(lines))
		skip := false
		for _, ln := range lines {
			if strings.Contains(ln, "itachiprovip.x10.mx") {
				skip = true
				continue
			}
			if skip {
				if strings.Contains(ln, "</li>") || strings.Contains(ln, "</ul>") {
					skip = false
					if strings.Contains(ln, "</ul>") {
						kept = append(kept, ln)
					}
				}
				continue
			}
			kept = append(kept, ln)
		}
		_ = writeFileAtomic(headerPath, []byte(strings.Join(kept, "\n")), 0o644)
	}
	// Clean leftover x10.mx URLs in PHP/Manager.php and upload.php
	mgrPath := filepath.Join(doc, "PHP", "Manager.php")
	if mb, err := os.ReadFile(mgrPath); err == nil && strings.Contains(string(mb), "itachiprovip.x10.mx") {
		_ = writeFileAtomic(mgrPath, []byte(strings.ReplaceAll(string(mb), "https://itachiprovip.x10.mx/PHP/Manager.php", "/PHP/Manager.php")), 0o644)
	}
	upPath := filepath.Join(doc, "upload.php")
	if ub, err := os.ReadFile(upPath); err == nil && strings.Contains(string(ub), "maddogowner.x10.mx") {
		cleanUploadPHP := `<?php
include 'conn.php';

$libBackUrl = $BaseURL . "lib";
$targetDir = "OnlineLibZek/";
$allowedExtension = "so";
$maxFileSize = 64 * 1024 * 1024; // 64MB
date_default_timezone_set('Asia/Manila');
$current_time = date('Y-m-d H:i:s');
$PanelUrl = "https://" . ($_SERVER['SERVER_NAME'] ?? '` + domain + `') . "/";

if (!is_dir($targetDir)) {
    @mkdir($targetDir, 0755, true);
}

$ok = false;
$msg = "";
$libUrl = "";

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header("Location: " . $libBackUrl);
    exit;
}

if (empty($_FILES) && empty($_POST)) {
    $msg = "Upload failed: file exceeds the server's PHP post_max_size / upload_max_filesize limit (max 64MB).";
} elseif (!isset($_FILES["fileToUpload"]) || $_FILES["fileToUpload"]["error"] !== UPLOAD_ERR_OK) {
    $code = $_FILES["fileToUpload"]["error"] ?? -1;
    $msg = "Upload failed (PHP upload error code: " . intval($code) . "). Make sure you selected a .so file under 64MB.";
} else {
    $filename = basename($_FILES["fileToUpload"]["name"]);
    $fileExt = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
    $fileSize = intval($_FILES["fileToUpload"]["size"]);

    $stmt_check = $conn->prepare("SELECT id FROM lib WHERE file = ?");
    $stmt_check->bind_param("s", $filename);
    $stmt_check->execute();
    $stmt_check->store_result();

    if ($stmt_check->num_rows > 0) {
        $msg = "A file named '" . htmlspecialchars($filename) . "' already exists in the database.";
    } elseif ($fileExt !== $allowedExtension) {
        $msg = "Only ." . $allowedExtension . " files are allowed.";
    } elseif ($fileSize > $maxFileSize) {
        $msg = "File size exceeds the maximum limit of 64MB.";
    } else {
        $destination = $targetDir . $filename;
        if (move_uploaded_file($_FILES["fileToUpload"]["tmp_name"], $destination)) {
            @chmod($destination, 0644);
            $fileSizeFormatted = formatSizeUnits($fileSize);
            $stmt = $conn->prepare("INSERT INTO lib (file, file_type, file_size, time) VALUES (?, ?, ?, ?)");
            $stmt->bind_param("ssss", $filename, $destination, $fileSizeFormatted, $current_time);
            $stmt->execute();
            $stmt->close();
            $ok = true;
            $libUrl = $PanelUrl . $destination;
            $msg = "File uploaded successfully (" . $fileSizeFormatted . ").";
        } else {
            $msg = "Error moving uploaded file into OnlineLibZek/. Check folder permissions.";
        }
    }
    $stmt_check->close();
}

function formatSizeUnits($bytes) {
    $units = array('B', 'KB', 'MB', 'GB', 'TB');
    $index = 0;
    while ($bytes >= 1024 && $index < 4) {
        $bytes /= 1024;
        $index++;
    }
    return round($bytes, 2) . ' ' . $units[$index];
}
?><!doctype html>
<html lang="en" data-bs-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Online LIB Upload</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f6f8;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,'Inter','Helvetica Neue',Arial,sans-serif;padding:20px}
    .card{background:#fff;border:1px solid #dfdfe5;border-radius:24px;padding:28px;max-width:540px;width:100%;box-shadow:0 16px 50px rgba(13,21,37,.08),0 2px 6px rgba(13,21,37,.03)}
    .logo{width:46px;height:46px;border-radius:14px;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(110deg,#215bce,#5341bd);color:#fff;font-size:1.25rem;margin-bottom:14px;box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}
    h2{margin:0 0 6px;font-size:1.35rem;font-weight:700;letter-spacing:-.03em}
    .sub{color:#65656d;font-size:.86rem;margin:0 0 18px}
    .msg{display:flex;gap:8px;align-items:flex-start;padding:12px 14px;border-radius:14px;font-size:14px;margin-bottom:14px;border:1px solid}
    .ok{color:#065f46;background:#ecfdf5;border-color:rgba(15,157,110,.3)}
    .err{color:#be123c;background:#fff1f2;border-color:rgba(255,66,100,.3)}
    .url{display:block;word-break:break-all;background:#f6f6f8;border:1px solid #dfdfe5;border-radius:12px;padding:10px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;margin-bottom:16px}
    .btn{display:inline-flex;align-items:center;gap:6px;background:#0667d8;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-weight:600;font-size:14px;transition:background .15s ease}
    .btn:hover{background:#0071e3}
  </style>
</head>
<body>
  <div class="card">
    <span class="logo"><i class="bi bi-cloud-arrow-up"></i></span>
    <h2><?= $ok ? "Upload complete" : "Upload failed" ?></h2>
    <p class="sub">Online LIB &middot; shared .so library storage</p>
    <div class="msg <?= $ok ? "ok" : "err" ?>"><i class="bi <?= $ok ? "bi-check-circle-fill" : "bi-exclamation-octagon-fill" ?>"></i><span><?= htmlspecialchars($msg) ?></span></div>
    <?php if ($libUrl): ?>
      <code class="url"><?= htmlspecialchars($libUrl) ?></code>
    <?php endif; ?>
    <a class="btn" href="<?= htmlspecialchars($libBackUrl) ?>"><i class="bi bi-arrow-left"></i> Back to Online LIB</a>
  </div>
</body>
</html>
`
		_ = writeFileAtomic(upPath, []byte(cleanUploadPHP), 0o644)
	}
	// Allow up to 64MB .so uploads in PHP-FPM
	_ = writeFileAtomic(filepath.Join(doc, ".user.ini"), []byte("upload_max_filesize = 64M\npost_max_size = 64M\nmax_execution_time = 120\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(doc, "OnlineLibZek"), 0o755)
	_ = os.Chmod(filepath.Join(doc, "OnlineLibZek"), 0o755)
	for _, rel := range []string{
		filepath.Join("assets", "css", "panel-modern.css"),
		filepath.Join("public", "assets", "css", "panel-modern.css"),
	} {
		dst := filepath.Join(doc, rel)
		if _, err := os.Stat(dst); os.IsNotExist(err) {
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err == nil {
				_ = writeFileAtomic(dst, []byte(panelTemplateModernCSS), 0o644)
			}
		}
	}

	starterPath := filepath.Join(doc, "app", "Views", "Layout", "Starter.php")
	b, err := os.ReadFile(starterPath)
	if err != nil {
		return
	}
	s := string(b)
	s = strings.Replace(s, `<html lang="en" data-bs-theme="dark">`, `<html lang="en" data-bs-theme="light">`, 1)
	s = strings.Replace(s, `<html lang="en">`, `<html lang="en" data-bs-theme="light">`, 1)
	if !strings.Contains(s, "panel-modern.css") {
		inject := `<link rel="preconnect" href="https://fonts.googleapis.com">` + "\n" +
			`    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` + "\n" +
			`    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">` + "\n" +
			`    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">` + "\n" +
			`    <?= link_tag('assets/css/panel-modern.css') ?>` + "\n" +
			`</head>`
		s = strings.Replace(s, "</head>", inject, 1)
	}
	_ = writeFileAtomic(starterPath, []byte(s), 0o644)

}
