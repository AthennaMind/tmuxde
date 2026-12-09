// Apply the cached theme before first paint. Keep in sync with
// src/theme/ThemeProvider.tsx, src/theme/themeTokens.ts and
// src/theme/reduceMotion.ts.
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem("theme");
    if (theme === "system") {
      theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
  } catch (e) {}
  if (theme !== "light") theme = "dark";
  var root = document.documentElement;
  root.classList.add(theme);
  root.style.colorScheme = theme;

  // The compiled theme: our own CSS text with :root.dark and :root.light
  // blocks, and the status bar color per scheme. Text the engine never
  // writes is refused, like src/theme/themeTokens.ts does.
  var meta = { dark: "#0a0b0a", light: "#fcfdfb" };
  var hex = /^#[0-9a-f]{6}$/;
  try {
    var cached = JSON.parse(localStorage.getItem("tmuxde-theme-css") || "null");
    if (
      cached &&
      cached.v === 1 &&
      typeof cached.css === "string" &&
      cached.css.length <= 65536 &&
      !/url\(|@import|image-set\(|expression\(|javascript:|[<>\\]/i.test(cached.css)
    ) {
      if (cached.css) {
        var style = document.createElement("style");
        style.id = "tmuxde-theme";
        style.textContent = cached.css;
        document.head.appendChild(style);
      }
      if (cached.meta && hex.test(cached.meta.dark)) meta.dark = cached.meta.dark;
      if (cached.meta && hex.test(cached.meta.light)) meta.light = cached.meta.light;
    }
  } catch (e) {}
  var tag = document.querySelector('meta[name="theme-color"]');
  if (tag) tag.setAttribute("content", meta[theme]);

  // The reduce motion setting. "on" adds the class, anything else leaves
  // motion to the device.
  try {
    if (localStorage.getItem("tmuxde-reduce-motion") === "on") root.classList.add("reduce-motion");
  } catch (e) {}

  // The desktop app without its native title bar. Keep in sync with
  // src/shared/desktop.ts.
  var agent = navigator.userAgent;
  if (agent.indexOf("TmuxDE-Desktop/") !== -1 && agent.indexOf("TitleBar/overlay") !== -1) {
    root.setAttribute("data-desktop-titlebar", "overlay");
  }
})();
