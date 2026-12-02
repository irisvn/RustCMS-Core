// The panel's form widgets for v2 extensions (`ui` 5, ADR 0032): thin
// controlled wrappers around the widgets the panel's forms use, so an
// extension's own editors look and behave as the forms do. Nothing here
// writes: the extension's route (and the server's checks there) does.
import { useCallback, useMemo } from "react";
import { ApiError, sessionReset } from "@/api/client";
import { useSession } from "@/api/context";
import { useSchema } from "@/api/queries";
import type { ComponentSchema, MediaItem, RichNodeSchema } from "@/api/types";
import { type RichDocument, asShownDocument } from "@/lib/rich-text";
import { isEntry, isInput, isLayout } from "@/schema/form";
import { MediaInput, type MediaRules } from "./media";
import { RichEditorWidget, RichTextView as RichTextViewWidget } from "./rich-text";
import { AUTO_RETRIES, DEFAULT_RETRY_AFTER, QUEUE_CONCURRENCY, uploadMedia } from "./uploads";

/** A rich text field of a resource whose configuration an extension's editor borrows. */
export interface RichFieldRef {
  /** The resource's slug. */
  resource: string;
  /** The field's name (an input of its forms, or an entry of its view page). */
  name: string;
}

const NONE: RichNodeSchema[] = [];

