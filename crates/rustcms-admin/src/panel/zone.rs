//! The panel's time zone (`AdminProvider::timezone`, ADR 0049): the panel
//! shows, enters and filters instants in it, its dashboard counts its days and
//! its CSV exports write its offset. The database keeps UTC. Without one, the
//! panel works as before (days of UTC on the server).

use chrono::{DateTime, Duration, LocalResult, NaiveDate, NaiveDateTime, Offset, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;

/// The panel's time zone, bound as a service by `AdminProvider` (none: UTC).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct PanelZone(pub(crate) Option<Tz>);

impl PanelZone {
    /// The zone named `name` (IANA, e.g. `Asia/Ho_Chi_Minh`).
    ///
    /// # Panics
    /// On a name that is not one.
    pub(crate) fn parse(name: &str) -> Tz {
        name.parse::<Tz>()
            .unwrap_or_else(|_| panic!("timezone {name:?} is not an IANA time zone (e.g. \"Asia/Ho_Chi_Minh\")"))
    }

    /// The clock time of `at` in the zone (UTC without one).
    pub(crate) fn wall(self, at: DateTime<Utc>) -> NaiveDateTime {
        match self.0 {
            Some(tz) => at.with_timezone(&tz).naive_local(),
            None => at.naive_utc(),
        }
    }

    /// The clock time of `at` for values without a zone: [`Self::wall`],
    /// except that the first instant of a day is that day's 00:00, also where
    /// the clocks skip midnight (the zone's clock then shows 01:00).
    pub(crate) fn clock(self, at: DateTime<Utc>) -> NaiveDateTime {
        let day = self.date(at);
        if self.midnight(day) == at { day.and_time(chrono::NaiveTime::MIN) } else { self.wall(at) }
    }

    /// The calendar date of `at` in the zone.
    pub(crate) fn date(self, at: DateTime<Utc>) -> NaiveDate {
        self.wall(at).date()
    }

    /// The instant the zone's clock shows `wall`: a time the clocks skip moves
    /// forward by the change, a time they repeat is its first occurrence.
    pub(crate) fn instant(self, wall: NaiveDateTime) -> DateTime<Utc> {
        let Some(tz) = self.0 else { return wall.and_utc() };
        match tz.from_local_datetime(&wall) {
            LocalResult::Single(at) => at.with_timezone(&Utc),
            LocalResult::Ambiguous(first, second) => first.min(second).with_timezone(&Utc),
            LocalResult::None => {
                // In a gap: the offset before the change carries it past.
                let before = tz.offset_from_utc_datetime(&(wall - Duration::days(1))).fix();
                (wall - Duration::seconds(i64::from(before.local_minus_utc()))).and_utc()
            }
        }
    }

    /// The start of `date` in the zone, as an instant.
    pub(crate) fn midnight(self, date: NaiveDate) -> DateTime<Utc> {
        self.instant(date.and_time(chrono::NaiveTime::MIN))
    }

    /// The instant `days` calendar days before `at` on the zone's clock (a
    /// day is not always 24 hours in a time zone).
    pub(crate) fn days_before(self, at: DateTime<Utc>, days: i64) -> DateTime<Utc> {
        self.instant(self.wall(at) - Duration::days(days))
    }

    /// `at` in RFC 3339 with the zone's offset (`Z` without one), read back
    /// as the same instant: an offset with seconds (local mean times before
    /// the zones' standard ones, `+07:06:30`) or a local year outside
    /// 0–9999 cannot be written that way, so such instants are written in UTC.
    pub(crate) fn rfc3339(self, at: DateTime<Utc>, format: SecondsFormat) -> String {
        use chrono::Datelike;
        match self.0 {
            Some(tz) => {
                let local = at.with_timezone(&tz);
                let exact = local.offset().fix().local_minus_utc() % 60 == 0;
                if exact && (0..=9999).contains(&local.year()) {
                    local.to_rfc3339_opts(format, false)
                } else {
                    at.to_rfc3339_opts(format, true)
                }
            }
            None => at.to_rfc3339_opts(format, true),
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
        let hcm = PanelZone(Some(PanelZone::parse("Asia/Ho_Chi_Minh")));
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
        let ny = PanelZone(Some(PanelZone::parse("America/New_York")));
        // 02:00 → 03:00 on 2026-03-08: 02:30 does not exist and moves forward.
        assert_eq!(ny.instant(wall("2026-03-08T02:30")), at("2026-03-08T07:30:00Z"));
        // 02:00 → 01:00 on 2026-11-01: 01:30 happens twice, the first is taken.
        assert_eq!(ny.instant(wall("2026-11-01T01:30")), at("2026-11-01T05:30:00Z"));
        assert_eq!(ny.midnight(NaiveDate::from_ymd_opt(2026, 11, 2).expect("date")), at("2026-11-02T05:00:00Z"));
    }

    #[test]
    fn a_day_whose_midnight_is_skipped_still_starts_at_00_00() {
        // Cairo moves its clocks from 00:00 to 01:00 one spring night.
        let cairo = PanelZone(Some(PanelZone::parse("Africa/Cairo")));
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
    fn offsets_that_rfc_3339_cannot_write_are_written_in_utc() {
        let hcm = PanelZone(Some(PanelZone::parse("Asia/Ho_Chi_Minh")));
        // Local mean time, +07:06:30: rounding the offset would move the instant 30 seconds.
        let old = at("1900-01-01T00:00:00Z");
        assert_eq!(hcm.rfc3339(old, SecondsFormat::Secs), "1900-01-01T00:00:00Z");
        // The local year would be 10000.
        let last = at("9999-12-31T20:00:00Z");
        assert_eq!(hcm.rfc3339(last, SecondsFormat::Secs), "9999-12-31T20:00:00Z");
        assert_eq!(hcm.rfc3339(at("9999-12-31T16:00:00Z"), SecondsFormat::Secs), "9999-12-31T23:00:00+07:00");
    }

    #[test]
    fn days_before_are_calendar_days_of_the_zone() {
        let ny = PanelZone(Some(PanelZone::parse("America/New_York")));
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
}
