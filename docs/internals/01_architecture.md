# Architecture

Run work on the environment that owns it, even when desktop bundles a local server.
Never redirect a settings write to another host. **All environments** edits currently
connected hosts once. Client preferences stay local.

## Durable intent and side effects

- Acknowledgement means [intent committed](../../apps/server/src/orchestration-v2/EventSink.ts).
  Commit commands, events, projections, receipts and outbox together. Notify after commit.
  Running provider progress is the exception. [The buffer](../../apps/server/src/orchestration-v2/ProgressBuffer.ts)
  publishes before saving. A crash can lose active text and tool updates since the last successful
  save. The normal window is 10 seconds. Storage failures can extend it.
  Read progress through [ProjectionStore](../../apps/server/src/orchestration-v2/ProjectionStore.ts).
  Direct SQL can miss pending updates and the event table omits them even after a save.
  Keep I/O outside decisions except short local checks needed to accept a command.
- [Workers](../../apps/server/src/orchestration-v2/EffectWorker.ts) preserve per-thread ordering
  across lanes. A hung provider must not block Stop or cleanup. Retire lost-process effects on restart.
- The bounded log cannot rebuild projections. Preserve them and keep old events decodable across upgrades.
  [Step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) can remove steps and
  execution nodes silently. Persist lasting output in messages, attachments or `inline_work_output`.
- A history import is the one path that writes projection rows without events, because an exported
  database has none to replay. It commits a single `thread.created` event per thread. Consumers that
  act on new threads, such as push notifications and pull request sync, must skip it
  ([`isHistoryImportEvent`](../../apps/server/src/historyTransfer/historyImportEvent.ts)), or an
  import of thousands of threads sets off thousands of side effects.

## Turn completion and checkpoints

Provider duration and activity end with the provider turn. Until its checkpoint commits,
readers show capture pending and commands wait behind it. Keep checkpoints off the user's branch.
Reject unsupported conversation rollback before touching files. Only the server decides settlement.

## Desktop process isolation

Isolate potentially blocking native calls in workers or children with deadlines.
Load native modules dynamically in Electron main. Only launch-critical work belongs before the first window.
