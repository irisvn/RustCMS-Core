// System → Queue (`queue.view`): jobs by status and the history of finished
// ones, refreshed every few seconds; retry, forget and cancel with
// `queue.manage` (the server checks both on every action).
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUncertain } from "@/api/context";
import {
  type JobAction, QUEUE, type QueueFilters, useJobAction, useQueueHistory, useQueueJob, useQueueJobs, useQueueOverview,
} from "@/api/queue";
import type { JobRun, QueueJob } from "@/api/types";
import { FilterField, FilterForm, LoadMore, type Notice, NoticeAlert } from "@/components/data";
import { Page, PageHeader } from "@/components/layout";
import { AutoRefreshSwitch, type Range, RangeSelect, formatDuration, sinceOf } from "@/components/refresh";
import { ErrorState, Loading, PausedBanner } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from "@/components/ui/misc";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDateTime, t as translate, useT } from "@/i18n";
import { interval, useAutoRefresh, useVisible } from "@/lib/refresh";
import { failure, useMounted } from "@/pages/system/shared";

const STATUSES = ["pending", "scheduled", "running", "stalled", "failed"] as const;
type Status = (typeof STATUSES)[number];
const FINISHED = ["done", "failed", "cancelled"] as const;
type Finished = (typeof FINISHED)[number];

const COLORS: Record<Status | Finished, string> = {
  pending: "primary",
  scheduled: "info",
  running: "success",
  stalled: "warning",
  failed: "danger",
  done: "success",
  cancelled: "warning",
};

/** Actions a job's status allows. */
function actionsOf(status: string): JobAction[] {
  if (status === "failed") return ["retry", "forget"];
  if (status === "pending" || status === "scheduled" || status === "stalled") return ["cancel"];
  return [];
}

const when = (iso?: string) => (iso ? formatDateTime(new Date(iso)) : "—");
const since = (iso?: string) => (iso ? formatDuration(Date.now() - new Date(iso).getTime()) : "—");

type Draft = { status?: string; queue?: string; kind?: string; range: Range };
const filtersOf = (draft: Draft): QueueFilters => ({
  status: draft.status || undefined,
  queue: draft.queue || undefined,
  kind: draft.kind || undefined,
  since: sinceOf(draft.range),
});

