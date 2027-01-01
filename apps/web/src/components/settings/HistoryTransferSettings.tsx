import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type HistoryImportKeptReason,
  type HistoryImportPreview,
  type HistoryTransferJob,
} from "@t3tools/contracts/historyTransfer";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { isWindowsPlatform } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useProjects } from "../../state/entities";
import { type EnvironmentPresentation, usePrimaryEnvironmentId } from "../../state/environments";
import {
  historyCancel,
  historyPreviewImport,
  historyStartExport,
  historyStartImport,
  historyTransferStatus,
} from "../../state/historyTransfer";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadBackupEnvironment, useReadyBackupDevice } from "../../state/threadBackups";
import { useAtomCommand } from "../../state/use-atom-command";
import { runThreadBackupJob } from "../threadBackups/threadBackupActions";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";

const ALL_PROJECTS = "all";
const ALL_MACHINES = "all";

const MATCH_LABELS = {
  same: msg("Same project"),
  repository: msg("Same repository"),
  path: msg("Same folder"),
  create: msg("New project"),
} satisfies Record<HistoryImportPreview["projects"][number]["match"], string>;

const defaultExportName = () => `t3-history-${new Date().toISOString().slice(0, 10)}`;

/** Moves threads between machines as a folder on the environment's own disk. */
export function HistoryTransferSettings() {
  const gt = useGT();
  const { scope, connectedEnvironments } = useSettingsScope();
  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.historyTransfer === true,
  );
  if (scope.kind === "project" || scope.kind === "checkout" || supported.length === 0) return null;
  const [environment] = supported;
  return (
    <SettingsSection id="history-transfer" title={gt`Thread history`}>
      {connectedEnvironments.length === 1 && environment ? (
        <HistoryTransferRows key={environment.environmentId} environment={environment} />
      ) : (
        <SettingsScopeNotice
          inline
          target="environment"
          eligibleEnvironmentIds={supported.map(({ environmentId }) => environmentId)}
        >
          {gt`Choose one machine to export or import its threads.`}
        </SettingsScopeNotice>
      )}
    </SettingsSection>
  );
}

function HistoryTransferRows({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { environmentId } = environment;
  const allowed = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const status = useEnvironmentQuery(
    allowed ? historyTransferStatus({ environmentId, input: {} }) : null,
  );
  const device = useReadyBackupDevice(environmentId);
  const [dialog, setDialog] = useState<"export" | "import" | null>(null);
  const job = status.data?.job ?? null;
  const disabled = !allowed || status.data === null || job?.status === "running";
  return (
    <>
      <SettingsRow
        title={gt`Export threads`}
        description={
          device === null
            ? gt`Save threads with their attachments to a folder, to import on another machine.`
            : gt`Save threads with their attachments to a folder or the storage device, to import on another machine.`
        }
        status={allowed ? undefined : gt`This connection is not allowed to maintain the machine.`}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => setDialog("export")}
          >
            <T>Export…</T>
          </Button>
        }
      />
      <SettingsRow
        title={gt`Import threads`}
        description={
          device === null
            ? gt`Add the threads from an exported folder, or from a copy of another machine's T3 Code data. Threads imported before are brought up to date, unless you have carried them on here.`
            : gt`Add the threads from the storage device, an exported folder, or a copy of another machine's T3 Code data. Threads imported before are brought up to date, unless you have carried them on here.`
        }
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => setDialog("import")}
          >
            <T>Import…</T>
          </Button>
        }
      />
      {job ? <TransferRow environmentId={environmentId} job={job} /> : null}
      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogPopup>
          {dialog === "export" ? (
            <ExportForm
              environment={environment}
              device={device}
              onStarted={() => setDialog(null)}
            />
          ) : null}
          {dialog === "import" ? (
            <ImportForm
              environment={environment}
              device={device}
              onStarted={() => setDialog(null)}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function jobTitle(job: HistoryTransferJob, resolve: MessageResolver) {
  const exporting = job.kind === "export";
  switch (job.status) {
    case "running":
      return resolve(exporting ? msg("Exporting threads") : msg("Importing threads"));
    case "completed":
      return resolve(exporting ? msg("Export finished") : msg("Import finished"));
    case "cancelled":
      return resolve(exporting ? msg("Export stopped") : msg("Import stopped"));
    case "failed":
      return resolve(exporting ? msg("Export failed") : msg("Import failed"));
  }
}

function jobSummary(job: HistoryTransferJob, resolve: MessageResolver): string {
  if (job.status === "failed") return job.error ?? resolve(msg("An error occurred."));
  if (job.status === "cancelled") {
    return resolve(
      job.kind === "export"
        ? msg("The unfinished folder was removed.")
        : msg("The threads added so far stay. Import again to add the rest."),
    );
  }
  if (job.status === "running") {
    switch (job.phase) {
      case "preparing":
        return resolve(msg("Reading the history…"));
      case "threads":
        return resolve(
          msg`${{ done: job.threadsDone + job.failedThreadCount }} of ${{ total: job.threadsTotal }} threads`,
        );
      case "attachments":
        return resolve(msg("Copying attachments…"));
      case "finishing":
        return resolve(msg("Finishing…"));
    }
  }
  const count = job.threadsDone - job.caughtUpThreads;
  if (job.kind === "export") {
    return resolve(
      msg`${plural({ count }, { one: part`${{ count }} thread saved.`, other: part`${{ count }} threads saved.` })}`,
    );
  }
  return resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread added.`, other: part`${{ count }} threads added.` })} ${{ existing: job.existingThreads }} were already here.`,
  );
}

const BEHIND_REASONS = {
  "changed-here": msg("carried on here too"),
  running: msg("running here"),
  "not-imported": msg("not imported here before"),
} satisfies Record<HistoryImportKeptReason, string>;

/** Threads the folder has more of that stay as they are here. */
function BehindThreads({
  behindThreadCount: count,
  behindThreads,
}: Pick<HistoryImportPreview, "behindThreadCount" | "behindThreads">) {
  const gt = useGT();
  const messages = useMessages();
  return count === 0 ? null : (
    <details>
      <summary className="cursor-pointer">
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} thread has newer messages there but is left as it is here.`,
            other: part`${{ count }} threads have newer messages there but are left as they are here.`,
          },
        )}`}
      </summary>
      <ul className="mt-1 space-y-0.5 select-text">
        {behindThreads.map((thread) => (
          <li
            key={thread.threadId}
          >{`${thread.title}: ${messages(BEHIND_REASONS[thread.reason])}`}</li>
        ))}
      </ul>
    </details>
  );
}

