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
import { markFieldFailed, reactField, subscribeWidgets, translateExtension } from "@/lib/widgets";
import { type FormValues, wireValues } from "@/schema/form";
import { isResourceSecret } from "@/schema/secrets";
import type { FormContext } from "./form";

/** Every input of the form a virtual field is in (set by its outermost components). */
export const FormInputsContext = createContext<InputSchema[] | null>(null);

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
  // The form's values, never its secrets (ADR 0030): no extension reads a key being typed.
  const others = useMemo(
    () => (inputs ?? []).filter((i) => i.type !== "virtual" && i.type !== "secret" && i.type !== "secret_map" && !isResourceSecret(i)),
    [inputs],
  );
  // Copies: freezing must not touch the form's own state.
  const values = useMemo(() => deepFreeze(structuredClone(wireValues(others, all))), [others, all]);
  const parsed = useMemo(() => (value === "" ? null : deepFreeze(JSON.parse(value) as unknown)), [value]);
  const errors = useMemo(() => deepFreeze(errorsOf(ctx, input.name)), [ctx, input.name]);
  const mode = ctx.record === undefined ? "create" : "edit";
  if (!renderer) {
    return <Alert variant="warning" id={id}>{t("form.fieldMissing")}</Alert>;
  }
  // The record came without it (it could not be loaded): never edited, never sent.
  if (value === "" && mode === "edit") {
    return <Alert variant="warning" id={id}>{t("form.fieldUnloaded")}</Alert>;
  }
  const readOnly = ctx.readOnly || disabled;
  // View pages draw `view`, or nothing; a form the user may not change draws `view`, else `edit` disabled.
  if (ctx.readOnly && !renderer.view) return null;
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
