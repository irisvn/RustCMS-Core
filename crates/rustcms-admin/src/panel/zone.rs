//! The panel's time zone (`AdminProvider::timezone`, ADR 0049): the panel
//! shows, enters and filters instants in it, its dashboard counts its days and
//! its CSV exports write its offset. The database keeps UTC. Without one, the
//! panel works as before (days of UTC on the server). Zones come from the
//! time zone database `jiff` embeds.

use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, NaiveDateTime, SecondsFormat, Timelike, Utc};
use jiff::tz::{TimeZone, TimeZoneDatabase};

/// The panel's time zone (`AdminProvider::timezone`), as
/// [`DynResource::counted`](crate::DynResource::counted) takes it; the
/// default, without one, is UTC.
#[derive(Debug, Clone, Default)]
pub struct PanelZone(pub(crate) Option<TimeZone>);

impl PanelZone {
    /// The zone named `name` (IANA, e.g. `Asia/Ho_Chi_Minh`), from the
    /// database `jiff` embeds, never the host's (`TimeZone::get` would prefer
    /// the system's files if an application enabled `jiff`'s defaults).
    ///
    /// # Panics
    /// On a name that is not one (`Etc/Unknown` included: it has no rules
    /// and browsers do not know it).
    pub(crate) fn parse(name: &str) -> TimeZone {
        TimeZoneDatabase::bundled()
            .get(name)
            .ok()
            .filter(|tz| !tz.is_unknown() && tz.iana_name().is_some())
            .unwrap_or_else(|| panic!("timezone {name:?} is not an IANA time zone (e.g. \"Asia/Ho_Chi_Minh\")"))
    }

    /// The panel zone named `name` (see [`Self::parse`]).
    pub(crate) fn named(name: &str) -> Self {
        Self(Some(Self::parse(name)))
    }

    /// The zone's IANA name, if the panel has one.
    pub(crate) fn name(&self) -> Option<&str> {
        self.0.as_ref().and_then(TimeZone::iana_name)
    }

    /// `at` as a `jiff` timestamp (None outside its years, -9999 to 9999). A
    /// leap second (`chrono` counts it as fractions of a second past 1) is
    /// read as the last instant of the second before: only its offset is
    /// looked up.
    fn timestamp(at: DateTime<Utc>) -> Option<jiff::Timestamp> {
        let nanos = i128::from(at.timestamp_subsec_nanos().min(999_999_999));
        jiff::Timestamp::from_nanosecond(i128::from(at.timestamp()) * 1_000_000_000 + nanos).ok()
    }

    /// The offset of the zone at `at`, in seconds (None without a zone, or
    /// outside the years it knows).
    fn offset(&self, at: DateTime<Utc>) -> Option<i32> {
        Some(self.0.as_ref()?.to_offset(Self::timestamp(at)?).seconds())
    }

    /// The clock time of `at` in the zone (UTC without one).
    pub(crate) fn wall(&self, at: DateTime<Utc>) -> NaiveDateTime {
        let utc = at.naive_utc();
        let Some(offset) = self.offset(at) else { return utc };
        // Adding to a leap second drops it: add to the second before, then put it back.
        let nanos = at.timestamp_subsec_nanos();
        let wall = utc.with_nanosecond(nanos.min(999_999_999)).unwrap_or(utc) + Duration::seconds(i64::from(offset));
        if nanos > 999_999_999 { wall.with_nanosecond(nanos).unwrap_or(wall) } else { wall }
    }

    /// The clock time of `at` for values without a zone: [`Self::wall`],
    /// except that the first instant of a day is that day's 00:00, also where
    /// the clocks skip midnight (the zone's clock then shows 01:00).
    pub(crate) fn clock(&self, at: DateTime<Utc>) -> NaiveDateTime {
        let day = self.date(at);
        if self.midnight(day) == at { day.and_time(chrono::NaiveTime::MIN) } else { self.wall(at) }
    }

    /// The calendar date of `at` in the zone.
    pub(crate) fn date(&self, at: DateTime<Utc>) -> NaiveDate {
        self.wall(at).date()
    }