export function QueuePage() {
  const t = useT();
  const client = useQueryClient();
  const [auto, setAuto] = useAutoRefresh();
  const visible = useVisible();
  const [tab, setTab] = useState("jobs");
  const [draft, setDraft] = useState<Draft>({ range: "" });
  const [filters, setFilters] = useState<QueueFilters>({});
  const [historyDraft, setHistoryDraft] = useState<Draft>({ range: "" });
  const [historyFilters, setHistoryFilters] = useState<QueueFilters>({});
  const [pending, setPending] = useState<{ job: QueueJob; action: JobAction } | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  // No refresh while a dialog is open: what it shows stays still.
  const poll = interval(auto, visible, pending !== null || details !== null);
  const overview = useQueueOverview(poll);
  const jobs = useQueueJobs(filters, tab === "jobs" ? poll : false);
  const history = useQueueHistory(historyFilters, tab === "history" ? poll : false);
  const action = useJobAction();
  const mounted = useMounted();
  const [notice, setNotice] = useState<Notice | null>(null);
  // A write with an unknown outcome pauses the scope until it is resolved (banner below).
  const uncertain = useUncertain(QUEUE);
  const run = async (job: QueueJob, act: JobAction) => {
    setNotice(null);
    try {
      await action.mutateAsync({ id: job.id, action: act });
      if (mounted.current) setNotice({ variant: "default", text: () => translate(`queue.done.${act}`) });
    } catch (e) {
      const f = failure(e);
      if (mounted.current) setNotice({ variant: "destructive", text: () => f.form ?? translate("state.errorText") });
    }
  };
  if (overview.isLoading) return <Loading />;
  if (!overview.data) return <ErrorState error={overview.error} />;
  const { queues, workers, canManage, lastDay } = overview.data;
  const rows = jobs.data?.pages.flatMap((p) => p.data) ?? [];
  const finished = history.data?.pages.flatMap((p) => p.data) ?? [];
  const browsing = (tab === "jobs" ? jobs.data : history.data)?.pages.length ?? 0;
  const latest = () => void client.resetQueries({ queryKey: ["queue", tab === "jobs" ? "jobs" : "history"] });
  return (
    <Page>
      <PageHeader title={t("nav.queue")} description={t("queue.description")} eyebrow={t("nav.system")}
        actions={<AutoRefreshSwitch on={auto} onChange={setAuto} />} />
      {!workers.enabled && <Alert>{t("queue.workersOff")}</Alert>}
      <p className="text-sm text-muted-foreground">
        {t("queue.lastDay", { done: lastDay.done, failed: lastDay.failed })}
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {queues.length === 0 && <p className="text-sm text-muted-foreground">{t("queue.empty")}</p>}
        {queues.map((q) => (
          <Card key={q.name} className="min-w-0">
            <CardHeader>
              <CardTitle>{q.name}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {STATUSES.map((s) => (
                <button key={s} type="button" className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => { setTab("jobs"); setDraft({ status: s, queue: q.name, range: "" }); setFilters({ status: s, queue: q.name }); }}>
                  <Badge color={COLORS[s]}>{t(`queue.status.${s}`)}: {q[s]}</Badge>
                </button>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("queue.delayedHelp")}</p>
      <PausedBanner scope={QUEUE} />
      <NoticeAlert notice={notice} />
      {browsing > 1 && auto && (
        <Alert role="status">
          {t("refresh.paused")}{" "}
          <Button variant="link" size="inline" className="underline" onClick={latest}>{t("refresh.latest")}</Button>
        </Alert>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t("nav.queue")}>
          <TabsTrigger value="jobs">{t("queue.jobs")}</TabsTrigger>
          <TabsTrigger value="history">{t("queue.history")}</TabsTrigger>
        </TabsList>
        <TabsContent value="jobs">
          <Card className="min-w-0 overflow-hidden">
            <Filters id="queue" draft={draft} onDraft={setDraft} statuses={STATUSES}
              onApply={(d) => setFilters(filtersOf(d))} onReset={() => { setDraft({ range: "" }); setFilters({}); }} />
            {jobs.isLoading ? <Loading /> : jobs.error && !jobs.data ? <ErrorState error={jobs.error} /> : (
              <Table aria-label={t("queue.jobs")}>
                <TableHeader>
                  <tr>
                    <TableHead>{t("queue.col.kind")}</TableHead>
                    <TableHead>{t("queue.col.status")}</TableHead>
                    <TableHead>{t("queue.col.attempts")}</TableHead>
                    <TableHead>{t("queue.col.next")}</TableHead>
                    <TableHead>{t("queue.col.created")}</TableHead>
                    <TableHead>{t("queue.col.error")}</TableHead>
                    {canManage && <TableHead><span className="sr-only">{t("queue.col.actions")}</span></TableHead>}
                  </tr>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 && <TableEmpty colSpan={canManage ? 7 : 6}>{t("queue.noJobs")}</TableEmpty>}
                  {rows.map((job) => (
                    <TableRow key={job.id} className="align-top">
                      <TableCell>
                        <JobName kind={job.kind} description={job.description} onOpen={() => setDetails(job.id)} />
                        <div className="text-xs text-muted-foreground">{job.queue} · {job.id}</div>
                        {job.initiatedBy && (
                          <div className="text-xs text-muted-foreground">
                            {t("queue.by", { user: job.initiatedBy.name ?? t("audit.user", { id: job.initiatedBy.id }) })}
                          </div>
                        )}
                      </TableCell>
                      <TableCell><Badge color={COLORS[job.status as Status]}>{t(`queue.status.${job.status as Status}`)}</Badge></TableCell>
                      <TableCell className="tabular-nums">{job.attempts}/{job.maxAttempts}</TableCell>
                      <TableCell>
                        {job.status === "running"
                          ? t("queue.startedFor", { at: when(job.startedAt), elapsed: since(job.startedAt) })
                          : job.status === "scheduled" ? t("queue.runsAt", { at: when(job.availableAt) }) : when(job.availableAt)}
                      </TableCell>
                      <TableCell>{when(job.createdAt)}</TableCell>
                      <TableCell className="max-w-xs break-words text-muted-foreground">{job.lastError ?? ""}</TableCell>
                      {canManage && (
                        <TableCell>
                          <div className="flex flex-wrap justify-end gap-2">
                            {actionsOf(job.status).map((act) => (
                              <Button key={act} size="sm" variant={act === "retry" ? "outline" : "destructive"}
                                disabled={action.isPending || uncertain} onClick={() => setPending({ job, action: act })}>
                                {t(`queue.action.${act}`)}
                              </Button>
                            ))}
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {jobs.error && jobs.data && <Alert variant="destructive" className="m-3">{jobs.error.message}</Alert>}
            <LoadMore query={jobs} className="border-t border-border" />
          </Card>
        </TabsContent>
        <TabsContent value="history">
          <Card className="min-w-0 overflow-hidden">
            <Filters id="history" draft={historyDraft} onDraft={setHistoryDraft} statuses={FINISHED}
              onApply={(d) => setHistoryFilters(filtersOf(d))} onReset={() => { setHistoryDraft({ range: "" }); setHistoryFilters({}); }} />
            {history.isLoading ? <Loading /> : history.error && !history.data ? <ErrorState error={history.error} /> : (
              <Table aria-label={t("queue.history")}>
                <TableHeader>
                  <tr>
                    <TableHead>{t("queue.col.kind")}</TableHead>
                    <TableHead>{t("queue.col.status")}</TableHead>
                    <TableHead>{t("queue.col.attempts")}</TableHead>
                    <TableHead>{t("queue.col.finished")}</TableHead>
                    <TableHead>{t("queue.col.duration")}</TableHead>
                    <TableHead>{t("queue.col.error")}</TableHead>
                  </tr>
                </TableHeader>
                <TableBody>
                  {finished.length === 0 && <TableEmpty colSpan={6}>{t("queue.noHistory")}</TableEmpty>}
                  {finished.map((run) => (
                    <TableRow key={run.id} className="align-top">
                      <TableCell>
                        <JobName kind={run.kind} description={run.description} onOpen={() => setDetails(run.jobId)} />
                        <div className="text-xs text-muted-foreground">{run.queue} · {run.jobId}</div>
                      </TableCell>
                      <TableCell><Badge color={COLORS[run.status as Finished]}>{t(`queue.finished.${run.status as Finished}`)}</Badge></TableCell>
                      <TableCell className="tabular-nums">{run.attempts}</TableCell>
                      <TableCell>{when(run.finishedAt)}</TableCell>
                      <TableCell className="tabular-nums">{formatDuration(run.durationMs)}</TableCell>
                      <TableCell className="max-w-xs break-words text-muted-foreground">{run.lastError ?? ""}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {history.error && history.data && <Alert variant="destructive" className="m-3">{history.error.message}</Alert>}
            <LoadMore query={history} className="border-t border-border" />
          </Card>
        </TabsContent>
      </Tabs>
      <JobDetails id={details} onClose={() => setDetails(null)} />
      <Dialog open={pending !== null} onClose={() => setPending(null)} title={pending ? t(`queue.confirm.${pending.action}`) : ""}>
        {pending && <p className="text-sm text-muted-foreground">{pending.job.kind} · {pending.job.id}</p>}
        {pending && <p className="text-sm text-muted-foreground">{t(`queue.explain.${pending.action}`)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setPending(null)}>{t("action.cancel")}</Button>
          <Button
            variant={pending?.action === "retry" ? "default" : "destructive"}
            onClick={() => {
              const chosen = pending;
              setPending(null);
              if (chosen) void run(chosen.job, chosen.action);
            }}
          >
            {pending ? t(`queue.action.${pending.action}`) : ""}
          </Button>
        </div>
      </Dialog>
    </Page>
  );
}

/** The kind, as a button opening the details, and the job's description. */
function JobName({ kind, description, onOpen }: { kind: string; description?: string; onOpen: () => void }) {
  return (
    <>
      <Button variant="link" size="inline" onClick={onOpen}>{kind}</Button>
      {description && <div className="break-words text-sm">{description}</div>}
    </>
  );
}

function Filters<S extends string>({ id, draft, onDraft, statuses, onApply, onReset }: {
  id: string;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  statuses: readonly S[];
  onApply: (draft: Draft) => void;
  onReset: () => void;
}) {
  const t = useT();
  const label = (s: string) => (id === "history" ? t(`queue.finished.${s as Finished}`) : t(`queue.status.${s as Status}`));
  return (
    <FilterForm className="lg:grid-cols-5" onApply={() => onApply(draft)} onReset={onReset}>
      <FilterField id={`${id}-status`} label={t("queue.filter.status")}>
        <NativeSelect id={`${id}-status`} value={draft.status ?? ""} onChange={(e) => onDraft({ ...draft, status: e.target.value })}>
          <option value="">{t("queue.any")}</option>
          {statuses.map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </NativeSelect>
      </FilterField>
      {(["queue", "kind"] as const).map((name) => (
        <FilterField key={name} id={`${id}-${name}`} label={t(`queue.filter.${name}`)}>
          <Input id={`${id}-${name}`} value={draft[name] ?? ""} onChange={(e) => onDraft({ ...draft, [name]: e.target.value })} />
        </FilterField>
      ))}
      <RangeSelect id={`${id}-range`} value={draft.range} onChange={(range) => onDraft({ ...draft, range })} />
    </FilterForm>
  );
}

/** One job: what it is, when it ran, how it ended, and its earlier runs. */
function JobDetails({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useT();
  const detail = useQueueJob(id);
  const job = detail.data?.job;
  const runs: JobRun[] = detail.data?.runs ?? [];
  const first = job ?? runs[0];
  return (
    <Dialog open={id !== null} onClose={onClose} title={t("queue.details")} className="max-w-2xl">
      {detail.isLoading ? <Loading /> : !detail.data ? <ErrorState error={detail.error} /> : (
        <div className="flex flex-col gap-4 text-sm">
          {first && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">{t("queue.col.kind")}</dt><dd className="break-all">{first.kind}</dd>
              {first.description && <><dt className="text-muted-foreground">{t("queue.description.label")}</dt><dd className="break-words">{first.description}</dd></>}
              <dt className="text-muted-foreground">{t("queue.filter.queue")}</dt><dd>{first.queue}</dd>
              <dt className="text-muted-foreground">{t("queue.id")}</dt><dd className="break-all font-mono text-xs">{id}</dd>
              <dt className="text-muted-foreground">{t("queue.col.created")}</dt><dd>{when(first.createdAt)}</dd>
              {job && <><dt className="text-muted-foreground">{t("queue.col.status")}</dt><dd>{t(`queue.status.${job.status as Status}`)} · {job.attempts}/{job.maxAttempts}</dd></>}
              {job?.startedAt && <><dt className="text-muted-foreground">{t("queue.started")}</dt><dd>{when(job.startedAt)}</dd></>}
              {job?.lastError && <><dt className="text-muted-foreground">{t("queue.col.error")}</dt><dd className="break-words">{job.lastError}</dd></>}
            </dl>
          )}
          <h3 className="font-semibold">{t("queue.history")}</h3>
          {runs.length === 0 ? <p className="text-muted-foreground">{t("queue.noHistory")}</p> : (
            <ul className="flex flex-col gap-2">
              {runs.map((run) => (
                <li key={run.id} className="rounded-md border border-border p-2">
                  <Badge color={COLORS[run.status as Finished]}>{t(`queue.finished.${run.status as Finished}`)}</Badge>{" "}
                  {when(run.finishedAt)} · {formatDuration(run.durationMs)} · {t("queue.col.attempts")}: {run.attempts}
                  {run.lastError && <div className="mt-1 break-words text-muted-foreground">{run.lastError}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}
