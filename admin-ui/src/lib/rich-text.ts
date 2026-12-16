// Rich text documents (see `rustcms_admin::rich_text`): the stored JSON, and the
// editor's (TipTap) JSON. Only the nodes, marks and attributes the server
// accepts survive the mapping; images travel as media ids, shown through the
// panel's own media URL; embeds as a provider and an id (never a URL or HTML).
// Versions 1 and 2 are read as they are (1 ⊂ 2 ⊂ 3); the editor writes the
// lowest version a document needs (`toDocument`). Version 3 adds underline,
// superscript, subscript and the application's nodes (`app.*`): atoms whose
// attributes are checked against the field's declarations (`richNodes`).
// Version 4 adds formulas (`math` inside text, `mathBlock` on its own line):
// atoms whose `latex` follows the formula language (`lib/math.ts`).
import type { RichAttrSchema, RichNodeSchema } from "@/api/types";
import { checkFormula } from "@/lib/math";

export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

export interface RichDocument {
  type: "doc";
  version: 1 | 2 | 3 | 4;
  content: DocNode[];
}

/** The newest version the editor reads and writes (it writes the lowest version a document needs). */
export const DOCUMENT_VERSION = 4;

/** The server's limits (`rustcms_admin::rich_text`). */
export const LIMITS = { alt: 500, caption: 1000, tableRows: 50, tableColumns: 20 } as const;

/** How wide an image is shown (a closed set). */
export const IMAGE_WIDTHS = ["normal", "wide", "full"] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number];

/** Callout tones. */
export const CALLOUT_TONES = ["info", "warn"] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

const BLOCKS = new Set(["paragraph", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "horizontalRule", "image", "table", "embed", "callout", "mathBlock"]);
const INLINES = new Set(["text", "hardBreak", "math"]);
const MARKS = new Set(["bold", "italic", "strike", "code", "link", "underline", "superscript", "subscript"]);
/** Marks only version 3 has. */
const V3_MARKS = new Set(["underline", "superscript", "subscript"]);
/** Largest integer attribute (exact in JavaScript and Rust alike). */
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Whether `type` names an application node. */
export const isAppNode = (type: unknown): type is string => typeof type === "string" && type.startsWith("app.");

/** Whether `value` fits attribute `attr` (the server's rule: lengths in code points). */
export function attrFits(attr: RichAttrSchema, value: unknown): boolean {
  switch (attr.kind) {
    case "text": {
      if (typeof value !== "string") return false;
      const length = [...value].length;
      return length >= (attr.min ?? 0) && length <= (attr.max ?? Infinity);
    }
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= (attr.min ?? -MAX_SAFE) && value <= (attr.max ?? MAX_SAFE);
    case "boolean":
      return typeof value === "boolean";
    case "one_of":
      return typeof value === "string" && (attr.options ?? []).includes(value);
    case "uuid":
      return typeof value === "string" && UUID.test(value);
    default:
      return false;
  }
}

/**
 * The attributes of an application node as stored (defaults filled in, UUIDs
 * in lower case), or null when they do not fit its declaration (an unknown
 * attribute, a missing required one, a value of another kind, `null`), as the
 * server decides.
 */
export function checkAttrs(node: RichNodeSchema, attrs: unknown): Record<string, unknown> | null {
  const given = attrs && typeof attrs === "object" && !Array.isArray(attrs) ? (attrs as Record<string, unknown>) : {};
  if (Object.keys(given).some((name) => !node.attrs.some((a) => a.name === name))) return null;
  const out: Record<string, unknown> = {};
  for (const attr of node.attrs) {
    const value = Object.hasOwn(given, attr.name) ? given[attr.name] : attr.default;
    if (value === undefined || !attrFits(attr, value)) return null;
    out[attr.name] = attr.kind === "uuid" ? String(value).toLowerCase() : value;
  }
  return out;
}

/**
 * Attributes the editor holds, without its `null` placeholders (an attribute
 * not set yet, or emptied in the dialog): those take their default.
 */
export function withoutUnset(attrs: unknown): Record<string, unknown> {
  if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) return {};
  return Object.fromEntries(Object.entries(attrs as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined));
}

/** What a document may hold where it is checked: its version and the field's application nodes. */
interface Reading {
  version: number;
  nodes: Map<string, RichNodeSchema>;
}

const reading = (version: number, nodes: readonly RichNodeSchema[] = []): Reading => ({ version, nodes: new Map(nodes.map((n) => [n.name, n])) });

