// Virtual fields in the panel (ADR 0046, `ui` 6): drawn by an extension's
// `registerField`, given the form's values and the server's errors by path,
// sent only when the form holds them.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { type UseFormReturn, useForm } from "react-hook-form";
import type { InputSchema } from "@/api/types";
import { registerField, reactField, resetWidgets } from "@/lib/widgets";
import { Components } from "@/renderers/form";
import { FieldEntry, cleaned, sharedValues } from "@/renderers/virtual-field";
import { t } from "@/i18n";
import { type FormValues, defaultValues, fromFormValue, payloadOf, toFormValue } from "@/schema/form";

const kind: InputSchema = {
  type: "text_input", name: "kind", label: "Kind", valueType: "string", nullable: false, disabled: false, rules: [], columnSpan: 1,
} as unknown as InputSchema;
const answers: InputSchema = {
  type: "virtual", name: "answers", label: "Answers", valueType: "json", nullable: true, disabled: false,
  rules: [{ rule: "required" }], columnSpan: 2, widget: "acme/answers", richNodes: [], collection: "questions",
} as unknown as InputSchema;
const inputs = [kind, answers];

type Seen = { value: unknown; values: Record<string, unknown>; errors: Record<string, string>; mode: string; collection?: string };
let seen: Seen | null = null;

function AnswersEdit(props: Seen & { onChange: (v: unknown) => void }) {
  seen = { value: props.value, values: props.values, errors: props.errors, mode: props.mode, collection: props.collection };
  return (
    <button type="button" onClick={() => props.onChange([{ text: "new", correct: true }])}>
      {props.values.kind === "single" ? "single editor" : "multi editor"}
    </button>
  );
}

afterEach(() => {
  cleanup();
  resetWidgets();
  seen = null;
});

function register() {
  registerField("acme/answers", { edit: AnswersEdit as never }, { ui: 6 }, 6);
}

function Harness({ data, errors = {}, onForm }: {
  data?: Record<string, unknown>;
  errors?: Record<string, unknown>;
  onForm?: (form: UseFormReturn<FormValues>) => void;
}) {
  const form = useForm<FormValues>({ defaultValues: defaultValues(inputs, data) });
  useEffect(() => onForm?.(form), [form, onForm]);
  return (
    <Components
      components={inputs}
      ctx={{ slug: "questions", record: data ? "1" : undefined, control: form.control, errors: errors as never }}
    />
  );
}

describe("registerField", () => {
  it("takes vendor/name names, an edit component, once", () => {
    register();
    expect(reactField("acme/answers")?.edit).toBe(AnswersEdit);
    expect(() => register()).toThrow(/already registered/);
    expect(() => registerField("answers", { edit: AnswersEdit as never }, { ui: 6 }, 6)).toThrow(/invalid field name/);
    expect(() => registerField("acme/x", {} as never, { ui: 6 }, 6)).toThrow(/needs an `edit`/);
    expect(() => registerField("acme/y", { edit: AnswersEdit as never }, { ui: 6 }, 5)).toThrow(/declares ui 5/);
  });
});

describe("values", () => {
  it("are JSON text in the form, sent only when the field is registered and the form holds them", () => {
    expect(toFormValue(answers, [{ text: "a" }])).toBe('[{"text":"a"}]');
    expect(toFormValue(answers, undefined)).toBe("");
    expect(fromFormValue(answers, "")).toBeUndefined();
    const values = { kind: "multi", answers: '[{"text":"a"}]' };
    // Not registered: never sent.
    expect(payloadOf(inputs, values)).toEqual({ kind: "multi" });
    register();
    expect(payloadOf(inputs, values)).toEqual({ kind: "multi", answers: [{ text: "a" }] });
    // Not loaded (the record came without it): never sent, never erased.
    expect(payloadOf(inputs, { kind: "multi", answers: "" })).toEqual({ kind: "multi" });
  });
});

