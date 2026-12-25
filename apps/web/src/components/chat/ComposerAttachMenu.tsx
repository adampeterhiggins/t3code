import {
  ComposerIntegrationAttachMenuItems,
  type ComposerIntegrationPicker,
  isComposerIntegrationPicker,
  openComposerIntegrationPicker,
} from "./composerIntegrationPickers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  CpuIcon,
  KeyRoundIcon,
  FolderGit2Icon,
  FolderIcon,
  LaptopIcon,
  MessageSquareIcon,
  PaperclipIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { memo } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useComposerMenuProps } from "./composerEventScope";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { openPullRequestAttachPicker } from "./PullRequestAttachPicker";
import { openCheckoutAttachPicker } from "./CheckoutAttachPicker";
import { openRepositoryAttachPicker } from "./RepositoryAttachPicker";
import { openThreadAttachPicker } from "./ThreadAttachPicker";

/** Every attach source other than files, each opened as a picker against a thread's draft. */
export type ComposerAttachPicker =
  | ComposerIntegrationPicker
  | "thread"
  | "pull-request"
  | "checkout"
  | "repository";

export function openComposerAttachPicker(
  picker: ComposerAttachPicker,
  threadRef: ScopedThreadRef,
): void {
  if (isComposerIntegrationPicker(picker)) return openComposerIntegrationPicker(picker, threadRef);
  switch (picker) {
    case "thread":
      return openThreadAttachPicker(threadRef);
    case "pull-request":
      return openPullRequestAttachPicker(threadRef);
    case "checkout":
      return openCheckoutAttachPicker(threadRef);
    case "repository":
      return openRepositoryAttachPicker(threadRef);
  }
}

/**
 * The composer's attach button: files, thread summaries, issues, Notion pages, Granola notes, Slack
 * and Discord messages, pull requests, repositories, and models.
 */
export const ComposerAttachMenu = memo(function ComposerAttachMenu(props: {
  environmentId: EnvironmentId;
  /** Whether the thread's project can list pull requests to attach. */
  pullRequestsAvailable: boolean;
  /** Whether the thread's project is a GitHub repository whose issues can be attached. */
  githubIssuesAvailable: boolean;
  /** Whether this environment has a project root or worktree to attach. */
  checkoutsAvailable: boolean;
  onAttachFiles: () => void;
  onAddSecret?: (() => void) | undefined;
  onPickFolder?: (() => void) | undefined;
  onPick: (picker: ComposerAttachPicker) => void;
  /** Fork: opens the model picker to insert a model chip; absent where chips can't be edited. */
  onPickModel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const composerMenuProps = useComposerMenuProps();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={gt({ context: "verb, attach to message" })`Attach`}
          />
        }
      >
        {/* The clip's weight sits in its upper loop; 1px down reads as centered on the row. */}
        <PaperclipIcon className="translate-y-px" />
      </MenuTrigger>
      <MenuPopup side="top" align="end" {...composerMenuProps}>
        <MenuItem onClick={props.onAttachFiles}>
          <PaperclipIcon />
          <T>Files and images</T>
        </MenuItem>
        {props.onPickFolder ? (
          <MenuItem onClick={props.onPickFolder}>
            <FolderIcon />
            <T context="attach menu item, opens a folder picker">Folder…</T>
          </MenuItem>
        ) : null}
        {props.onAddSecret ? (
          <MenuItem onClick={props.onAddSecret}>
            <KeyRoundIcon />
            <T context="attach menu item, opens a dialog to add an API key or password to the message">
              Secret…
            </T>
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => props.onPick("thread")}>
          <MessageSquareIcon />
          <T context="attach source: a chat thread">Thread</T>
        </MenuItem>
        <ComposerIntegrationAttachMenuItems
          environmentId={props.environmentId}
          githubIssuesAvailable={props.githubIssuesAvailable}
          onPick={props.onPick}
        />
        {props.pullRequestsAvailable ? (
          <MenuItem onClick={() => props.onPick("pull-request")}>
            <PullRequestGlyph.pullRequest />
            <T>Pull request</T>
          </MenuItem>
        ) : null}
        {props.checkoutsAvailable ? (
          <MenuItem onClick={() => props.onPick("checkout")}>
            <LaptopIcon />
            <T context="attach source: a local git checkout">Checkout</T>
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => props.onPick("repository")}>
          <FolderGit2Icon />
          <T>Repository</T>
        </MenuItem>
        {props.onPickModel ? (
          <MenuItem onClick={props.onPickModel}>
            <CpuIcon />
            <T context="attach source: an AI model">Model</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