/** Whether `n` is an application node the reading accepts, inline or a block as it is placed. */
function appNodeFits(n: DocNode, inline: boolean, r: Reading): boolean {
  const decl = r.nodes.get(n.type);
  return r.version >= 3 && !!decl && decl.inline === inline && n.content === undefined && n.text === undefined &&
    n.marks === undefined && checkAttrs(decl, n.attrs) !== null;
}
/** Whether `n` is a formula as documents hold it: only a `latex` the formula language accepts. */
export function formulaFits(n: DocNode): boolean {
  const keys = n.attrs ? Object.keys(n.attrs) : [];
  return n.content === undefined && n.text === undefined && n.marks === undefined && keys.length === 1 && keys[0] === "latex" &&
    typeof n.attrs?.latex === "string" && "tree" in checkFormula(n.attrs.latex);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `http(s)://` or `mailto:` without spaces or controls, at most 2,048 bytes (the server's rule). */
export function safeHref(href: string): boolean {
  const lower = href.toLowerCase();
  const bytes = new TextEncoder().encode(href).length;
  // eslint-disable-next-line no-control-regex
  return bytes <= 2048 && href.length > 7 && !/[\s\u0000-\u001f\u007f-\u009f]/.test(href) &&
    (lower.startsWith("https://") || lower.startsWith("http://") || lower.startsWith("mailto:"));
}

/** The panel URL of a media item's file. */
export const mediaUrl = (apiPath: string, id: string) => `${apiPath}/media/${encodeURIComponent(id)}/file`;

/** Whether `id` is a media id (a UUID, hyphenated or as 32 digits): only those make a media file URL. */
export const isMediaId = (id: unknown): id is string => typeof id === "string" && (UUID.test(id) || /^[0-9a-f]{32}$/i.test(id));

/** The media id behind one of the panel's media URLs, or null. */
export function mediaIdOf(apiPath: string, src: unknown): string | null {
  if (typeof src !== "string") return null;
  const prefix = `${apiPath}/media/`;
  if (!src.startsWith(prefix) || !src.endsWith("/file")) return null;
  const id = decodeURIComponent(src.slice(prefix.length, -"/file".length));
  return UUID.test(id) ? id : null;
}

// --- Embeds ---------------------------------------------------------------

export type EmbedProvider = "youtube" | "vimeo";

export interface Embed {
  provider: EmbedProvider;
  id: string;
}

const EMBED_IDS: Record<EmbedProvider, RegExp> = {
  youtube: /^[A-Za-z0-9_-]{11}$/,
  vimeo: /^[1-9][0-9]{0,14}$/,
};

/** Whether `provider` and `id` are an allowed embed (the server's rule). */
export function validEmbed(provider: unknown, id: unknown): provider is EmbedProvider {
  return typeof provider === "string" && typeof id === "string" && Object.hasOwn(EMBED_IDS, provider) &&
    EMBED_IDS[provider as EmbedProvider].test(id);
}

/** The provider's public page for an embed (as `to_html` links it). */
export function embedUrl(embed: Embed): string {
  switch (embed.provider) {
    case "youtube":
      return `https://www.youtube.com/watch?v=${embed.id}`;
    case "vimeo":
      return `https://vimeo.com/${embed.id}`;
  }
}

/** Provider names as shown. */
export const EMBED_NAMES: Record<EmbedProvider, string> = { youtube: "YouTube", vimeo: "Vimeo" };

/** Unicode `White_Space` (Rust's `char::is_whitespace`; unlike `\s`, not U+FEFF), trimmed as `str::trim` does. */
const WHITE = "\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
/** `White_Space` or a control (`char::is_control`). */
const SPACE_OR_CONTROL = new RegExp(`[${WHITE}\\u0000-\\u001f\\u007f-\\u009f]`);
const EDGES = new RegExp(`^[${WHITE}]+|[${WHITE}]+$`, "g");

/**
 * The embed a pasted address points to, from an allowlist of hosts and
 * paths (YouTube, Vimeo), or null. Only the provider and the id are kept.
 * A port of the server's rule (`rustcms_admin::rich_text::Embed::from_url`),
 * part by part, so both accept the same addresses: the address is read as
 * written, never normalized or decoded (`new URL` would drop a default port,
 * decode escapes, turn a backslash into `/` and resolve `..`). An escape, a
 * backslash or a dot segment is refused where it is read (the authority, the
 * path parts, the id) by the host and id checks, and ignored elsewhere.
 */
export function parseEmbedUrl(input: string): Embed | null {
  const raw = input.replace(EDGES, "");
  const scheme = /^https?:\/\//i.exec(raw);
  if (!scheme || SPACE_OR_CONTROL.test(raw)) return null;
  const rest = raw.slice(scheme[0].length);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  // No user info, no port (not even the default one).
  if (/[@:]/.test(authority)) return null;
  const host = authority.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/^(www|m|mobile)\./, "");
  const target = rest.slice(authority.length).split("#")[0]!;
  const at = target.indexOf("?");
  const path = at === -1 ? target : target.slice(0, at);
  const query = at === -1 ? "" : target.slice(at + 1);
  const parts = path.split("/").filter(Boolean);
  const v = query.split("&").find((pair) => pair.startsWith("v="))?.slice(2);
  const pick = (provider: EmbedProvider, id: string | null | undefined): Embed | null =>
    id && validEmbed(provider, id) ? { provider, id } : null;
  switch (host) {
    case "youtube.com":
    case "youtube-nocookie.com":
      if (parts[0] === "watch" && parts.length === 1) return pick("youtube", v);
      if (["embed", "shorts", "live", "v"].includes(parts[0] ?? "") && parts.length === 2) return pick("youtube", parts[1]);
      return null;
    case "youtu.be":
      return parts.length === 1 ? pick("youtube", parts[0]) : null;
    case "vimeo.com":
      // `vimeo.com/123` and `vimeo.com/123/hash` (unlisted: the hash is not kept).
      return parts.length >= 1 && parts.length <= 2 ? pick("vimeo", parts[0]) : null;
    case "player.vimeo.com":
      return parts[0] === "video" && parts.length === 2 ? pick("vimeo", parts[1]) : null;
    default:
      return null;
  }
}

// --- Checking and mapping -------------------------------------------------

/** Paragraphs only, at least one, each holding inline content (table cells). */
function paragraphs(nodes: unknown, r: Reading): boolean {
  return Array.isArray(nodes) && nodes.length > 0 &&
    nodes.every((p: DocNode) => !!p && p.type === "paragraph" && !p.attrs && editable(p.content, "inline", r));
}

/** Whether any node at any depth is of one of `types`. */
function holds(nodes: unknown, types: string[]): boolean {
  return Array.isArray(nodes) && nodes.some((n: DocNode) => !!n && (types.includes(n.type) || holds(n.content, types)));
}

/**
 * Whether `nodes` (in block positions) hold an application node as a block at
 * any depth: through lists, list items and quotes; inline ones do not count.
 */
function blockAppInside(nodes: unknown): boolean {
  return Array.isArray(nodes) && nodes.some((n: DocNode) => {
    if (!n) return false;
    if (isAppNode(n.type) || n.type === "mathBlock") return true;
    const inner = CONTAINERS[n.type];
    return (inner === "blocks" || inner === "items") && blockAppInside(n.content);
  });
}

/** A table the editor can hold as it is: rectangular rows of cells, header cells in the first row only. */
function editableTable(n: DocNode, reading: Reading): boolean {
  const rows = n.content;
  if (n.attrs || !Array.isArray(rows) || rows.length === 0) return false;
  const header = rows[0]?.content?.[0]?.type === "tableHeader";
  const width = rows[0]?.content?.length ?? 0;
  return width > 0 && rows.every((row, r) =>
    row?.type === "tableRow" && !row.attrs && Array.isArray(row.content) && row.content.length === width &&
    row.content.every((cell) => cell?.type === (header && r === 0 ? "tableHeader" : "tableCell") && !cell.attrs && paragraphs(cell.content, reading)));
}

const CONTAINERS: Record<string, "inline" | "blocks" | "items" | "text" | "none"> = {
  paragraph: "inline", heading: "inline", bulletList: "items", orderedList: "items", listItem: "blocks",
  blockquote: "blocks", codeBlock: "text", horizontalRule: "none", image: "none",
};

/** Whether every node is one the editor holds where it holds it (else editing would drop content). */
function editable(nodes: unknown, kind: "blocks" | "inline" | "items" | "text", r: Reading): boolean {
  const version = r.version;
  if (nodes === undefined) return true;
  if (!Array.isArray(nodes)) return false;
  return nodes.every((raw: unknown) => {
    if (!raw || typeof raw !== "object") return false;
    const n = raw as DocNode;
    if (kind === "text" || kind === "inline") {
      if (n.type === "hardBreak") return kind === "inline";
      if (kind === "inline" && isAppNode(n.type)) return appNodeFits(n, true, r);
      if (kind === "inline" && n.type === "math") return version >= 4 && formulaFits(n);
      if (n.type !== "text" || typeof n.text !== "string") return false;
      if (kind === "text") return !n.marks;
      const marks = (n.marks ?? []).map((m) => m.type);
      return marks.every((m) => MARKS.has(m) && (version >= 3 || !V3_MARKS.has(m))) &&
        !(marks.includes("superscript") && marks.includes("subscript"));
    }
    if (kind === "items") return n.type === "listItem" && editable(n.content, "blocks", r);
    if (n.type === "listItem") return false;
    if (isAppNode(n.type)) return appNodeFits(n, false, r);
    if (n.type === "mathBlock") return version >= 4 && formulaFits(n);
    // Version 2 nodes.
    if (n.type === "table") return version >= 2 && editableTable(n, r);
    if (n.type === "embed") return version >= 2 && n.content === undefined && validEmbed(n.attrs?.provider, n.attrs?.id);
    if (n.type === "callout") {
      return version >= 2 && CALLOUT_TONES.includes(n.attrs?.tone as CalloutTone) && Array.isArray(n.content) && n.content.length > 0 &&
        n.content.every((c) => ["paragraph", "bulletList", "orderedList"].includes(c?.type)) && !holds(n.content, ["table", "callout"]) &&
        !blockAppInside(n.content) && editable(n.content, "blocks", r);
    }
    if (!(n.type in CONTAINERS)) return false;
    if (n.type === "image") {
      const a = n.attrs ?? {};
      const fits = (a.caption === undefined && a.width === undefined) || version >= 2;
      return fits && typeof a.media === "string" && UUID.test(a.media) &&
        (a.width === undefined || IMAGE_WIDTHS.includes(a.width as ImageWidth));
    }
    const inner = CONTAINERS[n.type] ?? "none";
    return inner === "none" ? n.content === undefined : editable(n.content, inner, r);
  });
}

/**
 * A stored document the editor can hold without losing anything, or null (the
 * value is then shown read-only and never rewritten). Versions 1 to 4; an
 * application node must be one of `nodes` (the field's) with valid attributes.
 */
export function asDocument(value: unknown, nodes: readonly RichNodeSchema[] = []): RichDocument | null {
  if (!value || typeof value !== "object") return null;
  const doc = value as RichDocument;
  return doc.type === "doc" && [1, 2, 3, 4].includes(doc.version) && editable(doc.content, "blocks", reading(doc.version, nodes)) ? doc : null;
}

/**
 * `doc` without the application nodes the field does not accept (undeclared,
 * or with attributes that no longer fit), when that leaves a document the
 * editor can hold; else null. The user removes them, and edits the rest.
 */
export function withoutUnknownElements(doc: RichDocument, nodes: readonly RichNodeSchema[] = []): RichDocument | null {
  const r = reading(doc.version, nodes);
  // A list item or quote left empty would not be a document the server accepts.
  let emptied = false;
  const strip = (list: DocNode[], inline: boolean): DocNode[] =>
    list
      .filter((n) => !n || !isAppNode(n.type) || appNodeFits(n, inline, r))
      .map((n) => {
        if (!n || !Array.isArray(n.content)) return n;
        const content = strip(n.content, CONTAINERS[n.type] === "inline");
        if (n.content.length > 0 && content.length === 0 && CONTAINERS[n.type] !== "inline") emptied = true;
        return { ...n, content };
      });
  if (!Array.isArray(doc.content)) return null;
  const cleaned = { ...doc, content: strip(doc.content, false) };
  if (emptied) return null;
  // Nothing left: an empty document (the editor's own).
  if (cleaned.content.length === 0) cleaned.content = [{ type: "paragraph" }];
  return JSON.stringify(cleaned) !== JSON.stringify(doc) ? asDocument(cleaned, nodes) : null;
}

/** Whether every node is shaped like one (a type; content, marks and attrs of the right kinds), at any depth. */
function wellFormed(nodes: unknown, depth = 0): boolean {
  return Array.isArray(nodes) && depth <= 40 && nodes.every((raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const n = raw as DocNode;
    return typeof n.type === "string" &&
      (n.text === undefined || typeof n.text === "string") &&
      (n.attrs === undefined || (typeof n.attrs === "object" && n.attrs !== null && !Array.isArray(n.attrs))) &&
      (n.marks === undefined || (Array.isArray(n.marks) && n.marks.every((m) => !!m && typeof m === "object" && typeof m.type === "string"))) &&
      (n.content === undefined || wellFormed(n.content, depth + 1));
  });
}

/**
 * A stored document of a known version, well formed, whatever nodes it holds:
 * for showing it (parts it does not know become placeholders), never for
 * editing. Anything else: null (shown as "cannot be shown").
 */
export function asShownDocument(value: unknown): RichDocument | null {
  if (!value || typeof value !== "object") return null;
  const doc = value as RichDocument;
  return doc.type === "doc" && [1, 2, 3, 4].includes(doc.version) && wellFormed(doc.content) ? doc : null;
}

/** Cut to `max` code points, as the server counts. */
const cut = (text: unknown, max: number) => (typeof text === "string" ? [...text].slice(0, max).join("") : "");

/**
 * Editor rows → stored rows: rectangular (a spanned cell keeps its content
 * in its first position, the other positions it covers, across columns and
 * rows, become empty cells; short rows are padded), header cells in the first
 * row only, and only when that row is all header cells.
 */
function tableRows(rows: DocNode[], cell: (c: DocNode) => DocNode[]): DocNode[] {
  const first = rows[0]?.content ?? [];
  const header = first.length > 0 && first.every((c) => c.type === "tableHeader");
  const empty = (): DocNode[] => [{ type: "paragraph", content: [] }];
  const span = (v: unknown) => Math.max(1, Math.min(Number(v) || 1, LIMITS.tableColumns + LIMITS.tableRows));
  // Positions covered by a cell of an earlier row (rowspan).
  const grid: (DocNode[] | null)[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    let column = 0;
    for (const c of row.content ?? []) {
      while (grid[r]![column] !== undefined) column += 1;
      const width = span(c.attrs?.colspan);
      const height = Math.min(span(c.attrs?.rowspan), rows.length - r);
      for (let dr = 0; dr < height; dr++) {
        for (let dc = 0; dc < width; dc++) grid[r + dr]![column + dc] = dr === 0 && dc === 0 ? cell(c) : null;
      }
      column += width;
    }
  });
  const width = Math.max(1, ...grid.map((r) => r.length));
  return grid.map((cells, r) => {
    const type = header && r === 0 ? "tableHeader" : "tableCell";
    const content = Array.from({ length: width }, (_, i) => {
      const at = cells[i];
      return { type, content: at && at.length ? at : empty() };
    });
    return { type: "tableRow", content };
  });
}

