// The panel's UI kit (`ui` level 3; level 1 had everything up to `cn`, level 2 up to `CodeBlock`). Props follow the panel's own
// components; they accept the usual HTML attributes of their element.
import type * as React from "react";

type Props<E extends keyof React.JSX.IntrinsicElements> = React.ComponentProps<E> & { className?: string };

export declare const Alert: React.FC<Props<"div"> & { variant?: "default" | "destructive" | "warning" }>;
/**
 * Colors from the panel's tokens; other names (any string is accepted) show gray. Panels up to 0.13.1 have no
 * `info` (it shows as a neutral badge).
 */
export declare const Badge: React.FC<
  Props<"span"> & { color?: "gray" | "primary" | "info" | "success" | "warning" | "danger" | (string & {}) }
>;
export declare const Button: React.FC<
  Props<"button"> & { variant?: "default" | "outline" | "ghost" | "destructive" | "secondary" | "link"; size?: "default" | "sm" | "lg" | "icon" }
>;
export declare function buttonVariants(options?: { variant?: string; size?: string; className?: string }): string;
export declare const Card: React.FC<Props<"div">>;
export declare const CardContent: React.FC<Props<"div">>;
export declare const CardHeader: React.FC<Props<"div">>;
export declare const CardTitle: React.FC<Props<"h3">>;
export declare const Checkbox: React.FC<Omit<Props<"input">, "type" | "ref"> & { indeterminate?: boolean }>;
export declare const Switch: React.FC<Omit<Props<"button">, "onChange"> & { checked: boolean; onCheckedChange: (checked: boolean) => void }>;
/** A modal; a close button (×) is shown unless `closeButton={false}`; `closeDisabled` blocks it and Escape. */
export declare const Dialog: React.FC<{
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  closeButton?: boolean;
  closeDisabled?: boolean;
  /** ui 5: buttons at the bottom, always shown (the content scrolls). */
  footer?: React.ReactNode;
  /** ui 5: `sm`, `md` (default), `lg`, `xl`. */
  size?: "sm" | "md" | "lg" | "xl";
}>;
export declare const Input: React.FC<Props<"input">>;
export declare const Label: React.FC<Props<"label">>;
export declare const NativeSelect: React.FC<Props<"select">>;
export declare const Textarea: React.FC<Props<"textarea">>;
export declare const Page: React.FC<Props<"div">>;
export declare const PageHeader: React.FC<{ title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; eyebrow?: React.ReactNode }>;
export declare const Loading: React.FC<{ label?: string }>;
export declare const ErrorState: React.FC<{ error: unknown }>;
export declare function cn(...inputs: Array<string | false | null | undefined>): string;

// ui 2

/** Controlled tabs (`value` from e.g. `props.path`). */
export declare const Tabs: React.FC<{ value: string; onValueChange: (value: string) => void; className?: string; children: React.ReactNode }>;
export declare const TabsList: React.FC<Props<"div"> & { "aria-label": string }>;
export declare const TabsTrigger: React.FC<{ value: string; className?: string; disabled?: boolean; children: React.ReactNode }>;
export declare const TabsContent: React.FC<{ value: string; className?: string; children: React.ReactNode }>;

/** A menu under a button; `trigger` is the button's content. */
export declare const DropdownMenu: React.FC<{
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: "start" | "end";
  variant?: "default" | "outline" | "ghost" | "destructive" | "secondary" | "link";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
  "aria-label"?: string;
}>;
export declare const DropdownMenuItem: React.FC<{ onSelect?: () => void; destructive?: boolean; disabled?: boolean; children: React.ReactNode }>;
export declare const DropdownMenuSeparator: React.FC;
export declare const DropdownMenuLabel: React.FC<{ children: React.ReactNode }>;

/** `children`: one element that accepts `aria-describedby` and pointer/focus handlers. */
export declare const Tooltip: React.FC<{ content: React.ReactNode; children: React.ReactElement; align?: "start" | "end" | "center" }>;

export declare const Table: React.FC<Props<"table">>;
export declare const TableHeader: React.FC<Props<"thead">>;
export declare const TableBody: React.FC<Props<"tbody">>;
export declare const TableRow: React.FC<Props<"tr">>;
export declare const TableHead: React.FC<Props<"th">>;
export declare const TableCell: React.FC<Props<"td">>;
export declare const Skeleton: React.FC<Props<"div">>;
export declare const Separator: React.FC<{ orientation?: "horizontal" | "vertical"; className?: string }>;
/** Preformatted text with a copy button. */
export declare const CodeBlock: React.FC<{ code: string; label?: string; className?: string }>;