describe("the field in a form", () => {
  it("reads the form's values as they change, and reports its own", async () => {
    register();
    let form: UseFormReturn<FormValues> | null = null;
    render(<Harness data={{ kind: "multi", answers: [{ text: "a", correct: true }] }} onForm={(f) => { form = f; }} />);
    expect(screen.getByRole("button", { name: "multi editor" })).toBeTruthy();
    expect(seen?.value).toEqual([{ text: "a", correct: true }]);
    expect(seen?.mode).toBe("edit");
    expect(seen?.collection).toBe("questions");
    // Another input changes: the field draws again with it.
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "single" } });
    expect(await screen.findByRole("button", { name: "single editor" })).toBeTruthy();
    expect(seen?.values.kind).toBe("single");
    // Values it receives cannot be changed in place.
    expect(Object.isFrozen(seen?.value)).toBe(true);
    // Its change is the form's.
    fireEvent.click(screen.getByRole("button", { name: "single editor" }));
    await act(async () => {});
    expect(form!.getValues("answers")).toBe('[{"text":"new","correct":true}]');
  });

  it("gets the server's errors under it by path, its own with its parts'", () => {
    register();
    render(
      <Harness
        data={{ kind: "multi", answers: [] }}
        errors={{ answers: { type: "server", message: "may not have more than 6 items", types: { "0.text": "is required" } } }}
      />,
    );
    expect(seen?.errors).toEqual({ "0.text": "is required", "": "may not have more than 6 items" });
    cleanup();
    // Only its parts: the form's summary is not the field's own error.
    render(
      <Harness
        data={{ kind: "multi", answers: [] }}
        errors={{ answers: { type: "server", message: t("repeater.rowErrors"), types: { "0.text": "is required" } } }}
      />,
    );
    expect(seen?.errors).toEqual({ "0.text": "is required" });
  });

  it("stays drawn, disabled, in a form it cannot change (a save in flight), and never sees secrets", () => {
    register();
    let disabled: unknown = null;
    registerField("acme/probe", { edit: ((p: { disabled: boolean }) => { disabled = p.disabled; return null; }) as never }, { ui: 6 }, 6);
    const probe = { ...answers, widget: "acme/probe" } as InputSchema;
    function ReadOnly() {
      const form = useForm<FormValues>({ defaultValues: defaultValues([kind, probe], { kind: "multi", answers: [] }) });
      return <Components components={[kind, probe]} ctx={{ slug: "questions", record: "1", control: form.control, errors: {}, readOnly: true }} />;
    }
    render(<ReadOnly />);
    expect(disabled).toBe(true);
    cleanup();
    const password = { ...kind, name: "pin", label: "Pin", mode: "password" } as unknown as InputSchema;
    const secret = { type: "secret", name: "token", label: "Token", valueType: "secret", nullable: true, disabled: false, rules: [], columnSpan: 1 } as unknown as InputSchema;
    function WithSecret() {
      const form = useForm<FormValues>({ defaultValues: { kind: "multi", answers: "[]", pin: "1234", token: JSON.stringify({ state: "set", intent: { kind: "replace", value: "sk-123" } }) } });
      return <Components components={[kind, secret, password, answers]} ctx={{ slug: "questions", record: "1", control: form.control, errors: {} }} />;
    }
    render(<WithSecret />);
    expect(seen?.values).toEqual({ kind: "multi" });
  });

  it("says when its extension is missing, or when the record came without it", () => {
    render(<Harness data={{ kind: "multi", answers: [] }} />);
    expect(screen.getByText(/needs an extension that is not loaded/)).toBeTruthy();
    cleanup();
    register();
    render(<Harness data={{ kind: "multi" }} />);
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
    expect(seen).toBeNull();
  });

  it("starts from the create form's value", () => {
    register();
    const initial = { ...answers, default: [{ text: "", correct: false }] } as InputSchema;
    expect(defaultValues([kind, initial])).toEqual({ kind: "", answers: '[{"text":"","correct":false}]' });
  });
});

