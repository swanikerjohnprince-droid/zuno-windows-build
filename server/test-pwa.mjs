/**
 * Checks that the web build is an installable app that opens with no network.
 *
 * Two things have to be true for the browser to offer "Install": a manifest with the
 * right fields, and a service worker that answers a navigation. This drives a headless
 * Chrome, waits for the worker, cuts the network, and reloads — the app has to come
 * back anyway.
 *
 * ```sh
 * node server/test-pwa.mjs [url]
 * ```
 */

import { launchBrowser } from "./cdp.mjs";

const APP_URL = process.argv[2] ?? "http://127.0.0.1:8787/";
const PORT = 9600 + Math.floor(Math.random() * 200);

async function main() {
  const browser = await launchBrowser({ url: APP_URL, port: PORT, match: "127.0.0.1" });

  let failures = 0;
  const check = (condition, label, detail = "") => {
    if (condition) console.log(`PASS  ${label}`);
    else {
      failures += 1;
      console.log(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
    }
  };

  try {
    await browser.client.send("Page.enable");
    await browser.client.send("Runtime.enable");
    await browser.client.send("Network.enable");

    // The manifest has to be there and say the right things.
    const manifest = await browser.client.evaluate(
      `(async () => {
         const link = document.querySelector('link[rel="manifest"]');
         if (!link) return JSON.stringify({ error: "no manifest link" });
         const response = await fetch(link.href, { cache: "no-store" });
         const text = await response.text();
         let json = null;
         try { json = JSON.parse(text); } catch {}
         return JSON.stringify({
           status: response.status,
           type: response.headers.get("content-type"),
           name: json && json.name,
           shortName: json && json.short_name,
           startUrl: json && json.start_url,
           display: json && json.display,
           icons: ((json && json.icons) || []).map((icon) => icon.sizes + " " + icon.purpose),
           raw: text.slice(0, 120),
         });
       })()`,
    );
    const parsed = JSON.parse(manifest ?? "{}");
    check(!parsed.error, "the page links to a manifest", parsed.error);
    check(parsed.status === 200, "the manifest is served", `HTTP ${parsed.status}`);
    check(
      String(parsed.type ?? "").includes("manifest+json"),
      "the manifest is served as a manifest",
      parsed.type,
    );
    check(Boolean(parsed.name && parsed.shortName), "the manifest names the app");
    check(parsed.display === "standalone", "the manifest asks for a standalone window", parsed.display);
    check(Boolean(parsed.startUrl), "the manifest has a start URL");
    check(
      (parsed.icons ?? []).some((icon) => icon.includes("192")) &&
        (parsed.icons ?? []).some((icon) => icon.includes("512")),
      "the manifest has a 192 and a 512 icon",
      (parsed.icons ?? []).join(", "),
    );

    // The service worker has to take over.
    const worker = await browser.client.evaluate(
      `(async () => {
         const deadline = Date.now() + 20000;
         for (;;) {
           const registration = await navigator.serviceWorker.getRegistration();
           if (registration && registration.active) {
             return JSON.stringify({
               scope: registration.scope,
               state: registration.active.state,
               controlled: Boolean(navigator.serviceWorker.controller),
             });
           }
           if (Date.now() > deadline) {
             const all = await navigator.serviceWorker.getRegistrations();
             return JSON.stringify({
               error: "no active worker",
               registrations: all.length,
               supported: "serviceWorker" in navigator,
               secure: window.isSecureContext,
             });
           }
           await new Promise((resolve) => setTimeout(resolve, 250));
         }
       })()`,
    );
    const workerState = JSON.parse(worker ?? "{}");
    check(!workerState.error, "the service worker registered and activated", workerState.error);
    check(workerState.state === "activated", "the worker is activated", workerState.state);

    // Now cut the network and reload. The shell has to come back from the cache.
    const consoleLines = [];
    browser.client.on("Runtime.consoleAPICalled", (params) => {
      const text = (params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
      consoleLines.push(`[${params.type}] ${text.replace(/\s+/g, " ").slice(0, 160)}`);
    });

    /*
     * A modal dialog would stop the whole renderer.
     *
     * `window.alert` blocks every script in the page until it is dismissed, so a dialog
     * raised on startup would leave the app looking frozen — and the checks below,
     * which need the renderer, would never answer. So the app must not raise one.
     */
    const dialogs = [];
    browser.client.on("Page.javascriptDialogOpening", (params) => {
      dialogs.push(`${params.type}: ${params.message}`);
    });

    await browser.client.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await browser.client.send("Page.reload", { ignoreCache: false });
    await new Promise((resolve) => setTimeout(resolve, 10_000));

    check(dialogs.length === 0, "the app does not block itself with a dialog", dialogs.join(" | "));

    let offlineState = null;
    try {
      offlineState = JSON.parse((await browser.client.evaluate(
        `JSON.stringify({
           title: document.title,
           hasRoot: Boolean(document.getElementById("root")),
           rootChildren: (document.getElementById("root") || {}).childElementCount ?? 0,
           text: (document.body.innerText || "").slice(0, 120),
         })`,
      )) ?? "{}");
    } catch (error) {
      offlineState = { error: error instanceof Error ? error.message : String(error) };
    }

    check(
      Boolean(offlineState?.hasRoot && offlineState?.rootChildren > 0),
      "the app still renders with no network",
      JSON.stringify(offlineState),
    );
    if (consoleLines.length) {
      console.log("--- the page's console ---");
      for (const line of consoleLines.slice(-8)) console.log(line);
    }
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await browser.close();
  }

  console.log(failures === 0 ? "\nRESULT the app installs and opens offline" : `\nRESULT ${failures} check(s) failed`);
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
