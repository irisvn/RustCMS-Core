// Runtime configuration injected by the server into index.html as
// <meta name="rustcms-admin" content='{"basePath":"/admin"}'> (no inline script: CSP).

import { parsePattern } from "@/i18n/dates";

export interface PanelConfig {
  /** URL prefix of the panel, without trailing slash (e.g. `/admin`). */
  basePath: string;
  /** URL prefix of the admin API (e.g. `/admin/api`). */
  apiPath: string;
  /** Extension scripts and styles, relative to `basePath`, in load order. */
  extensions?: import("./widgets").ExtensionsConfig;
  /** Default interface language and the languages users may choose. */
  locale?: string;
  locales?: string[];
  /** The brand name (the static brand, or the runtime branding's). */
  brand?: string;
  /** The theme: logos and favicon (relative to `basePath`), color scheme. */
  theme?: { logo?: string; logoDark?: string; favicon?: string; colorScheme: "system" | "light" | "dark" };
  /** What the sign-in page offers. */
  signIn?: { passwordReset: boolean; remember: boolean };
  /** How dates and date-times are shown without a pattern of their own (`AdminProvider::date_format`). */
  dateFormat?: string;
  dateTimeFormat?: string;
  /** The IANA zone instants are shown, entered and filtered in (`AdminProvider::timezone`, ADR 0049). */
  timeZone?: string;
  /** `[realtime]` as the server applies it: the largest socket message. */
  realtime?: { maxMessageBytes: number };
}

/** Largest socket message the server may set (`[realtime] max_message_bytes` is clamped to it). */
const MAX_SOCKET_BYTES = 1024 * 1024;

