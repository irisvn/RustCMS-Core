// Virtual fields (ADR 0046): a field without a column, drawn by an
// extension's `registerField` inside the record's form. It gets the form's
// current values (it may draw differently as another input changes), the
// server's errors under it by sub-path, and reports uploads in progress. Its
// value is sent with the form only when the form holds it (loaded, or the
// create form's), never erased unseen.
import { Component, type ComponentType, type ReactNode, createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { useWatch } from "react-hook-form";
import type { InputSchema } from "@/api/types";
import { Alert } from "@/components/ui/alert";
import { t as translate, useLocale, useT } from "@/i18n";
import { fieldFailed, markFieldFailed, reactField, subscribeWidgets, translateExtension } from "@/lib/widgets";
import { type FormValues, inputsOf, wireValues } from "@/schema/form";
import type { WireValues } from "@/schema/conditions";
import { isResourceSecret } from "@/schema/secrets";
import type { FormContext } from "./form";

/** Every input of the form a virtual field is in (set by its outermost components). */
export const FormInputsContext = createContext<InputSchema[] | null>(null);

/** What an extension never reads: secrets, passwords, write-only inputs (and other virtual fields). */
const unshared = (i: InputSchema) =>
  i.type === "virtual" || i.type === "secret" || i.type === "secret_map" || isResourceSecret(i) || i.mode === "password" || !!i.writeOnly;

/** A row's wire value without its unshared inputs, each input by its own schema. */
function cleanRow(inputs: InputSchema[], row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(row)) {
    const input = inputs.find((i) => i.name === name);
    if (input && unshared(input)) continue;
    out[name] = input ? cleaned(input, value) : value;
  }
  return out;
}

/**
 * An input's wire value without what its rows hold unshared, following the
 * schema: a JSON repeater's rows with its inputs; a relationship repeater's
 * change (`create` rows with the child's create inputs, `update` rows with
 * its edit inputs); nested repeaters the same way.
 */
export function cleaned(input: InputSchema, value: unknown): unknown {
  const spec = input.repeater;
  if (!spec) return value;
  const rows = inputsOf(spec.components);
  if (!spec.relationship) return Array.isArray(value) ? value.map((row) => cleanRow(rows, row)) : value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const created = inputsOf(spec.createComponents ?? spec.components);
  const change = { ...(value as Record<string, unknown>) };
  const data = (list: unknown, inputs: InputSchema[]) =>
    Array.isArray(list)
      ? list.map((r) => (r && typeof r === "object" && "data" in r ? { ...r, data: cleanRow(inputs, (r as { data: unknown }).data) } : r))
      : list;
  if ("create" in change) change.create = data(change.create, created);
  if ("update" in change) change.update = data(change.update, rows);
  return change;
}

/** The form's values an extension may read: never a secret, a password or a write-only value, nor inside rows. */
export function sharedValues(inputs: InputSchema[], all: FormValues): WireValues {
  const shared = inputs.filter((i) => !unshared(i));
  const values = wireValues(shared, all);
  for (const input of shared) {
    if (input.repeater && input.name in values) values[input.name] = cleaned(input, values[input.name]);
  }
  return values;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  }
  return value;
}

/** The server's errors under the field: `""` for the field itself, else by sub-path (`0.text`). */
function errorsOf(ctx: FormContext, name: string): Record<string, string> {
  const error = ctx.errors[name];
  if (!error) return {};
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(error.types ?? {})) {
    if (typeof message === "string") out[path] = message;
  }
  // A message of its own: not the summary the form writes when only its parts have errors.
  if (typeof error.message === "string" && error.message && error.message !== translate("repeater.rowErrors")) {
    out[""] = error.message;
  }
  return out;
}

