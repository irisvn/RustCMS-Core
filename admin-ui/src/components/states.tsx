import { Ban, FileQuestion, Loader2, TriangleAlert } from "lucide-react";
import type * as React from "react";
import { ApiError, debugMarkdown } from "@/api/client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useRetryable, useSession, useUncertain } from "@/api/context";
import { retryPending } from "@/api/queries";
import type { PendingWrite } from "@/app/session";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { SCHEMA_VERSION, VOCABULARY_VERSION, type ResourceSchema } from "@/api/types";
import { errorText, show, type Text, useT } from "@/i18n";

export function Loading({ label }: { label?: string }) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" /> {label ?? t("state.loading")}
    </div>
  );
}

function Centered({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 p-12 text-center">
      {icon}
      <h1 className="text-lg font-semibold">{title}</h1>
      {children && <p className="text-sm text-muted-foreground">{children}</p>}
    </div>
  );
}

/** 403 and 404 are told apart: records outside the user's scope are 404 by design. */
export function ErrorState({ error }: { error: unknown }) {
  const t = useT();
  if (error instanceof ApiError && error.status === 403) {
    return <Centered icon={<Ban className="size-8 text-destructive" />} title={t("state.forbidden")}>{t("state.forbiddenText")}</Centered>;
  }
  if (error instanceof ApiError && error.status === 404) {
    return <Centered icon={<FileQuestion className="size-8 text-muted-foreground" />} title={t("state.notFound")}>{t("state.notFoundText")}</Centered>;
  }
  const message = error instanceof Error ? error.message : t("state.errorText");
  const debug = error instanceof ApiError ? error.body.debug : undefined;
  return (
    <div>
      <Centered icon={<TriangleAlert className="size-8 text-warning" />} title={t("state.error")}>
        {message}
        {debug && debug.causes.length > 0 && (
          <span className="mt-2 block font-mono text-xs">
            {t("state.debugCauses")}
            {debug.causes.map((cause, index) => <span key={index} className="block">{cause}</span>)}
          </span>
        )}
      </Centered>
      {debug && error instanceof ApiError && <CopyDebug text={debugMarkdown(debug, error.status)} />}
    </div>
  );
}

/** A local debug server's details, copied as Markdown (ADR 0048). */
function CopyDebug({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = () => {
    // Absent outside a secure context (an http host other than localhost).
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      setCopied(false);
      return;
    }
    clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="-mt-8 flex flex-col items-center gap-3 px-6 pb-8">
      <Button type="button" size="sm" variant="outline" onClick={copy}>
        {copied === null ? t("state.copyDebug") : copied ? t("state.copiedDebug") : t("state.copyDebugFailed")}
      </Button>
      {copied === false && (
        <textarea
          readOnly
          aria-label={t("state.copyDebug")}
          className="h-48 w-full max-w-3xl rounded-md border bg-muted/40 p-3 font-mono text-xs"
          value={text}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}

export function NotFoundPage() {
  const t = useT();
  return <Centered icon={<FileQuestion className="size-8 text-muted-foreground" />} title={t("state.pageNotFound")} />;
}

/**
 * Compatibility of a schema with this bundle: a newer structure is shown read-only
 * (it could be misread on submit); a newer vocabulary only renders fallbacks.
 */
export function compatibility(schema: Pick<ResourceSchema, "schemaVersion" | "vocabularyVersion">) {
  return {
    readOnly: schema.schemaVersion > SCHEMA_VERSION,
    outdated: schema.schemaVersion > SCHEMA_VERSION || schema.vocabularyVersion > VOCABULARY_VERSION,
  };
}

export function VersionBanner({ schema }: { schema: Pick<ResourceSchema, "schemaVersion" | "vocabularyVersion"> }) {
  const t = useT();
  const { readOnly, outdated } = compatibility(schema);
  if (!outdated) return null;
  return (
    <Alert variant="warning">
      {t("state.outdated")}
      {readOnly && ` ${t("state.outdatedReadOnly")}`}
    </Alert>
  );
}

/**
 * Shown while writes of `scope` are paused after a write with an unknown
 * outcome. A keyed write (create, action) can be re-sent as is: the server
 * applies it at most once. `onRecovered` receives the server's answer.
 */
export function PausedBanner({ scope, onRecovered }: {
  scope: string;
  /** Called with the answer and the write; returns whether it was handled (e.g. navigated). */
  onRecovered?: (result: unknown, pending: PendingWrite) => Promise<boolean> | boolean;
}) {
  const t = useT();
  const session = useSession();
  const client = useQueryClient();
  const uncertain = useUncertain(scope);
  const retryable = useRetryable(scope);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Text | null>(null);
  const [done, setDone] = useState(false);
  if (!uncertain) {
    return done ? <Alert>{t("paused.applied")}</Alert> : null;
  }
  const retry = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const { result, pending } = await retryPending(session, scope);
      // Everything settles before the pause lifts: no submission meanwhile.
      try {
        await client.invalidateQueries();
        const handled = (await onRecovered?.(result, pending)) ?? false;
        if (!handled) setDone(true);
      } finally {
        session.resolved(scope, pending.id);
      }
    } catch (e) {
      setFailure(() => errorText(e, "paused.retryFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert variant="warning">
      <p>
        {retryable ? t("paused.retryable") : t("paused.reload")}
      </p>
      {failure && <p className="mt-1">{show(failure)}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {retryable && (
          <Button size="sm" disabled={busy} onClick={() => void retry()}>
            {busy ? t("paused.retrying") : t("paused.retry")}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          {t("action.reload")}
        </Button>
      </div>
    </Alert>
  );
}