export function readConfig(doc: Document = document): PanelConfig {
  const raw = doc.querySelector('meta[name="rustcms-admin"]')?.getAttribute("content");
  let basePath = "/admin";
  let extensions: PanelConfig["extensions"];
  let locale: string | undefined;
  let locales: string[] | undefined;
  let brand: string | undefined;
  const theme: NonNullable<PanelConfig["theme"]> = { colorScheme: "system" };
  const signIn = { passwordReset: false, remember: false };
  let realtime: PanelConfig["realtime"];
  const formats: Pick<PanelConfig, "dateFormat" | "dateTimeFormat"> = {};
  let timeZone: string | undefined;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PanelConfig>;
      if (typeof parsed.basePath === "string") basePath = parsed.basePath;
      const ext = parsed.extensions;
      // Only extension asset paths of the panel itself.
      const own = (list: unknown, ext: string) =>
        Array.isArray(list)
          ? list.filter((p): p is string => typeof p === "string" && (new RegExp(`^assets/ext/[a-z0-9-]+\\.[0-9a-f]{8}\\.${ext}$`).test(p)
            // The theme's stylesheet (static theme and runtime branding).
            || (ext === "css" && /^assets\/brand\/theme\.css\?v=[0-9a-f]{8}$/.test(p))))
          : [];
      if (ext) {
        const scripts = own(ext.scripts, "js");
        // v2 requirements, only for this panel's own scripts and well-formed.
        const v2: Record<string, import("./host").Requires> = {};
        const given = ext.v2 && typeof ext.v2 === "object" ? (ext.v2 as Record<string, unknown>) : {};
        for (const script of scripts) {
          const r = given[script] as Partial<import("./host").Requires> | undefined;
          if (r && typeof r.api === "number" && typeof r.react === "string" && typeof r.reactQuery === "string" && typeof r.ui === "number") {
            v2[script] = { api: r.api, react: r.react, reactQuery: r.reactQuery, ui: r.ui };
          }
        }
        const timeoutMs = typeof ext.timeoutMs === "number" && Number.isFinite(ext.timeoutMs) ? ext.timeoutMs : undefined;
        extensions = { scripts, styles: own(ext.styles, "css") };
        if (Object.keys(v2).length > 0) extensions.v2 = v2;
        if (timeoutMs !== undefined) extensions.timeoutMs = timeoutMs;
      }
      if (typeof parsed.locale === "string") locale = parsed.locale;
      if (Array.isArray(parsed.locales)) locales = parsed.locales.filter((l): l is string => typeof l === "string");
      if (parsed.signIn && typeof parsed.signIn === "object") {
        signIn.passwordReset = parsed.signIn.passwordReset === true;
        signIn.remember = parsed.signIn.remember === true;
      }
      // An integer the server could have set, or nothing (the socket keeps its default).
      const bytes = (parsed.realtime as { maxMessageBytes?: unknown } | undefined)?.maxMessageBytes;
      if (typeof bytes === "number" && Number.isInteger(bytes) && bytes >= 1 && bytes <= MAX_SOCKET_BYTES) {
        realtime = { maxMessageBytes: bytes };
      }
      // Patterns the server checked; one the panel cannot read is dropped.
      for (const key of ["dateFormat", "dateTimeFormat"] as const) {
        const pattern = parsed[key];
        if (typeof pattern === "string" && parsePattern(pattern) !== null) formats[key] = pattern;
      }
      // An IANA name the server checked (letters, digits, `/`, `_`, `+`, `-`).
      if (typeof parsed.timeZone === "string" && /^[A-Za-z0-9/_+-]{1,64}$/.test(parsed.timeZone)) timeZone = parsed.timeZone;
      const look = parsed.theme as Partial<NonNullable<PanelConfig["theme"]>> | undefined;
      const image = (path: unknown, kind: string) =>
        typeof path === "string" && new RegExp(`^assets/brand/${kind}\\?v=[0-9a-f]{8}$`).test(path) ? path : undefined;
      if (typeof parsed.brand === "string" && parsed.brand.trim()) brand = Array.from(parsed.brand).slice(0, 64).join("");
      if (look) {
        theme.logo = image(look.logo, "logo");
        theme.logoDark = image(look.logoDark, "logo-dark");
        theme.favicon = image(look.favicon, "favicon");
        if (look.colorScheme === "light" || look.colorScheme === "dark") theme.colorScheme = look.colorScheme;
      }
    } catch {
      // Keep the default: a broken meta tag must not break the panel.
    }
  }
  basePath = "/" + basePath.replace(/^\/+|\/+$/g, "");
  if (basePath === "/") basePath = "";
  const config: PanelConfig = { basePath, apiPath: `${basePath}/api`, extensions, locale, locales, brand, theme, signIn };
  if (realtime) config.realtime = realtime;
  Object.assign(config, formats);
  if (timeZone) config.timeZone = timeZone;
  return config;
}

/**
 * A same-origin path inside the panel, or null. Used for `?redirect=` so a
 * crafted login link cannot send the user to another site.
 */
export function safeRedirect(target: string | null | undefined, basePath: string): string | null {
  if (!target || !target.startsWith("/") || target.startsWith("//") || target.includes("\\")) return null;
  let url: URL;
  try {
    url = new URL(target, "http://panel.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://panel.invalid") return null;
  const path = url.pathname;
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return null;
  if (path.startsWith(`${basePath}/api`)) return null;
  return path + url.search + url.hash;
}

/**
 * A link that stays in the panel, as a router path (`/r/posts`), or null: the
 * same origin, under `basePath` (segment boundary), not its API or assets.
 */
export function panelPath(href: string, basePath: string, origin: string = window.location.origin): string | null {
  if (!href || /[\s\\]/.test(href) || [...href].some((c) => c.charCodeAt(0) < 32)) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const path = url.pathname;
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return null;
  const inner = path.slice(basePath.length) || "/";
  if (inner === "/api" || inner.startsWith("/api/") || inner.startsWith("/assets/")) return null;
  return inner + url.search + url.hash;
}

/** Links from server data: only http(s), mailto and relative URLs are rendered. */
export function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (trimmed.includes("\\")) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const url = new URL(trimmed);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
