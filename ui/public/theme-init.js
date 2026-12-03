// Apply cached theme before first paint. Keep in sync with ThemeProvider.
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
  // The desktop app without its native title bar. Keep in sync with
  // src/shared/desktop.ts.
  var agent = navigator.userAgent;
  if (agent.indexOf("TmuxDE-Desktop/") !== -1 && agent.indexOf("TitleBar/overlay") !== -1) {
    root.setAttribute("data-desktop-titlebar", "overlay");
  }
})();