/** The first component named `name` (inputs and entries, through layouts). */
function find(components: ComponentSchema[] | undefined, name: string): ComponentSchema | null {
  for (const c of components ?? []) {
    if ((isInput(c) || isEntry(c)) && c.name === name) return c;
    if (isLayout(c)) {
      const found = find(c.components, name);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The application nodes (`richNodes`) and media collection of `field`, read
 * from its resource's schema as the forms read them: the create form, else the
 * view page (a user who may not create records, or a field only existing
 * records take). Nothing when no field is
 * named, or while the schema loads; a field that does not exist is reported
 * once in the console.
 */
export function useRichField(field?: RichFieldRef): { nodes: RichNodeSchema[]; collection?: string; ready: boolean } {
  // By value: callers write `field={{ … }}` inline, a new object each render.
  const resource = field?.resource ?? "";
  const name = field?.name ?? "";
  const create = useSchema(resource, "create", undefined, { enabled: !!resource });
  const inCreate = useMemo(
    () => (create.data ? find(create.data.form.components, name) : null),
    [create.data, name],
  );
  // The view page's when the create form fails or holds no such field (one the
  // user may change on existing records only).
  const needView = !!resource && (!!create.error || (!!create.data && !inCreate));
  const view = useSchema(resource, "view", undefined, { enabled: needView });
  return useMemo(() => {
    if (!resource) return { nodes: NONE, ready: true };
    if (!inCreate && needView && !view.data && !view.error) return { nodes: NONE, ready: false };
    const schema = inCreate ? create.data : view.data;
    if (!schema) return { nodes: NONE, ready: !!create.error && !!view.error };
    const found = inCreate ?? find(schema.form.components, name) ?? find(schema.infolist?.components, name);
    if (!found) {
      console.warn(`rustcms: ${resource}.${name} is not a rich text field the user can see`);
      return { nodes: NONE, ready: true };
    }
    const nodes = ("richNodes" in found && found.richNodes) || NONE;
    const collection = "collection" in found && typeof found.collection === "string" ? found.collection : undefined;
    return { nodes, collection, ready: true };
  }, [resource, name, create.data, create.error, inCreate, needView, view.data, view.error]);
}

/**
 * The forms' rich text editor, controlled with a document: `null` when there
 * is none (also when everything is erased). Documents are written in the
 * lowest version they need, as the forms write them; the server checks them
 * where the extension saves them.
 */
export function RichEditor({ id, label, value, onChange, toolbar, field, collection, disabled, invalid = false, describedBy, onBusy }: {
  id: string;
  label: string;
  value: RichDocument | null;
  onChange: (doc: RichDocument | null) => void;
  toolbar?: "full" | "compact";
  /** The field whose application elements (and media collection) the editor takes. */
  field?: RichFieldRef;
  /** Where images are uploaded and the library opens (default: the field's). */
  collection?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}) {
  const borrowed = useRichField(field);
  const text = useMemo(() => (value ? JSON.stringify(value) : ""), [value]);
  // The editor builds its node types once: it waits for the field's.
  if (!borrowed.ready) return <div id={id} aria-busy="true" className="min-h-40 rounded-md border border-border bg-muted/40" />;
  return (
    <RichEditorWidget
      id={id}
      label={label}
      value={text}
      onChange={(next) => onChange(next ? (JSON.parse(next) as RichDocument) : null)}
      disabled={disabled}
      invalid={invalid}
      describedBy={describedBy}
      nullable
      onBusy={onBusy}
      nodes={borrowed.nodes}
      collection={collection ?? borrowed.collection}
      toolbar={toolbar === "compact" ? "compact" : undefined}
    />
  );
}

/**
 * A document as the view pages show it (read-only). `field` gives the
 * application elements their declarations (else they show as placeholders).
 */
export function RichTextView({ doc, field }: { doc: unknown; field?: RichFieldRef }) {
  const borrowed = useRichField(field);
  const shown = asShownDocument(doc);
  if (!shown) return null;
  return <RichTextViewWidget doc={shown} nodes={borrowed.nodes} />;
}

/**
 * The forms' media input, controlled with ids: one id (or `null`), or a list
 * with `rules.multiple`. Uploads go to `rules.collection`; the library opens
 * there, for users who may list media.
 */
export function MediaField({ id, label, value, onChange, rules = {}, disabled, invalid = false, describedBy, onBusy }: {
  id: string;
  label: string;
  value: string | string[] | null;
  onChange: (value: string | string[] | null) => void;
  rules?: Partial<MediaRules>;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}) {
  const multiple = rules.multiple ?? false;
  const full: MediaRules = { ...rules, multiple, max: multiple ? Math.max(1, rules.max ?? 20) : 1, accept: rules.accept ?? [] };
  return (
    <MediaInput id={id} label={label} rules={full} value={value ?? (multiple ? [] : "")} disabled={disabled} invalid={invalid}
      describedBy={describedBy} onBusy={onBusy}
      onChange={(next) => onChange(multiple ? (Array.isArray(next) ? next : next ? [next] : []) : (typeof next === "string" && next) || null)} />
  );
}

// Uploads of every extension share one bound, the panel queues' own: at most
// this many at once among them (each form queue counts its own; the server's
// limit is shared by every user, and its 429 is sent again).
let sending = 0;
const waiting: (() => void)[] = [];
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  while (sending >= QUEUE_CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  sending++;
  try {
    return await run();
  } finally {
    sending--;
    waiting.shift()?.();
  }
}

/**
 * Uploads a file to the media library as the forms do: the session's CSRF
 * token, one idempotency key for every attempt, at most two at a time among
 * extensions' uploads, a 429
 * sent again after `Retry-After` (a few times). Returns the stored item;
 * throws the server's error otherwise (`ApiError`, 422 with field messages).
 */
export function useMediaUpload() {
  const session = useSession();
  return useCallback(async (file: File, options: { collection?: string; key?: string } = {}): Promise<MediaItem> => {
    const key = options.key ?? crypto.randomUUID();
    // The session it was asked in: never sent in another one (a sign-out and
    // another account's sign-in while it waited its turn or a retry), as the forms' queues.
    const epoch = session.api.epoch;
    const send = () => {
      if (session.api.epoch !== epoch) throw sessionReset();
      return uploadMedia(session.api, file, key, options.collection);
    };
    for (let attempt = 0; ; attempt++) {
      try {
        return await inTurn(send);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 429 || attempt >= AUTO_RETRIES) throw e;
        await new Promise((resolve) => setTimeout(resolve, (e.body.retryAfter ?? DEFAULT_RETRY_AFTER) * 1000));
      }
    }
  }, [session]);
}
