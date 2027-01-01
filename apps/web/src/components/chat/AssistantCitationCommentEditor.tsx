import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { ChevronDownIcon } from "lucide-react";
import {
  use,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { TextFieldSpeechControls } from "~/speech/useTextFieldSpeech";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { readLocalApi } from "~/localApi";
import { useThreadShell } from "~/state/entities";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { VoiceInputPersistentDraft } from "~/speech/useEnvironmentSpeechInput";

import { ComposerContextActionsContext } from "../composerContextActions";
import { Button } from "../ui/button";
import { assistantCitationCommentChanged } from "./assistantCitationCommentDismissal";
import { Group, GroupSeparator } from "../ui/group";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  CITATION_DESTINATION_HERE,
  type CitationDestination,
  type CitationDestinationAction,
} from "./citationDestination";
import { CitationDestinationPicker } from "./CitationDestinationPicker";
import { composerFloatingLayerProps } from "./composerEventScope";

const SubmitChoiceSchema = Schema.Literals(["send", "save"]);
type SubmitChoice = typeof SubmitChoiceSchema.Type;
const SUBMIT_CHOICE_STORAGE_KEY = "t3code:citation-comment-submit:v1";

function submitChoices(resolve: MessageResolver): SubmitChoices {
  return {
    send: {
      label: resolve(msg({ context: "verb, sends the quote" })`Send`),
      description: resolve(msg("Send this quote now, apart from the composer")),
    },
    save: {
      label: resolve(msg({ context: "verb, saves the comment" })`Save`),
      description: resolve(msg("Keep writing in the composer")),
    },
  };
}

function saveDraftChoice(resolve: MessageResolver): DraftChoice {
  return {
    label: resolve(msg("Save as draft")),
    description: resolve(msg("Keep the message in this thread to send later")),
  };
}

// While a turn runs, sending follows the composer's follow-up setting, which may queue.
function queueSubmitChoice(resolve: MessageResolver) {
  return {
    label: resolve(msg("Add to queue")),
    description: resolve(msg("Queue this quote for after this turn, apart from the composer")),
  };
}

type SubmitChoices = Record<
  SubmitChoice,
  { label: string; description: string; contextMenuLabel?: string }
>;
type DraftChoice = { label: string; description: string };

export interface CitationCommentInputHandle {
  focus: () => void;
  readSelection?: () => { start: number; end: number };
}

/**
 * The comment's text field. The composer supplies its own editor, so a comment reads chips,
 * links, and pasted context exactly as the prompt does.
 */
export interface CitationCommentInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter, with or without Command/Ctrl but not Shift. False leaves it to the field. */
  onEnter: (event: KeyboardEvent) => boolean;
  inputRef: RefObject<CitationCommentInputHandle | null>;
  ariaLabel: string;
  ariaDescription: string;
  invalid: boolean;
  readOnly?: boolean;
  placeholder: string;
}

/** Lets the panel send the citation to another thread instead of the composer it sits in. */
export interface AssistantCitationDestinations {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  /** A new thread starts in this project with this model until the reader picks others. */
  projectId: ProjectId;
  modelSelection: ModelSelection;
  followUpBehavior: "queue" | "steer";
  onSubmit: (
    destination: Exclude<CitationDestination, { kind: "here" }>,
    action: CitationDestinationAction,
    comment: string,
  ) => boolean;
}

function elsewhereChoices(
  destination: Exclude<CitationDestination, { kind: "here" }>,
  queues: boolean,
  resolve: MessageResolver,
): { choices: SubmitChoices; draft: DraftChoice | null } {
  const save = resolve(msg({ context: "verb, saves the comment" })`Save`);
  if (destination.kind === "new-thread") {
    return {
      choices: {
        send: {
          label: resolve(msg("Start thread")),
          description: resolve(msg("Start a new thread with this quote")),
        },
        save: {
          label: save,
          description: resolve(msg("Open a new thread with this quote in its composer")),
          contextMenuLabel: resolve(msg("Save to a new thread")),
        },
      },
      draft: null,
    };
  }
  if (destination.kind === "new-tab") {
    return {
      choices: {
        send: {
          label: resolve(msg("Start tab")),
          description: resolve(msg`Start a new tab in ${{ title: destination.title }}`),
        },
        save: {
          label: save,
          description: resolve(msg("Open a new tab with this quote in its composer")),
          contextMenuLabel: resolve(msg("Save to a new tab")),
        },
      },
      draft: null,
    };
  }
  const title = destination.title || resolve(msg("that thread"));
  return {
    choices: {
      send: queues
        ? {
            label: resolve(msg("Add to queue")),
            description: resolve(msg`Send to ${{ title }} after its current turn`),
          }
        : {
            label: resolve(msg({ context: "verb, sends the quote" })`Send`),
            description: resolve(msg`Send this quote to ${{ title }} now`),
          },
      save: {
        label: save,
        description: resolve(msg`Add it to ${{ title }}''s composer to keep writing there`),
        contextMenuLabel: resolve(msg("Save to its composer")),
      },
    },
    draft: {
      label: resolve(msg("Save as draft")),
      description: resolve(msg`Keep the message in ${{ title }} to send later`),
    },
  };
}

