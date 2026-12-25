// Theme: DEFAULT is dark mode (Vercel Geist). Light is applied only when
// the user explicitly selected it before (persisted choice).
try {
  if (localStorage.getItem("stackpanel-theme-v2") === "light") {
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "light";
  } else {
    document.documentElement.classList.add("dark");
    document.documentElement.style.colorScheme = "dark";
  }
} catch (e) {
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}
// Language: restore the stored choice before first paint so
// html lang/dir (RTL for ar/ur/fa/he/ps) are right immediately.
try {
  var lang = localStorage.getItem("stackpanel-language");
  if (lang) {
    document.documentElement.lang = lang;
    if (["ar", "ur", "fa", "he", "ps"].indexOf(lang) >= 0) {
      document.documentElement.dir = "rtl";
    }
  }
} catch (e) { /* storage unavailable: English LTR default */ }