function TransferRow({
  environmentId,
  job,
}: {
  readonly environmentId: EnvironmentId;
  readonly job: HistoryTransferJob;
}) {
  const gt = useGT();
  const messages = useMessages();
  const cancel = useAtomCommand(historyCancel);
  const tasks = job.kind === "import" ? job.scheduledTasks : 0;
  const failed = job.failedThreadCount;
  const updated = job.kind === "import" ? job.updatedThreads : 0;
  const groups = job.kind === "import" ? job.updatedGroups : 0;
  const caughtUp = job.caughtUpThreads;
  return (
    <SettingsRow
      title={jobTitle(job, messages)}
      description={
        <span className="wrap-anywhere tabular-nums">
          {jobSummary(job, messages)} <span className="select-text font-mono">{job.path}</span>
        </span>
      }
      status={
        job.status === "running" ||
        tasks + failed + updated + groups + caughtUp + job.behindThreadCount === 0 ? undefined : (
          <div className="space-y-1">
            {caughtUp > 0 ? (
              <p>
                {gt`${plural(
                  { count: caughtUp },
                  {
                    one: part`${{ count: caughtUp }} thread already here was brought up to date.`,
                    other: part`${{ count: caughtUp }} threads already here were brought up to date.`,
                  },
                )}`}
              </p>
            ) : null}
            <BehindThreads {...job} />
            {updated > 0 ? (
              <p>
                {gt`${plural(
                  { count: updated },
                  {
                    one: part`${{ count: updated }} thread already here got its new group or settled status.`,
                    other: part`${{ count: updated }} threads already here got their new group or settled status.`,
                  },
                )}`}
              </p>
            ) : null}
            {groups > 0 ? (
              <p>
                {gt`${plural(
                  { count: groups },
                  {
                    one: part`Settings for ${{ count: groups }} thread group were brought over.`,
                    other: part`Settings for ${{ count: groups }} thread groups were brought over.`,
                  },
                )}`}
              </p>
            ) : null}
            {tasks > 0 ? (
              <p>
                {gt`${plural(
                  { count: tasks },
                  {
                    one: part`${{ count: tasks }} scheduled task was added, switched off.`,
                    other: part`${{ count: tasks }} scheduled tasks were added, switched off.`,
                  },
                )}`}
              </p>
            ) : null}
            {failed > 0 ? (
              <details>
                <summary className="cursor-pointer">
                  {gt`${plural(
                    { count: failed },
                    {
                      one: part`${{ count: failed }} thread could not be imported or updated.`,
                      other: part`${{ count: failed }} threads could not be imported or updated.`,
                    },
                  )}`}
                </summary>
                <ul className="mt-1 space-y-0.5 select-text">
                  {job.failedThreads.map((thread) => (
                    <li key={thread.threadId}>{`${thread.title}: ${thread.reason}`}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )
      }
      control={
        job.status === "running" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void cancel({ environmentId, input: {} })}
          >
            <T>Stop</T>
          </Button>
        ) : undefined
      }
    />
  );
}

function commandError(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

/** The folder is on the environment's disk, so only the desktop app on that machine can browse for it. */
function FolderField({
  environment,
  label,
  value,
  onChange,
  onPick,
  placeholder,
  disabled,
}: {
  readonly environment: EnvironmentPresentation;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onPick: (folder: string) => void;
  readonly placeholder?: string;
  readonly disabled: boolean;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const os = environment.serverConfig?.environment.platform.os;
  const canBrowse =
    window.desktopBridge !== undefined &&
    environment.environmentId === primaryEnvironmentId &&
    // A WSL backend cannot open the Windows path the picker returns.
    !(os === "linux" && isWindowsPlatform(navigator.platform));
  const browse = async () => {
    const folder = await readLocalApi()?.dialogs.pickFolder();
    if (folder) onPick(folder);
  };
  return (
    <div className="space-y-1.5 text-sm">
      <label htmlFor="history-transfer-folder">{label}</label>
      <div className="flex gap-2">
        <Input
          id="history-transfer-folder"
          required
          autoFocus
          spellCheck={false}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        {canBrowse ? (
          <Button variant="outline" disabled={disabled} onClick={() => void browse()}>
            <T>Browse…</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type Place = "folder" | "device";

function PlaceField({
  label,
  machine,
  device,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly machine: string;
  readonly device: string;
  readonly value: Place;
  readonly onChange: (value: Place) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const names = { folder: gt`A folder on ${{ machine }}`, device };
  return (
    <ChoiceField
      label={label}
      value={value}
      options={[
        { value: "folder", label: names.folder },
        { value: "device", label: names.device },
      ]}
      onChange={(next) => onChange(next as Place)}
      disabled={disabled}
    />
  );
}

/** Which machine's saved threads: every one's, each thread once, or only one machine's. */
function MachineField({
  environmentId,
  value,
  onChange,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const library = useEnvironmentQuery(
    threadBackupEnvironment.library({ environmentId, input: { limit: 1 } }),
  );
  return (
    <ChoiceField
      label={gt`Threads`}
      value={value}
      options={[
        { value: ALL_MACHINES, label: gt`From all machines` },
        ...(library.data?.machines ?? []).map((machine) => ({
          value: machine.environmentId,
          label: gt`From ${{ machine: machine.label }}`,
        })),
      ]}
      onChange={onChange}
      disabled={disabled}
    />
  );
}

function ChoiceField({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  return (
    <div className="space-y-1.5 text-sm">
      <span>{label}</span>
      <Select
        value={value}
        onValueChange={(next) => next !== null && onChange(next)}
        disabled={disabled}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue>{options.find((option) => option.value === value)?.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function FormError({ children }: { readonly children: ReactNode }) {
  return children ? (
    <p role="alert" className="wrap-anywhere text-destructive-foreground text-sm">
      {children}
    </p>
  ) : null;
}

function ExportForm({
  environment,
  device,
  onStarted,
}: {
  readonly environment: EnvironmentPresentation;
  /** The storage device the machine's backups go to, which can take an export too. */
  readonly device: string | null;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const { environmentId, label } = environment;
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const startExport = useAtomCommand(historyStartExport, { reportFailure: false });
  const [destination, setDestination] = useState(() => `~/${defaultExportName()}`);
  const [project, setProject] = useState<string>(ALL_PROJECTS);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState<Place>("folder");
  const toDevice = device !== null && place === "device";
  const start = async () => {
    if (toDevice) {
      onStarted();
      void runThreadBackupJob(
        "backup",
        environmentId,
        project === ALL_PROJECTS ? {} : { projectIds: [ProjectId.make(project)] },
      );
      return;
    }
    setPending(true);
    setError(null);
    const result = await startExport({
      environmentId,
      input: {
        destination,
        ...(project === ALL_PROJECTS ? {} : { projectIds: [ProjectId.make(project)] }),
      },
    });
    setPending(false);
    if (result._tag === "Success") onStarted();
    else setError(commandError(result, gt`An error occurred.`));
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Export threads</T>
        </DialogTitle>
        <DialogDescription>
          {toDevice ? (
            gt`They join the backups on the storage device, encrypted. Any machine that backs up there can open them.`
          ) : (
            <T>
              The folder is saved on the machine the threads are on. It holds your chats in full,
              including anything pasted into them, so keep it private.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {device === null ? null : (
          <PlaceField
            label={gt`Save to`}
            machine={label}
            device={device}
            value={place}
            onChange={setPlace}
            disabled={pending}
          />
        )}
        {toDevice ? null : (
          <FolderField
            environment={environment}
            label={gt`New folder`}
            value={destination}
            onChange={setDestination}
            onPick={(folder) =>
              setDestination(`${folder}${folder.includes("\\") ? "\\" : "/"}${defaultExportName()}`)
            }
            disabled={pending}
          />
        )}
        <div className="space-y-1.5 text-sm">
          <span>
            <T>Threads</T>
          </span>
          <Select
            value={project}
            onValueChange={(value) => setProject(value ?? ALL_PROJECTS)}
            disabled={pending}
          >
            <SelectTrigger aria-label={gt`Threads`}>
              <SelectValue>
                {projects.find((candidate) => candidate.id === project)?.title ?? gt`All projects`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL_PROJECTS}>
                <T>All projects</T>
              </SelectItem>
              {projects.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <FormError>{error}</FormError>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={pending || (!toDevice && destination.trim() === "")}>
          <T>Export</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ImportForm({
  environment,
  device,
  initialPlace = "folder",
  from,
  onStarted,
}: {
  readonly environment: EnvironmentPresentation;
  readonly device: string | null;
  readonly initialPlace?: Place;
  /** The machine whose saved threads to begin with. */
  readonly from?: EnvironmentId | undefined;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const { environmentId, label } = environment;
  const previewImport = useAtomCommand(historyPreviewImport, { reportFailure: false });
  const startImport = useAtomCommand(historyStartImport, { reportFailure: false });
  const previewRestore = useAtomCommand(threadBackupEnvironment.previewRestore, {
    reportFailure: false,
  });
  const startRestore = useAtomCommand(threadBackupEnvironment.restore, { reportFailure: false });
  const [place, setPlace] = useState<Place>(initialPlace);
  const [machine, setMachine] = useState<string>(from ?? ALL_MACHINES);
  const fromDevice = device !== null && place === "device";
  const selection = machine === ALL_MACHINES ? {} : { environmentId: machine as EnvironmentId };
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<HistoryImportPreview | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startOver = () => {
    setPreview(null);
    setOverwrite(false);
    setError(null);
  };
  const changeSource = (value: string) => {
    setSource(value);
    startOver();
  };
  const submit = async () => {
    setPending(true);
    setError(null);
    if (preview === null) {
      const result = fromDevice
        ? await previewRestore({ environmentId, input: selection })
        : await previewImport({ environmentId, input: { source } });
      if (result._tag === "Success") setPreview(result.value);
      else setError(commandError(result, gt`An error occurred.`));
    } else {
      const result = fromDevice
        ? await startRestore({ environmentId, input: { ...selection, mode: "merge" } })
        : await startImport({
            environmentId,
            input: { source, ...(overwrite ? { overwrite } : {}) },
          });
      if (result._tag === "Success") onStarted();
      else setError(commandError(result, gt`An error occurred.`));
    }
    setPending(false);
  };
  const count = preview?.newThreads ?? 0;
  const nothingNew =
    preview !== null &&
    count === 0 &&
    preview.scheduledTasks === 0 &&
    preview.updatedThreads + preview.updatedGroups + preview.caughtUpThreads === 0 &&
    !overwrite;
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Import threads</T>
        </DialogTitle>
        <DialogDescription>
          {fromDevice ? (
            gt`Adds saved threads this machine does not have, and brings the others up to date. Nothing is removed.`
          ) : (
            <T>
              Choose a folder on <Var>{label}</Var>: one that T3 Code exported, or a copy of another
              machine's userdata folder. The folder is only read.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {device === null ? null : (
          <PlaceField
            label={gt({ context: "where threads are imported from" })`From`}
            machine={label}
            device={device}
            value={place}
            onChange={(next) => {
              setPlace(next);
              startOver();
            }}
            disabled={pending}
          />
        )}
        {fromDevice ? (
          <MachineField
            environmentId={environmentId}
            value={machine}
            onChange={(next) => {
              setMachine(next);
              startOver();
            }}
            disabled={pending}
          />
        ) : (
          <FolderField
            environment={environment}
            label={gt`Folder`}
            value={source}
            placeholder="~/t3-history"
            onChange={changeSource}
            onPick={changeSource}
            disabled={pending}
          />
        )}
        {preview ? (
          <ImportPreview
            preview={preview}
            overwrite={overwrite}
            onOverwriteChange={setOverwrite}
            disabled={pending}
          />
        ) : null}
        <FormError>{error}</FormError>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          type="submit"
          disabled={pending || (!fromDevice && source.trim() === "") || nothingNew}
        >
          {preview === null
            ? pending
              ? gt`Checking…`
              : fromDevice
                ? gt`Check`
                : gt`Check folder`
            : count === 0 && !nothingNew
              ? gt`Import`
              : gt`${plural(
                  { count },
                  {
                    one: part`Import ${{ count }} thread`,
                    other: part`Import ${{ count }} threads`,
                  },
                )}`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ImportPreview({
  preview,
  overwrite,
  onOverwriteChange,
  disabled,
}: {
  readonly preview: HistoryImportPreview;
  readonly overwrite: boolean;
  readonly onOverwriteChange: (overwrite: boolean) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { newThreads, existingThreads, updatedThreads, updatedGroups, scheduledTasks, projects } =
    preview;
  return (
    <div className="space-y-3 text-sm">
      <p>
        {gt`${plural(
          { count: newThreads },
          {
            one: part`${{ count: newThreads }} new thread.`,
            other: part`${{ count: newThreads }} new threads.`,
          },
        )} ${{ existing: existingThreads }} already here.`}
      </p>
      {preview.caughtUpThreads > 0 ? (
        <p>
          {gt`${plural(
            { count: preview.caughtUpThreads },
            {
              one: part`${{ count: preview.caughtUpThreads }} thread already here will be brought up to date.`,
              other: part`${{ count: preview.caughtUpThreads }} threads already here will be brought up to date.`,
            },
          )}`}
        </p>
      ) : null}
      <BehindThreads {...preview} />
      {updatedThreads > 0 ? (
        <p>
          {gt`${plural(
            { count: updatedThreads },
            {
              one: part`${{ count: updatedThreads }} thread already here will get its new group or settled status.`,
              other: part`${{ count: updatedThreads }} threads already here will get their new group or settled status.`,
            },
          )}`}
        </p>
      ) : null}
      {updatedGroups > 0 ? (
        <p>
          {gt`${plural(
            { count: updatedGroups },
            {
              one: part`Settings for ${{ count: updatedGroups }} thread group will be brought over.`,
              other: part`Settings for ${{ count: updatedGroups }} thread groups will be brought over.`,
            },
          )}`}
        </p>
      ) : null}
      {preview.keptThreads + preview.keptGroups > 0 ? (
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            className="mt-0.5"
            checked={overwrite}
            disabled={disabled}
            onCheckedChange={(checked) => onOverwriteChange(checked === true)}
          />
          <span className="min-w-0 space-y-0.5">
            <span className="block font-medium">
              <T>Overwrite changes made here</T>
            </span>
            <span className="block text-muted-foreground text-xs">
              {gt`Groups or settled status differ here for threads: ${{ threads: preview.keptThreads }}. Thread groups with different settings: ${{ groups: preview.keptGroups }}. This does not add messages.`}
            </span>
          </span>
        </label>
      ) : null}
      <ul className="divide-y rounded-lg border">
        {projects
          .toSorted((left, right) => right.newThreads - left.newThreads)
          .map((project) => (
            <li key={project.sourceProjectId} className="space-y-0.5 px-3 py-2">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate font-medium">{project.title}</span>
                <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                  {gt`${{ count: project.newThreads }} new, ${{ existing: project.existingThreads }} here`}
                </span>
              </div>
              <p className="wrap-anywhere text-muted-foreground text-xs">
                {messages(MATCH_LABELS[project.match])}
                {": "}
                <span className="font-mono">
                  {project.targetWorkspaceRoot ?? project.workspaceRoot}
                </span>
              </p>
            </li>
          ))}
      </ul>
      {scheduledTasks > 0 ? (
        <p className="text-muted-foreground">
          {gt`${plural(
            { count: scheduledTasks },
            {
              one: part`${{ count: scheduledTasks }} scheduled task will be added, switched off.`,
              other: part`${{ count: scheduledTasks }} scheduled tasks will be added, switched off.`,
            },
          )}`}
        </p>
      ) : null}
      {preview.needsUpgrade ? (
        <p className="text-muted-foreground">
          <T>
            This history is from an older T3 Code. Its threads are converted in a temporary copy.
          </T>
        </p>
      ) : null}
    </div>
  );
}
