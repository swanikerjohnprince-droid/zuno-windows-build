import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { SpinnerSteps } from "@/components/motion/loader";
import { cn } from "@/lib/utils";
import { PlayActiveIcon, QueuePanelIcon } from "@/ui/icons";
import { tauriFetch } from "../../../datasource/youtube/tauriFetch";
import { TrackInfo } from "./TrackInfo";
import { PlaybackControls } from "./PlaybackControls";
import { SeekBar } from "./SeekBar";
import { DownloadButton } from "./DownloadButton";
import { PlaybackOptions } from "./PlaybackOptions";
import { VolumeControl } from "./VolumeControl";
import { LyricsButton } from "./LyricsButton";
import {
  useCompactPlayerBar,
  useExtraPlayerControlsAlwaysVisible,
} from "../../settings/playerControls";
import { useIsNarrow } from "@/lib/hooks/use-media-query";

interface PlayerBarProps {
  onToggleLyrics: () => void;
  onToggleQueue: () => void;
  isQueueOpen: boolean;
  onConnectionRestored: () => Promise<void>;
  handlePlayerBarClick:()=>void;
}

/*
 * Two endpoints so one being blocked does not read as "offline", and both answer 204 with an
 * empty body. This used to lead with `https://music.youtube.com/`, which is 380 KB of HTML
 * fetched only to prove the network exists — and `allSettled` requests both, so every check
 * paid for it. gstatic keeps the "can we reach Google" signal at zero bytes.
 */
const CONNECTION_CHECK_URLS = [
  "https://www.gstatic.com/generate_204",
  "https://cp.cloudflare.com/generate_204",
];

