import { useState } from "react";
import { DownloadIcon, CloseIcon } from "@/ui/icons";
import { usePwaInstall } from "../install";

/**
 * The one place the app asks to be installed.
 *
 * Shown on Home until the person installs it or dismisses it, and never inside the installed
 * window itself. The two cases are genuinely different products: Android and desktop Chrome
 * get a button that opens the browser's own install sheet, while iOS has no API at all and
 * gets the three taps written out in order. Anyone who dismissed it does not see it again.
 */
export function InstallBanner() {
  const { installed, dismissed, canPrompt, needsInstructions, wrongIosBrowser, install, dismiss } =
    usePwaInstall();
  const [expanded, setExpanded] = useState(false);
  const [isWorking, setIsWorking] = useState(false);

  if (installed || dismissed) return null;
  // Nothing to offer: the browser has not fired its install event, or this is an iPhone in
  // a browser that cannot install anything.
  if (!canPrompt && !needsInstructions) return null;

  return (
    <section className="relative flex flex-col gap-3 rounded-xl bg-card/70 p-4">
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss install banner"
        className="absolute right-1 top-1 grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CloseIcon size={16} aria-hidden="true" />
      </button>

      <div className="flex items-start gap-3 pr-8">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary"
          aria-hidden="true"
        >
          <DownloadIcon size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-base font-semibold text-foreground">Install Zuno</h3>
          <p className="text-sm text-muted-foreground">
            {needsInstructions
              ? "Add it to your home screen and it opens full screen, with its own icon."
              : "Keep it in your dock or home screen and it opens in its own window, without the browser."}
          </p>
        </div>
      </div>

      {canPrompt && (
        <button
          type="button"
          disabled={isWorking}
          onClick={() => {
            setIsWorking(true);
            void install().finally(() => setIsWorking(false));
          }}
          className="self-start rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/85 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {isWorking ? "Opening…" : "Install"}
        </button>
      )}

      {needsInstructions && wrongIosBrowser && (
        <p className="text-sm text-foreground">
          Your browser cannot add apps to the home screen. Open this page in{" "}
          <strong>Safari</strong> and use Share → Add to Home Screen.
        </p>
      )}

      {needsInstructions && !wrongIosBrowser && (
        <div className="flex flex-col gap-2">
          {!expanded ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="self-start rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Show me how
            </button>
          ) : (
            <ol className="flex flex-col gap-2 text-sm text-foreground">
              <li className="flex gap-2">
                <Step n={1} />
                <span>
                  Tap the <strong>Share</strong> button — the square with an arrow, in Safari's
                  toolbar.
                </span>
              </li>
              <li className="flex gap-2">
                <Step n={2} />
                <span>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </span>
              </li>
              <li className="flex gap-2">
                <Step n={3} />
                <span>
                  Tap <strong>Add</strong>. Zuno appears on your home screen like any app.
                </span>
              </li>
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span
      className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-primary/15 text-[11px] font-bold text-primary"
      aria-hidden="true"
    >
      {n}
    </span>
  );
}
