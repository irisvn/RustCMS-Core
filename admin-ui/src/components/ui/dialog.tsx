import { useCallback, useEffect, useId, useRef, useState } from "react";
import type * as React from "react";
import { X } from "lucide-react";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { PortalContainer } from "./portal";

/** Dialog widths (`size`). */
const WIDTHS = { sm: "max-w-sm", md: "max-w-md", lg: "max-w-2xl", xl: "max-w-4xl" } as const;

/**
 * Modal built on the native <dialog> (focus trap, Escape, inert background)
 * rather than a library that injects inline styles the CSP would block.
 * A close button sits after the content (opening still focuses the first
 * field); `closeDisabled` blocks it and Escape while the dialog is busy.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
  closeButton = true,
  closeDisabled = false,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  closeButton?: boolean;
  closeDisabled?: boolean;
  /** Buttons at the bottom, always shown: the content above them scrolls. */
  footer?: React.ReactNode;
  /** Width: `sm`, `md` (the default), `lg` or `xl`. */
  size?: "sm" | "md" | "lg" | "xl";
}) {
  const t = useT();
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  // Menus and tooltips inside render into the dialog (the top layer).
  const [element, setElement] = useState<HTMLDialogElement | null>(null);
  // Stable: a new callback each render would be detached (null) and attached
  // again on every commit, each time setting the state, which renders again.
  const attach = useCallback((el: HTMLDialogElement | null) => {
    ref.current = el;
    setElement(el);
  }, []);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } else if (!open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [open]);
  return (
    <dialog
      ref={attach}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!closeDisabled) onClose();
      }}
      className={cn(
        "m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-xl border border-border bg-popover p-0 text-foreground shadow-xl backdrop:bg-overlay",
        WIDTHS[size],
        className,
      )}
    >
      {open && (
        <PortalContainer.Provider value={element}>
          <div className={cn("relative flex flex-col", footer ? "max-h-[calc(100dvh-2rem)]" : "gap-4 p-5")}>
            <h2 id={titleId} className={cn("text-base font-semibold", closeButton && "pr-8", footer && "px-5 pt-5")}>{title}</h2>
            {footer ? (
              <>
                <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5 pt-4">{children}</div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>
              </>
            ) : children}
            {closeButton && (
              <button
                type="button"
                aria-label={t("action.close")}
                disabled={closeDisabled}
                onClick={onClose}
                className="absolute right-3 top-3 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:text-subtle-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </PortalContainer.Provider>
      )}
    </dialog>
  );
}
