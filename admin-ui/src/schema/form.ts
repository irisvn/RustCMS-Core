// Form state ↔ wire values, and client-side rules (zod). The server re-validates
// everything; these rules only give earlier feedback.
import { z } from "zod";
import { t } from "@/i18n";
import type { ComponentSchema, EntrySchema, InputSchema, JsonValue, LayoutSchema } from "@/api/types";
import { asShownDocument } from "@/lib/rich-text";
import { reactField, widget } from "@/lib/widgets";
import { checkText, forgetShownInstants, fromText, toText, type WireKind } from "@/lib/wire";
import { type WireValues, formConditions, hasConditions, hiddenFields } from "./conditions";
import { changeOf, parseState, relationFormValue, relationRowProblems } from "./relation-rows";
import { parseRows, repeaterFormValue, rowProblems, wireRows } from "./repeater";
import {
  isResourceSecret,
  parseSecret,
  parseSecretMap,
  secretFormValue,
  secretMapFormValue,
  secretMapOperation,
  secretOperation,
} from "./secrets";

// No `new Function` (zod's JIT probes it): the panel's CSP forbids eval.
z.config({ jitless: true });

/** What a form holds per input: text, a flag, or several encoded values. */
export type FormValue = string | boolean | string[];
export type FormValues = Record<string, FormValue>;

/**
 * Whether a parsed JSON value holds integers JavaScript cannot represent
 * exactly: such a value was (or would be) rounded and must not be written back.
 */
export function hasUnsafeInteger(value: unknown): boolean {
  // Also non-finite numbers: `1e400` parses to Infinity and would be sent as null.
  if (typeof value === "number") return !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value));
  if (Array.isArray(value)) return value.some(hasUnsafeInteger);
  if (value && typeof value === "object") return Object.values(value).some(hasUnsafeInteger);
  return false;
}

/** JSON inputs whose stored value cannot be edited without losing precision. */
export const lossyJson = (input: InputSchema, value: unknown) =>
  (input.valueType as WireKind) === "json" && hasUnsafeInteger(value);

/** A JSON object whose values are all text (what a key/value input edits). */
export const isTextObject = (value: unknown): value is Record<string, string> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((v) => typeof v === "string");

/**
 * A stored key/value that is not an object of text, or a rich text value that
 * is not a document at all: shown, never rewritten. A document holding
 * elements the field no longer accepts is the editor's (it shows it read-only
 * and offers to remove them).
 */
const foreignKeyValue = (input: InputSchema, value: unknown) =>
  value !== null && value !== undefined &&
  ((input.type === "key_value" && !isTextObject(value)) || (input.type === "rich_editor" && !asShownDocument(value)));

/**
 * The form with JSON inputs made read-only where the stored value would lose
 * precision, or (key/value inputs) is not an object of text.
 */
export function protectLossyJson(components: ComponentSchema[], data?: Record<string, unknown>): ComponentSchema[] {
  if (!data) return components;
  return components.map((c) =>
    isInput(c)
      ? lossyJson(c, data[c.name])
        ? protect(c, "form.lossyJson")
        : foreignKeyValue(c, data[c.name])
          ? protect(c, "form.notTextPairs")
          : c
      : isLayout(c) ? { ...c, components: protectLossyJson(c.components, data) } : c,
  );
}

/** An input made read-only; its help says why (kept as a key: it follows the language). */
type Protected = InputSchema & { protection?: "form.lossyJson" | "form.notTextPairs" };

function protect(input: InputSchema, why: NonNullable<Protected["protection"]>): Protected {
  return { ...input, disabled: true, help: t(why), protection: why };
}

/** Key/value pairs of a form value (each held as the JSON of `[key, value]`). */
export function pairsOf(value: FormValue): [string, string][] {
  return Array.isArray(value) ? value.map((p) => JSON.parse(p) as [string, string]) : [];
}

export const encodePair = (key: string, value: string) => JSON.stringify([key, value]);

/** Input types of vocabulary version 9. */
export const KNOWN_INPUT_TYPES = new Set<string>([
  "belongs_to_many",
  "secret",
  "secret_map",
  "custom",
  "file_upload",
  "rich_editor",
  "key_value",
  "text_input",
  "textarea",
  "number_input",
  "select",
  "toggle",
  "checkbox",
  "checkbox_list",
  "date_picker",
  "date_time_picker",
  "hidden",
  "repeater",
  // Vocabulary 28 (ADR 0046).
  "virtual",
]);