describe("on view pages", () => {
  it("is drawn by its field's `view` from a custom entry, else nothing", () => {
    let shown: unknown = null;
    registerField("acme/answers", {
      edit: (() => null) as never,
      view: ((p: { value: unknown; values: Record<string, unknown> }) => { shown = [p.value, p.values.kind]; return null; }) as never,
    }, { ui: 6 }, 6);
    render(<FieldEntry name="answers" label="Answers" widget="acme/answers" value={[{ text: "a" }]} record={{ kind: "multi" }} recordKey="1" />);
    expect(shown).toEqual([[{ text: "a" }], "multi"]);
    cleanup();
    registerField("acme/plain", { edit: (() => null) as never }, { ui: 6 }, 6);
    const { container } = render(<FieldEntry name="x" label="X" widget="acme/plain" value={1} record={{}} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the values a field reads", () => {
  const text = (name: string, extra: Record<string, unknown> = {}) => ({
    type: "text_input", name, label: name, valueType: "string", nullable: true, disabled: false, rules: [], columnSpan: 1, ...extra,
  }) as unknown as InputSchema;
  const repeater = (name: string, components: InputSchema[]) => ({
    type: "repeater", name, label: name, valueType: "json", nullable: true, disabled: false, rules: [], columnSpan: 1,
    repeater: { components, relationship: false },
  }) as unknown as InputSchema;

  it("never carry a password or a write-only value, in rows at any depth either", () => {
    const inner = repeater("codes", [text("code"), text("secret_code", { writeOnly: true })]);
    const rows = repeater("rows", [text("label"), text("pin", { mode: "password" }), inner]);
    const all = [text("title"), text("password", { mode: "password" }), rows];
    const wire = {
      title: "T",
      password: "hunter2",
      rows: [{ label: "a", pin: "1234", codes: [{ code: "c", secret_code: "s" }] }],
    };
    const values: FormValues = Object.fromEntries(all.map((i) => [i.name, toFormValue(i, wire[i.name as keyof typeof wire])]));
    const shared = sharedValues(all, values);
    expect(shared).toEqual({ title: "T", rows: [{ label: "a", codes: [{ code: "c" }] }] });
    expect(JSON.stringify(shared)).not.toMatch(/hunter2|1234|"s"/);
  });

  it("follow each row's own inputs: a public value is kept beside a private one of the same name", () => {
    const credentials = repeater("credentials", [text("code", { writeOnly: true })]);
    const rows = repeater("rows", [text("code"), credentials]);
    expect(cleaned(rows, [{ code: "public", credentials: [{ code: "private" }] }]))
      .toEqual([{ code: "public", credentials: [{}] }]);
  });

  it("clean a relationship repeater's change: new rows by the create inputs, stored rows by the edit inputs", () => {
    const children = {
      ...repeater("children", [text("name"), text("password", { mode: "password" })]),
      repeater: {
        relationship: true,
        components: [text("name"), text("password", { mode: "password" })],
        createComponents: [text("name"), text("pin", { writeOnly: true })],
      },
    } as unknown as InputSchema;
    const change = {
      create: [{ ref: "r1", data: { name: "new", pin: "0000" } }],
      update: [{ key: "7", data: { name: "old", password: "hunter2" } }],
      delete: ["8"],
    };
    expect(cleaned(children, change)).toEqual({
      create: [{ ref: "r1", data: { name: "new" } }],
      update: [{ key: "7", data: { name: "old" } }],
      delete: ["8"],
    });
  });
});

describe("the contract of a virtual field (vocabulary 28)", () => {
  it("reads the server's input and records: a value it loaded, none it could not", async () => {
    const schema = (await import("../../fixtures/contract/virtual.schema.edit.json")).default as unknown as { form: { components: unknown[] } };
    const record = (await import("../../fixtures/contract/virtual.record.json")).default as { data: Record<string, unknown> };
    const unloaded = (await import("../../fixtures/contract/virtual.record-unloaded.json")).default as { data: Record<string, unknown>; unloaded: string[] };
    const field = (schema.form.components as InputSchema[]).find((c) => c.name === "answers")!;
    expect(field.type).toBe("virtual");
    expect(field.widget).toBe("acme/answers");
    registerField("acme/answers", { edit: AnswersEdit as never }, { ui: 6 }, 6);
    expect(fromFormValue(field, toFormValue(field, record.data.answers))).toEqual(record.data.answers);
    // Not loaded: held as "" and never sent, even when the form is submitted whole.
    expect(unloaded.unloaded).toEqual(["answers"]);
    const held = toFormValue(field, unloaded.data.answers);
    expect(held).toBe("");
    expect(payloadOf([field], { answers: held })).toEqual({});
  });
});
