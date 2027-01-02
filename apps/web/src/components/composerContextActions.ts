import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ModelContextRecord,
  UnreadLinkContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, type MouseEvent } from "react";

export interface ComposerContextActions {
  environmentId: EnvironmentId | null;
  /** The thread the composer writes to. */
  threadRef: ScopedThreadRef | null;
  cwd?: string | undefined;
  projectId?: ProjectId | undefined;
  expandImage: (imageId: string) => void;
  expandVideo: (fileId: string) => void;
  openFile: (fileId: string) => void;
  retryFileUpload?: (fileId: string) => void;
  openMention: (path: string) => void;
  openLink: (event: MouseEvent<HTMLElement>, url: string) => void;
  retryUnreadLink: (record: UnreadLinkContextRecord) => void;
  keepUnreadLinkAsText: (record: UnreadLinkContextRecord) => void;
  updateModelChip: (record: ModelContextRecord) => void;
  openPullRequest: (event: MouseEvent<HTMLElement>, url: string) => void;
}

export const ComposerContextActionsContext = createContext<ComposerContextActions>({
  environmentId: null,
  threadRef: null,
  expandImage: () => {},
  expandVideo: () => {},
  openFile: () => {},
  openMention: () => {},
  openPullRequest: () => {},
  openLink: () => {},
  retryUnreadLink: () => {},
  keepUnreadLinkAsText: () => {},
  updateModelChip: () => {},
});
