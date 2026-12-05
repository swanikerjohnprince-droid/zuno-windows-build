/**
 * Looks at the app the way a phone does.
 *
 * Renders the app at phone and tablet sizes and writes screenshots so the layout can be
 * judged without a device on the desk. Also prints the handful of numbers that decide
 * whether a layout is actually usable at that width — overflow, tap-target sizes, the
 * inset padding the safe-area rules produce.
 */

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../server/cdp.mjs";

const ROOT = process.cwd();
const OUT = join(ROOT, "build", "mobile-shots");
const PORT = 8793;
const BASE = `http://127.0.0.1:${PORT}/`;

mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, [join(ROOT, "server", "index.mjs")], {
  env: { ...process.env, ZUNO_PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on("data", (d) => process.stdout.write(`[server] ${d}`));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function shoot(client, name) {
  const { data } = await client.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`  wrote ${name}.png`);
}

/** Clicks the first button whose text matches, the way a finger would. */
async function clickText(client, text) {
  const clicked = await client.evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (node) => node.textContent.trim().toLowerCase() === ${JSON.stringify(text.toLowerCase())},
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  return clicked === true;
}

/** Clears the first-launch dialogs so the screenshot is of the app, not of the welcome. */
async function settle(client) {
  // The welcome card fades on its own, but only after the loading screen has gone.
  await wait(5000);
  for (const text of ["Got it", "Skip tour", "Skip step", "Not now", "Maybe later", "Continue"]) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await clickText(client, text))) break;
      await wait(400);
    }
  }
  // Escape leaves the tour, which is the tour's own documented way out.
  await client.evaluate(`window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  )`);
  await wait(1200);
}

async function phone(client, width, height, scale) {
  await client.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: true,
  });
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}