    /// The instant the zone's clock shows `wall`: a time the clocks skip moves
    /// forward by the change, a time they repeat is its first occurrence
    /// (`jiff`'s compatible disambiguation, as the panel's browser side).
    pub(crate) fn instant(&self, wall: NaiveDateTime) -> DateTime<Utc> {
        // A leap second: the instant of the second before, then put it back.
        if wall.nanosecond() > 999_999_999 {
            let before = self.instant(wall.with_nanosecond(999_999_999).unwrap_or(wall));
            return before.with_nanosecond(wall.nanosecond()).unwrap_or(before);
        }
        let zoned = self.0.as_ref().and_then(|tz| {
            let civil = jiff::civil::DateTime::new(
                i16::try_from(wall.year()).ok()?,
                i8::try_from(wall.month()).ok()?,
                i8::try_from(wall.day()).ok()?,
                i8::try_from(wall.hour()).ok()?,
                i8::try_from(wall.minute()).ok()?,
                i8::try_from(wall.second()).ok()?,
                i32::try_from(wall.nanosecond()).ok()?,
            )
            .ok()?;
            let nanos = tz.to_ambiguous_timestamp(civil).compatible().ok()?.as_nanosecond();
            let (seconds, nanos) = (nanos.div_euclid(1_000_000_000), nanos.rem_euclid(1_000_000_000));
            DateTime::from_timestamp(i64::try_from(seconds).ok()?, u32::try_from(nanos).ok()?)
        });
        zoned.unwrap_or_else(|| wall.and_utc())
    }

    /// The start of `date` in the zone, as an instant.
    pub(crate) fn midnight(&self, date: NaiveDate) -> DateTime<Utc> {
        self.instant(date.and_time(chrono::NaiveTime::MIN))
    }

    /// The instant `days` calendar days before `at` on the zone's clock (a
    /// day is not always 24 hours in a time zone); the first (or, for
    /// negative `days`, last) instant `chrono` holds past its range.
    pub(crate) fn days_before(&self, at: DateTime<Utc>, days: i64) -> DateTime<Utc> {
        let bound = if days < 0 { DateTime::<Utc>::MAX_UTC } else { DateTime::<Utc>::MIN_UTC };
        // From a leap second, from the second before: chrono would carry it past midnight.
        let wall = self.wall(at);
        let wall = wall.with_nanosecond(wall.nanosecond().min(999_999_999)).unwrap_or(wall);
        Duration::try_days(days)
            .and_then(|days| wall.checked_sub_signed(days))
            .map_or(bound, |wall| self.instant(wall))
    }

    /// `at` in RFC 3339 with the zone's offset (`Z` without one), read back
    /// as the same instant: an offset with seconds (local mean times before
    /// the zones' standard ones, `+07:06:30`) or a local year outside
    /// 0–9999 cannot be written that way, so such instants are written in UTC,
    /// as are those past the years the zone database reads (the last hours of
    /// 9999 and before -9999).
    pub(crate) fn rfc3339(&self, at: DateTime<Utc>, format: SecondsFormat) -> String {
        let fixed = self.offset(at).filter(|offset| offset % 60 == 0).and_then(FixedOffset::east_opt);
        match fixed.map(|offset| at.with_timezone(&offset)) {
            Some(local) if (0..=9999).contains(&local.year()) => local.to_rfc3339_opts(format, false),
            _ => at.to_rfc3339_opts(format, true),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Datelike;

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text).expect("rfc 3339").with_timezone(&Utc)
    }

    fn wall(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").expect("wall")
    }

    #[test]
    fn days_and_clocks_of_a_zone() {
        let hcm = PanelZone::named("Asia/Ho_Chi_Minh");
        let late = at("2026-12-12T17:30:00Z");
        assert_eq!(hcm.date(late).to_string(), "2026-12-13");
        assert_eq!(PanelZone(None).date(late).to_string(), "2026-12-12");
        assert_eq!(hcm.midnight(hcm.date(late)), at("2026-12-12T17:00:00Z"));
        assert_eq!(hcm.rfc3339(late, SecondsFormat::Secs), "2026-12-13T00:30:00+07:00");
        assert_eq!(PanelZone(None).rfc3339(late, SecondsFormat::Secs), "2026-12-12T17:30:00Z");
        assert_eq!(hcm.instant(wall("2026-12-13T09:00")), at("2026-12-13T02:00:00Z"));
    }

