// Parts of the panel's forms, shared with v2 extensions (`ui` 5): a field's
// frame (label, help, error and the ids that tie them to the control), the
// error line, the repeater's icon buttons and a repeater row's card.
import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/input";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/** What the control of a field carries: whether it is invalid, and the ids of its help and error. */
export interface FieldAria {
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

/** A field's error line (an alert, read when it appears). */
export function FieldError({ id, className, children }: { id?: string; className?: string; children: React.ReactNode }) {
  return <p id={id} role="alert" className={cn("text-xs leading-5 text-destructive", className)}>{children}</p>;
}

/**
 * A form field's frame: its label (with `*` when required), the control
 * (`children`, or a function given the control's aria attributes), its help
 * and its error. The control's id is `id`; help and error are `{id}-help` and
 * `{id}-error`.
 */
export function FormField({ id, label, help, error, required = false, showLabel = true, tableCell = false, className, children }: {
  id: string;
  label: React.ReactNode;
  help?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  /** Without a label element (a checkbox labels itself). */
  showLabel?: boolean;
  /** In a table row: label and help only for screen readers on wide screens. */
  tableCell?: boolean;
  className?: string;
  children: React.ReactNode | ((aria: FieldAria) => React.ReactNode);
}) {
  const describedBy = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  const aria: FieldAria = { ...(error ? { "aria-invalid": true as const } : {}), ...(describedBy ? { "aria-describedby": describedBy } : {}) };
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {showLabel && (
        <Label htmlFor={id} className={cn(tableCell && "md:sr-only")}>
          {label}
          {required && <span className="text-destructive"> *</span>}
        </Label>
      )}
      {typeof children === "function" ? children(aria) : children}
      {help && <p id={`${id}-help`} className={cn("text-xs leading-5 text-muted-foreground", tableCell && "md:sr-only")}>{help}</p>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

/** A small icon button named `label` (repeater rows). */
export function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Button type="button" variant="ghost" size="icon" className="size-7 [&_svg]:size-4" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}

/** A repeater row's card, its bar and its body (one place for the forms and extensions). */
export const rowCard = (invalid: boolean) => cn("rounded-lg border bg-card", invalid ? "border-destructive" : "border-border");
export const ROW_BAR = "flex items-center gap-1 border-b border-border px-2 py-1.5";
export const ROW_TITLE = "min-w-0 flex-1 truncate px-1 text-sm font-medium";
export const ROW_BODY = "grid grid-cols-1 gap-4 p-4 md:grid-cols-2";

/**
 * A row of a list edited in place, as the forms' repeaters draw it: a card
 * with a bar (its title, `actions`, then move up, move down and remove) above
 * its body. A move given as `null` shows disabled (the first or last row);
 * left out, it is not shown.
 */
export function RepeaterRow({ title, invalid = false, actions, onMoveUp, onMoveDown, onRemove, bodyClassName, children }: {
  title: React.ReactNode;
  invalid?: boolean;
  actions?: React.ReactNode;
  onMoveUp?: (() => void) | null;
  onMoveDown?: (() => void) | null;
  onRemove?: () => void;
  bodyClassName?: string;
  children?: React.ReactNode;
}) {
  const t = useT();
  return (
    <div className={rowCard(invalid)}>
      <div className={ROW_BAR}>
        <span className={ROW_TITLE}>{title}</span>
        {actions}
        {onMoveUp !== undefined && <IconButton label={t("repeater.moveUp")} onClick={() => onMoveUp?.()} disabled={!onMoveUp}><ChevronUp /></IconButton>}
        {onMoveDown !== undefined && <IconButton label={t("repeater.moveDown")} onClick={() => onMoveDown?.()} disabled={!onMoveDown}><ChevronDown /></IconButton>}
        {onRemove && <IconButton label={t("repeater.remove")} onClick={onRemove}><Trash2 /></IconButton>}
      </div>
      {children !== undefined && <div className={cn(ROW_BODY, bodyClassName)}>{children}</div>}
    </div>
  );
}
