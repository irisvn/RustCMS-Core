import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { ApiError } from "@/api/client";
import { useApi, useUncertain } from "@/api/context";
import { type Via, useComputed, useDeleteRecord, useRecord, useSaveRecord, useSchema } from "@/api/queries";
import { RelationSection, boundInput, boundValue } from "./relations";
import { RecordHistory } from "./audit";
import { RecordSlots } from "@/components/slots";
import type { ComponentSchema, Envelope, InputSchema, JsonValue, ResourceSchema } from "@/api/types";
import { ErrorState, Loading, PausedBanner, VersionBanner, compatibility } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Page, PageHeader } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Components, formWidthClass, gridCols } from "@/renderers/form";
import { MEDIA_SLUG, MediaPreview } from "@/renderers/media-library";
import { InfolistRenderer, hasComputed } from "@/renderers/infolist";
import { ActionNoticeView, RecordActions, useActionRunner } from "@/components/actions";
import { useFormReactions } from "@/api/reactions";
import { useFormOptions } from "@/api/options";
import { withOptions } from "@/schema/options";
import { type FormValues, defaultValues, hiddenNames, inputsOf, payloadOf, protectLossyJson, relabel, serverErrors } from "@/schema/form";
import { errorText, show, type Text, useLocale, useT } from "@/i18n";
import { editResolver } from "@/schema/resolver";
import type { PendingWrite } from "@/app/session";
import { leavingOnPurpose } from "@/lib/leave";
import { pushToast } from "@/lib/toast";
import { PHONE, useMediaQuery } from "@/lib/media-query";


function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

const linkClass = buttonVariants({ variant: "outline" });

/** Create (`recordKey` undefined) or edit form. */
export function FormPage({ slug, recordKey, via }: { slug: string; recordKey?: string; via?: Via }) {
  const editing = recordKey !== undefined;
  const schema = useSchema(slug, editing ? "edit" : "create", recordKey);
  // Through a relation: the parent's view schema says which field the server sets.
  const parentSchema = useSchema(via?.parent ?? slug, "view", via?.record, { enabled: via !== undefined });
  const binding = via ? parentSchema.data?.relations?.find((r) => r.name === via.relation && r.resource === slug) : undefined;
  // An editor may update without viewing: then the form starts empty (only changed fields are sent).
  // A blind form, once shown, stays blind (and mounted) if a refetch grants `view`:
  // loading the record would replace the page and lose the draft.
  const identity = `${slug}:${recordKey ?? ""}`;
  const shownBlind = useRef<string | null>(null);
  const viewable = !editing || (schema.data?.abilities.view === true && shownBlind.current !== identity);
  const record = useRecord(slug, recordKey ?? "", { enabled: editing && viewable && !!schema.data });
  // "Create & continue": each saved record opens a fresh form holding the values to keep.
  const [another, setAnother] = useState<{ identity: string; round: number; kept: FormValues } | null>(null);
  const next = another?.identity === identity ? another : null;

  if (schema.isLoading || (editing && viewable && record.isLoading) || (via && parentSchema.isLoading)) return <Loading />;
  if (via && (!binding || !binding.create)) {
    return <ErrorState error={parentSchema.error ?? new ApiError(403, { code: "forbidden", message: "" })} />;
  }
  // Errors replace the page only when there is nothing to show: a failed background
  // refresh keeps the form (and the user's draft) mounted.
  if (!schema.data) return <ErrorState error={schema.error} />;
  if (editing && viewable && !record.data) return <ErrorState error={record.error} />;
  if ((editing && !schema.data.abilities.update) || (!editing && !schema.data.abilities.create)) {
    return <ErrorState error={new ApiError(403, { code: "forbidden", message: "" })} />;
  }
  const refreshError = schema.error ?? (editing && viewable ? record.error : null);
  if (editing && !viewable) shownBlind.current = identity;
  return (
    <RecordForm
      refreshError={refreshError}
      // Keyed by identity only: refetches (window focus, failed saves) never reset a draft.
      key={next ? `${identity}:${next.round}` : identity}
      slug={slug}
      recordKey={recordKey}
      via={via && binding ? { ...via, field: binding.field, fixed: binding.fixed } : undefined}
      schema={schema.data}
      record={editing && viewable ? record.data : undefined}
      kept={next?.kept}
      onAnother={(kept) => setAnother({ identity, round: (next?.round ?? 0) + 1, kept })}
    />
  );
}