    #[test]
    fn changes_of_the_clocks() {
        let ny = PanelZone::named("America/New_York");
        // 02:00 → 03:00 on 2026-03-08: 02:30 does not exist and moves forward.
        assert_eq!(ny.instant(wall("2026-03-08T02:30")), at("2026-03-08T07:30:00Z"));
        // 02:00 → 01:00 on 2026-11-01: 01:30 happens twice, the first is taken.
        assert_eq!(ny.instant(wall("2026-11-01T01:30")), at("2026-11-01T05:30:00Z"));
        assert_eq!(ny.midnight(NaiveDate::from_ymd_opt(2026, 11, 2).expect("date")), at("2026-11-02T05:00:00Z"));
    }

    #[test]
    fn a_day_whose_midnight_is_skipped_still_starts_at_00_00() {
        // Cairo moves its clocks from 00:00 to 01:00 one spring night.
        let cairo = PanelZone::named("Africa/Cairo");
        let mut day = NaiveDate::from_ymd_opt(2026, 1, 1).expect("date");
        let skipped = loop {
            if cairo.wall(cairo.midnight(day)).time() != chrono::NaiveTime::MIN {
                break day;
            }
            day = day.succ_opt().expect("date");
            assert!(day.year() == 2026, "no skipped midnight in 2026");
        };
        let start = cairo.midnight(skipped);
        assert_eq!(cairo.date(start), skipped);
        assert_eq!(cairo.wall(start).format("%H:%M").to_string(), "01:00");
        assert_eq!(cairo.clock(start), skipped.and_time(chrono::NaiveTime::MIN));
        // Any other instant is its clock time.
        let later = start + Duration::minutes(30);
        assert_eq!(cairo.clock(later), cairo.wall(later));
    }

    #[test]
    fn a_midnight_inside_a_change_begun_the_evening_before_moves_by_the_change() {
        // Toronto, 1919-03-31: 23:30 → 00:30. The day starts at 01:00 (05:00Z), as
        // the browser reads it, not at 00:30 (04:30Z): a documented limit.
        let toronto = PanelZone::named("America/Toronto");
        let day = NaiveDate::from_ymd_opt(1919, 3, 31).expect("date");
        assert_eq!(toronto.midnight(day), at("1919-03-31T05:00:00Z"));
        assert_eq!(toronto.date(at("1919-03-31T04:30:00Z")), day);
    }

    #[test]
    fn offsets_that_rfc_3339_cannot_write_are_written_in_utc() {
        let hcm = PanelZone::named("Asia/Ho_Chi_Minh");
        // Local mean time, +07:06:30: rounding the offset would move the instant 30 seconds.
        let old = at("1900-01-01T00:00:00Z");
        assert_eq!(hcm.rfc3339(old, SecondsFormat::Secs), "1900-01-01T00:00:00Z");
        // The local year would be 10000.
        let last = at("9999-12-31T20:00:00Z");
        assert_eq!(hcm.rfc3339(last, SecondsFormat::Secs), "9999-12-31T20:00:00Z");
        assert_eq!(hcm.rfc3339(at("9999-12-30T16:00:00Z"), SecondsFormat::Secs), "9999-12-30T23:00:00+07:00");
        // Past the instants the zone database reads (the last hours of 9999): UTC.
        assert_eq!(hcm.rfc3339(at("9999-12-31T16:00:00Z"), SecondsFormat::Secs), "9999-12-31T16:00:00Z");
        // A local year before 0 (west of UTC), with an offset of whole minutes.
        let west = PanelZone::named("Etc/GMT+5");
        assert_eq!(west.rfc3339(at("0000-01-01T02:00:00Z"), SecondsFormat::Secs), "0000-01-01T02:00:00Z");
        assert_eq!(west.rfc3339(at("0000-01-01T06:00:00Z"), SecondsFormat::Secs), "0000-01-01T01:00:00-05:00");
    }

