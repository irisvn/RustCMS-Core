//! Table filters (`SelectFilter`, `TernaryFilter`, `DateRangeFilter`).

use chrono::NaiveDate;
use serde_json::Value as Json;

use crate::forms::SelectOption;

/// Filter types of the table vocabulary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum FilterType {
    /// One or more of the options (`in`).
    Select,
    /// Yes / no / any (`eq`).
    Ternary,
    /// From / until (`gte`, `lte`).
    DateRange,
}

/// A table filter bound to a filterable field.
#[derive(Debug, Clone)]
pub struct TableFilter {
    pub(crate) name: String,
    pub(crate) kind: FilterType,
    pub(crate) label: Option<String>,
    pub(crate) options: Vec<SelectOption>,
    /// Label of the "no value" option (select filters on a nullable column).
    pub(crate) none: Option<String>,
    /// Applied when the list opens without filters ([`TableFilter::default`]).
    pub(crate) default: Option<FilterDefault>,
    /// Quick ranges of a date range filter (`None`: [`DateRange::standard_presets`]).
    pub(crate) presets: Option<Vec<DateRange>>,
}

/// The value of a select filter's "no value" option in `in` lists
/// ([`TableFilter::none`]): `filter[collection][in]=~none,covers`.
pub const NONE_OPTION: &str = "~none";

impl TableFilter {
    fn new(name: impl Into<String>, kind: FilterType) -> Self {
        Self { name: name.into(), kind, label: None, options: Vec::new(), none: None, default: None, presets: None }
    }

    /// Label (default: the field name, humanized).
    pub fn label(mut self, label: impl Into<String>) -> Self {
        self.label = Some(label.into());
        self
    }

    /// Options of a select filter.
    pub fn options<V: Into<Json>, L: Into<String>>(mut self, options: impl IntoIterator<Item = (V, L)>) -> Self {
        self.options = options.into_iter().map(|(v, l)| SelectOption { value: v.into(), label: l.into() }).collect();
        self
    }

    /// Adds an option, shown last with `label`, for records without a value
    /// (a select filter on a nullable column): its value is [`NONE_OPTION`]
    /// in `in` lists, matched as `IS NULL` (with the other values chosen, any
    /// of them). Without it, `~none` is compared as any other value.
    ///
    /// # Panics
    /// At boot, on a filter that is not a select filter, a column that is not
    /// nullable, or a `belongs_to` field (its filter picks records).
    pub fn none(mut self, label: impl Into<String>) -> Self {
        self.none = Some(label.into());
        self
    }

    /// The value the list starts with when it opens from a link without
    /// filters, search or trash choice (the menu): one option of a select
    /// filter (`["published"]`, [`NONE_OPTION`] with [`TableFilter::none`]), `true`
    /// or `false` for a ternary filter, a [`DateRange`] for a date range
    /// filter (`DateRange::this_year()`). It is an ordinary filter the user
    /// can change or clear; a list whose filters were cleared stays cleared
    /// until it is opened again from a link without filters.
    ///
    /// # Panics
    /// At boot, when the value does not suit the filter type, a select value
    /// is not exactly one of the filter's options (without a comma), or the filter is a `belongs_to`
    /// filter (it picks records).
    pub fn default(mut self, value: impl Into<FilterDefault>) -> Self {
        self.default = Some(value.into());
        self
    }

    /// Quick ranges offered by a date range filter, in this order (default:
    /// [`DateRange::standard_presets`]; `[]` offers none).
    ///
    /// # Panics
    /// At boot, on a filter that is not a date range filter.
    pub fn presets(mut self, ranges: impl IntoIterator<Item = DateRange>) -> Self {
        self.presets = Some(ranges.into_iter().collect());
        self
    }
}

/// The starting value of a filter ([`TableFilter::default`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilterDefault {
    /// One option of a select filter (query value: strings as written, numbers as digits).
    Values(Vec<String>),
    /// Yes or no of a ternary filter.
    Bool(bool),
    /// Range of a date range filter.
    Range(DateRange),
}

impl<S: Into<String>, const N: usize> From<[S; N]> for FilterDefault {
    fn from(values: [S; N]) -> Self {
        Self::Values(values.into_iter().map(Into::into).collect())
    }
}