export function PlayerBar({ onToggleLyrics, onToggleQueue, isQueueOpen, onConnectionRestored,handlePlayerBarClick }: PlayerBarProps) {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [isCheckingConnection, setIsCheckingConnection] = useState(false);
 
  const connectionCheckRef = useRef<Promise<boolean> | null>(null);
  const wasOfflineRef = useRef(!navigator.onLine);
  const recoveryStartedRef = useRef(false);
  const failedChecksRef = useRef(0);

  const updateConnectionState = useCallback((connected: boolean) => {
    if (connected) failedChecksRef.current = 0;
    setIsOnline(connected);

    if (!connected) {
      wasOfflineRef.current = true;
      return;
    }

    if (wasOfflineRef.current && !recoveryStartedRef.current) {
      recoveryStartedRef.current = true;
      void onConnectionRestored();
    }
  }, [onConnectionRestored]);

  const checkConnection = useCallback(async () => {
    if (connectionCheckRef.current) return connectionCheckRef.current;

    const check = (async () => {
      if (!navigator.onLine) {
        failedChecksRef.current += 1;
        if (failedChecksRef.current >= 2) {
          updateConnectionState(false);
        } else {
          window.setTimeout(() => void checkConnection(), 1500);
        }
        return false;
      }

      const checks = await Promise.allSettled(
        CONNECTION_CHECK_URLS.map((url) =>
          tauriFetch(url, {
            cache: "no-store",
            method: "GET",
          })
        ),
      );
      const connected = checks.some((result) => result.status === "fulfilled");
      if (connected) {
        updateConnectionState(true);
      } else {
        failedChecksRef.current += 1;
        if (failedChecksRef.current >= 2) {
          updateConnectionState(false);
        } else {
          window.setTimeout(() => void checkConnection(), 1500);
        }
      }
      return connected;
    })();

    connectionCheckRef.current = check;
    try {
      return await check;
    } finally {
      connectionCheckRef.current = null;
    }
  }, [updateConnectionState]);

  useEffect(() => {
    const handleOnline = () => void checkConnection();
    const handleOffline = () => void checkConnection();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void checkConnection();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void checkConnection();

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [checkConnection, updateConnectionState]);

  useEffect(() => {
    if (isOnline) return;

    const retryTimer = window.setInterval(() => {
      void checkConnection();
    }, 5000);

    return () => window.clearInterval(retryTimer);
  }, [checkConnection, isOnline]);

  const reconnect = async () => {
    setIsCheckingConnection(true);

    try {
      await checkConnection();
    } finally {
      setIsCheckingConnection(false);
    }
  };

  const extraControlsAlwaysVisible = useExtraPlayerControlsAlwaysVisible();
  const compactPlayerBar = useCompactPlayerBar();
  /*
   * Below 640px the three-column bar does not fit. The centre column wants ~190px for the
   * transport, the left wants the artwork and a title, and the right wanted five 32px controls
   * — 176px on its own — out of the 358px left after padding. What was on screen was the
   * transport and a title clipped to three characters.
   *
   * So the narrow bar stacks instead: track and its own controls on one line, the seek bar
   * across the full width beneath, the transport centred under that. Same components, three
   * rows instead of one — which on a phone is the shape every music player has.
   */
  const isNarrow = useIsNarrow();



  return (
    <>
      <AnimatePresence>
        {!isOnline && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="flex shrink-0 items-center justify-center gap-3 overflow-hidden bg-muted px-2 py-1  text-sm text-foreground"
            role="status"
            aria-live="polite"
          >
            <span>You don't have an internet connection</span>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded px-2.5 py-1 text-xs transition-colors hover:bg-card disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void reconnect()}
              disabled={isCheckingConnection}
              aria-label="Reconnect to the internet"
            >
              {isCheckingConnection ? (
                <SpinnerSteps   size={24}  />
              ) : (
                <PlayActiveIcon size={14} aria-hidden="true" />
              )}
              <span>{isCheckingConnection ? "Checking" : "Reconnect"}</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className={cn(
          "group/playerbar flex shrink-0 flex-col bg-background",
          isNarrow
            ? "gap-0.5 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            : "gap-1 px-4 pb-3 pt-2",
        )}
        onClick={handlePlayerBarClick}
      >
        {/* Expanded: the seek bar spans the full bar above everything. */}
        {!isNarrow && !compactPlayerBar && <SeekBar />}

        <div
          className={cn(
            isNarrow
              ? "flex items-center gap-2"
              : "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4",
          )}
        >
          <div className={cn("min-w-0", isNarrow && "flex-1")}>
            <TrackInfo />
          </div>

          {/* Compact: the seek bar tucks under the controls, in the centre column only, so
              the bar keeps one row of height and the transport stays the anchor. */}
          {!isNarrow && (
            <div className="flex flex-col items-center gap-1">
              <PlaybackControls extraControlsAlwaysVisible={extraControlsAlwaysVisible} />
              {compactPlayerBar && (
                <div className="w-full min-w-[22rem]">
                  <SeekBar />
                </div>
              )}
            </div>
          )}

          <div
            className={cn(
              "flex min-w-0 items-center justify-end gap-1",
              isNarrow && "shrink-0 gap-0.5",
            )}
          >
            <div
              className={cn(
                "flex items-center gap-1",
                isNarrow && "gap-0.5",
                !extraControlsAlwaysVisible &&
                  !isNarrow &&
                  "opacity-0 focus-within:opacity-100 group-hover/playerbar:opacity-100",
              )}
            >
              <LyricsButton onToggle={onToggleLyrics} />

              <button
                type="button"
                className={cn(
                  "flex size-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isQueueOpen
                    ? "bg-card text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={onToggleQueue}
                aria-label={isQueueOpen ? "Close queue" : "Open queue"}
                title={isQueueOpen ? "Close queue" : "Open queue"}
              >
                <QueuePanelIcon size={18} />
              </button>
            </div>

            <DownloadButton />
            <PlaybackOptions />
            <VolumeControl />
          </div>
        </div>

        {/*
          The narrow bar's own rows. The transport is a second instance rather than the same
          one moved, because the desktop arrangement puts it in the grid's centre column and
          this one has to be centred under a full-width seek bar — and only one of the two is
          ever mounted, so the duplicate costs nothing.
        */}
        {isNarrow && (
          <>
            <SeekBar />
            <div className="flex items-center justify-center pb-0.5">
              <PlaybackControls extraControlsAlwaysVisible={extraControlsAlwaysVisible} />
            </div>
          </>
        )}
      </div>
    </>
  );
}
