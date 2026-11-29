// Parts of the panel's data pages (resource lists, relations, system pages, the
// audit log, the queue): a filter form at the top of a card, a card's footer
// with paging or "Load more", and the notice of an action's outcome.
import type * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/input";
import { type Text, show, useT } from "@/i18n";
import { cn } from "@/lib/utils";

/** A filter form at the top of a data card: fields in a grid, then Filter and Reset. */
export function FilterForm({ onApply, onReset, children, className }: {
  onApply: () => void;
  onReset: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  const t = useT();
  return (
    <form
      className={cn("grid grid-cols-1 gap-3 border-b border-border p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3", className)}
      onSubmit={(e) => {
        e.preventDefault();
        onApply();
      }}
    >
      {children}
      <div className="flex items-end gap-2">
        <Button type="submit">{t("filter.apply")}</Button>
        <Button type="button" variant="outline" onClick={onReset}>{t("filter.reset")}</Button>
      </div>
    </form>
  );
}

/** A labelled control of a filter form. */
export function FilterField({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

/** The bottom bar of a data card (paging, counts). */
export function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 text-sm", className)} {...props} />;
}

/** Previous and Next. */
export function Pager({ page, lastPage, onPage, disabled = false }: {
  page: number;
  lastPage: number;
  onPage: (page: number) => void;
  disabled?: boolean;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
        {t("list.previous")}
      </Button>
      <Button size="sm" variant="outline" disabled={disabled || page >= lastPage} onClick={() => onPage(page + 1)}>
        {t("list.next")}
      </Button>
    </div>
  );
}

/** "Load more" for an infinite query (nothing when there is no next page). */
export function LoadMore({ query, className }: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => Promise<unknown> };
  className?: string;
}) {
  const t = useT();
  if (!query.hasNextPage) return null;
  return (
    <div className={cn("flex justify-center p-3", className)}>
      <Button variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {t("list.loadMore")}
      </Button>
    </div>
  );
}

/** The outcome of an action, read when shown (a language change applies). */
export type Notice = { variant: "default" | "destructive"; text: Text };

export function NoticeAlert({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <Alert variant={notice.variant} role="status">{show(notice.text)}</Alert>;
}