export function VirtualFieldWidget({ id, input, ctx, value, onChange, disabled, invalid, describedBy }: {
  id: string;
  input: InputSchema;
  ctx: FormContext;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid: boolean;
  describedBy?: string;
}) {
  const t = useT();
  const locale = useLocale();
  // Re-rendered when the field fails (it is then shown as unavailable).
  const renderer = useSyncExternalStore(subscribeWidgets, () => reactField(input.widget));
  const inputs = useContext(FormInputsContext);
  const all = useWatch({ control: ctx.control }) as FormValues;
  // The form's values, never its secrets (ADR 0030) nor what is typed and never shown
  // (passwords, write-only inputs), in rows too. Copies: freezing must not touch the form's own state.
  const values = useMemo(() => deepFreeze(structuredClone(sharedValues(inputs ?? [], all))), [inputs, all]);
  const parsed = useMemo(() => (value === "" ? null : deepFreeze(JSON.parse(value) as unknown)), [value]);
  const errors = useMemo(() => deepFreeze(errorsOf(ctx, input.name)), [ctx, input.name]);
  const mode = ctx.record === undefined ? "create" : "edit";
  if (!renderer) {
    // Failed (it threw): unavailable; never registered: its extension is missing.
    return <Alert variant="warning" id={id}>{fieldFailed(input.widget) ? t("custom.unavailable") : t("form.fieldMissing")}</Alert>;
  }
  // The record came without it (it could not be loaded): never edited, never sent.
  if (value === "" && mode === "edit") {
    return <Alert variant="warning" id={id}>{t("form.fieldUnloaded")}</Alert>;
  }
  // A form the user may not change (or while it saves) draws `view`, else `edit` disabled:
  // never unmounted, so its state survives a save. View pages draw it as an entry (`FieldEntry`).
  const readOnly = ctx.readOnly || disabled;
  const Drawn = (readOnly && renderer.view ? renderer.view : renderer.edit) as ComponentType<Record<string, unknown>>;
  return (
    <FieldBoundary name={input.widget ?? input.name} fallback={<Alert variant="warning" id={id}>{t("custom.unavailable")}</Alert>}>
      <Drawn
        id={id}
        label={input.label}
        value={parsed}
        onChange={(next: unknown) => {
          if (!readOnly) onChange(JSON.stringify(next ?? null));
        }}
        values={values}
        errors={errors}
        disabled={!!readOnly}
        invalid={invalid}
        describedBy={describedBy}
        onBusy={(busy: boolean) => ctx.onBusy?.(input.name, busy)}
        mode={mode}
        record={ctx.record}
        richNodes={input.richNodes ?? []}
        collection={input.collection}
        t={translateExtension}
        locale={locale}
      />
    </FieldBoundary>
  );
}

/**
 * A virtual field on a view page (a custom entry naming it): its `view`, with
 * the record's values. Nothing when the field registered no `view`.
 */
export function FieldEntry({ name, label, widget, value, record, recordKey }: {
  name: string;
  label: string;
  widget: string;
  value: unknown;
  record: Record<string, unknown>;
  recordKey?: string;
}) {
  const t = useT();
  const locale = useLocale();
  const renderer = useSyncExternalStore(subscribeWidgets, () => reactField(widget));
  const values = useMemo(() => deepFreeze(structuredClone(record)), [record]);
  const parsed = useMemo(() => deepFreeze(structuredClone(value ?? null)), [value]);
  if (!renderer?.view) return null;
  const View = renderer.view as ComponentType<Record<string, unknown>>;
  return (
    <FieldBoundary name={widget} fallback={<Alert variant="warning">{t("custom.unavailable")}</Alert>}>
      <View id={`entry-${name}`} label={label} value={parsed} onChange={() => {}} values={values} errors={{}} disabled invalid={false}
        onBusy={() => {}} mode="edit" record={recordKey} richNodes={[]} t={translateExtension} locale={locale} />
    </FieldBoundary>
  );
}

/** Catches a field's errors: shown as unavailable from then on, never sent. */
class FieldBoundary extends Component<{ name: string; fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    markFieldFailed(this.props.name, error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