/** An infolist entry (vocabulary 14): its type ends in `_entry`, including newer ones. */
export const isEntry = (c: ComponentSchema): c is EntrySchema => "name" in c && c.type.endsWith("_entry");
export const isInput = (c: ComponentSchema): c is InputSchema => "name" in c && !c.type.endsWith("_entry");
/** A layout (section, grid, tabs…): holds components and has no name (a repeatable entry holds its row entries). */
export const isLayout = (c: ComponentSchema): c is LayoutSchema => "components" in c && !("name" in c);

/** Every input of a form, depth-first. */
export function inputsOf(components: ComponentSchema[]): InputSchema[] {
  return components.flatMap((c) => (isInput(c) ? [c] : isLayout(c) ? inputsOf(c.components) : []));
}

const kindOf = (input: InputSchema) => input.valueType as WireKind;
const encode = (v: unknown) => JSON.stringify(v ?? null);

/** Select values are kept as their JSON encoding so numbers and strings survive. */
/** Nullable booleans have three states (unset, no, yes), held as "", "false", "true". */
export const isTriState = (input: InputSchema) =>
  (input.type === "toggle" || input.type === "checkbox") && input.nullable;

export function toFormValue(input: InputSchema, value: unknown): FormValue {
  if (isTriState(input)) return value === null || value === undefined ? "" : value ? "true" : "false";
  if (isResourceSecret(input)) return secretFormValue(value);
  switch (input.type) {
    case "belongs_to_many":
      // A change of links ("" for none): records never carry the links themselves.
      return "";
    case "repeater":
      // Child records: only what the user changes (a new record starts with its declared rows).
      if (input.repeater?.relationship) return relationFormValue(input);
      // Each row's form values as JSON text; a new record starts with its declared empty rows.
      return repeaterFormValue(input, value);
    case "secret_map":
      return secretMapFormValue(value);
    case "toggle":
    case "checkbox":
      return value === true;
    case "checkbox_list":
      return Array.isArray(value) ? value.map(encode) : [];
    case "select":
      return value === null || value === undefined ? "" : encode(value);
    case "custom":
      // The wire value as JSON text ("" when not set, "null" for null).
      return value === undefined ? "" : JSON.stringify(value);
    case "virtual":
      // A virtual field (ADR 0046): its value as JSON text; "" when the record
      // came without it (not loaded, not readable), and then it is never sent.
      return value === undefined ? "" : JSON.stringify(value);
    case "file_upload":
      // One media id ("" when not set), or the ordered list of ids.
      if (input.media?.multiple) return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
      return typeof value === "string" ? value : "";
    case "rich_editor":
      // The document as JSON text ("" when not set); anything else is shown read-only.
      return value === null || value === undefined ? "" : JSON.stringify(value);
    case "key_value":
      // "" is null (not set); a list (possibly empty) is an object. Anything else
      // stays as its JSON text: shown read-only (`protectLossyJson`), never sent.
      if (value === null || value === undefined) return "";
      return isTextObject(value) ? Object.entries(value).map(([k, v]) => encodePair(k, v)) : JSON.stringify(value, null, 2);
    default:
      if (input.writeOnly) return "";
      if (kindOf(input) === "json") return value === null || value === undefined ? "" : JSON.stringify(value, null, 2);
      return toText(kindOf(input), value);
  }
}

const TEXT_KINDS = new Set<WireKind>(["string"]);

export function fromFormValue(input: InputSchema, value: FormValue): unknown {
  if (isTriState(input)) return value === "" ? null : value === "true";
  if (isResourceSecret(input)) return secretOperation(value);
  switch (input.type) {
    case "belongs_to_many":
      return value === "" ? undefined : (JSON.parse(value as string) as JsonValue);
    case "repeater":
      if (input.repeater?.relationship) return changeOf(input, value);
      return value === "" ? null : wireRows(input, value);
    case "secret_map":
      return secretMapOperation(value);
    case "toggle":
    case "checkbox":
      return value === true;
    case "checkbox_list":
      return (value as string[]).map((v) => JSON.parse(v) as JsonValue);
    case "select":
      return value === "" ? null : (JSON.parse(value as string) as JsonValue);
    case "custom":
      return JSON.parse(value as string) as JsonValue;
    case "virtual":
      return value === "" ? undefined : (JSON.parse(value as string) as JsonValue);
    case "file_upload":
      if (input.media?.multiple) return Array.isArray(value) ? value : [];
      return value === "" ? null : value;
    case "rich_editor":
      return value === "" ? null : (JSON.parse(value as string) as JsonValue);
    case "key_value": {
      if (!Array.isArray(value)) return null;
      // No prototype: a key such as `__proto__` stays an ordinary key.
      const object = Object.create(null) as Record<string, string>;
      for (const [key, text] of pairsOf(value)) object[key] = text;
      return object;
    }
    default: {
      const text = value as string;
      if (text === "") {
        // Emptied: null where the column allows it, "" for text that does not
        // (other kinds send null and the server answers "is required").
        return input.nullable || !TEXT_KINDS.has(kindOf(input)) ? null : "";
      }
      if (kindOf(input) === "json") return JSON.parse(text) as JsonValue;
      return fromText(kindOf(input), text);
    }
  }
}