impl<S: Into<String>> From<Vec<S>> for FilterDefault {
    fn from(values: Vec<S>) -> Self {
        Self::Values(values.into_iter().map(Into::into).collect())
    }
}

impl From<bool> for FilterDefault {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<DateRange> for FilterDefault {
    fn from(range: DateRange) -> Self {
        Self::Range(range)
    }
}

/// A range of calendar days for a date range filter: relative ones
/// (`this_year()`) are worked out by the browser when applied, from today in
/// the panel's time zone (else the browser's); weeks start on Monday.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateRange {
    pub(crate) span: Span,
    pub(crate) label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Span {
    Today,
    ThisWeek,
    ThisMonth,
    ThisYear,
    LastDays(u32),
    Fixed { from: Option<NaiveDate>, until: Option<NaiveDate> },
}

impl DateRange {
    fn of(span: Span) -> Self {
        Self { span, label: None }
    }

    /// A fixed day, written `YYYY-MM-DD` on the wire.
    fn day(date: NaiveDate) -> NaiveDate {
        use chrono::Datelike;
        assert!((0..=9999).contains(&date.year()), "DateRange: {date} is not a year from 0 to 9999");
        date
    }

    /// Today.
    pub fn today() -> Self {
        Self::of(Span::Today)
    }

    /// This week, Monday to Sunday.
    pub fn this_week() -> Self {
        Self::of(Span::ThisWeek)
    }

    /// This month, from the first to its last day.
    pub fn this_month() -> Self {
        Self::of(Span::ThisMonth)
    }

    /// This year, 1 January to 31 December.
    pub fn this_year() -> Self {
        Self::of(Span::ThisYear)
    }

    /// Today and the `days − 1` days before it (`last_days(7)`: a week).
    ///
    /// # Panics
    /// When `days` is 0 or more than 36,600 (a hundred years).
    pub fn last_days(days: u32) -> Self {
        assert!(days > 0, "DateRange::last_days needs at least one day");
        assert!(days <= 36_600, "DateRange::last_days covers at most 36600 days");
        Self::of(Span::LastDays(days))
    }

    /// From `from` until `until`, both included.
    ///
    /// # Panics
    /// When `from` is after `until`, or a year is not from 0 to 9999.
    pub fn between(from: NaiveDate, until: NaiveDate) -> Self {
        assert!(from <= until, "DateRange::between: {from} is after {until}");
        Self::of(Span::Fixed { from: Some(Self::day(from)), until: Some(Self::day(until)) })
    }

    /// From `date` on.
    ///
    /// # Panics
    /// When its year is not from 0 to 9999.
    pub fn from(date: NaiveDate) -> Self {
        Self::of(Span::Fixed { from: Some(Self::day(date)), until: None })
    }

    /// Until `date`, included.
    ///
    /// # Panics
    /// When its year is not from 0 to 9999.
    pub fn until(date: NaiveDate) -> Self {
        Self::of(Span::Fixed { from: None, until: Some(Self::day(date)) })
    }

    /// Text of its quick-range button (translated like other labels; by
    /// default the panel names relative ranges and shows fixed ones' days).
    pub fn label(mut self, label: impl Into<String>) -> Self {
        self.label = Some(label.into());
        self
    }

    /// The quick ranges of a date range filter without
    /// [`TableFilter::presets`]: today, the last 7 and 30 days, this month,
    /// this year.
    pub fn standard_presets() -> Vec<Self> {
        vec![Self::today(), Self::last_days(7), Self::last_days(30), Self::this_month(), Self::this_year()]
    }
}

macro_rules! filter_types {
    ($($(#[$doc:meta])* $name:ident => $kind:ident),* $(,)?) => {$(
        $(#[$doc])*
        pub struct $name;

        impl $name {
            /// Filter on the field `name` (which must be `.filterable()`).
            #[allow(clippy::new_ret_no_self)]
            pub fn make(name: impl Into<String>) -> TableFilter {
                TableFilter::new(name, FilterType::$kind)
            }
        }
    )*};
}

filter_types! {
    /// Select filter.
    SelectFilter => Select,
    /// Ternary (yes / no / any) filter.
    TernaryFilter => Ternary,
    /// Date range filter.
    DateRangeFilter => DateRange,
}
