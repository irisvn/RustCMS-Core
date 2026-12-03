---
name: rustcms-jobs
description: Add background jobs, scheduled (periodic) work or mail to this RustCMS application. Use when the user asks for work that runs later, on a schedule, or sends email.
---

# Jobs, schedules and mail (RustCMS 0.17.0)

1. Work that runs later: `rustcms make:job SendWelcome` (registered for you);
   dispatch it from a service or a handler. `serve` runs the workers.
2. Periodic work: `AppBuilder::schedule` in a provider. Each slot is claimed
   in the database, so several instances queue at most one job per slot. Jobs
   are still at-least-once (retries, a lost worker): make them idempotent.
   Never start a `tokio::spawn` loop in a provider.
3. Mail: queue it with the change that causes it
   (`mail::send_later(&txn, MailJob { … })`), so it exists only if the change
   commits. In tests the `memory` driver keeps it: enable the `mail` feature of
   `rustcms-testing`, run the queue with `rustcms::queue::run_until_idle`, then
   read `app.mails()`.
4. Inspect: `rustcms schedule:list`, `rustcms queue:failed`,
   `rustcms queue:retry`.

Read:
- Queues: https://irisvn.github.io/RustCMS/dev/digging-deeper/queues.html
- Scheduling: https://irisvn.github.io/RustCMS/dev/digging-deeper/scheduling.html
- Mail: https://irisvn.github.io/RustCMS/dev/digging-deeper/mail.html
- Running the queue in production: https://irisvn.github.io/RustCMS/dev/operations/queue.html
- Testing mail and the queue: https://irisvn.github.io/RustCMS/dev/basics/testing.html#mail-and-the-queue
