// Media inputs: upload to the media library, keep ids in the form. Files are
// shown only from the panel's own media URL (the CSP allows no `blob:`).
import { ArrowLeft, ArrowRight, FileText, ImageOff, Library, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/api/client";
import { usePanelConfig, useSession } from "@/api/context";
import type { InputSchema, MediaItem } from "@/api/types";
import { Button } from "@/components/ui/button";
import { type ViewerImage, useImageViewer, viewerImageOf } from "@/components/lightbox";
import { mediaUrl } from "@/lib/rich-text";
import { later, show, type Text, useT } from "@/i18n";
import { MediaPicker, accepts, usePickerAccess } from "./media-picker";
import { uploadMedia } from "./uploads";

export { uploadMedia };

/** A file that cannot be shown (missing, trashed, not visible to the user). */
export function MediaUnavailable() {
  const t = useT();
  return (
    <span role="img" aria-label={t("media.unavailable")} className="inline-flex items-center gap-2 rounded-md border border-dashed border-border px-2 py-1 text-sm text-muted-foreground">
      <ImageOff className="size-4" aria-hidden="true" />
      {t("media.unavailable")}
    </span>
  );
}

/**
 * An image of the media library (`src`: its panel URL), or the "unavailable"
 * chip when it cannot be loaded; with `onOpen`, a button (named `label`) that
 * opens the viewer, while the image can be shown.
 */
export function MediaImage({ src, alt, className, onOpen, label, buttonClassName }: {
  src: string;
  alt: string;
  className?: string;
  onOpen?: () => void;
  label?: string;
  buttonClassName?: string;
}) {
  // Failed for this source only: another source is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <MediaUnavailable />;
  const image = <img src={src} alt={alt} className={className} onError={() => setFailed(src)} />;
  if (!onOpen) return image;
  return (
    <button type="button" onClick={onOpen} aria-label={label}
      className={buttonClassName ?? "block w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"}>
      {image}
    </button>
  );
}

/**
 * A media file's thumbnail; `size` in pixels (default 80). An image opens the
 * viewer with `onOpen`; another file is a link (`onNotImage` tells the caller,
 * which leaves it out of the viewer), an unavailable one a chip.
 */
export function MediaThumb({ id, item, size, onOpen, onNotImage }: {
  id: string;
  item?: MediaItem;
  size?: number;
  onOpen?: () => void;
  onNotImage?: () => void;
}) {
  const t = useT();
  const { apiPath } = usePanelConfig();
  const url = mediaUrl(apiPath, id);
  // Not shown as an image: a file of another type (PDF), or not available. The server says which.
  const [state, setState] = useState<{ url: string; kind: "file" | "unavailable" } | null>(null);
  const shown = state?.url === url ? state.kind : null;
  const probe = () => {
    void fetch(url, { method: "HEAD", credentials: "same-origin", cache: "no-store" })
      .then((r) => setState({ url, kind: r.ok ? "file" : "unavailable" }))
      .catch(() => setState({ url, kind: "unavailable" }));
  };
  const notImage = (item && !item.inline) || shown !== null;
  const told = useRef(false);
  useEffect(() => {
    if (notImage && !told.current) {
      told.current = true;
      onNotImage?.();
    }
  }, [notImage, onNotImage]);
  if (shown === "unavailable") return <MediaUnavailable />;
  if ((item && !item.inline) || shown === "file") {
    return (
      <a href={url} className="inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm hover:bg-muted">
        <FileText className="size-4" aria-hidden="true" />
        {item?.name ?? t("media.file")}
      </a>
    );
  }
  const image = (
    <img src={url} alt={item?.name ?? ""} className="size-20 rounded-md border border-border object-cover" onError={probe}
      style={size ? { width: size, height: size } : undefined} />
  );
  if (!onOpen) return image;
  return (
    <button type="button" onClick={onOpen} aria-label={t("viewer.open", { name: item?.name ?? t("viewer.image") })}
      className="inline-block cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {image}
    </button>
  );
}

/**
 * The viewer over the images among `ids` (`items`: what is known of them),
 * when `enabled`: `open(id)` shows one; `notImage(id)` leaves out a file its
 * thumbnail found is not an image.
 */
export function useMediaViewer(ids: string[], items: Record<string, MediaItem | undefined>, enabled: boolean) {
  const [files, setFiles] = useState<ReadonlySet<string>>(new Set());
  const images: ViewerImage[] = enabled
    ? ids.filter((id) => !files.has(id) && items[id]?.inline !== false).map((id) => {
      const item = items[id];
      return item ? viewerImageOf(item) : { id };
    })
    : [];
  const { open, viewer } = useImageViewer(images);
  return {
    viewer,
    open: enabled ? (id: string) => {
      const index = images.findIndex((image) => image.id === id);
      if (index >= 0) open(index);
    } : undefined,
    notImage: (id: string) => setFiles((all) => (all.has(id) ? all : new Set(all).add(id))),
  };
}

export function FileUploadWidget({ id, input, value, onChange, disabled, invalid, describedBy, onBusy }: {
  id: string;
  input: InputSchema;
  value: string | boolean | string[];
  onChange: (value: string | string[]) => void;
  disabled?: boolean;
  invalid: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}) {
  const media = input.media ?? { multiple: false, maxItems: 1, accept: [] };
  return (
    <MediaInput id={id} label={input.label} value={value} onChange={onChange} disabled={disabled} invalid={invalid}
      describedBy={describedBy} onBusy={onBusy}
      rules={{ multiple: media.multiple, max: media.maxItems, accept: media.accept, maxSize: media.maxSize, preview: media.preview, collection: input.collection }} />
  );
}

/** What a media input accepts (a file input's `media` and `collection`). */
export interface MediaRules {
  /** Several files (a list of ids), else one. */
  multiple: boolean;
  /** Most files. */
  max: number;
  /** Accepted types (`image/*`); empty: any the library takes. */
  accept: string[];
  /** Largest file, in bytes. */
  maxSize?: number;
  /** Whether images open the viewer (default: yes). */
  preview?: boolean;
  /** The media collection uploads go to and the library opens on. */
  collection?: string;
}

/**
 * The media input of the forms: thumbnails, upload, choose from the library,
 * remove and reorder. `value` is an id, or a list of ids with `rules.multiple`
 * (`""` for none).
 */
export function MediaInput({ id, label, rules, value, onChange, disabled, invalid, describedBy, onBusy }: {
  id: string;
  label: string;
  rules: MediaRules;
  value: string | boolean | string[];
  onChange: (value: string | string[]) => void;
  disabled?: boolean;
  invalid: boolean;
  describedBy?: string;
  onBusy?: (busy: boolean) => void;
}) {
  const t = useT();
  const session = useSession();
  const picker = useRef<HTMLInputElement>(null);
  const ids = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
  const [items, setItems] = useState<Record<string, MediaItem>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text | null>(null);
  // An upload whose outcome is unknown: retried with the same file and key.
  const [retry, setRetry] = useState<{ file: File; key: string } | null>(null);
  const access = usePickerAccess();
  const [picking, setPicking] = useState(false);
  // The latest callback too: an upload finishing later reports through the one
  // of the latest render (an extension's callback may close over its whole value,
  // edited meanwhile), never the one it started with.
  const report = useRef(onChange);
  report.current = onChange;
  const set = (next: string[]) => report.current(rules.multiple ? next : (next[0] ?? ""));
  // The latest value: an upload finishing later appends to it, not to the
  // value it started from (items removed meanwhile stay removed).
  const latest = useRef(ids);
  latest.current = ids;
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);
  // The form may not save while an upload or its retry is pending. The
  // callback may be a new function on every render: only state changes report.
  const reportBusy = useRef(onBusy);
  reportBusy.current = onBusy;
  useEffect(() => {
    reportBusy.current?.(busy || retry !== null);
  }, [busy, retry]);
  useEffect(() => () => reportBusy.current?.(false), []);

  const send = async (file: File, key: string) => {
    setBusy(true);
    setError(null);
    try {
      const item = await uploadMedia(session.api, file, key, rules.collection);
      if (!mounted.current) return;
      setRetry(null);
      setItems((all) => ({ ...all, [item.id]: item }));
      const current = latest.current.filter((i) => i !== item.id);
      set(rules.multiple ? [...current, item.id].slice(0, rules.max) : [item.id]);
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.maybeApplied) setRetry({ file, key });
      setError(() => () => (e instanceof ApiError && e.status === 422 ? Object.values(e.fieldErrors).flat().join(" ") || e.message : e instanceof Error ? e.message : t("media.uploadFailed")));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const move = (from: number, to: number) => {
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    set(next);
  };
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!accepts(rules.accept, file.type)) return setError(() => later("media.notAccepted", { file: file.name }));
    if (rules.maxSize && file.size > rules.maxSize) return setError(() => later("media.tooLarge", { file: file.name }));
    void send(file, crypto.randomUUID());
  };
  const full = ids.length >= rules.max;
  const viewer = useMediaViewer(ids, items, rules.preview !== false);
  return (
    <div id={id} tabIndex={-1} role="group" aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} className="flex flex-col gap-3 focus-visible:outline-none">
      {ids.length > 0 && (
        <ul className="flex flex-wrap gap-3">
          {ids.map((mediaId, index) => (
            <li key={mediaId} className="flex items-start gap-1">
              <MediaThumb id={mediaId} item={items[mediaId]} onOpen={viewer.open && (() => viewer.open?.(mediaId))}
                onNotImage={() => viewer.notImage(mediaId)} />
              {!disabled && !busy && (
                <div className="flex flex-col">
                  <Button size="icon" variant="ghost" aria-label={t("media.remove", { n: index + 1 })} onClick={() => set(ids.filter((i) => i !== mediaId))}>
                    <X />
                  </Button>
                  {rules.multiple && index > 0 && (
                    <Button size="icon" variant="ghost" aria-label={t("media.earlier", { n: index + 1 })} onClick={() => move(index, index - 1)}>
                      <ArrowLeft />
                    </Button>
                  )}
                  {rules.multiple && index < ids.length - 1 && (
                    <Button size="icon" variant="ghost" aria-label={t("media.later", { n: index + 1 })} onClick={() => move(index, index + 1)}>
                      <ArrowRight />
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {viewer.viewer}
      {ids.length === 0 && <p className="text-sm text-muted-foreground">{t("media.none")}</p>}
      <input ref={picker} type="file" hidden accept={rules.accept.join(",") || undefined} onChange={(e) => {
        pick(e.target.files?.[0]);
        e.target.value = "";
      }} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={disabled || busy || (full && rules.multiple)} onClick={() => picker.current?.click()}>
          <Upload /> {busy ? t("media.uploading") : ids.length && !rules.multiple ? t("media.replace") : t("media.upload")}
        </Button>
        {access.library && (
          <Button size="sm" variant="outline" disabled={disabled || busy || (full && rules.multiple)} onClick={() => setPicking(true)}>
            <Library /> {t("picker.open")}
          </Button>
        )}
        {retry && (
          <Button size="sm" disabled={disabled || busy} onClick={() => void send(retry.file, retry.key)}>
            {t("media.retry")}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{show(error)}</p>}
      <MediaPicker
        open={picking}
        title={label}
        action={t("picker.use")}
        rules={{ multiple: rules.multiple, max: rules.multiple ? rules.max - ids.length : 1, accept: rules.accept, maxSize: rules.maxSize, exclude: ids, collection: rules.collection }}
        onClose={() => setPicking(false)}
        onPick={(picked) => {
          setPicking(false);
          setItems((all) => ({ ...all, ...Object.fromEntries(picked.map((item) => [item.id, item])) }));
          const fresh = picked.map((item) => item.id).filter((pickedId) => !latest.current.includes(pickedId));
          set(rules.multiple ? [...latest.current, ...fresh].slice(0, rules.max) : [picked[0]!.id]);
        }}
      />
    </div>
  );
}