function RecordForm({
  slug,
  recordKey,
  schema,
  record,
  refreshError,
  via,
  kept,
  onAnother,
}: {
  slug: string;
  recordKey?: string;
  schema: ResourceSchema;
  record?: Envelope;
  refreshError?: unknown;
  /** Creating through a relation; its field (and a filtered relation's, `fixed`) is set by the server, so not shown. */
  via?: Via & { field: string; fixed?: Record<string, JsonValue> };
  /** Values kept from the record created before in this form ("Create & continue"). */
  kept?: FormValues;
  /** The record was created and the user goes on with another one, keeping these values. */
  onAnother: (kept: FormValues) => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const api = useApi();
  // Completion redirects only apply while the page that started the write is shown.
  const mounted = useMounted();
  const editing = recordKey !== undefined;
  // Fixed at mount, like the defaults: JSON values that lost precision on the way here stay read-only.
  const [components] = useState(() =>
    protectLossyJson(via ? bindVia(schema.form.components, via) : schema.form.components, record?.data),
  );
  const inputs = useMemo(() => inputsOf(components), [components]);
  const { readOnly } = compatibility(schema);
  // Blind edit (update without view): defaults are placeholders, so what the user
  // touched is submitted, even when it equals a placeholder (false, empty).
  const blind = editing && !record;
  const touched = useRef(new Set<string>());
  const dirty = useRef<(name: string) => boolean>(() => true);
  const resolver = useMemo(
    () => editResolver(inputs, editing, (name) => dirty.current(name), components),
    [inputs, editing, components],
  );
  const form = useForm<FormValues>({ defaultValues: { ...defaultValues(inputs, record?.data), ...kept }, resolver });
  // Placeholders are not values: on create (database defaults apply to untouched
  // fields), on a blind edit, and for write-only inputs, only what the user
  // touched is submitted, even when it equals a placeholder (false, empty).
  // On create, what the form shows as a definite value is sent: declared defaults
  // (equal to the database's), and non-nullable toggles/checkboxes, whose "off"
  // is a real value (the entity declares any other default). Other untouched
  // inputs are left out so database defaults and hooks apply. Write-only inputs
  // are only ever sent when touched. Values kept from the record before are sent
  // like touched ones, but losing them is not losing the user's work: leaving does not ask.
  const isKept = (name: string) => kept !== undefined && name in kept;
  const shownAsSet = (i: InputSchema) =>
    !i.writeOnly && (i.default !== undefined || ((i.type === "toggle" || i.type === "checkbox") && !i.nullable));
  const byIntent = (name: string) =>
    inputs.some((i) => i.name === name && (i.writeOnly || (!editing && !shownAsSet(i)))) || blind;
  const touchedOrShown = (name: string) =>
    touched.current.has(name) || isKept(name) || (!editing && inputs.some((i) => i.name === name && shownAsSet(i)));
  dirty.current = (name) =>
    byIntent(name) ? touchedOrShown(name) : !editing || form.getFieldState(name).isDirty;
  // This form's identity: a retried create continues here only if it came from here.
  const [origin] = useState(() => crypto.randomUUID());
  const save = useSaveRecord(slug, recordKey, origin, via);
  // Read when shown: messages follow a change of language.
  const [formErrors, setFormErrors] = useState<() => string[]>(() => () => []);
  // Encrypted values changed by someone else since this form was read: only a
  // reload gives the current revision (the draft would keep failing).
  const [stale, setStale] = useState(false);
  // The last refused save: its field messages are set again in a new language.
  const refused = useRef<ApiError | null>(null);
  const locale = useLocale();
  useEffect(() => {
    const known = new Set(inputsOf(components).map((i) => i.name));
    for (const [field, error] of Object.entries(serverErrors(refused.current?.fieldErrors ?? {}, known).byInput)) {
      if (form.getFieldState(field).error?.type === "server") form.setError(field, { type: "server", ...error });
    }
    // The panel's own checks run again, in the new language.
    const shown = Object.keys(form.formState.errors).filter((f) => form.getFieldState(f).error?.type !== "server");
    if (shown.length) void form.trigger(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);
  // Inputs with background work (uploads): saving waits for them.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const onBusy = useCallback((name: string, working: boolean) => {
    setBusy((current) => {
      if (current.has(name) === working) return current;
      const next = new Set(current);
      if (working) next.add(name);
      else next.delete(name);
      return next;
    });
  }, []);
  // After a write with an unknown outcome, resubmitting could create a duplicate.
  const uncertain = useUncertain(slug);
  // Options computed on the server (ADR 0044, part E): shown in place of the declared ones.
  const formOptions = useFormOptions({ slug, recordKey, via, inputs, form, paused: readOnly || save.isPending || uncertain });
  // Reactions of the form (ADR 0043); what they change is sent as if typed.
  const reactions = useFormReactions({
    slug,
    recordKey,
    via,
    inputs,
    form,
    paused: readOnly || save.isPending || uncertain,
    onPatched: (name) => {
      touched.current.add(name);
      formOptions.onChange(name);
    },
  });

  // After a failed save, the first input with an error (in form order) gets the
  // focus, once enclosing tabs have opened it; only while this form is shown
  // (another page's input may have the same id).
  const focusFirstError = () =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!mounted.current) return;
        const first = inputs.find((i) => form.getFieldState(i.name).error);
        if (first) document.getElementById(`field-${first.name}`)?.focus();
      }),
    );

  // Leaving with unsaved changes asks first (in-app navigation: a dialog;
  // closing or reloading the tab: the browser's prompt). Not after a save, not
  // while one is in flight or its outcome is unknown (the resource is paused
  // and the retry is offered on any page; a late answer never
  // takes over another page), nor when the session sends the tab elsewhere
  // (sign-out, another user).
  const done = useRef(false);
  // Changed values; and for inputs submitted by intent (create, blind edits,
  // write-only), touched ones, even when they equal their placeholder.
  const unsaved = (form.formState.isDirty || [...touched.current].some(byIntent)) && !save.isPending && !uncertain;
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  // Stable callbacks reading refs: the blocker is registered once, not on every keystroke.
  const blocking = useCallback(() => unsavedRef.current && !done.current && !leavingOnPurpose(), []);
  const shouldBlockFn = useCallback(
    ({ next }: { next: { routeId: string } }) => blocking() && next.routeId !== "/login",
    [blocking],
  );
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload: blocking, withResolver: true });

  // The save in progress came from "Create & continue": the values its next form keeps.
  const continuing = useRef<FormValues | null>(null);
  const createAnother = editing ? undefined : schema.form.createAnother;
  // A form opened that way starts at its first input left to fill in that can
  // take the focus (not one hidden by a condition, a closed section or another tab).
  useEffect(() => {
    if (!kept) return;
    for (const input of inputs) {
      if (createAnother?.includes(input.name) || input.disabled) continue;
      const control = document.getElementById(`field-${input.name}`);
      control?.focus();
      if (control && document.activeElement === control) break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After a save (or a retried one that went through).
  const afterSave = async (saved: Envelope) => {
    done.current = true;
    if (continuing.current) {
      pushToast("success", t("record.createdNext"), api.epoch);
      onAnother(continuing.current);
    } else if (via) {
      // Back to the parent, where the new record is listed.
      await navigate({ to: "/r/$slug/records/$key", params: { slug: via.parent, key: via.record } });
    } else if (saved.abilities.view) {
      await navigate({ to: "/r/$slug/records/$key", params: { slug, key: saved.key } });
    } else {
      await navigate({ to: "/r/$slug", params: { slug } });
    }
  };

  const submit = (another: boolean) => form.handleSubmit(async (values) => {
    if (busy.size > 0) return;
    setFormErrors(() => () => []);
    refused.current = null;
    const changed = Object.fromEntries(inputs.map((i) => [i.name, dirty.current(i.name)]));
    // Inputs hidden by their conditions are never sent (ADR 0037).
    const payload = payloadOf(inputs, values, changed, hiddenNames(components, values));
    // An untouched declared default goes out exactly as the server stated it
    // (no round trip through the input's text form).
    if (!editing) {
      for (const i of inputs) {
        if (i.default !== undefined && !touched.current.has(i.name) && !isKept(i.name) && i.name in payload) payload[i.name] = i.default;
      }
    }
    // Only what the user chose and this save sends: an input left alone starts
    // over (a declared default goes out as declared each time), as does a hidden one.
    continuing.current = another
      ? Object.fromEntries((createAnother ?? []).filter((n) => n in payload && (touched.current.has(n) || isKept(n))).map((n) => [n, values[n]!]))
      : null;
    try {
      const saved = await save.mutateAsync(payload);
      if (mounted.current) await afterSave(saved);
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const known = new Set(inputs.map((i) => i.name));
        refused.current = e;
        const routed = serverErrors(e.fieldErrors, known);
        for (const [field, error] of Object.entries(routed.byInput)) form.setError(field, { type: "server", ...error });
        setFormErrors(() => () => {
          const other: string[] = [...e.formErrors];
          for (const [field, messages] of routed.other) other.push(`${field}: ${messages.join(" ")}`);
          return other.length || Object.keys(e.fieldErrors).length ? other : [e.message];
        });
        focusFirstError();
      } else {
          if (e instanceof ApiError && e.status === 409 && e.code === "secret_stale") setStale(true);
          setFormErrors(() => () => [e instanceof Error ? e.message : t("record.saveFailed")]);
      }
    }
  }, focusFirstError);

  // A retried create from this form that went through: continue as after a
  // normal save. Another form's write only gets the banner's notice.
  const recovered = async (result: unknown, pending: PendingWrite) => {
    const saved = (result as { data?: Envelope } | undefined)?.data;
    if (editing || !saved || pending.origin !== origin || !mounted.current) return false;
    await afterSave(saved);
    return true;
  };

  const title = editing
    ? t("record.editTitle", { record: record?.title ?? schema.resource.label.toLocaleLowerCase() })
    : t("list.new", { resource: schema.resource.label.toLocaleLowerCase() });
  const locked = readOnly || uncertain || busy.size > 0 || save.isPending || form.formState.isSubmitting;
  // The language changed: same form and values, labels of the latest schema.
  const shown = relabel(withOptions(components, formOptions.options), schema.form.components);
  return (
    <Page className={formWidthClass(schema.form.width)}>
    <form className="flex min-w-0 flex-col gap-6" onSubmit={(e) => void submit(false)(e)} noValidate>
      <PageHeader title={title} eyebrow={schema.resource.pluralLabel} description={editing ? t("record.editDescription") : t("record.createDescription")} />
      <VersionBanner schema={schema} />
      <PausedBanner scope={slug} onRecovered={recovered} />
      {refreshError instanceof Error && (
        <Alert variant="warning">{t("record.refreshFailed", { error: refreshError.message })}</Alert>
      )}
      {editing && !record && (
        <Alert>{t("record.blind")}</Alert>
      )}
      {formErrors().length > 0 && (
        <Alert variant="destructive">
          {formErrors().map((m) => (
            <p key={m}>{m}</p>
          ))}
          {stale && (
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => window.location.reload()}>
              {t("record.reload")}
            </Button>
          )}
        </Alert>
      )}
      <Card>
        <CardContent className={cn("grid grid-cols-1 gap-x-6 gap-y-6 p-5 sm:p-6", gridCols(schema.form.columns))}>
          <Components
            components={shown}
            ctx={{
              slug,
              record: recordKey,
              control: form.control,
              errors: form.formState.errors,
              // Locked while saving: edits made meanwhile would be lost on completion.
              // Also while paused: a retry re-sends the earlier submission, not later edits.
              readOnly: readOnly || save.isPending || uncertain,
              submitCount: form.formState.submitCount,
              onBusy,
              onUserChange: (name) => {
                touched.current.add(name);
                reactions.onUserChange(name);
                formOptions.onChange(name);
              },
              rowFlags: reactions.flags,
            }}
          />
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-5">
        <Button type="submit" disabled={locked}>
          {save.isPending ? t("record.saving") : editing ? t("record.saveChanges") : t("record.create")}
        </Button>
        {createAnother && (
          <Button type="button" variant="outline" disabled={locked} onClick={() => void submit(true)()}>
            {t("record.createAnother")}
          </Button>
        )}
        <Link to="/r/$slug" params={{ slug }} className={linkClass}>
          {t("action.cancel")}
        </Link>
      </div>
    </form>
    <Dialog open={blocker.status === "blocked"} onClose={() => blocker.reset?.()} title={t("record.leaveTitle")}>
      <p className="text-sm text-muted-foreground">{t("record.leaveBody")}</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => blocker.reset?.()}>
          {t("record.leaveStay")}
        </Button>
        <Button type="button" variant="destructive" onClick={() => blocker.proceed?.()}>
          {t("record.leaveDiscard")}
        </Button>
      </div>
    </Dialog>
    </Page>
  );
}

