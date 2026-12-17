import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { invalidateAfterWrite, keys } from "@/api/queries";

describe("reads after a write", () => {
  it("a list switched to while the write was running is read again", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The server's state: the record is in the trash once the delete is done.
    let trashed: string[] = [];
    let release: () => void = () => {};
    let calls = 0;
    const queryKey = [...keys.records("posts"), { trashed: "only" }];
    const observer = new QueryObserver<string[]>(client, {
      queryKey,
      queryFn: async () => {
        calls += 1;
        const answer = [...trashed];
        // The first read answers late, with what it read before the delete.
        if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
        return answer;
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    await Promise.resolve();
    expect(calls).toBe(1);
    // The delete finishes while the first read is still running.
    trashed = ["Rich post"];
    const done = invalidateAfterWrite(client, "posts");
    release();
    await done;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.getQueryData(queryKey)).toEqual(["Rich post"]);
    unsubscribe();
  });
});