/** Form values from a record, or for a new record from the schema's declared defaults. */
export function defaultValues(inputs: InputSchema[], data?: Record<string, unknown>): FormValues {
  // Instants remembered from another record's form must not read this one's text.
  if (data) forgetShownInstants();
  return Object.fromEntries(inputs.map((i) => [i.name, toFormValue(i, data ? data[i.name] : i.default)]));
}

/** What the form's values mean on the wire, for evaluating conditions (unreadable values are null). */
export function wireValues(inputs: InputSchema[], values: FormValues): WireValues {
  const out: WireValues = {};
  for (const input of inputs) {
    const value = values[input.name];
    if (value === undefined) continue;
    try {
      out[input.name] = fromFormValue(input, value);
    } catch {
      out[input.name] = null;
    }
  }
  return out;
}

/** The fields hidden by the form's conditions for `values` (ADR 0037). */
export function hiddenNames(components: ComponentSchema[], values: FormValues): Set<string> {
  if (!hasConditions(components)) return new Set();
  return hiddenFields(formConditions(components), wireValues(inputsOf(components), values));
}

/**
 * Payload of a submit: enabled inputs only; on edit only changed ones
 * (`dirty`), so fields changed by someone else meanwhile are not overwritten.
 * Write-only inputs are sent only when filled in; inputs hidden by their
 * conditions (`hidden`) never (their drafts stay in the form).
 */
export function payloadOf(
  inputs: InputSchema[],
  values: FormValues,
  dirty?: Partial<Record<string, unknown>>,
  hidden?: Set<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const input of inputs) {
    if (hidden?.has(input.name)) continue;
    // Disabled inputs are not writable; unknown (newer) input types are never submitted.
    if (input.disabled || !KNOWN_INPUT_TYPES.has(input.type)) continue;
    // Settings secrets are sent from their explicit intent (keep, replace,
    // clear), never from the form value.
    if (input.type === "secret" && !isResourceSecret(input)) continue;
    // Encrypted fields: their operation, only when the user changed something.
    if (isResourceSecret(input) || input.type === "secret_map") {
      const operation = fromFormValue(input, values[input.name] ?? "");
      if (operation !== undefined) out[input.name] = operation;
      continue;
    }
    // A custom input is sent only through its widget, and only when set.
    if (input.type === "custom" && (!widget(input.widget) || values[input.name] === "")) continue;
    // A virtual field: only through its registered field, and only when the
    // form holds its value (loaded, or the create form's), never erased unseen.
    if (input.type === "virtual" && (!reactField(input.widget) || values[input.name] === "")) continue;
    if (dirty && !dirty[input.name]) continue;
    const value = values[input.name];
    if (value === undefined) continue;
    if (input.writeOnly && value === "") continue;
    // Hidden inputs only send back a value they were given; an unset one is left
    // to server defaults and hooks.
    if (input.type === "hidden" && value === "") continue;
    // Links: only a change (attach / detach) is sent.
    if (input.type === "belongs_to_many" && value === "") continue;
    out[input.name] = fromFormValue(input, value);
  }
  return out;
}