/** Lets the popover settle the editor's draft when the popover itself is dismissed. */
export type AssistantCitationCommentEditorHandle = {
  /** False when nothing is being dictated; otherwise `settle` gets the comment once it is transcribed. */
  finish: (settle: (comment: string) => void) => boolean;
  /** Cancels any active dictation when the popover itself is dismissed via Escape. */
  cancelDictation: () => void;
  /** True when the comment has unsaved changes, after asking whether to discard them. */
  confirmDiscard: () => boolean;
};

export type AssistantCitationSpeechTarget = {
  readonly ownerKey: string;
  readonly label?: string | null | undefined;
  readonly persistentDraft?: VoiceInputPersistentDraft | undefined;
};

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  renderInput,
  onVoiceSetupOpenChange,
  speechTarget,
  onSubmit,
  onSubmitAndSend,
  onSubmitAndSaveDraft,
  submitAndSendQueues = false,
  onCancel,
  onDraftChange,
  destinations,
  editorRef,
}: {
  citation: AssistantCitation;
  inputRef: RefObject<CitationCommentInputHandle | null>;
  renderInput: (props: CitationCommentInputProps) => ReactNode;
  speechTarget?: AssistantCitationSpeechTarget | undefined;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  /** Saves the comment into the prompt, then keeps the whole message as a thread draft. */
  onSubmitAndSaveDraft?: (comment: string) => boolean;
  submitAndSendQueues?: boolean;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
  onVoiceSetupOpenChange?: (open: boolean) => void;
  destinations?: AssistantCitationDestinations | undefined;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [comment, setComment] = useState(citation.comment ?? "");
  const [choice, setChoice] = useLocalStorage(
    SUBMIT_CHOICE_STORAGE_KEY,
    "send",
    SubmitChoiceSchema,
  );
  // Always starts here, so a cite never lands in another thread without the reader choosing it.
  const [destination, setDestination] = useState<CitationDestination>(CITATION_DESTINATION_HERE);
  const elsewhere = destinations && destination.kind !== "here" ? destination : null;
  const targetThread = useThreadShell(
    destinations && elsewhere?.kind === "thread"
      ? scopeThreadRef(destinations.environmentId, elsewhere.threadId)
      : null,
  );
  const elsewhereQueues =
    destinations?.followUpBehavior === "queue" && threadRuntimeIsActive(targetThread?.runtime);
  const elsewhereMenu = elsewhere ? elsewhereChoices(elsewhere, elsewhereQueues, m) : null;
  // Without a send path the button only saves, so Enter must too.
  const enterChoice: SubmitChoice = onSubmitAndSend || elsewhere ? choice : "save";
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount state so a queued dictation callback does not dispatch into an editor that already closed during a thread switch
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { environmentId, projectId } = use(ComposerContextActionsContext);
  const updateComment = (text: string) => {
    setComment(text);
    onDraftChange?.(text);
  };
  const ownerKey =
    speechTarget?.ownerKey ??
    JSON.stringify([
      "citation",
      environmentId,
      citation.threadId,
      citation.messageId,
      citation.start,
      citation.end,
    ]);
  const recording = useEnvironmentSpeechInput({
    environmentId: environmentId ?? citation.environmentId,
    projectId,
    ownerKey,
    label: speechTarget?.label,
    persistentDraft: speechTarget?.persistentDraft,
    readDraft: () => ({
      text: comment,
      selection: inputRef.current?.readSelection?.() ?? {
        start: comment.length,
        end: comment.length,
      },
    }),
    commitDraft: (text) => {
      updateComment(text);
      if (confirmingDiscard) keepEditingRef.current?.focus();
      else inputRef.current?.focus();
    },
  });
  const speech = { ...recording, ownerKey, shortcutLabel: null };
  const setupOpen = speech.setup.open;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the citation popover open while voice setup owns focus
  useEffect(() => {
    onVoiceSetupOpenChange?.(setupOpen);
    return () => onVoiceSetupOpenChange?.(false);
  }, [onVoiceSetupOpenChange, setupOpen]);
  const confirmDiscard = () => {
    if (!assistantCitationCommentChanged(comment, citation.comment)) return false;
    flushSync(() => setConfirmingDiscard(true));
    keepEditingRef.current?.focus();
    return true;
  };
  const discard = () => {
    speech.cancel();
    onCancel();
  };
  const cancel = () => {
    if (!confirmDiscard()) discard();
  };
  // The textarea keeps its caret and selection while blurred, so focusing it resumes exactly there.
  const keepEditing = () => {
    flushSync(() => setConfirmingDiscard(false));
    inputRef.current?.focus();
  };
  useImperativeHandle(editorRef, () => ({
    finish: (settle) => {
      if (!speech.blocksSubmission || speech.preparing) return false;
      speech.submitAfterDictation((text) => {
        if (mountedRef.current) settle(text);
      });
      return true;
    },
    cancelDictation: () => speech.cancel(),
    confirmDiscard,
  }));
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const submitElsewhere = (action: CitationDestinationAction, text = comment) => {
    if (text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH && elsewhere)
      destinations?.onSubmit(elsewhere, action, text);
  };
  const submit = () =>
    speech.submitAfterDictation((text) => {
      if (!mountedRef.current) return;
      if (elsewhere) return submitElsewhere("save", text);
      if (text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) onSubmit(text);
    });
  const submitAndSend = () =>
    speech.submitAfterDictation((text) => {
      if (!mountedRef.current) return;
      if (elsewhere) return submitElsewhere("send", text);
      if (text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) (onSubmitAndSend ?? onSubmit)(text);
    });
  const runChoice = (next: SubmitChoice) => (next === "send" ? submitAndSend() : submit());
  const sendVerb = elsewhere
    ? (elsewhereMenu?.choices.send.label.toLowerCase() ?? "send")
    : submitAndSendQueues
      ? "queue"
      : "send";
  const saveDraft = elsewhere
    ? elsewhereMenu?.draft
      ? () => speech.submitAfterDictation((text) => submitElsewhere("draft", text))
      : undefined
    : onSubmitAndSaveDraft
      ? () =>
          speech.submitAfterDictation((text) => {
            if (text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) onSubmitAndSaveDraft(text);
          })
      : undefined;

  return (
    <div
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        // The destination picker portals out of this panel; its keys, Escape included, are its own.
        if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
            return;
          }
          if (confirmingDiscard) keepEditing();
          else if (speech.state.phase !== "idle") speech.cancel();
          else cancel();
        }
      }}
    >
      {destinations ? (
        <div className="-ms-2 mb-1 flex min-w-0">
          <CitationDestinationPicker
            environmentId={destinations.environmentId}
            currentThreadId={destinations.threadId}
            defaultProjectId={destinations.projectId}
            defaultModelSelection={destinations.modelSelection}
            destination={destination}
            onChange={setDestination}
            onModelPicked={() => inputRef.current?.focus()}
          />
        </div>
      ) : null}
      {renderInput({
        value: comment,
        readOnly: speech.freezesEditor,
        onChange: (next) => {
          setConfirmingDiscard(false);
          updateComment(next);
        },
        onEnter: (event) => {
          if (confirmingDiscard) return true;
          if (event.isComposing || event.keyCode === 229 || event.altKey) return false;
          if (event.repeat) return true;
          // Enter does what the button shows; the modifier does the other choice.
          const alternate = event.metaKey || event.ctrlKey;
          runChoice(alternate ? (enterChoice === "send" ? "save" : "send") : enterChoice);
          return true;
        },
        inputRef,
        ariaLabel: gt`Comment on selected text`,
        ariaDescription:
          enterChoice === "send"
            ? gt`Enter to save and ${{ action: sendVerb }}; Command/Ctrl+Enter to save the citation comment; Shift+Enter for a new line.`
            : gt`Enter to save the citation comment; Command/Ctrl+Enter to save and ${{ action: sendVerb }}; Shift+Enter for a new line.`,
        invalid: commentTooLong,
        placeholder: gt`Add an optional comment...`,
      })}
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          <T>
            Comments can contain up to{" "}
            <Var>{ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString(locale)}</Var> characters.
          </T>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        {confirmingDiscard ? (
          <p role="status" className="me-auto text-xs text-muted-foreground">
            <T>Discard your comment?</T>
          </p>
        ) : null}
        <div
          className={
            speech.state.phase === "idle"
              ? "me-auto flex min-w-0"
              : "flex basis-full flex-wrap gap-2 *:min-w-0 *:grow **:data-[slot=voice-input-pill]:w-full"
          }
        >
          <TextFieldSpeechControls speech={speech} />
        </div>
        {confirmingDiscard ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="destructive-outline" size="xs" onClick={discard}>
              <T>Discard</T>
            </Button>
            <Button ref={keepEditingRef} size="xs" onClick={keepEditing}>
              <T>Keep editing</T>
            </Button>
          </div>
        ) : (
          <>
            <Button
              variant="ghost-muted"
              size="xs"
              // Escape cancels; keep Tab from the comment on Save so Enter cannot discard a new citation.
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              <T>Cancel</T>
            </Button>
            {onSubmitAndSend || elsewhereMenu ? (
              <SubmitChoiceButton
                disabled={speech.preparing || (commentTooLong && !speech.blocksSubmission)}
                choices={
                  elsewhereMenu?.choices ??
                  (submitAndSendQueues
                    ? { ...submitChoices(m), send: queueSubmitChoice(m) }
                    : submitChoices(m))
                }
                draftChoice={elsewhereMenu ? elsewhereMenu.draft : saveDraftChoice(m)}
                choice={choice}
                onRun={(next) => {
                  setChoice(next);
                  runChoice(next);
                }}
                {...(saveDraft ? { onSaveDraft: saveDraft } : {})}
              />
            ) : (
              <SharedTooltipTrigger
                disabled={commentTooLong}
                label={gt`Save to composer`}
                side="bottom"
                render={
                  <Button
                    size="xs"
                    disabled={speech.preparing || (commentTooLong && !speech.blocksSubmission)}
                    onPointerDown={(event) => event.preventDefault()}
                    data-citation-save=""
                    onClick={submit}
                  />
                }
              >
                {commentTooLong
                  ? gt`Shorten comment`
                  : gt({ context: "verb, saves the comment" })`Save`}
              </SharedTooltipTrigger>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Mirrors the pull request comment form: the last way the reader finished a comment, with the
 * other a click away. Picking from the menu does it and makes it the default next time.
 */
function SubmitChoiceButton(props: {
  disabled: boolean;
  choices: SubmitChoices;
  draftChoice: DraftChoice | null;
  choice: SubmitChoice;
  onRun: (choice: SubmitChoice) => void;
  /** A one-off: saving as a draft is never remembered as the button's default. */
  onSaveDraft?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { choices } = props;
  const draftChoice = props.onSaveDraft ? props.draftChoice : null;
  const openContextMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api || props.disabled) return;
    const selected = await api.contextMenu.show(
      [
        {
          id: "send",
          label: choices.send.label,
          icon: choices.send.label === queueSubmitChoice(m).label ? "list-plus" : "arrow-up",
        },
        {
          id: "save",
          label: choices.save.contextMenuLabel ?? gt`Save to composer`,
          icon: "check",
        },
        ...(draftChoice ? [{ id: "draft", label: draftChoice.label, icon: "file-text" }] : []),
      ],
      { x: event.clientX, y: event.clientY },
    );
    if (selected === "send" || selected === "save") props.onRun(selected);
    else if (selected === "draft") props.onSaveDraft?.();
  };
  return (
    <Group onContextMenu={(event) => void openContextMenu(event)}>
      <Button
        size="xs"
        disabled={props.disabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => props.onRun(props.choice)}
      >
        {props.disabled ? gt`Shorten comment` : choices[props.choice].label}
      </Button>
      <GroupSeparator />
      <Menu>
        <MenuTrigger
          disabled={props.disabled}
          render={<Button size="icon-xs" aria-label={gt`More ways to finish the comment`} />}
        >
          <ChevronDownIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup {...composerFloatingLayerProps} align="end">
          {(["send", "save"] as const).map((option) => (
            <MenuItem key={option} onClick={() => props.onRun(option)}>
              <span className="flex min-w-0 flex-col py-0.5">
                <MenuItemLabel>{choices[option].label}</MenuItemLabel>
                <span className="truncate text-xs text-muted-foreground">
                  {choices[option].description}
                </span>
              </span>
            </MenuItem>
          ))}
          {draftChoice ? (
            <MenuItem onClick={props.onSaveDraft}>
              <span className="flex min-w-0 flex-col py-0.5">
                <MenuItemLabel>{draftChoice.label}</MenuItemLabel>
                <span className="truncate text-xs text-muted-foreground">
                  {draftChoice.description}
                </span>
              </span>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    </Group>
  );
}
