import {
  threadBackupHereLabel,
  threadRestoreChoice,
} from "@t3tools/client-runtime/state/thread-backups";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupMachine, ThreadBackupThread } from "@t3tools/contracts/threadBackup";
import type { ThreadBackupDeletePreview } from "@t3tools/contracts/threadBackupTools";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { useDeferredValue, useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatBytes } from "~/lib/formatBytes";
import { useEnvironmentQuery } from "~/state/query";
import {
  readOffersBackupDeletePreview,
  threadBackupEnvironment,
  threadVersionsDialog,
} from "~/state/threadBackups";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button, InlineButton } from "../ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { beginThreadRestore, RestoreThreadDialog, type ThreadToRestore } from "./RestoreThread";

const ALL_MACHINES = "all";
const PAGE = 50;
/** As many as one request returns. Searching finds the rest. */
const MAX_LISTED = 200;

/** Every thread a storage device holds, once each, to get back or to open on this machine. */
export function SavedThreadsDialog({
  environmentId,
  onRestoreAll,
}: {
  readonly environmentId: EnvironmentId;
  readonly onRestoreAll: (from: EnvironmentId | undefined) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [machine, setMachine] = useState<string>(ALL_MACHINES);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [asking, setAsking] = useState<ThreadToRestore | null>(null);
  const wanted = useDeferredValue(search.trim());
  const from = machine === ALL_MACHINES ? undefined : (machine as EnvironmentId);
  const library = useEnvironmentQuery(
    threadBackupEnvironment.library({
      environmentId,
      input: {
        limit,
        ...(from === undefined ? {} : { environmentId: from }),
        ...(wanted === "" ? {} : { search: wanted }),
      },
    }),
    messages,
  );
  const machines = library.data?.machines ?? [];
  const chosen = machines.find((candidate) => candidate.environmentId === machine);
  const threads = library.data?.threads ?? [];
  const total = library.data?.total ?? 0;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Saved threads</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Backups from all your machines, and threads that live on the storage device. Each thread
            is listed once.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex gap-2">
          <Input
            type="search"
            value={search}
            placeholder={gt`Search threads`}
            aria-label={gt`Search threads`}
            autoFocus
            onChange={(event) => {
              setSearch(event.target.value);
              setLimit(PAGE);
            }}
          />
          <Select
            value={machine}
            onValueChange={(next) => {
              if (next === null) return;
              setMachine(next);
              setLimit(PAGE);
            }}
          >
            <SelectTrigger className="w-auto shrink-0" aria-label={gt`Machine`}>
              <SelectValue>{chosen?.label ?? gt`All machines`}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value={ALL_MACHINES}>
                <T>All machines</T>
              </SelectItem>
              {machines.map((candidate) => (
                <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                  {candidate.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {library.data === null ? (
          library.error === null ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <T>Looking for threads…</T>
            </p>
          ) : (
            <p role="alert" className="text-destructive-foreground text-sm">
              {library.error}
            </p>
          )
        ) : threads.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {wanted === "" ? <T>Nothing is saved there yet.</T> : <T>No threads match.</T>}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {threads.map((thread) => (
              <SavedThreadRow
                key={thread.threadId}
                environmentId={environmentId}
                machine={
                  machines.find((candidate) => candidate.environmentId === thread.environmentId) ??
                  null
                }
                thread={thread}
                onAsk={setAsking}
              />
            ))}
          </ul>
        )}
        {total > threads.length ? (
          <div className="flex items-center gap-3 text-muted-foreground text-xs">
            <span className="tabular-nums">
              {gt`${{ shown: threads.length }} of ${{ total }} threads.`}
            </span>
            {limit < MAX_LISTED ? (
              <InlineButton onClick={() => setLimit(Math.min(limit + PAGE, MAX_LISTED))}>
                <T>Show more</T>
              </InlineButton>
            ) : (
              <T>Search to find the rest.</T>
            )}
          </div>
        ) : null}
        {chosen === undefined || chosen.own ? null : (
          <DeleteMachineBackups
            environmentId={environmentId}
            machine={chosen}
            onDeleted={() => setMachine(ALL_MACHINES)}
          />
        )}
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="outline"
          className="me-auto"
          disabled={total === 0}
          onClick={() => onRestoreAll(from)}
        >
          {chosen === undefined
            ? gt`Restore all…`
            : gt`Restore all from ${{ machine: chosen.label }}…`}
        </Button>
        <DialogClose render={<Button />}>
          <T>Done</T>
        </DialogClose>
      </DialogFooter>
      <RestoreThreadDialog thread={asking} onClose={() => setAsking(null)} />
    </>
  );
}

function SavedThreadRow({
  environmentId,
  machine,
  thread,
  onAsk,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: ThreadBackupMachine | null;
  readonly thread: ThreadBackupThread;
  readonly onAsk: (thread: ThreadToRestore) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const choice = threadRestoreChoice(thread);
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm" dir="auto">
          {thread.title}
        </p>
        <p className="truncate text-muted-foreground text-xs tabular-nums">
          {[
            thread.projectTitle,
            thread.stored ? null : machine?.label,
            new Date(thread.updatedAt).toLocaleDateString(locale, { dateStyle: "medium" }),
            formatBytes(thread.bytes),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="text-muted-foreground text-xs">
          {threadBackupHereLabel(thread.here, messages)}
        </p>
      </div>
      {thread.versions > 1 ? (
        <InlineButton
          tone="muted"
          className="shrink-0"
          onClick={() => threadVersionsDialog.open({ environmentId, threadId: thread.threadId })}
        >
          {gt`${plural(
            { count: thread.versions },
            {
              one: part`${{ count: thread.versions }} version`,
              other: part`${{ count: thread.versions }} versions`,
            },
          )}`}
        </InlineButton>
      ) : null}
      {thread.here === "same" ? null : (
        <Button
          variant="outline"
          size="xs"
          onClick={() =>
            beginThreadRestore(
              { environmentId, threadId: thread.threadId, title: thread.title, choice },
              onAsk,
            )
          }
        >
          {choice === "bring-back"
            ? gt`Move here`
            : choice === "catch-up"
              ? gt`Bring up to date`
              : choice === "choose"
                ? gt`Restore…`
                : gt`Restore`}
        </Button>
      )}
    </li>
  );
}

/** What is known about other copies: still being looked up, not known, or what was found. */
type OtherCopies =
  | { readonly status: "checking" }
  | { readonly status: "not-offered" }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "checked"; readonly preview: ThreadBackupDeletePreview };

/** For a machine that is gone. Its backups stay until someone says otherwise. */
function DeleteMachineBackups({
  environmentId,
  machine,
  onDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: ThreadBackupMachine;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const look = useAtomCommand(threadBackupEnvironment.previewDelete, { reportFailure: false });
  const remove = useAtomCommand(threadBackupEnvironment.deleteMachine, { reportFailure: false });
  const [asking, setAsking] = useState<OtherCopies | null>(null);
  const [busy, setBusy] = useState(false);
  const input = { environmentId: machine.environmentId };
  const ask = async () => {
    if (!readOffersBackupDeletePreview(environmentId)) return setAsking({ status: "not-offered" });
    const opened: OtherCopies = { status: "checking" };
    setAsking(opened);
    const result = await look({ environmentId, input });
    const found: OtherCopies =
      result._tag === "Success"
        ? { status: "checked", preview: result.value }
        : { status: "failed", reason: atomCommandFailureMessage(result, messages) };
    // Closed or asked again since, this answer is for a question that is gone.
    setAsking((current) => (current === opened ? found : current));
  };
  const run = async () => {
    const preview = asking?.status === "checked" ? asking.preview : null;
    setAsking(null);
    setBusy(true);
    const result = await remove({
      environmentId,
      input: preview === null ? input : { ...input, previewId: preview.id },
    });
    setBusy(false);
    if (result._tag === "Success") return onDeleted();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not delete the backups`,
        description: atomCommandFailureMessage(result, messages),
      }),
    );
  };
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
      <p className="min-w-0 text-muted-foreground text-xs tabular-nums">
        {gt`Last backup of ${{ machine: machine.label }}: ${{
          date: new Date(machine.lastBackupAt).toLocaleDateString(locale, { dateStyle: "medium" }),
        }}. ${{ size: formatBytes(machine.bytes) }}.`}
      </p>
      <Button variant="destructive-outline" size="xs" disabled={busy} onClick={() => void ask()}>
        <T>Delete…</T>
      </Button>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>
              {gt`Delete the backups of ${{ machine: machine.label }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Threads that are on none of your machines are gone for good.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {asking === null ? null : <OnlyCopies copies={asking} />}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={asking?.status === "checking"}
              onClick={() => void run()}
            >
              <T context="verb, delete the backups">Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

/** Says something only while it is looking, could not look, or found threads without another copy. */
function OnlyCopies({ copies }: { readonly copies: OtherCopies }) {
  const gt = useGT();
  if (copies.status === "not-offered") return null;
  if (copies.status === "checking") {
    return (
      <p role="status" className="flex items-center gap-2 px-6 pb-6 text-muted-foreground text-sm">
        <Spinner size="sm" />
        <T>Checking for threads without another copy…</T>
      </p>
    );
  }
  if (copies.status === "failed") {
    return (
      <div className="px-6 pb-6">
        <Alert variant="warning">
          <AlertTitle>
            <T>Could not check for threads without another copy</T>
          </AlertTitle>
          <AlertDescription>{copies.reason}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const { onlyCopies, onlyCopyCount: count } = copies.preview;
  if (count === 0) return null;
  const more = count - onlyCopies.length;
  return (
    <div className="flex min-h-0 flex-col gap-3 px-6 pb-6">
      <Alert variant="warning" className="shrink-0">
        <AlertTitle>
          {gt`${plural(
            { count },
            {
              one: part`No other copy of ${{ count }} thread was found`,
              other: part`No other copy of ${{ count }} threads was found`,
            },
          )}`}
        </AlertTitle>
        <AlertDescription>
          <T>
            Only this machine and the other backups were checked. Your other machines may still have
            a copy.
          </T>
        </AlertDescription>
      </Alert>
      <ul className="max-h-48 min-h-0 divide-y overflow-y-auto overscroll-contain rounded-lg border text-sm">
        {onlyCopies.map(({ threadId, title }) => (
          <li key={threadId} className="truncate px-3 py-1.5" dir="auto">
            {title}
          </li>
        ))}
        {more > 0 ? (
          <li className="px-3 py-1.5 text-muted-foreground tabular-nums">
            {gt`${{ count: more }} more`}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