export function ViewPage({ slug, recordKey }: { slug: string; recordKey: string }) {
  const t = useT();
  const phone = useMediaQuery(PHONE);
  const navigate = useNavigate();
  // Completion redirects only apply while the page that started the write is shown.
  const mounted = useMounted();
  const schema = useSchema(slug, "view", recordKey);
  const record = useRecord(slug, recordKey);
  // Computed values only when the view page shows some (ADR 0039).
  const computedEntries = !!schema.data?.infolist && hasComputed(schema.data.infolist.components);
  const computed = useComputed(slug, recordKey, { enabled: computedEntries });
  const del = useDeleteRecord(slug);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<Text | null>(null);
  const uncertain = useUncertain(slug);
  const actions = useActionRunner(slug, (action, key) => key === record.data?.key && record.data.abilities[action.name] === true);

  if (schema.isLoading || record.isLoading) return <Loading />;
  if (schema.error || !schema.data) return <ErrorState error={schema.error} />;
  if (record.error || !record.data) return <ErrorState error={record.error} />;
  const s = schema.data;
  const readOnly = compatibility(s).readOnly || uncertain;
  const remove = async () => {
    setConfirming(false);
    try {
      await del.mutateAsync(recordKey);
      if (mounted.current) await navigate({ to: "/r/$slug", params: { slug } });
    } catch (e) {
      setError(() => errorText(e, "list.deleteFailed"));
    }
  };

  const canEdit = record.data.abilities.update && !readOnly;
  const canDelete = record.data.abilities.delete && !readOnly;
  return (
    <Page className={formWidthClass(s.infolist ? s.infolist.width : s.form.width)}>
      <PageHeader
        title={record.data.title ?? `${s.resource.label} ${recordKey}`}
        eyebrow={s.resource.pluralLabel}
        description={t("record.details")}
        actions={<>
          {!phone && <>
            {!readOnly && !record.data.trashed && (
              <RecordActions actions={s.table.actions} record={record.data} size="default" disabled={actions.pending}
                onStart={(action) => actions.start(action, [recordKey])} />
            )}
            {canEdit && (
              <Link to="/r/$slug/records/$key/edit" params={{ slug, key: recordKey }} className={linkClass}>
                <Pencil /> {t("action.edit")}
              </Link>
            )}
            {canDelete && (
              <Button variant="destructive" onClick={() => setConfirming(true)} disabled={del.isPending}>
                <Trash2 /> {t("action.delete")}
              </Button>
            )}
          </>}
          {/* Phones: the primary action and ⋯ with the rest, Edit and Delete included (Delete last). */}
          {phone && (
            <RecordActions actions={!readOnly && !record.data.trashed ? s.table.actions : []} record={record.data} size="default"
              disabled={actions.pending} onStart={(action) => actions.start(action, [recordKey])}
              more={{
                safe: canEdit ? [{ key: "edit", label: t("action.edit"), onSelect: () => void navigate({ to: "/r/$slug/records/$key/edit", params: { slug, key: recordKey } }) }] : [],
                destructive: canDelete ? [{ key: "delete", label: t("action.delete"), onSelect: () => setConfirming(true), disabled: del.isPending }] : [],
              }} />
          )}
        </>}
      />
      <PausedBanner scope={slug} onRecovered={actions.recovered(s.table.actions)} />
      <VersionBanner schema={s} />
      {error && <Alert variant="destructive">{show(error)}</Alert>}
      {actions.notice && <ActionNoticeView notice={actions.notice} />}
      {actions.dialogs}
      {slug === MEDIA_SLUG && <MediaPreview record={record.data} />}
      <Card>
        <CardContent className={cn("grid grid-cols-1 gap-x-6 gap-y-6 p-5 sm:p-6", gridCols(s.infolist ? s.infolist.columns : s.form.columns))}>
          {/* The server always sends a record's infolist: declared, or made from the form. */}
          {s.infolist && (
            <InfolistRenderer infolist={s.infolist} form={s.form.components} data={record.data.data} labels={record.data.labels} slug={slug} recordKey={recordKey}
              computed={!computedEntries ? undefined
                : computed.data ? { status: "ready", data: computed.data.data, failed: computed.data.failed }
                : computed.isError ? { status: "error" } : { status: "loading" }} />
          )}
        </CardContent>
      </Card>
      <RecordSlots resource={slug} recordKey={recordKey} record={record.data.data} />
      {(s.relations ?? []).map((relation) => (
        <RelationSection key={relation.name} parent={slug} record={recordKey} relation={relation} />
      ))}
      {s.abilities.history && <RecordHistory slug={slug} recordKey={recordKey} />}
      <Link to="/r/$slug" params={{ slug }} className={buttonVariants({ variant: "ghost", className: "self-start" })}>
        {t("record.back", { resource: s.resource.pluralLabel.toLocaleLowerCase() })}
      </Link>
      <Dialog open={confirming} onClose={() => setConfirming(false)} title={t("list.confirmDelete")}>
        <p className="text-sm text-muted-foreground">{t("record.cannotUndo")}</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setConfirming(false)}>
            {t("action.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => void remove()}>
            {t("action.delete")}
          </Button>
        </div>
      </Dialog>
    </Page>
  );
}

/**
 * The form through a relation: the bound key's input kept hidden with the
 * parent's key (ADR 0037), and so are the fields a filtered relation sets
 * (ADR 0044): never sent, read by the conditions.
 */
function bindVia(components: ComponentSchema[], via: Via & { field: string; fixed?: Record<string, JsonValue> }): ComponentSchema[] {
  const inputs = inputsOf(components);
  const input = inputs.find((i) => i.name === via.field);
  let out = input ? boundInput(components, via.field, boundValue(input.valueType, via.record)) : components;
  for (const [name, value] of Object.entries(via.fixed ?? {})) {
    if (inputs.some((i) => i.name === name)) out = boundInput(out, name, value);
  }
  return out;
}
