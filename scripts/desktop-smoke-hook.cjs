// Loaded only by scripts/desktop-smoke.ts through NODE_OPTIONS. Keeps every window hidden,
// waits for the app to render through the preload bridge, then exits with the result.
// This preload also runs in plain Node children, where require("electron") fails.
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function (request, ...args) {
  const result = originalLoad.call(this, request, ...args);
  if (request === "electron" && process.versions.electron && result?.app) {
    Module._load = originalLoad;
    install(result);
  }
  return result;
};

function install(electron) {
  const fs = require("node:fs");
  const resultPath = process.env.T3_DESKTOP_SMOKE_RESULT;
  const errors = [];
  let done = false;
  const finish = (ok, detail) => {
    if (done) return;
    done = true;
    fs.writeFileSync(resultPath, JSON.stringify({ ok, detail, errors }, null, 2));
    // A normal quit lets the app stop its bundled server; exit only if shutdown hangs.
    setTimeout(() => electron.app.exit(1), 15_000).unref();
    electron.app.quit();
  };

  for (const name of ["show", "showInactive", "focus", "moveTop"]) {
    electron.BrowserWindow.prototype[name] = function () {};
  }
  electron.app.focus = () => {};
  process.on("uncaughtException", (error) => errors.push(`main: ${error.stack ?? error}`));

  electron.app.on("web-contents-created", (_event, contents) => {
    contents.on("console-message", (details) => {
      if (details.level === "error") errors.push(`renderer: ${details.message}`);
    });
    contents.on("render-process-gone", (_e, details) =>
      errors.push(`renderer gone: ${details.reason}`),
    );
    contents.on("did-fail-load", (_e, code, description, url) =>
      errors.push(`load failed ${code} ${description}: ${url}`),
    );
  });

  electron.app.once("ready", () => {
    electron.app.dock?.hide();
    const started = Date.now();
    const timeout = Number(process.env.T3_DESKTOP_SMOKE_TIMEOUT_MS ?? 120_000);
    const poll = async () => {
      if (done) return;
      for (const win of electron.BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        const page = await win.webContents
          .executeJavaScript(
            `({
              url: location.href,
              bridge: typeof window.desktopBridge === "object",
              rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0,
              text: document.body?.innerText.slice(0, 300) ?? "",
              server: window.desktopBridge?.getLocalEnvironmentBootstraps?.()?.[0]?.httpBaseUrl ?? null,
            })`,
          )
          .catch(() => null);
        if (
          page?.bridge &&
          page.rendered &&
          page.server &&
          /^(https?|t3code):\/\//.test(page.url)
        ) {
          const status = await fetch(new URL("/.well-known/t3/environment", page.server)).then(
            (response) => response.status,
            (error) => String(error),
          );
          // The server answers 503 until startup finishes.
          if (status !== 200 && Date.now() - started < timeout) {
            setTimeout(poll, 1_000);
            return;
          }
          if (status !== 200) errors.push(`bundled server: ${status}`);
          // Let startup errors that follow the first render reach the log.
          setTimeout(() => finish(errors.length === 0, { ...page, status }), 3_000);
          return;
        }
      }
      if (Date.now() - started > timeout) {
        finish(false, {
          timeout: true,
          windows: electron.BrowserWindow.getAllWindows().map((win) => win.webContents.getURL()),
        });
        return;
      }
      setTimeout(poll, 1_000);
    };
    void poll();
  });
}
