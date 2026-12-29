// Standalone public HTML adapter. The landing navbar is the only language control.
// Keep this key aligned with src/lib/language-preference.ts (validated by tests).
(function () {
  var language = "en";
  try {
    language = localStorage.getItem("susruta_language") === "te" ? "te" : "en";
  } catch (_) {}
  var pathname = location.pathname;
  var telugu = pathname.indexOf("/te/") === 0;
  var target =
    language === "te" && !telugu
      ? "/te" + pathname
      : language === "en" && telugu
        ? pathname.slice(3)
        : null;
  document.documentElement.lang = language;
  if (target) {
    document.documentElement.style.visibility = "hidden";
    location.replace(target + location.search + location.hash);
  }
})();
