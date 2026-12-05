import { useCallback, useEffect, useState } from "react";

/**
 * The browser's install offer, such as it is.
 *
 * Three browsers, three different stories:
 *
 *  - Chrome, Edge and Samsung Internet on Android fire `beforeinstallprompt` once the app
 *    meets the installability criteria. That event carries a `prompt()` that has to be
 *    called from a user gesture, so it is stashed away until someone taps "Install".
 *  - iOS has no such event and no such API. Installing is Share → "Add to Home Screen",
 *    typed by hand, which is why that case gets instructions instead of a button.
 *  - Firefox has nothing at all, and the app should not pretend otherwise.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISSED_KEY = "zuno:install-banner-dismissed";
const INSTALLED_KEY = "zuno:install-completed";

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    if (value) localStorage.setItem(key, "true");
    else localStorage.removeItem(key);
  } catch {
    // Not remembering it only means the banner comes back next launch.
  }
}

/**
 * iPadOS 13 and later report themselves as "Macintosh", so the user-agent alone is not
 * enough — but no Mac has a touch screen, so `maxTouchPoints` breaks the tie.
 */
export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

export function isAndroidDevice(): boolean {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

/** True in Safari proper — every browser on iOS is WebKit, but only Safari can install. */
function isIosSafari(): boolean {
  if (!isIosDevice()) return false;
  const ua = navigator.userAgent;
  // Chrome, Firefox, Edge and Opera on iOS all add their own token and all are CriOS/FxiOS.
  return !/(CriOS|FxiOS|EdgiOS|OPiOS|OPT\/)/.test(ua);
}

/**
 * Whether the page is already running as the installed app.
 *
 * `navigator.standalone` is the iOS-specific answer and predates the media query; it stays
 * because iPadOS in a home-screen window does not always match `display-mode`.
 */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  if ((navigator as { standalone?: boolean }).standalone === true) return true;
  return window.matchMedia("(display-mode: standalone)").matches
    || window.matchMedia("(display-mode: window-controls-overlay)").matches
    || window.matchMedia("(display-mode: minimal-ui)").matches;
}

type Platform = "ios" | "android" | "other";

export interface InstallState {
  /** Already running as the installed app; nothing left to offer. */
  installed: boolean;
  /** iOS and iPadOS: no prompt exists, so the component shows Share instructions. */
  needsInstructions: boolean;
  /** True when this is an iPhone/iPad in a browser *other* than Safari, which cannot install. */
  wrongIosBrowser: boolean;
  /** A deferred `beforeinstallprompt`, or null when the browser has not offered one. */
  canPrompt: boolean;
  /** Dismissed this launch, or on an earlier one. */
  dismissed: boolean;
  platform: Platform;
  install: () => Promise<"accepted" | "dismissed" | "unavailable">;
  dismiss: () => void;
}

export function usePwaInstall(): InstallState {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isInstalledApp);
  const [dismissed, setDismissed] = useState(() => readFlag(DISMISSED_KEY) || readFlag(INSTALLED_KEY));

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      // Chrome would otherwise show its own mini-infobar. Keeping the event means the app
      // decides when to ask, and can ask from a button the person can actually see.
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
      writeFlag(INSTALLED_KEY, true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    // `display-mode` flips when the same page is restored inside the installed window.
    const displayQuery = window.matchMedia("(display-mode: standalone)");
    const onDisplayChange = () => setInstalled(isInstalledApp());
    displayQuery.addEventListener("change", onDisplayChange);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      displayQuery.removeEventListener("change", onDisplayChange);
    };
  }, []);

  const install = useCallback(async () => {
    if (!promptEvent) return "unavailable" as const;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    // A deferred prompt is single-use. Even a dismissal uses it up, so the browser has to
    // offer a fresh one before the app can ask again.
    setPromptEvent(null);
    if (choice.outcome === "accepted") {
      writeFlag(INSTALLED_KEY, true);
    }
    return choice.outcome;
  }, [promptEvent]);

  const dismiss = useCallback(() => {
    writeFlag(DISMISSED_KEY, true);
    setDismissed(true);
  }, []);

  const ios = isIosDevice();

  return {
    installed,
    platform: ios ? "ios" : isAndroidDevice() ? "android" : "other",
    needsInstructions: ios && !installed,
    wrongIosBrowser: ios && !isIosSafari(),
    canPrompt: Boolean(promptEvent),
    dismissed,
    install,
    dismiss,
  };
}
