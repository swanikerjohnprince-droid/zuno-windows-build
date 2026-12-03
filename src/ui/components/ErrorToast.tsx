import { motion } from "motion/react";
import { CloseIcon } from "@/ui/icons";
import { popupCornerToastStyle, usePopupBounds } from "../popupBounds";

/**
 * A failure, told to the user without stopping them.
 *
 * The desktop build raises a modal `window.alert` for these, which is what it has always
 * done and what its users expect. A browser cannot do the same: the dialog blocks the
 * whole renderer, so every timer, every animation and every network request in the page
 * stops until it is dismissed — and in an installed app that a user opens from their
 * home screen, a dialog that appears before the first paint is a dialog they cannot
 * get away from.
 *
 * So the web build says it with a toast instead: it appears over the app, it can be
 * dismissed, and the app keeps running underneath it.
 */
interface ErrorToastProps {
  title: string;
  detail: string;
  onDismiss: () => void;
}

export function ErrorToast({ title, detail, onDismiss }: ErrorToastProps) {
  const popupBounds = usePopupBounds();

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 24, scale: 0.96 }}
      transition={{ type: "spring", stiffness: 400, damping: 32 }}
      className="fixed bottom-28 right-5 z-50 flex max-w-md items-start gap-3 rounded-xl bg-card/95 px-4 py-3 shadow-2xl backdrop-blur"
      style={popupCornerToastStyle(popupBounds)}
      role="alert"
      aria-live="assertive"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <strong className="text-sm font-medium text-foreground">{title}</strong>
        <span className="whitespace-pre-line break-words text-sm text-muted-foreground">
          {detail}
        </span>
      </div>

      <button
        className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        type="button"
        onClick={onDismiss}
        aria-label="Close"
        title="Close"
      >
        <CloseIcon size={16} />
      </button>
    </motion.div>
  );
}