async function main() {
  await wait(2500);

  const { client, close } = await launchBrowser({
    url: BASE,
    port: 9333,
    match: `127.0.0.1:${PORT}`,
    extraArgs: ["--hide-scrollbars"],
  });

  try {
    await client.send("Page.enable");
    await client.send("Runtime.enable");

    // A phone: 390 by 844 at 3x, touch, mobile.
    await phone(client, 390, 844, 3);
    await wait(6000);
    await settle(client);
    await wait(800);
    await shoot(client, "phone-home");

    // What the page thinks it is, and how the chrome measures.
    const facts = await client.evaluate(`JSON.stringify({
      viewport: [window.innerWidth, window.innerHeight],
      dpr: window.devicePixelRatio,
      display: matchMedia("(display-mode: standalone)").matches ? "standalone" : "browser",
      coarse: matchMedia("(pointer: coarse)").matches,
      hover: matchMedia("(hover: hover)").matches,
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
      themeColor: document.querySelector('meta[name="theme-color"]')?.content,
      themeColorMedia: document.querySelector('meta[name="theme-color"]')?.getAttribute("media"),
      appleStatusBar: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content ?? "missing",
      tapHighlight: getComputedStyle(document.body).webkitTapHighlightColor,
      overscroll: getComputedStyle(document.body).overscrollBehavior,
      bodyFont: getComputedStyle(document.body).fontSize,
      searchInputFont: (() => {
        const input = document.querySelector("input");
        return input ? getComputedStyle(input).fontSize : "no input";
      })(),
      contentLeft: Math.round(
        document.querySelector("[data-page-scroll-root]")?.getBoundingClientRect().left ?? -1,
      ),
      contentWidth: Math.round(
        document.querySelector("[data-page-scroll-root]")?.getBoundingClientRect().width ?? -1,
      ),
      titleBar: (() => {
        const bar = document.querySelector("h3")?.closest("div[class*=items-stretch]");
        if (!bar) return null;
        const rect = bar.getBoundingClientRect();
        const actions = bar.querySelector('[aria-label="App actions"]')?.getBoundingClientRect();
        return {
          right: Math.round(rect.right),
          actionsRight: actions ? Math.round(actions.right) : null,
          fits: actions ? actions.right <= window.innerWidth + 1 : null,
        };
      })(),
      playerBar: (() => {
        const bar = document.querySelector(".group\\\\/playerbar");
        if (!bar) return null;
        const rect = bar.getBoundingClientRect();
        return {
          height: Math.round(rect.height),
          scrollWidth: bar.scrollWidth,
          clientWidth: bar.clientWidth,
          overflow: bar.scrollWidth - bar.clientWidth,
        };
      })(),
      smallestTapTargets: [...document.querySelectorAll("button")]
        .map((node) => ({
          label: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 28),
          size: Math.round(node.getBoundingClientRect().width) + "x"
            + Math.round(node.getBoundingClientRect().height),
        }))
        .filter((entry) => entry.size.split("x").some((value) => Number(value) < 32))
        .slice(0, 12),
    })`);
    console.log(facts);

    // The search sheet, opened from the search bar. It is a full-screen overlay on a phone,
    // so this is the one place a phone can tell whether it respects the safe area.
    const search = await client.evaluate(`(() => {
      const button = document.querySelector('[data-onboarding="search"]');
      if (!button) return "no search button";
      button.click();
      return "opened search";
    })()`);
    console.log(search);
    await wait(900);
    await client.evaluate(`(() => {
      const input = document.querySelector('input[type="search"], input[placeholder*="Search"]');
      if (input) {
        input.focus();
        input.value = "billie";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return true;
    })()`);
    await wait(2500);
    await shoot(client, "phone-search");
    const searchFacts = await client.evaluate(`JSON.stringify({
      inputFont: (() => {
        const input = document.querySelector('input[type="search"], input[placeholder*="Search"]');
        return input ? getComputedStyle(input).fontSize : "no input";
      })(),
      overlayRight: (() => {
        const panel = document.querySelector('[role="dialog"]');
        return panel ? Math.round(panel.getBoundingClientRect().right) : null;
      })(),
    })`);
    console.log("search:", searchFacts);
    await client.evaluate(`window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    )`);
    await wait(700);

    // The library drawer, opened from the title bar the way a thumb opens it.
    const opened = await client.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="Open library"]');
      if (!button) return "no library button";
      button.click();
      return "clicked Open library";
    })()`);
    console.log(opened);
    await wait(900);
    await shoot(client, "phone-library");
    const drawer = await client.evaluate(`(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="Library"]');
      if (!panel) return null;
      const rect = panel.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        viewportWidth: window.innerWidth,
      };
    })()`);
    console.log("library drawer:", drawer);
    const closed = await client.evaluate(`(() => {
      const button = document.querySelector('[role="dialog"][aria-label="Library"] button[aria-label="Close library"]');
      if (!button) return "no close button";
      button.click();
      return "closed library";
    })()`);
    console.log(closed);
    await wait(600);

    // The DJ view, reached the way a user reaches it.
    const dj = await client.evaluate(`(() => {
      const button = [...document.querySelectorAll("button")]
        .find((node) => /dj/i.test(node.getAttribute("aria-label") ?? node.title ?? ""));
      if (!button) return "no DJ button";
      button.click();
      return "clicked " + (button.getAttribute("aria-label") ?? button.title);
    })()`);
    console.log(dj);
    await wait(7000);
    await shoot(client, "phone-dj");
    const djOverflow = await client.evaluate(`JSON.stringify({
      horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clipped: [...document.querySelectorAll("button")].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && (rect.right > window.innerWidth + 1 || rect.left < -1);
      }).map((node) => (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 24)
        + " @" + Math.round(node.getBoundingClientRect().left) + "-" + Math.round(node.getBoundingClientRect().right)),
    })`);
    console.log("dj overflow:", djOverflow);

    // A tablet, for the iPad case.
    await phone(client, 834, 1194, 2);
    await client.evaluate(`window.location.href = ${JSON.stringify(BASE)}`);
    await wait(6000);
    await settle(client);
    await wait(800);
    await shoot(client, "tablet-home");

    // A phone held sideways: wider than the breakpoint, and too short to be a desktop.
    await phone(client, 844, 390, 3);
    await client.evaluate(`window.location.href = ${JSON.stringify(BASE)}`);
    await wait(6000);
    await settle(client);
    await wait(800);
    await shoot(client, "phone-landscape");
    const landscape = await client.evaluate(`JSON.stringify({
      sidebarVisible: Boolean(document.querySelector('button[aria-label="Open library"]')),
      contentWidth: Math.round(
        document.querySelector("[data-page-scroll-root]")?.getBoundingClientRect().width ?? -1,
      ),
      horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    })`);
    console.log("landscape:", landscape);
  } finally {
    await close();
    server.kill("SIGTERM");
    await wait(800);
  }
}

main().catch((error) => {
  console.error(error);
  server.kill("SIGTERM");
  process.exit(1);
});