// ui 3

/**
 * Entries drawn as a record's view page draws them (ADR 0039): `schema` is an
 * infolist schema (a panel page's `PageView::Infolist`, or one the page
 * builds), `data` the values by entry name. Relation and computed entries
 * need a record page: here they show their raw value.
 */
export declare const Infolist: React.FC<{ schema: unknown; data: Record<string, unknown>; className?: string }>;

// ui 5: the forms' widgets, controlled. They only edit: the extension saves
// through its own route, where the server checks what it receives.

import type { MediaItem, RichDocument } from "./index";

/** A rich text field whose application elements (and media collection) an editor borrows. */
export interface RichFieldRef {
  resource: string;
  name: string;
}

/**
 * The forms' rich text editor. `value` is a document or `null` (none; also
 * what erasing everything gives). Documents are written in the lowest version
 * they need. `field` gives it that field's application elements; formulas
 * (version 4) are always there.
 */
export declare const RichEditor: React.FC<{
  id: string;
  label: string;
  value: RichDocument | null;
  onChange: (doc: RichDocument | null) => void;
  toolbar?: "full" | "compact";
  field?: RichFieldRef;
  collection?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}>;
/** A document as view pages show it (read-only). */
export declare const RichTextView: React.FC<{ doc: unknown; field?: RichFieldRef }>;

/** What a media input accepts. */
export interface MediaRules {
  multiple: boolean;
  /** Most files (default 1, or 20 with `multiple`). */
  max: number;
  /** Accepted types (`image/*`); empty: any. */
  accept: string[];
  /** Largest file, in bytes. */
  maxSize?: number;
  /** Images open the viewer (default: yes). */
  preview?: boolean;
  /** Media collection: uploads go there, the library opens there. */
  collection?: string;
}

/** The forms' media input: thumbnails, upload, the library, remove and reorder. */
export declare const MediaField: React.FC<{
  id: string;
  label: string;
  value: string | string[] | null;
  onChange: (value: string | string[] | null) => void;
  rules?: Partial<MediaRules>;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}>;
/** The media library dialog alone. */
export declare const MediaPicker: React.FC<{
  open: boolean;
  onClose: () => void;
  onPick: (items: MediaItem[]) => void;
  title: string;
  /** The confirm button's label. */
  action: string;
  rules: { multiple: boolean; max: number; accept: string[]; maxSize?: number; exclude?: string[]; collection?: string };
}>;
/** A media file's thumbnail (`size` in pixels, default 80). */
export declare const MediaThumb: React.FC<{ id: string; item?: MediaItem; size?: number; onOpen?: () => void; onNotImage?: () => void }>;
/** The image viewer over `images`: `open(index)`, and `viewer` to render. */
export declare function useImageViewer(images: Array<{ id: string; name?: string; alt?: string; size?: number; width?: number; height?: number }>): {
  open: (index: number) => void;
  viewer: React.ReactNode;
};
/** Whether the user may open the library and upload. */
export declare function useMediaAccess(): { library: boolean; upload: boolean };
/**
 * Uploads like the forms: CSRF, one idempotency key for every attempt, two at
 * a time among extensions' uploads, a 429 sent again after `Retry-After`;
 * never sent in another session than the one it was asked in (rejected with
 * `session_changed`). Throws the server's error.
 */
export declare function useMediaUpload(): (file: File, options?: { collection?: string; key?: string }) => Promise<MediaItem>;

/** The aria attributes a field's control carries. */
export interface FieldAria {
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}
/** A form field's frame: label (`*` when required), the control, help, error. */
export declare const FormField: React.FC<{
  id: string;
  label: React.ReactNode;
  help?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  showLabel?: boolean;
  tableCell?: boolean;
  className?: string;
  children: React.ReactNode | ((aria: FieldAria) => React.ReactNode);
}>;
/** A field's error line. */
export declare const FieldError: React.FC<{ id?: string; className?: string; children: React.ReactNode }>;
/** A repeater row: card, bar (title, actions, up, down, remove), body. A move given as `null` shows disabled. */
export declare const RepeaterRow: React.FC<{
  title: React.ReactNode;
  invalid?: boolean;
  actions?: React.ReactNode;
  onMoveUp?: (() => void) | null;
  onMoveDown?: (() => void) | null;
  onRemove?: () => void;
  bodyClassName?: string;
  children?: React.ReactNode;
}>;
/** A small icon button named `label`. */
export declare const IconButton: React.FC<{ label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }>;

