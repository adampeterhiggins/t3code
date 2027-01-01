import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ThreadBackupError } from "@t3tools/contracts/threadBackup";
import * as Effect from "effect/Effect";

import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BackupToolkit } from "./tools.ts";

const refused = (error: ThreadBackupError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "failed" || error.reason === "device"
        ? "orchestration_error"
        : "invalid_request",
    message: error.detail,
  });

export const layer = McpToolAccess.toLayer(BackupToolkit, {
  t3_backup_start: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      return yield* backups.start(input).pipe(Effect.mapError(refused));
    }),
  ),
  t3_backup_status: McpToolAccess.writesEnvironment(({ cancel, threadId }) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      if (cancel === true) yield* backups.cancel;
      const status = yield* backups.status;
      if (threadId === undefined) return { status };
      const thread = yield* backups.thread(threadId, false).pipe(Effect.mapError(refused));
      return { status, thread };
    }),
  ),
  t3_thread_store: McpToolAccess.writesEnvironment(({ threadIds, to }) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      const move = to === "here" ? backups.bringBackThreads : backups.storeThreads;
      return yield* move(threadIds).pipe(Effect.mapError(refused));
    }),
  ),
});