/**
 * Editor JSON → stored document (the lowest version it needs): unknown parts
 * dropped, images as media ids, application nodes among `nodes` only.
 */
export function toDocument(editor: DocNode, apiPath: string, nodes: readonly RichNodeSchema[] = []): RichDocument {
  const declared = new Map(nodes.map((d) => [d.name, d]));
  const node = (n: DocNode, inline: boolean): DocNode | null => {
    if (isAppNode(n.type)) {
      const decl = declared.get(n.type);
      const attrs = decl && decl.inline === inline ? checkAttrs(decl, withoutUnset(n.attrs)) : null;
      return attrs ? { type: n.type, attrs } : null;
    }
    if (!(inline ? INLINES : BLOCKS).has(n.type)) return null;
    switch (n.type) {
      case "text": {
        if (!n.text) return null;
        const kinds = (n.marks ?? []).map((m) => m.type);
        // Superscript and subscript exclude each other: the first one stays.
        const excluded = kinds.indexOf("superscript") >= 0 && kinds.indexOf("subscript") >= 0
          ? (kinds.indexOf("superscript") < kinds.indexOf("subscript") ? "subscript" : "superscript")
          : null;
        const marks = (n.marks ?? []).flatMap((m) => {
          if (!MARKS.has(m.type) || m.type === excluded) return [];
          if (m.type !== "link") return [{ type: m.type }];
          const href = String(m.attrs?.href ?? "");
          return safeHref(href) ? [{ type: "link", attrs: { href } }] : [];
        });
        return marks.length ? { type: "text", text: n.text, marks } : { type: "text", text: n.text };
      }
      case "image": {
        const id = mediaIdOf(apiPath, n.attrs?.src);
        if (!id) return null;
        const attrs: Record<string, unknown> = { media: id, alt: cut(n.attrs?.alt, LIMITS.alt) };
        const caption = cut(n.attrs?.caption, LIMITS.caption);
        if (caption) attrs.caption = caption;
        const width = n.attrs?.size;
        if (width === "wide" || width === "full") attrs.width = width;
        return { type: "image", attrs };
      }
      case "heading": {
        const level = Number(n.attrs?.level);
        return { type: "heading", attrs: { level: level >= 2 && level <= 4 ? level : 2 }, content: children(n, true) };
      }
      case "codeBlock": {
        const text = (n.content ?? []).map((c) => c.text ?? "").join("");
        return text ? { type: "codeBlock", content: [{ type: "text", text }] } : { type: "codeBlock" };
      }
      case "horizontalRule":
      case "hardBreak":
        return { type: n.type };
      // Kept as written (the dialog checks it): the server refuses an invalid one with a message.
      case "math":
      case "mathBlock":
        return { type: n.type, attrs: { latex: String(n.attrs?.latex ?? "") } };
      case "paragraph":
        return { type: "paragraph", content: children(n, true) };
      case "embed": {
        const { provider, id } = n.attrs ?? {};
        return validEmbed(provider, id) ? { type: "embed", attrs: { provider, id } } : null;
      }
      case "callout": {
        const tone = n.attrs?.tone === "warn" ? "warn" : "info";
        // Paragraphs and lists; another block keeps its text as a paragraph. A table or callout
        // inside a list is kept (never dropped silently): the server refuses it with a message.
        const content = (n.content ?? []).map((c) => (["paragraph", "bulletList", "orderedList"].includes(c.type) ? node(c, false) : node({ type: "paragraph", content: c.content }, false)))
          .filter((c): c is DocNode => c !== null);
        return { type: "callout", attrs: { tone }, content: content.length ? content : [{ type: "paragraph", content: [] }] };
      }
      case "table": {
        const rows = (n.content ?? []).filter((r) => r.type === "tableRow");
        return rows.length ? { type: "table", content: tableRows(rows, (c) => paras(c.content ?? [])) } : null;
      }
      default:
        return { type: n.type, content: children(n, false) };
    }
  };
  // Paragraphs only (cells): another block keeps its text as a paragraph.
  const paras = (list: DocNode[]): DocNode[] =>
    list.map((c) => (c.type === "paragraph" ? node(c, false) : { type: "paragraph", content: children(c, true) }))
      .filter((c): c is DocNode => c !== null);
  const children = (n: DocNode, inline: boolean) =>
    (n.content ?? []).map((c) => node(c, inline)).filter((c): c is DocNode => c !== null);
  const content = children(editor, false);
  return { type: "doc", version: lowestVersion(content), content };
}

