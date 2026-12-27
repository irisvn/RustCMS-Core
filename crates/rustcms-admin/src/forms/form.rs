//! A form and its components.

use super::{Input, Layout};
use crate::infolists::Entry;

/// An element of a form.
#[derive(Debug, Clone)]
pub enum Component {
    /// Field input.
    Input(Input),
    /// Layout.
    Layout(Layout),
    /// Infolist entry (view pages only, ADR 0039).
    Entry(Entry),
}

impl From<Entry> for Component {
    fn from(entry: Entry) -> Self {
        Self::Entry(entry)
    }
}

impl From<Input> for Component {
    fn from(input: Input) -> Self {
        Self::Input(input)
    }
}

impl From<Layout> for Component {
    fn from(layout: Layout) -> Self {
        Self::Layout(layout)
    }
}

/// Builds a `Vec<Component>` from inputs, entries and layouts.
#[macro_export]
macro_rules! components {
    ($($component:expr),* $(,)?) => { vec![$($crate::ui::Component::from($component)),*] };
}

/// How wide a record's page lays its form out (create, edit, view).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum FormWidth {
    /// About 56rem (the panel's default).
    #[default]
    Default,
    /// About 72rem.
    Wide,
    /// The whole width of the page (its padding kept).
    Full,
}

impl FormWidth {
    pub(crate) fn is_default(&self) -> bool {
        *self == Self::Default
    }
}

/// A form. An empty form is generated from the resource's fields.
#[derive(Debug, Clone, Default)]
pub struct Form {
    pub(crate) columns: u8,
    pub(crate) components: Vec<Component>,
    pub(crate) width: FormWidth,
    pub(crate) create_another: Option<Vec<String>>,
}

impl Form {
    /// Empty one-column form.
    pub fn new() -> Self {
        Self { columns: 1, components: Vec::new(), width: FormWidth::Default, create_another: None }
    }

    /// How wide the record's page is (default: [`FormWidth::Default`]).
    pub fn width(mut self, width: FormWidth) -> Self {
        self.width = width;
        self
    }

    /// Adds a **Create & continue** button to the create form: it saves the
    /// record, then opens an empty create form that keeps the values of the
    /// inputs `keep` (none for an empty list). For entering many records in a
    /// row that share some values.
    ///
    /// ```
    /// use rustcms_admin::*;
    ///
    /// let form = Form::new()
    ///     .create_another(["category_id", "status"])
    ///     .schema(components![SelectInput::make("category_id"), SelectInput::make("status"), TextInput::make("title")]);
    /// ```
    ///
    /// Boot refuses a name that is not an input of the form, an encrypted
    /// field, a password input, a belongs-to-many input and a relationship repeater. Resource
    /// forms only (settings refuse it).
    pub fn create_another<I, S>(mut self, keep: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.create_another = Some(keep.into_iter().map(Into::into).collect());
        self
    }

    /// Number of columns.
    pub fn columns(mut self, columns: u8) -> Self {
        self.columns = columns.max(1);
        self
    }

    /// Components.
    pub fn schema(mut self, components: Vec<Component>) -> Self {
        self.components = components;
        self
    }

    /// Every input, depth first.
    pub(crate) fn inputs(&self) -> Vec<&Input> {
        fn walk<'a>(components: &'a [Component], out: &mut Vec<&'a Input>) {
            for component in components {
                match component {
                    Component::Input(input) => out.push(input),
                    Component::Layout(layout) => walk(&layout.children, out),
                    Component::Entry(_) => {}
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.components, &mut out);
        out
    }

    /// Every input, depth first, to change.
    pub(crate) fn inputs_mut(&mut self) -> Vec<&mut Input> {
        fn walk<'a>(components: &'a mut [Component], out: &mut Vec<&'a mut Input>) {
            for component in components {
                match component {
                    Component::Input(input) => out.push(input),
                    Component::Layout(layout) => walk(&mut layout.children, out),
                    Component::Entry(_) => {}
                }
            }
        }
        let mut out = Vec::new();
        walk(&mut self.components, &mut out);
        out
    }
}
