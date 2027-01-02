import {
  type HistoryImportKeptReason,
  type HistoryImportPreview,
  type HistoryTransferJob,
} from "@t3tools/contracts/historyTransfer";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerConfig from "../config.ts";
import * as HistoryExporter from "../historyTransfer/HistoryExporter.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { resolveCliAuthConfig } from "./config.ts";
import {
  jsonFlag,
  type LiveRpcClient,
  LiveRpcFailedError,
  LiveUsageError,
  liveLocationFlags,
  printJson,
  reportLiveErrors,
  rpc,
  withLiveRpc,
} from "./liveRpc.ts";

/** A history of many gigabytes takes longer than an ordinary command. */
export const IMPORT_SESSION_TTL = Duration.hours(24);
const PROGRESS_STEP = 100;

export const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

const resolveFolder = Effect.fn("cli.history.resolveFolder")(function* (folder: string) {
  const path = yield* Path.Path;
  return path.resolve(yield* HostProcess.WorkingDirectory, yield* expandHomePath(folder));
});

export const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Say what would happen without changing anything."),
  Flag.withDefault(false),
);

const PHASES = {
  preparing: "Preparing",
  threads: "Copying threads",
  attachments: "Copying attachments",
  finishing: "Finishing",
} as const;

/** Progress goes to stderr, so `--json` output stays one document. */
export const makeProgress = () => {
  let shown = "";
  return (phase: HistoryTransferJob["phase"], done: number, total: number) => {
    const reached = phase === "threads" && done < total ? done - (done % PROGRESS_STEP) : done;
    const line =
      phase === "threads" && total > 0 ? `${PHASES[phase]}: ${reached}/${total}` : PHASES[phase];
    if (line === shown) return Effect.void;
    shown = line;
    return Console.error(line);
  };
};

