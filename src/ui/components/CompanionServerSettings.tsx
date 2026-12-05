import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { CheckIcon, GlobalIcon } from "@/ui/icons";
import { IS_WEB_BUILD } from "@/internal/buildTarget";
import {
  configuredServerBase,
  forgetServerBase,
  hasStoredServerBase,
  rememberServerBase,
  rememberServerKey,
  serverKey,
} from "../../bridge/serverOrigin";

/**
 * Points the app at a companion server.
 *
 * This is the one setting that makes the web build usable on a phone. A desktop can find
 * the server on loopback, and a build made with `VITE_ZUNO_SERVER_URL` starts out knowing
 * where it is — but an installed app on a phone has no address bar to put `?server=` in,
 * no terminal to run a server from, and no way to reach a loopback address that belongs to
 * some other machine. Typing an address here is the only way in.
 *
 * It stores into the same `localStorage` keys `serverBase()` already reads, so nothing has
 * to be told the address changed — the next request simply goes somewhere new. A reload is
 * asked for only because the running page already opened a stream to the old server.
 */

const CARD = "flex flex-col gap-5 rounded-2xl bg-card/50 p-6";
const FIELD =
  "min-w-0 flex-1 rounded-lg bg-background px-2.5 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-inset focus:ring-ring/60";
const PILL =
  "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-card disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; signedIn: boolean }
  | { status: "error"; message: string };

/**
 * Accepts what a person actually types.
 *
 * `192.168.1.20:8787`, `http://192.168.1.20:8787/`, and a full URL all have to work, since
 * the port is not obvious and phones do not autocomplete it. A bare host gets `http://`,
 * which is right for a server on a home network; one behind a real TLS certificate already
 * carries its scheme.
 */
function normalizeServerAddress(input: string): string {
  let value = input.trim();
  if (!value) return "";
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, "");
}

export function CompanionServerSettings() {
  const [address, setAddress] = useState(() => configuredServerBase());
  const [key, setKey] = useState(() => serverKey());
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [saved, setSaved] = useState(false);
  const [hasOwnServer, setHasOwnServer] = useState(hasStoredServerBase);

  /*
   * A `?server=` link writes the address before this component ever mounts, and so does the
   * discovery fallback. Showing the stored value rather than an empty field is what makes
   * the row look like a setting instead of a prompt to type the same thing again.
   */
  useEffect(() => {
    setAddress(configuredServerBase());
    setKey(serverKey());
  }, []);

  const runTest = useCallback(async () => {
    const base = normalizeServerAddress(address);
    if (!base) return;
    setTest({ status: "testing" });
    try {
      // Health answers without a key, so this can tell "wrong address" apart from
      // "right address, wrong key" — the two failures people actually hit.
      const response = await fetch(`${base}/__zuno/health`, { signal: AbortSignal.timeout(8000) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.ok !== true) {
        setTest({ status: "error", message: `That address answered HTTP ${response.status}, not a Zuno server.` });
        return;
      }
      setTest({ status: "ok", signedIn: Boolean(body.signedIn) });
    } catch (error) {
      setTest({
        status: "error",
        message:
          error instanceof Error && error.name === "TimeoutError"
            ? "No answer within 8 seconds."
            : "Could not reach that address. Check it is running and on the same network.",
      });
    }
  }, [address]);

  const save = useCallback(() => {
    const base = normalizeServerAddress(address);
    if (!base) {
      forgetServerBase();
    } else {
      rememberServerBase(base);
    }
    rememberServerKey(key.trim());
    setAddress(configuredServerBase());
    setHasOwnServer(hasStoredServerBase());
    setSaved(true);
    // The event stream and any in-flight download still point at the old address; the keys
    // are read afresh on every request, but the stream is not re-opened until a reload.
    window.setTimeout(() => window.location.reload(), 600);
  }, [address, key]);

  /*
   * Not a desktop concern: the Tauri build talks to Rust in its own process, and the
   * one-origin web build already has its server. Everything else — a hosted PWA, an
   * installed app on a phone — may need to be pointed somewhere by hand.
   */
  if (!IS_WEB_BUILD) return null;

  return (
    <section className={CARD} aria-labelledby="companion-server-title">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary"
            aria-hidden="true"
          >
            <GlobalIcon size={18} />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-lg font-semibold text-foreground" id="companion-server-title">
              Companion server
            </h2>
            <p className="text-sm text-muted-foreground">
              Where the app fetches music from. On a phone this is a server you run on a
              computer or host yourself.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Server address
          <input
            className={FIELD}
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="http://192.168.1.20:8787"
            value={address}
            aria-label="Companion server address"
            onChange={(event) => {
              setAddress(event.target.value);
              setTest({ status: "idle" });
              setSaved(false);
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Access key
          <input
            className={FIELD}
            type="password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Only if the server asks for one"
            value={key}
            aria-label="Companion server access key"
            onChange={(event) => {
              setKey(event.target.value);
              setSaved(false);
            }}
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={PILL} onClick={() => void runTest()} disabled={!address.trim() || test.status === "testing"}>
            {test.status === "testing" ? "Testing…" : "Test"}
          </button>
          <button
            type="button"
            className={cn(PILL, "bg-primary text-primary-foreground hover:bg-primary/85")}
            onClick={save}
          >
            Save and reload
          </button>
          {hasOwnServer && (
            <button
              type="button"
              className={cn(PILL, "text-destructive hover:bg-destructive/10")}
              onClick={() => {
                forgetServerBase();
                rememberServerKey("");
                setAddress("");
                setKey("");
                setHasOwnServer(false);
                setTest({ status: "idle" });
                setSaved(false);
              }}
            >
              Use this origin
            </button>
          )}
        </div>

        {test.status === "ok" && (
          <p className="flex items-center gap-2 text-sm text-emerald-500">
            <CheckIcon size={16} aria-hidden="true" />
            Reached the server{test.signedIn ? " — YouTube Music is signed in." : "."}
          </p>
        )}
        {test.status === "error" && <p className="text-sm text-destructive">{test.message}</p>}
        {saved && <p className="text-sm text-muted-foreground">Saved. Reloading…</p>}
      </div>
    </section>
  );
}