export function zodSchema(inputs: InputSchema[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const input of inputs) {
    const required = input.rules.some((r) => r.rule === "required") && !input.writeOnly;
    const max = input.rules.find((r) => r.rule === "max_length");
    if (isTriState(input)) {
      shape[input.name] = z.string().superRefine((v, ctx) => {
        if (required && v === "" && !input.disabled) ctx.addIssue({ code: "custom", message: t("issue.required") });
      });
      continue;
    }
    if (isResourceSecret(input)) {
      shape[input.name] = z.string().superRefine((v, ctx) => {
        const { state, intent } = parseSecret(v);
        if (intent.kind === "replace" && intent.value === "") {
          ctx.addIssue({ code: "custom", message: t("secret.emptyReplace") });
        } else if (input.rules.some((r) => r.rule === "required") && state === "unset" && intent.kind !== "replace") {
          ctx.addIssue({ code: "custom", message: t("issue.required") });
        }
      });
      continue;
    }
    if (input.type === "secret_map") {
      const most = input.rules.find((r) => r.rule === "max_items")?.value;
      shape[input.name] = z.string().superRefine((v, ctx) => {
        const rows = parseSecretMap(v).rows.filter((r) => r.action !== "remove");
        const keys = rows.map((r) => r.key);
        if (keys.some((k) => k === "")) ctx.addIssue({ code: "custom", message: t("issue.empty_key") });
        else if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: t("issue.given_twice") });
        else if (most !== undefined && keys.length > most) ctx.addIssue({ code: "custom", message: t("issue.max_items", { max: most }) });
      });
      continue;
    }
    switch (input.type) {
      case "toggle":
      case "checkbox":
        shape[input.name] = z.boolean();
        break;
      case "custom":
        shape[input.name] = z.string().superRefine((value, ctx) => {
          if (input.disabled || !required) return;
          // Unavailable: never sent, whatever value the form holds (on edit, only
          // changed fields are checked, and this one cannot change).
          if (!widget(input.widget)) {
            ctx.addIssue({ code: "custom", message: t("form.widgetMissing") });
          } else if (value === "") ctx.addIssue({ code: "custom", message: t("issue.required") });
        });
        break;
      case "virtual":
        // Checked by the server (`validate`, by path); the field reports its own errors.
        shape[input.name] = z.string();
        break;
      case "file_upload": {
        const max = input.media?.maxItems ?? 1;
        shape[input.name] = z.union([z.string(), z.array(z.string())]).superRefine((value, ctx) => {
          if (input.disabled) return;
          const count = Array.isArray(value) ? value.length : value === "" ? 0 : 1;
          if (required && count === 0) ctx.addIssue({ code: "custom", message: t("issue.required") });
          if (count > max) ctx.addIssue({ code: "custom", message: t("issue.max_items", { max }) });
        });
        break;
      }
      case "belongs_to_many":
        shape[input.name] = z.string();
        break;
      case "repeater":
        shape[input.name] = z.string().superRefine((value, ctx) => {
          if (input.disabled || !input.repeater) return;
          if (input.repeater.relationship) {
            // Child records: each row's problems are shown in the row.
            const state = parseState(value);
            if (state && Object.keys(relationRowProblems(input.repeater, state.rows)).length) {
              ctx.addIssue({ code: "custom", message: t("repeater.rowErrors") });
            }
            return;
          }
          const rows = parseRows(value);
          if (rows === null) {
            ctx.addIssue({ code: "custom", message: t("issue.invalid") });
            return;
          }
          if (required && rows.length === 0) {
            ctx.addIssue({ code: "custom", message: t("issue.required") });
            return;
          }
          // Each row's problems are shown in the row; the list says there are some.
          const problems = rowProblems(input.repeater, rows);
          const first = Object.entries(problems)[0];
          if (first) ctx.addIssue({ code: "custom", message: first[0] === "" ? first[1] : t("repeater.rowErrors") });
        });
        break;
      case "rich_editor":
        shape[input.name] = z.string().superRefine((value, ctx) => {
          if (!input.disabled && required && value === "") ctx.addIssue({ code: "custom", message: t("issue.required") });
        });
        break;
      case "key_value": {
        const items = input.rules.find((r) => r.rule === "max_items");
        const length = input.rules.find((r) => r.rule === "max_length");
        shape[input.name] = z.union([z.string(), z.array(z.string())]).superRefine((value, ctx) => {
          if (input.disabled) return;
          if (!Array.isArray(value)) {
            if (required) ctx.addIssue({ code: "custom", message: t("issue.required") });
            return;
          }
          const pairs = pairsOf(value);
          const keys = pairs.map(([k]) => k);
          const chars = (text: string) => [...text].length;
          const issue = (message: string) => ctx.addIssue({ code: "custom", message });
          if (items && items.rule === "max_items" && pairs.length > items.value) issue(t("issue.max_items", { max: items.value }));
          else if (keys.some((k) => k.trim() === "")) issue(t("issue.empty_key"));
          else if (new Set(keys).size !== keys.length) issue(t("form.duplicateKey", { key: keys.find((k, i) => keys.indexOf(k) !== i) ?? "" }));
          else if (keys.some((k) => chars(k) > 255)) issue(t("issue.key_length", { max: 255 }));
          else if (length && length.rule === "max_length" && pairs.some(([, v]) => chars(v) > length.value)) {
            issue(t("issue.value_length", { max: length.value }));
          }
        });
        break;
      }
      case "checkbox_list":
        shape[input.name] = z.array(z.string()).superRefine((values, ctx) => {
          if (values.some((v) => hasUnsafeInteger(JSON.parse(v)))) ctx.addIssue({ code: "custom", message: t("form.unsafeValue") });
        });
        break;
      default:
        shape[input.name] = z.string().superRefine((text, ctx) => {
          // Hidden inputs cannot be corrected by the user (nor show an error): the server decides.
          if (input.disabled || input.type === "hidden") return;
          if (text === "") {
            if (required) ctx.addIssue({ code: "custom", message: t("issue.required") });
            return;
          }
          // Selects hold JSON-encoded values: measure the value itself.
          const decoded = input.type === "select" ? (JSON.parse(text) as unknown) : text;
          if (max && max.rule === "max_length" && typeof decoded === "string" && [...decoded].length > max.value) {
            ctx.addIssue({ code: "custom", message: t("issue.max_length", { max: max.value }) });
          }
          if (input.type === "select") {
            if (hasUnsafeInteger(decoded)) ctx.addIssue({ code: "custom", message: t("form.unsafeValue") });
            return;
          }
          if (kindOf(input) === "json") {
            try {
              if (hasUnsafeInteger(JSON.parse(text))) {
                ctx.addIssue({ code: "custom", message: t("form.unsafeJson") });
              }
            } catch {
              ctx.addIssue({ code: "custom", message: t("form.json") });
            }
            return;
          }
          const error = checkText(kindOf(input), text);
          if (error) ctx.addIssue({ code: "custom", message: error });
        });
    }
  }
  return z.object(shape);
}