const exportCommand = Command.make("export", {
  ...liveLocationFlags,
  folder: Argument.String("folder").pipe(
    Argument.withDescription("The folder to create. It must not exist yet, or be empty."),
  ),
  project: Flag.String("project").pipe(
    Flag.withDescription("Only this project's threads, by project id. Repeatable."),
    Flag.atLeast(0),
  ),
  thread: Flag.String("thread").pipe(
    Flag.withDescription("Only this thread and its subagents, by thread id. Repeatable."),
    Flag.atLeast(0),
  ),
  dryRun: dryRunFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Export threads to a folder, to import on another machine. T3 Code can keep running.",
  ),
  Command.withHandler(
    Effect.fn("cli.history.export")(function* (flags) {
      const logLevel = yield* GlobalFlag.LogLevel;
      // Exporting only reads, so a mistyped --base-dir must not create a data folder.
      const config = yield* resolveCliAuthConfig(flags, logLevel, { prepareDirectories: false });
      const selection = {
        ...(flags.project.length === 0
          ? {}
          : { projectIds: flags.project.map((id) => ProjectId.make(id)) }),
        ...(flags.thread.length === 0
          ? {}
          : { threadIds: flags.thread.map((id) => ThreadId.make(id)) }),
      };
      const destination = yield* resolveFolder(flags.folder);
      yield* Effect.gen(function* () {
        const exporter = yield* HistoryExporter.HistoryExporter;
        if (flags.dryRun) {
          const { threads, projects } = yield* exporter.count(selection);
          return yield* flags.json
            ? printJson({ destination, threads, projects })
            : Console.log(
                `Would export ${count(threads, "thread")} from ${count(projects, "project")} to ${destination}.`,
              );
        }
        const progress = makeProgress();
        const { path, manifest } = yield* exporter.export({ destination, ...selection }, (event) =>
          event.phase === "threads"
            ? progress(event.phase, event.done, event.total)
            : progress(event.phase, 0, 0),
        );
        if (flags.json) return yield* printJson({ path, manifest });
        const { counts, projects } = manifest;
        yield* Console.log(
          `Exported ${count(counts.threads, "thread")}, ${count(counts.messages, "message")} and ${count(counts.attachments, "attachment")} from ${count(projects.length, "project")} to ${path}.`,
        );
        yield* Console.log(
          "The folder holds your chats in full, so keep it as private as the originals.",
        );
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "HistoryTransferError"
            ? new LiveUsageError({ detail: error.detail })
            : error,
        ),
        Effect.provide(
          HistoryExporter.layer.pipe(
            Layer.provide(RepositoryIdentityResolver.layer),
            Layer.provide(ProcessRunner.layer),
            Layer.provide(ServerConfig.layer(config)),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
        Effect.provideService(
          References.MinimumLogLevel,
          Option.getOrElse(logLevel, () => "Warn" as const),
        ),
      );
    }, reportLiveErrors),
  ),
);

const MATCHES: Record<HistoryImportPreview["projects"][number]["match"], string> = {
  same: "same project",
  repository: "same repository",
  path: "same folder",
  create: "new project",
};

const formatUpdates = (counts: {
  readonly updatedThreads: number;
  readonly updatedGroups: number;
}) =>
  counts.updatedThreads === 0 && counts.updatedGroups === 0
    ? []
    : [
        `Group or settled status updated: ${count(counts.updatedThreads, "thread")}. Group settings added or updated: ${count(counts.updatedGroups, "group")}.`,
      ];

const KEPT_REASONS: Record<HistoryImportKeptReason, string> = {
  "changed-here": "it was carried on here too",
  running: "it is running here",
  "not-imported": "it was not imported here, so what changed here is not known",
};

/** Threads the source has more of that stay as they are. */
export const formatBehind = ({
  behindThreadCount,
  behindThreads,
}: Pick<HistoryImportPreview, "behindThreadCount" | "behindThreads">) =>
  behindThreadCount === 0
    ? []
    : [
        `Newer messages not added to ${count(behindThreadCount, "thread")}:`,
        ...behindThreads.map(
          (thread) => `  ${thread.title} (${thread.threadId}): ${KEPT_REASONS[thread.reason]}`,
        ),
        ...(behindThreadCount > behindThreads.length
          ? [`  and ${behindThreadCount - behindThreads.length} more`]
          : []),
      ];

export const formatPreview = (preview: HistoryImportPreview) => [
  `${count(preview.newThreads, "new thread")}; ${preview.existingThreads} already here, ${preview.caughtUpThreads} of them to be brought up to date.`,
  ...formatBehind(preview),
  ...formatUpdates(preview),
  ...(preview.keptThreads === 0 && preview.keptGroups === 0
    ? []
    : [
        `Changed here, so kept: ${count(preview.keptThreads, "thread")} and ${count(preview.keptGroups, "thread group")}. Use --overwrite to replace them.`,
      ]),
  ...preview.projects.map((project) => {
    const target = project.targetWorkspaceRoot ?? project.workspaceRoot;
    return `  ${project.title}: ${count(project.newThreads, "new thread")} -> ${target} (${MATCHES[project.match]})`;
  }),
  ...(preview.scheduledTasks === 0
    ? []
    : [`${count(preview.scheduledTasks, "scheduled task")} would be added, switched off.`]),
  ...(preview.needsUpgrade
    ? ["The history is from an older T3 Code, so its threads are converted in a temporary copy."]
    : []),
];

export const formatImported = (job: HistoryTransferJob) => [
  `Imported ${count(job.threadsDone - job.caughtUpThreads, "thread")} and ${count(job.attachmentsCopied, "attachment")}; ${job.existingThreads} were already here, and ${job.caughtUpThreads} of them were brought up to date.`,
  ...formatBehind(job),
  ...formatUpdates(job),
  ...(job.projectsCreated === 0 ? [] : [`Added ${count(job.projectsCreated, "project")}.`]),
  ...(job.scheduledTasks === 0
    ? []
    : [`Added ${count(job.scheduledTasks, "scheduled task")}, switched off.`]),
  ...(job.scheduledTasksSkipped === 0
    ? []
    : [`Left out ${count(job.scheduledTasksSkipped, "scheduled task")}; the server log says why.`]),
  ...(job.failedThreadCount === 0
    ? []
    : [`Could not import or update ${count(job.failedThreadCount, "thread")}:`]),
  ...job.failedThreads.map((thread) => `  ${thread.title} (${thread.threadId}): ${thread.reason}`),
];

const parseMapHome = (value: string) => {
  const split = value.indexOf("=");
  return split < 1 || split === value.length - 1
    ? Effect.fail(
        new LiveUsageError({
          detail: "Write --map-home as OLD=NEW, such as /Users/old=/Users/new.",
        }),
      )
    : Effect.succeed({ from: value.slice(0, split), to: value.slice(split + 1) });
};

/** Shows how an import gets on until it is over. Ctrl-C stops the import too. */
const followImport = Effect.fn("cli.history.followImport")(function* (
  client: LiveRpcClient,
  started: HistoryTransferJob,
) {
  const progress = makeProgress();
  const last = yield* rpc(
    client[WS_METHODS.historySubscribe]({}).pipe(
      Stream.map(({ job }) => job),
      Stream.filter((job) => job?.id === started.id),
      Stream.tap((job) =>
        job?.status === "running"
          ? progress(job.phase, job.threadsDone + job.failedThreadCount, job.threadsTotal)
          : Effect.void,
      ),
      Stream.filter((job) => job?.status !== "running"),
      Stream.runHead,
    ),
  ).pipe(Effect.onInterrupt(() => client[WS_METHODS.historyCancel]({}).pipe(Effect.ignore)));
  const job = Option.getOrUndefined(last);
  if (job == null) {
    return yield* new LiveRpcFailedError({
      detail: "Lost track of the import. It may still be running; look in Settings.",
    });
  }
  if (job.status !== "completed") {
    return yield* new LiveRpcFailedError({
      detail: job.error ?? "The import was stopped. Run it again to add the rest.",
    });
  }
  return job;
});

const importCommand = Command.make("import", {
  ...liveLocationFlags,
  folder: Argument.String("folder").pipe(
    Argument.withDescription(
      "A folder from `t3 history export`, or a copy of another T3 Code's `userdata` folder.",
    ),
  ),
  mapHome: Flag.String("map-home").pipe(
    Flag.withDescription(
      "OLD=NEW: the home folder on the old machine and the one here, when they differ. Moves project, worktree and checkpoint folders; chat text stays as it was.",
    ),
    Flag.optional,
  ),
  overwrite: Flag.Boolean("overwrite").pipe(
    Flag.withDescription(
      "Take group, settled status and group settings from the folder even where they were changed here. This does not add messages to a thread that was carried on here.",
    ),
    Flag.withDefault(false),
  ),
  dryRun: dryRunFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Add another machine's threads to the running T3 Code, and bring the ones imported before up to date. Threads carried on there since are left alone, so it is safe to run again.",
  ),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      "t3 history cli",
      Effect.fn("cli.history.import")(function* (client) {
        const input = {
          source: yield* resolveFolder(flags.folder),
          ...(flags.overwrite ? { overwrite: true } : {}),
          ...(Option.isNone(flags.mapHome)
            ? {}
            : { mapHome: yield* parseMapHome(flags.mapHome.value) }),
        };
        if (flags.dryRun) {
          const preview = yield* rpc(client[WS_METHODS.historyPreviewImport](input));
          if (flags.json) return yield* printJson(preview);
          for (const line of formatPreview(preview)) yield* Console.log(line);
          return;
        }
        const job = yield* followImport(
          client,
          yield* rpc(client[WS_METHODS.historyStartImport](input)),
        );
        if (flags.json) return yield* printJson(job);
        for (const line of formatImported(job)) yield* Console.log(line);
      }),
      { ttl: IMPORT_SESSION_TTL },
    ),
  ),
);

export const historyCommand = Command.make("history").pipe(
  Command.withDescription("Move threads between machines as a folder."),
  Command.withSubcommands([exportCommand, importCommand]),
);
