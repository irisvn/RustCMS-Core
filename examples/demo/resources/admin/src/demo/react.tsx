// The React demo page (`ReactPage`, `/admin/p/react-demo`): host API v2, on
// the panel's React, React Query and UI kit, the swatch entry of a
// category's view page (level 3), the `app.kbd` element of a post's content
// (level 4), the forms' widgets (level 5), and a category's highlights, a
// virtual field (level 6). Built by `npm run build`.
// The level-5 SDK types; the panel provides the widgets at run time.
import { useEffect, useRef, useState } from "react";
import {
  type EntryProps,
  type FieldProps,
  type PageProps,
  type RichDocument,
  type RichNodeEditProps,
  type RichNodeViewProps,
  fieldErrors,
  registerEntry,
  registerField,
  registerPage,
  registerRichTextNode,
  useAdminMutation,
  useColorScheme,
  useAdminQuery,
  useEvents,
  useResource,
  useResourceMutation,
} from "@rustcms/admin-sdk";
import {
  Button,
  Card,
  CardContent,
  Dialog,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  FieldError,
  FormField,
  Input,
  MediaField,
  RepeaterRow,
  RichEditor,
  RichTextView,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "@rustcms/admin-sdk/ui";
import "./react.css";

type Data = { path: string; items: Array<{ id: number; name: string }> };

type Tag = { name: string };

// #region tags
/** Tags through the resource API: the panel's policy, validation and audit apply. */
function Tags(props: PageProps<Data>) {
  const tags = useResource<Tag>(props, "tags", { query: { per_page: "100" } });
  const create = useResourceMutation(props, "tags", "create", {
    onSuccess: () => {
      setName("");
      props.toast.success(props.t("Tag created"));
    },
  });
  const remove = useResourceMutation(props, "tags", "delete", {
    onSuccess: () => props.toast.success(props.t("Tag deleted")),
  });
  const [name, setName] = useState("");
  const errors = fieldErrors(create.error);
  return (
    <div className="demo-react-tags">
      <form
        className="demo-react-row"
        onSubmit={(e) => {
          e.preventDefault();
          // As the panel's forms: an empty text is no value (`required` refuses it).
          create.mutate({ data: { name: name.trim() === "" ? null : name } });
        }}
      >
        <Input aria-label={props.t("Tag name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit">{props.t("Add tag")}</Button>
        <Tooltip content={props.t("Read the tags again")}>
          <Button type="button" variant="ghost" onClick={() => void tags.refetch()}>
            {props.t("Refresh")}
          </Button>
        </Tooltip>
      </form>
      {errors.name && <p role="alert" className="demo-react-error">{errors.name.join(" ")}</p>}
      <ul className="demo-react-list">
        {tags.data?.data.map((tag) => (
          <li key={tag.key} className="demo-react-row">
            <span>{tag.data.name}</span>
            <DropdownMenu trigger={props.t("Actions")} aria-label={`${props.t("Actions")} ${tag.data.name}`} variant="ghost">
              <DropdownMenuItem onSelect={() => props.navigate(`/r/tags/records/${tag.key}`)}>{props.t("Open")}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive onSelect={() => remove.mutate({ key: tag.key })}>
                {props.t("Delete")}
              </DropdownMenuItem>
            </DropdownMenu>
          </li>
        ))}
      </ul>
    </div>
  );
}
// #endregion tags

function ReactDemo(props: PageProps<Data>) {
  const tab = props.path === "tags" || props.path === "widgets" ? props.path : "overview";
  // #region title
  // The sub-path names itself in the panel's heading and breadcrumb.
  useEffect(() => {
    if (props.path === "tags") props.title(props.t("React demo: tags"));
  }, [props.path, props.title, props.t]);
  // #endregion title
  return (
    <Tabs value={tab} onValueChange={(v) => props.navigate(v === "overview" ? "/p/react-demo" : `/p/react-demo/${v}`)}>
      <TabsList aria-label={props.t("Sections")}>
        <TabsTrigger value="overview">{props.t("Overview")}</TabsTrigger>
        <TabsTrigger value="tags">{props.t("Tags")}</TabsTrigger>
        <TabsTrigger value="widgets">{props.t("Form widgets")}</TabsTrigger>
      </TabsList>
      <TabsContent value="overview">
        <Overview {...props} />
      </TabsContent>
      <TabsContent value="tags">
        <Tags {...props} />
      </TabsContent>
      <TabsContent value="widgets">
        <Widgets {...props} />
      </TabsContent>
    </Tabs>
  );
}

// #region widgets
/**
 * The forms' widgets (ui 5) in an extension's own editor: the posts'
 * content editor (its elements, formulas and image library), a media field,
 * field frames and repeater rows. Nothing here is saved: an extension saves
 * through its own route, where the server checks what it receives.
 */
function Widgets(props: PageProps<Data>) {
  const [doc, setDoc] = useState<RichDocument | null>(null);
  const [image, setImage] = useState<string | string[] | null>(null);
  const [options, setOptions] = useState(["", ""]);
  const [preview, setPreview] = useState(false);
  const move = (from: number, to: number) => {
    const next = [...options];
    next.splice(to, 0, next.splice(from, 1)[0]!);
    setOptions(next);
  };
  return (
    <Card>
      <CardContent className="demo-widgets">
        <FormField id="demo-body" label={props.t("Content")} help={props.t("The editor of a post's content: its elements and formulas.")}>
          {(aria) => (
            <RichEditor id="demo-body" label={props.t("Content")} value={doc} onChange={setDoc} toolbar="compact"
              field={{ resource: "posts", name: "content" }} describedBy={aria["aria-describedby"]} />
          )}
        </FormField>
        <FormField id="demo-image" label={props.t("Image")} required error={image ? undefined : props.t("Choose an image.")}>
          {(aria) => (
            <MediaField id="demo-image" label={props.t("Image")} value={image} onChange={setImage}
              rules={{ accept: ["image/*"], collection: "post-content" }} invalid={!!aria["aria-invalid"]} describedBy={aria["aria-describedby"]} />
          )}
        </FormField>
        <ol className="demo-options">
          {options.map((option, index) => (
            <li key={index}>
              <RepeaterRow title={`${props.t("Option")} ${index + 1}`}
                onMoveUp={index > 0 ? () => move(index, index - 1) : null}
                onMoveDown={index < options.length - 1 ? () => move(index, index + 1) : null}
                onRemove={options.length > 1 ? () => setOptions(options.filter((_, i) => i !== index)) : undefined}>
                <FormField id={`demo-option-${index}`} label={props.t("Text")}>
                  <Input id={`demo-option-${index}`} value={option}
                    onChange={(e) => setOptions(options.map((o, i) => (i === index ? e.target.value : o)))} />
                </FormField>
              </RepeaterRow>
            </li>
          ))}
        </ol>
        <div>
          <Button variant="outline" onClick={() => setOptions([...options, ""])}>{props.t("Add an option")}</Button>{" "}
          <Button onClick={() => setPreview(true)}>{props.t("Preview")}</Button>
        </div>
        <Dialog open={preview} onClose={() => setPreview(false)} title={props.t("Preview")} size="lg"
          footer={<Button onClick={() => setPreview(false)}>{props.t("Close")}</Button>}>
          {doc ? <RichTextView doc={doc} field={{ resource: "posts", name: "content" }} /> : <p>{props.t("Nothing written yet.")}</p>}
        </Dialog>
      </CardContent>
    </Card>
  );
}
// #endregion widgets

function Overview(props: PageProps<Data>) {
  const scheme = useColorScheme();
  const hello = useAdminQuery<{ message: string }>(props, "/demo/hello");
  const reset = useAdminMutation(props, "/demo/ticks/reset", "post");
  const [count, setCount] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  // #region use-events
  useEvents(props, "/demo/ticks", {
    onEvent(name, data) {
      if (name === "tick") setCount((data as { count: number }).count);
    },
  });
  // #endregion use-events
  const item = props.data.items.find((i) => props.path === `items/${i.id}`);
  return (
    <Card className="demo-react">
      <CardContent className="demo-react-body">
        <p>{hello.data?.message ?? "…"}</p>
        <p>
          {props.t("Count")}: <output aria-label="React count">{count ?? "–"}</output>
        </p>
        <Button onClick={() => reset.mutate({})}>{props.t("Reset counter")}</Button>
        <ul className="demo-react-items">
          {props.data.items.map((i) => (
            <li key={i.id}>
              <Button variant="link" onClick={() => props.navigate(`/p/react-demo/items/${i.id}`)}>
                {i.name}
              </Button>
            </li>
          ))}
        </ul>
        {item && <h2 className="demo-react-item">{`Item ${item.name}`}</h2>}
        <Button variant="outline" onClick={() => setOpen(true)}>
          {props.t("Open dialog")}
        </Button>
        <Dialog open={open} onClose={() => setOpen(false)} title={props.t("Demo dialog")}>
          <p className="demo-react-dialog">{props.t("Styled by the extension")}</p>
        </Dialog>
        <p className="demo-react-can">
          {props.t("Color scheme")}: <span aria-label="React scheme">{scheme}</span>
        </p>
        {props.can("demo.live") && <p className="demo-react-can">{props.t("You may watch the live counter.")}</p>}
      </CardContent>
    </Card>
  );
}

registerPage("demo/react", ReactDemo);

// #region swatch-entry
/** A category's color on its view page (`CustomEntry::make("color", "demo/swatch")`). */
function Swatch(props: EntryProps<string | null>) {
  // A stored value reaches CSS only once checked: a hex color, nothing else.
  if (!props.value || !/^#[0-9a-f]{6}$/i.test(props.value)) {
    return <span className="demo-swatch-none">{props.t("No color")}</span>;
  }
  return (
    <span className="demo-swatch">
      <span className="demo-swatch-chip" style={{ backgroundColor: props.value }} aria-hidden="true" />
      <code>{props.value}</code>
    </span>
  );
}

registerEntry("demo/swatch", Swatch);
// #endregion swatch-entry

// #region rich-text-node
type Shortcut = { keys: string };

/** `app.kbd` in a post's content (`AdminProvider::rich_text_node`): its keys as keyboard keys. */
function ShortcutView(props: RichNodeViewProps<Shortcut>) {
  return (
    <span className="demo-kbd">
      {props.attrs.keys.split("+").map((key, i) => <kbd key={i}>{key}</kbd>)}
    </span>
  );
}

/** Its dialog: the keys, as typed (the panel checks them against the declaration). */
function ShortcutEdit(props: RichNodeEditProps<Shortcut>) {
  return (
    <Input
      aria-label={props.t("Keys")}
      placeholder="Ctrl+S"
      autoFocus
      value={props.attrs.keys ?? ""}
      onChange={(e) => props.onChange({ ...props.attrs, keys: e.target.value })}
    />
  );
}

registerRichTextNode<Shortcut>("app.kbd", { view: ShortcutView, edit: ShortcutEdit });
// #endregion rich-text-node

// #region highlights-field
type Highlight = { id?: number | null; key?: string; title: string; text: RichDocument | null; image: string | null };

/** Rows get a key of their own (stored ones: their id), so moving them keeps each editor with its row. */
const keyOf = (h: Highlight, i: number) => h.key ?? (h.id != null ? `id-${h.id}` : `row-${i}`);

/**
 * A category's highlights (a virtual field, level 6): rows of a title, a
 * short text and an image, drawn with the forms' parts. The heading follows
 * the category's name as it is typed; the server's errors land under each
 * part; `onBusy` holds the save while an image uploads.
 */
function HighlightsEdit(props: FieldProps<Highlight[], { name?: string }>) {
  const items = (props.value ?? []) as Highlight[];
  const busy = useRef(new Set<string>());
  const set = (next: Highlight[]) => props.onChange(next);
  const update = (i: number, patch: Partial<Highlight>) => set(items.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  const move = (from: number, to: number) => {
    const next = [...items];
    next.splice(to, 0, next.splice(from, 1)[0]!);
    set(next);
  };
  const report = (key: string) => (on: boolean) => {
    if (on) busy.current.add(key);
    else busy.current.delete(key);
    props.onBusy(busy.current.size > 0);
  };
  return (
    <div className="demo-highlights" id={props.id} aria-describedby={props.describedBy}>
      <p className="demo-highlights-heading">
        {props.t("Highlights of")} {props.values.name?.trim() || props.t("this category")}
      </p>
      {props.errors[""] && <FieldError>{props.errors[""]}</FieldError>}
      <ol className="demo-options">
        {items.map((h, i) => {
          const key = keyOf(h, i);
          const at = `${props.id}-${key}`;
          return (
            <li key={key}>
              <RepeaterRow
                title={`${i + 1}. ${h.title || props.t("Untitled")}`}
                invalid={Object.keys(props.errors).some((p) => p.startsWith(`${i}.`))}
                onMoveUp={props.disabled ? undefined : i > 0 ? () => move(i, i - 1) : null}
                onMoveDown={props.disabled ? undefined : i < items.length - 1 ? () => move(i, i + 1) : null}
                onRemove={props.disabled ? undefined : () => set(items.filter((_, j) => j !== i))}
              >
                <FormField id={`${at}-title`} label={props.t("Title")} error={props.errors[`${i}.title`]} required>
                  {(aria) => (
                    <Input id={`${at}-title`} value={h.title} disabled={props.disabled} {...aria}
                      onChange={(e) => update(i, { title: e.target.value })} />
                  )}
                </FormField>
                <FormField id={`${at}-image`} label={props.t("Image")} error={props.errors[`${i}.image`]}>
                  {(aria) => (
                    <MediaField id={`${at}-image`} label={props.t("Image")} value={h.image}
                      rules={{ accept: ["image/*"], collection: props.collection }} disabled={props.disabled}
                      invalid={!!aria["aria-invalid"]} describedBy={aria["aria-describedby"]} onBusy={report(`${key}-image`)}
                      onChange={(image) => update(i, { image: typeof image === "string" ? image : null })} />
                  )}
                </FormField>
                <FormField id={`${at}-text`} label={props.t("Text")} error={props.errors[`${i}.text`]} className="md:col-span-2">
                  {(aria) => (
                    <RichEditor id={`${at}-text`} label={props.t("Text")} value={h.text} toolbar="compact"
                      field={{ resource: "categories", name: "highlights" }} disabled={props.disabled}
                      invalid={!!aria["aria-invalid"]} describedBy={aria["aria-describedby"]} onBusy={report(`${key}-text`)}
                      onChange={(text) => update(i, { text })} />
                  )}
                </FormField>
              </RepeaterRow>
            </li>
          );
        })}
      </ol>
      {!props.disabled && (
        <Button variant="outline" disabled={items.length >= 6}
          onClick={() => set([...items, { key: crypto.randomUUID(), title: "", text: null, image: null }])}>
          {props.t("Add a highlight")}
        </Button>
      )}
    </div>
  );
}

/** On the category's view page: the titles and texts. */
function HighlightsView(props: FieldProps<Highlight[]>) {
  const items = (props.value ?? []) as Highlight[];
  if (items.length === 0) return <p className="demo-muted">{props.t("No highlights")}</p>;
  return (
    <ol className="demo-options">
      {items.map((h, i) => (
        <li key={keyOf(h, i)}>
          <strong>{h.title}</strong>
          {h.text && <RichTextView doc={h.text} />}
        </li>
      ))}
    </ol>
  );
}

registerField<Highlight[], { name?: string }>("demo/highlights", { edit: HighlightsEdit, view: HighlightsView });

/** On the category's view page (its infolist): the same list. */
function HighlightsEntry(props: EntryProps<Highlight[] | null>) {
  return <HighlightsView {...({ value: props.value, t: props.t } as unknown as FieldProps<Highlight[]>)} />;
}
registerEntry("demo/highlights", HighlightsEntry);
// #endregion highlights-field
