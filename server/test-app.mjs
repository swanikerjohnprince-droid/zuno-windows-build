/**
 * Runs the whole app in a real browser and checks that music actually plays.
 *
 * The web build's playback path is the one the desktop build cannot help with: a signed
 * googlevideo URL is fetched through the companion server, decoded by the browser, and
 * played through the Web Audio engine, with the position pushed back to the UI as events.
 * Every link in that chain can break on its own, and nothing short of a browser catches
 * it.
 *
 * The test opens the app, picks a track, presses play and watches the position move. It
 * needs the companion server running:
 *
 * ```sh
 * node server/index.mjs &
 * node server/test-app.mjs [url]
 * ```
 */

import { launchBrowser } from "./cdp.mjs";

const APP_URL = process.argv[2] ?? "http://127.0.0.1:8787/";
const PORT = 9800 + Math.floor(Math.random() * 400);

/**
 * How long the track may take to load before the test gives up on it.
 *
 * Generous on purpose. The track comes from the label, whose throughput swings between
 * 70 kB/s and 1.3 MB/s on the same connection, and the server gives a stalled connection
 * a minute and then tries again — so a load can take several minutes on a bad day and
 * still be perfectly healthy.
 */
const LOAD_TIMEOUT_MS = 20 * 60_000;
/** How long the position is watched for movement. */
const PLAY_TIMEOUT_MS = 40_000;

/**
 * The track the test plays.
 *
 * A fixed track, found by searching for it, rather than whatever happens to be first in
 * the label's live "most played" list. The list is ordered by how often a song has been
 * played, so its first row changes from day to day — and the row it lands on decides how
 * many megabytes the test has to download before it can assert anything.
 *
 * This one is among the smallest on the label, and its title is plain ASCII, which keeps
 * the search itself from being the fragile part.
 */
const TRACK_TITLE = "Rose of Sharon";

/**
 * Finds the label's track list.
 *
 * The list is shown either as rows or as a grid, so the items are looked for in both
 * shapes: a row is a draggable button, a card is a div with the button role.
 */
const FIND_ROWS = `
  (() => {
    const section = [...document.querySelectorAll("section")]
      .find((candidate) => /Popular instrumentals|from shemenmusic\\.com|Results for/.test(candidate.textContent || ""));
    if (!section) return null;
    return [...section.querySelectorAll('button[draggable="true"], [role="button"][class~="group/card"]')];
  })()
`;

/** Reads the app's state out of the page: the position, the play button and the errors. */
const READ_STATE = `
  (() => {
    const seek = document.querySelector('input[aria-label="Seek"]');
    const play = [...document.querySelectorAll("button")].find(
      (button) => ["Play", "Pause", "Loading song"].includes(button.getAttribute("aria-label")),
    );
    const section = [...document.querySelectorAll("section")]
      .find((candidate) => /Popular instrumentals|from shemenmusic\\.com|Results for/.test(candidate.textContent || ""));
    const rows = section
      ? section.querySelectorAll('button[draggable="true"], [role="button"][class~="group/card"]')
      : [];
    const tabs = [...document.querySelectorAll("[data-music-tab-id]")];
    return JSON.stringify({
      position: seek ? Number(seek.value) : null,
      duration: seek ? Number(seek.max) : null,
      disabled: seek ? seek.disabled : null,
      playLabel: play ? play.getAttribute("aria-label") : null,
      rows: rows.length,
      rowTitles: [...rows].map((row) => (row.textContent || "").trim()),
      tabs: tabs.map((tab) => tab.textContent.trim()),
      title: (document.querySelector("title") || {}).textContent || "",
      downloading: /Downloading…/.test(document.body.textContent || ""),
    });
  })()
`;