/**
 * `shown` (a form's components, fixed at mount) with the labels, help,
 * placeholders and option labels of `latest` (the same form, refetched in
 * another language). Structure and values stay those of `shown`.
 */
export function relabel(shown: ComponentSchema[], latest: ComponentSchema[]): ComponentSchema[] {
  return shown.map((component, i) => {
    const fresh = isInput(component)
      ? findInput(latest, component.name)
      : isLayout(component)
        ? latest.find((c, j) => isLayout(c) && c.type === component.type && (c.id ? c.id === component.id : j === i))
        : undefined;
    if (!fresh) return component;
    if (isInput(component) && isInput(fresh)) {
      const options = component.options?.map((o) => ({
        ...o,
        label: fresh.options?.find((f) => JSON.stringify(f.value) === JSON.stringify(o.value))?.label ?? o.label,
      }));
      // A protected input keeps its reason (in the new language), not the schema's help.
      const why = (component as Protected).protection;
      return { ...component, label: fresh.label, help: why ? t(why) : fresh.help, placeholder: fresh.placeholder, options };
    }
    if (isLayout(component) && isLayout(fresh)) {
      return { ...component, label: fresh.label, components: relabel(component.components, fresh.components) };
    }
    return component;
  });
}

function findInput(components: ComponentSchema[], name: string): InputSchema | undefined {
  for (const c of components) {
    if (isInput(c)) {
      if (c.name === name) return c;
    } else if (isLayout(c)) {
      const found = findInput(c.components, name);
      if (found) return found;
    }
  }
  return undefined;
}

/** A server error for one input: a repeater's row problems are `types` below it (`"0.question"`). */
export interface InputError {
  message: string;
  types: Record<string, string>;
}

/**
 * A refused write's field errors by input (`known`): a repeater's row paths
 * (`faq.0.question`) go to the repeater; paths of no input are `other`.
 */
export function serverErrors(fieldErrors: Record<string, string[]>, known: Set<string>) {
  const byInput: Record<string, InputError> = {};
  const other: [string, string[]][] = [];
  for (const [path, messages] of Object.entries(fieldErrors)) {
    const owner = known.has(path) ? path : path.split(".")[0];
    if (!owner || !known.has(owner)) {
      other.push([path, messages]);
      continue;
    }
    const entry = (byInput[owner] ??= { message: "", types: {} });
    if (owner === path) entry.message = messages.join(" ");
    else entry.types[path.slice(owner.length + 1)] = messages.join(" ");
  }
  for (const entry of Object.values(byInput)) if (!entry.message) entry.message = t("repeater.rowErrors");
  return { byInput, other };
}
