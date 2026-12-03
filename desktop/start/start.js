"use strict";

// Start page of the desktop app. Go answers through window.tmuxdeStart.
(function () {
  const form = document.getElementById("connect");
  const input = document.getElementById("server");
  const button = form.querySelector("button");
  const status = document.getElementById("status");
  const error = document.getElementById("error");
  const version = document.getElementById("version");

  function post(text) {
    const webkit = window.webkit && window.webkit.messageHandlers;
    if (webkit && webkit.external) webkit.external.postMessage(text);
    else if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(text);
  }

  function send(message) {
    post("tmuxde:" + JSON.stringify(message));
  }

  window.tmuxdeStart = function (state) {
    if (state.server && (!input.value || state.connecting)) input.value = state.server;
    input.disabled = state.connecting;
    button.disabled = state.connecting;
    status.textContent = state.connecting ? "Connecting to " + state.server : "";
    error.textContent = state.error || "";
    error.hidden = !state.error;
    version.textContent = state.version ? "Version " + state.version : "";
    if (!state.connecting) input.focus();
  };

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    send({ type: "connect", server: input.value });
  });

  // The window has no title bar, so the top strip drags it. A double click
  // zooms, as the title bar would.
  document.getElementById("drag").addEventListener("mousedown", function (event) {
    if (event.button !== 0) return;
    post(event.detail === 2 ? "wails:drag:doubleclick" : "wails:drag");
  });

  // Lets Go run scripts in this page, then asks for the saved server.
  post("wails:runtime:ready");
  send({ type: "hello" });
})();
