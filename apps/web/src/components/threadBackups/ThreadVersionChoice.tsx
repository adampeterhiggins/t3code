import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  messagesOnlyIn,
  type ThreadCopyExtra,
  type ThreadVersionChoice,
} from "@t3tools/client-runtime/state/thread-locations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { useThreadProjection, useThreadShell } from "~/state/entities";
import { useEnvironmentMachine } from "~/state/environments";
import { runThreadLocationAction, threadVersionChoiceAtom } from "~/state/threadLocations";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { DialogWindow } from "../DialogWindow";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";

const SHOWN_MESSAGES = 3;

export function ThreadVersionChoiceHost() {
  const choice = useAtomValue(threadVersionChoiceAtom);
  const set = useAtomSet(threadVersionChoiceAtom);
  if (choice === null) return null;
  const close = () => set(null);
  return (
    <DialogWindow key={`${choice.threadRef.threadId}:${choice.action.to}`} onWindowClosed={close}>
      <ThreadVersionChoiceDialog {...choice} onClose={close} />
    </DialogWindow>
  );
}

/** Asks which of two copies to keep, and says what the other one would lose. */
function ThreadVersionChoiceDialog(props: {
  readonly threadRef: ScopedThreadRef;
  readonly action: ThreadVersionChoice;
  readonly onClose: () => void;
}) {
  const { threadRef, action, onClose } = props;
  const gt = useGT();
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const labelOf = (id: EnvironmentId) => entries.get(id)?.target.label ?? id;
  const [from, to] = [labelOf(action.from), labelOf(action.to)];
  const copies = {
    from: useThreadProjection(scopeThreadRef(action.from, threadRef.threadId))?.projection,
    to: useThreadProjection(scopeThreadRef(action.to, threadRef.threadId))?.projection,
  };
  const only = (copy: typeof copies.from, other: typeof copies.from) =>
    copy && other ? messagesOnlyIn(copy, other) : null;
  const [picked, setPicked] = useState<"from" | "to" | "both">("both");
  const confirm = () => {
    onClose();
    void runThreadLocationAction(
      threadRef,
      // The copy that is kept is the one to read from.
      picked === "to" ? { ...action, from: action.to, to: action.from } : action,
      picked === "both" ? "copy" : "replace",
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>This thread was carried on in two places</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Keep one version on both machines, or keep both. A version that is replaced is backed
              up first, and stays under Earlier versions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            aria-label={gt`Version to keep`}
            value={picked}
            onValueChange={(value) => setPicked(value as typeof picked)}
          >
            <VersionOption
              value="from"
              picked={picked === "from"}
              threadRef={scopeThreadRef(action.from, threadRef.threadId)}
              label={from}
              loses={only(copies.to, copies.from)}
              losesOn={to}
            />
            <VersionOption
              value="to"
              picked={picked === "to"}
              threadRef={scopeThreadRef(action.to, threadRef.threadId)}
              label={to}
              loses={only(copies.from, copies.to)}
              losesOn={from}
            />
            <label className="flex items-start gap-2.5 text-sm">
              <Radio className="mt-0.5" value="both" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">
                  <T>Keep both</T>
                </span>
                <span className="text-muted-foreground text-xs">
                  {gt`Adds the version on ${{ from }} to ${{ to }} as a new thread. Nothing is replaced.`}
                </span>
              </span>
            </label>
          </RadioGroup>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            variant={picked === "both" ? "default" : "destructive-outline"}
            onClick={confirm}
          >
            {picked === "both"
              ? gt`Add to ${{ machine: to }}`
              : gt`Replace on ${{ machine: picked === "from" ? to : from }}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function VersionOption(props: {
  readonly value: "from" | "to";
  readonly picked: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  /** What the other copy has that this one does not. Null until both are read. */
  readonly loses: ThreadCopyExtra | null;
  readonly losesOn: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const thread = useThreadShell(props.threadRef);
  const machine = useEnvironmentMachine(props.threadRef.environmentId);
  const { loses, losesOn } = props;
  const count = loses?.messages.length ?? 0;
  const more = count - SHOWN_MESSAGES;
  return (
    <label className="flex items-start gap-2.5 text-sm">
      <Radio className="mt-0.5" value={props.value} />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-1.5 font-medium">
          <EnvironmentMachineIcon kind={machine} className="size-3.5 shrink-0" />
          <span className="truncate">{gt`Keep the one on ${{ machine: props.label }}`}</span>
          {thread ? (
            <span className="ms-auto shrink-0 font-normal text-muted-foreground text-xs tabular-nums">
              {formatCompactRelativeTime(thread.latestUserMessageAt ?? thread.updatedAt, messages)}
            </span>
          ) : null}
        </span>
        {props.picked ? (
          <span className="flex flex-col gap-1 rounded-md bg-muted/72 px-2.5 py-2 text-xs">
            <span className="text-warning-foreground">
              {loses === null
                ? gt`Reading both versions…`
                : loses.complete
                  ? gt`Replaced on ${{ machine: losesOn }}: ${plural(
                      { count },
                      { one: part`${{ count }} message`, other: part`${{ count }} messages` },
                    )}`
                  : gt`Replaced on ${{ machine: losesOn }}: ${{ count }} messages or more`}
            </span>
            {loses?.messages.slice(0, SHOWN_MESSAGES).map(({ id, by, text }) => (
              <span key={id} className="truncate text-muted-foreground">
                {by === "user" ? gt`You: ${{ text }}` : gt`Agent: ${{ text }}`}
              </span>
            ))}
            {more > 0 ? (
              <span className="text-muted-foreground">{gt`and ${{ more }} more`}</span>
            ) : null}
          </span>
        ) : null}
      </span>
    </label>
  );
}