    #[test]
    fn days_before_are_calendar_days_of_the_zone() {
        let ny = PanelZone::named("America/New_York");
        // Past 2099 the rules still apply (summer time in July 2150).
        assert_eq!(ny.rfc3339(at("2150-07-01T16:00:00Z"), SecondsFormat::Secs), "2150-07-01T12:00:00-04:00");
        // 23:30 on the day the clocks go back: a day before is 23:30 the day before, 25 hours earlier.
        let now = at("2026-11-02T04:30:00Z");
        assert_eq!(ny.days_before(now, 1), at("2026-11-01T03:30:00Z"));
        // Without a zone, 24 hours.
        assert_eq!(PanelZone(None).days_before(now, 1), at("2026-11-01T04:30:00Z"));
    }

    #[test]
    #[should_panic(expected = "is not an IANA time zone")]
    fn an_unknown_zone_stops_the_boot() {
        PanelZone::parse("Mars/Olympus");
    }

    #[test]
    #[should_panic(expected = "is not an IANA time zone")]
    fn the_unknown_zone_stops_the_boot() {
        PanelZone::parse("Etc/Unknown");
    }

    #[test]
    fn utc_is_a_zone() {
        assert_eq!(PanelZone::named("UTC").name(), Some("UTC"));
    }

    #[test]
    fn instants_before_1970_keep_their_fractions_and_offset() {
        let hcm = PanelZone::named("Asia/Ho_Chi_Minh");
        let wall = NaiveDateTime::parse_from_str("1969-12-31T12:00:00.500", "%Y-%m-%dT%H:%M:%S%.f").expect("wall");
        assert_eq!(hcm.instant(wall), at("1969-12-31T04:00:00.500Z"));
        assert_eq!(hcm.wall(at("1969-12-31T04:00:00.500Z")), wall);
    }

    #[test]
    fn a_leap_second_keeps_the_offset() {
        let hcm = PanelZone::named("Asia/Ho_Chi_Minh");
        // As SQLite text gives it back: chrono holds it as 59 s and 1.x billion nanoseconds.
        let leap = at("2016-12-31T23:59:60Z");
        assert!(leap.timestamp_subsec_nanos() >= 1_000_000_000);
        assert_eq!(hcm.rfc3339(leap, SecondsFormat::Secs), "2017-01-01T06:59:60+07:00");
        assert_eq!(hcm.wall(leap).format("%H:%M:%S").to_string(), "06:59:60");
        assert_eq!(hcm.days_before(leap, 0), at("2016-12-31T23:59:59.999999999Z"));
        // A leap second at the zone's midnight: a day before is the day before.
        let late = DateTime::from_timestamp(at("2016-12-31T16:59:59Z").timestamp(), 1_250_000_000).expect("leap");
        assert_eq!(hcm.wall(late).format("%F %T%.3f").to_string(), "2016-12-31 23:59:60.250");
        assert_eq!(hcm.date(hcm.days_before(late, 1)).to_string(), "2016-12-30");
    }

    #[test]
    fn days_before_the_first_instant_are_the_first_instant() {
        let hcm = PanelZone::named("Asia/Ho_Chi_Minh");
        assert_eq!(hcm.days_before(DateTime::<Utc>::MIN_UTC, 1), DateTime::<Utc>::MIN_UTC);
        assert_eq!(PanelZone(None).days_before(DateTime::<Utc>::MIN_UTC, 1), DateTime::<Utc>::MIN_UTC);
        assert_eq!(hcm.days_before(at("2026-12-17T00:00:00Z"), i64::MAX), DateTime::<Utc>::MIN_UTC);
        // Days after (negative) past the last instant: the last instant.
        assert_eq!(PanelZone(None).days_before(DateTime::<Utc>::MAX_UTC, -1), DateTime::<Utc>::MAX_UTC);
        assert_eq!(hcm.days_before(at("2026-12-17T00:00:00Z"), i64::MIN), DateTime::<Utc>::MAX_UTC);
    }
}
