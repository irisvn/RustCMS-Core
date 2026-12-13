// The audit log (auditors: `audit.view_all`) and a record's history.
import { useState } from "react";
import { type AuditFilters, useAuditLog, useHistory } from "@/api/audit";
import { AuditEntries } from "@/components/audit";
import { FilterField, FilterForm, LoadMore } from "@/components/data";
import { Page, PageHeader } from "@/components/layout";
import { ErrorState, Loading } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useLocale, useT } from "@/i18n";
import { timeZone, wallToInstant, zoneName } from "@/lib/zone";

const FIELDS = ["event", "subject_type", "subject_key", "actor"] as const;

/** `datetime-local` text, read in the panel's time zone (else the browser's), as RFC 3339. */
const instant = (local: string) => (local ? wallToInstant(local)?.toISOString() : undefined);

export function AuditLogPage() {
  const t = useT();
  const locale = useLocale();
  // Times typed in are read in the panel's zone (ADR 0049): named beside them.
  const zone = timeZone();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<AuditFilters>({});
  const log = useAuditLog(filters);
  const apply = () => {
    setFilters({
      event: draft.event || undefined,
      subject_type: draft.subject_type || undefined,
      subject_key: draft.subject_type && draft.subject_key ? draft.subject_key : undefined,
      actor: draft.actor || undefined,
      from: instant(draft.from ?? ""),
      to: instant(draft.to ?? ""),
    });
  };
  const entries = log.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Page>
      <PageHeader title={t("nav.audit")} description={t("audit.description")} eyebrow={t("nav.system")} />
      <Card className="min-w-0 overflow-hidden">
        <FilterForm onApply={apply} onReset={() => { setDraft({}); setFilters({}); }}>
          {FIELDS.map((name) => (
            <FilterField key={name} id={`audit-${name}`} label={t(`audit.filter.${name}`)}>
              <Input id={`audit-${name}`} value={draft[name] ?? ""} inputMode={name === "actor" ? "numeric" : undefined}
                onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} />
            </FilterField>
          ))}
          {(["from", "to"] as const).map((name) => (
            <FilterField key={name} id={`audit-${name}`} label={t(`audit.filter.${name}`)}>
              <div className="flex items-center gap-2">
                <Input id={`audit-${name}`} type="datetime-local" value={draft[name] ?? ""}
                  onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} />
                {zone && <span className="text-xs text-muted-foreground">{zoneName(zone, (draft[name] && wallToInstant(draft[name]!, zone)) || new Date(), locale)}</span>}
              </div>
            </FilterField>
          ))}
        </FilterForm>
        {log.isLoading ? <Loading /> : log.error && !log.data ? <ErrorState error={log.error} /> : <AuditEntries entries={entries} />}
        {log.error && log.data && <Alert variant="destructive" className="m-3">{log.error.message}</Alert>}
        <LoadMore query={log} className="border-t border-border" />
      </Card>
    </Page>
  );
}

/** The history of a record (`abilities.history`): engine events, readable fields only. */
export function RecordHistory({ slug, recordKey }: { slug: string; recordKey: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const history = useHistory(slug, recordKey, open);
  const entries = history.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Card className="min-w-0 overflow-hidden">
      {/* Padded below: when closed the header is all the card holds. */}
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-5">
        <CardTitle>{t("audit.history")}</CardTitle>
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("audit.hideHistory") : t("audit.showHistory")}
        </Button>
      </CardHeader>
      {open && (
        <CardContent className="border-t border-border p-0">
          {history.isLoading ? <Loading /> : history.error && !history.data ? <ErrorState error={history.error} /> : (
            <AuditEntries entries={entries} showSubject={false} />
          )}
          {history.error && history.data && <Alert variant="destructive" className="m-3">{history.error.message}</Alert>}
          <LoadMore query={history} />
        </CardContent>
      )}
    </Card>
  );
}
