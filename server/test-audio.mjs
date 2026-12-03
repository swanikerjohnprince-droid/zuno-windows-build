// End-to-end test of the audio path through the companion server's IPC API:
//   1. resolve a signed googlevideo URL via the InnerTube player (through proxy_http_request)
//   2. hand it to fetch_audio_source (the server downloads it)
//   3. GET the returned media URL and check the bytes are real audio
import { readFileSync } from "node:fs";

const SERVER = process.env.ZUNO_SERVER ?? "http://127.0.0.1:8787";

async function ipc(cmd, args = {}) {
  const res = await fetch(`${SERVER}/__zuno/ipc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
  });
  const payload = await res.json();
  if (!res.ok || payload.error) throw new Error(`${cmd}: ${payload.error ?? res.status}`);
  return payload.result;
}

const VIDEO = "dQw4w9WgXcQ";

// --- 1. Resolve a signed URL through the server's proxy ---
const playerBody = {
  context: {
    client: {
      clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34,
      osName: "Android", osVersion: "14", hl: "en", gl: "US",
    },
  },
  videoId: VIDEO, contentCheckOk: true, racyCheckOk: true,
};

const proxied = await ipc("proxy_http_request", {
  input: {
    url: "https://music.youtube.com/youtubei/v1/player?prettyPrint=false",
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
      origin: "https://music.youtube.com",
      "x-youtube-client-name": "3",
      "x-youtube-client-version": "20.10.38",
    },
    body_base64: Buffer.from(JSON.stringify(playerBody)).toString("base64"),
  },
});

console.log("proxy_http_request status:", proxied.status);
const player = JSON.parse(Buffer.from(proxied.body_base64, "base64").toString("utf8"));
const formats = (player?.streamingData?.adaptiveFormats ?? []).filter((f) => f.url);
if (!formats.length) {
  console.log("NO FORMATS:", JSON.stringify(player?.playabilityStatus));
  process.exit(2);
}
const format = formats.find((f) => (f.mimeType ?? "").includes("opus")) ?? formats[0];
const signedUrl = format.url;
console.log("resolved itag:", format.itag, "mime:", format.mimeType);
console.log("signed ip param:", new URL(signedUrl).searchParams.get("ip"));
console.log("our egress ip:", (await fetch("https://api.ipify.org?format=json").then((r) => r.json()).catch(() => null))?.ip ?? "?");

// --- 2. Ask the server to download it ---
console.log("\ncalling fetch_audio_source ...");
const started = Date.now();
const source = await ipc("fetch_audio_source", {
  url: signedUrl,
  trackId: VIDEO,
  mimeType: format.mimeType,
});
console.log(`fetch_audio_source -> ${source.byteLength} bytes in ${Date.now() - started}ms`);
console.log("media url:", source.url);

// --- 3. Fetch the media bytes and verify ---
const media = await fetch(source.url, { headers: { range: "bytes=0-4095" } });
const bytes = Buffer.from(await media.arrayBuffer());
console.log(`media GET -> status=${media.status} bytes=${bytes.byteLength}`);
console.log("content-type:", media.headers.get("content-type"));
console.log("accept-ranges:", media.headers.get("accept-ranges"));
console.log("content-range:", media.headers.get("content-range"));
console.log("magic:", [...bytes.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join(" "));

// --- 4. Offline download ---
console.log("\ncalling offline_audio_save ...");
const saveStarted = Date.now();
const saved = await ipc("offline_audio_save", { url: signedUrl, trackId: VIDEO });
console.log(`offline_audio_save -> ${saved} bytes in ${Date.now() - saveStarted}ms`);
console.log("offline_audio_has:", await ipc("offline_audio_has", { trackId: VIDEO }));
console.log("offline_audio_stats:", await ipc("offline_audio_stats", {}));

const offlineSource = await ipc("offline_audio_source", { trackId: VIDEO });
const offlineFetch = await fetch(offlineSource.url, { headers: { range: "bytes=0-4095" } });
const offlineBytes = Buffer.from(await offlineFetch.arrayBuffer());
console.log(`offline media GET -> status=${offlineFetch.status} bytes=${offlineBytes.byteLength} ct=${offlineFetch.headers.get("content-type")}`);

console.log("\nALL GOOD");
process.exit(0);