async function waitFor(client, predicate, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = JSON.parse((await client.evaluate(READ_STATE)) ?? "{}");
    if (predicate(state)) return state;
    if (Date.now() > deadline) {
      throw new Error(`${what} (last state: ${JSON.stringify(state)})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function main() {
  /*
   * The browser opens a blank page first, so the engine mode can be chosen before the
   * app's scripts run: the web build defaults to Google's own player, and this test is
   * about the Web Audio engine — the one the browser has to decode for itself.
   */
  const browser = await launchBrowser({
    url: "about:blank",
    port: PORT,
    match: "about:blank",
    extraArgs: ["--autoplay-policy=no-user-gesture-required"],
  });

  const consoleErrors = [];
  browser.client.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error" && params.type !== "warning") return;
    const text = (params.args ?? [])
      .map((arg) => arg.value ?? arg.description ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 200);
    if (text) consoleErrors.push(`[${params.type}] ${text}`);
  });
  browser.client.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push(`[exception] ${params.exceptionDetails?.exception?.description ?? ""}`.slice(0, 200));
  });
  await browser.client.send("Runtime.enable");
  await browser.client.send("Page.enable");
  await browser.client.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("audio-engine-mode", '"rust"'); } catch {}`,
  });
  await browser.client.send("Page.navigate", { url: APP_URL });

  let failures = 0;
  try {
    // The tab bar has to be there before a tab can be opened.
    await waitFor(
      browser.client,
      (state) => state.tabs.length > 0,
      60_000,
      "the tab bar never appeared",
    );

    /*
     * Open the label's tab. Its rows are draggable buttons, which makes a track easy to
     * pick: the YouTube Music rows are only clickable by their position on the page.
     */
    await browser.client.evaluate(
      `[...document.querySelectorAll("[data-music-tab-id]")]
         .find((tab) => tab.textContent.trim() === "Shemen")
         ?.click()`,
    );

    // The track list has to be there before a track can be picked.
    const listed = await waitFor(
      browser.client,
      (state) => state.rows > 0,
      60_000,
      "the track list never appeared",
    );
    console.log(`PASS the track list appeared (${listed.rows} rows)`);

    /*
     * Search for the track the test wants. Searching rather than taking the first row is
     * what makes the choice repeatable: the list itself is ordered by popularity, and that
     * order moves.
     */
    await browser.client.evaluate(
      `(() => {
         const box = document.querySelector('input[aria-label="Search shemenmusic.com"]');
         if (!box) return;
         const setter = Object.getOwnPropertyDescriptor(
           window.HTMLInputElement.prototype, "value",
         ).set;
         setter.call(box, ${JSON.stringify(TRACK_TITLE)});
         box.dispatchEvent(new Event("input", { bubbles: true }));
       })()`,
    );

    // One result, and it is the track the test asked for. The row carries the title and
    // the artist together, so the title is looked for inside it.
    const found = await waitFor(
      browser.client,
      (state) => state.rows === 1 && state.rowTitles.some((title) => title.includes(TRACK_TITLE)),
      60_000,
      `the track "${TRACK_TITLE}" never appeared`,
    );
    console.log(`PASS the track was found (${found.rows} result)`);

    // Pick it. The row is a button that carries the title and the artist.
    await browser.client.evaluate(
      `(() => {
         const rows = ${FIND_ROWS};
         rows?.[0]?.click();
       })()`,
    );
    console.log("PASS a track was picked");

    /*
     * While the track is arriving, the app has to say so.
     *
     * The label's throughput swings between 70 kB/s and 1.3 MB/s, so a track can take a
     * minute to arrive. A spinner with no number behind it is indistinguishable from a
     * spinner that will never stop, so the download reports its progress and the player
     * bar shows it.
     */
    const downloading = await waitFor(
      browser.client,
      (state) => state.downloading || (state.position !== null && state.disabled === false),
      LOAD_TIMEOUT_MS,
      "the track never finished loading",
    );
    if (downloading.downloading) {
      console.log("PASS the download reported its progress");
    } else {
      console.log("PASS the track loaded before the progress could be seen");
    }

    // The track has to load before it can play.
    const loaded = await waitFor(
      browser.client,
      (state) => state.position !== null && state.disabled === false,
      LOAD_TIMEOUT_MS,
      "the track never finished loading",
    );
    console.log(`PASS the track loaded (${loaded.duration?.toFixed(0)} s long)`);

    // Press play, unless the app already started by itself.
    if (loaded.playLabel !== "Pause") {
      await browser.client.evaluate(
        `[...document.querySelectorAll("button")]
           .find((button) => button.getAttribute("aria-label") === "Play")
           ?.click()`,
      );
    }

    const started = await waitFor(
      browser.client,
      (state) => state.playLabel === "Pause",
      20_000,
      "the app never entered the playing state",
    );
    console.log("PASS the app entered the playing state");

    // And the position has to move, at roughly the speed of time.
    const began = started.position ?? 0;
    const deadline = Date.now() + PLAY_TIMEOUT_MS;
    let latest = began;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const state = JSON.parse((await browser.client.evaluate(READ_STATE)) ?? "{}");
      latest = state.position ?? latest;
      if (latest - began > 2) break;
    }

    const advanced = latest - began;
    if (advanced > 2) {
      console.log(`PASS the position advanced (${began.toFixed(1)} s -> ${latest.toFixed(1)} s)`);
    } else {
      failures += 1;
      console.log(`FAIL the position never advanced (stuck at ${latest.toFixed(1)} s)`);
    }
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (consoleErrors.length) {
      console.log("--- the page's console ---");
      for (const line of consoleErrors.slice(0, 10)) console.log(line);
    }
    await browser.close();
  }

  console.log(failures === 0 ? "RESULT the app plays" : `RESULT ${failures} check(s) failed`);
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