/**
 * The lowest version content needs: 4 with a formula; 3 with underline,
 * superscript, subscript or an application node; 2 with a table, an embed, a
 * callout, an image caption or width; else 1, which 0.9 still reads (a
 * rollback, an older reader of the same database).
 */
export function lowestVersion(content: DocNode[]): 1 | 2 | 3 | 4 {
  let version: 1 | 2 | 3 | 4 = 1;
  const at = (v: 2 | 3 | 4) => {
    if (v > version) version = v;
  };
  const visit = (list: DocNode[]) => {
    for (const n of list) {
      if (n.type === "math" || n.type === "mathBlock") at(4);
      else if (isAppNode(n.type) || (n.marks ?? []).some((m) => V3_MARKS.has(m.type))) at(3);
      else if (
        ["table", "embed", "callout"].includes(n.type) ||
        (n.type === "image" && (n.attrs?.caption !== undefined || n.attrs?.width !== undefined))
      ) at(2);
      if (version === 4) return;
      visit(n.content ?? []);
    }
  };
  visit(content);
  return version;
}

/** Stored document → editor JSON (images shown from the panel's media URL). */
export function toEditor(doc: RichDocument, apiPath: string): DocNode {
  const node = (n: DocNode): DocNode => {
    if (n.type === "image") {
      const a = n.attrs ?? {};
      return { type: "image", attrs: { src: mediaUrl(apiPath, String(a.media)), alt: a.alt ?? "", caption: a.caption ?? "", size: a.width ?? "normal" } };
    }
    return { ...n, content: n.content?.map(node) };
  };
  return { type: "doc", content: doc.content.length ? doc.content.map(node) : [{ type: "paragraph" }] };
}

/** Whether a document has no text, image, embed, table, formula or application node (saved as "not set" when allowed). */
export function isEmptyDocument(doc: RichDocument): boolean {
  const has = (n: DocNode): boolean =>
    ["image", "horizontalRule", "embed", "table", "math", "mathBlock"].includes(n.type) || isAppNode(n.type) || !!n.text || (n.content ?? []).some(has);
  return !doc.content.some(has);
}
