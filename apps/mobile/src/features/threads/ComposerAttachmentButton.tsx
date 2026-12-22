import type { Msg } from "gt-react-native";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useComposerCamera } from "./ComposerCamera";

const MEDIA_MENU_ACTIONS: MenuAction[] = [
  { id: "camera", title: msg("Take Photo"), image: "camera" },
  { id: "photos", title: msg("Photo Library"), image: "photo" },
];
const FILES_MENU_ACTION: MenuAction = { id: "files", title: msg("Choose Files"), image: "folder" };
const LINEAR_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "linear",
  title: msg`${{ product: "Linear" }} issue`,
  image: "ticket",
};
const GITHUB_ISSUE_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "github-issue",
  title: msg`${{ product: "GitHub" }} issue`,
  image: "smallcircle.filled.circle",
};
const NOTION_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "notion",
  title: msg`${{ product: "Notion" }} page`,
  image: "doc.text",
};
const GOOGLE_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "google",
  title: msg`${{ product: "Google" }} file, event or email`,
  image: "doc.text",
};
const GRANOLA_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "granola",
  title: msg`${{ product: "Granola" }} note`,
  image: "waveform",
};
const SLACK_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "slack",
  title: msg`${{ product: "Slack" }} message`,
  image: "number",
};
const DISCORD_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "discord",
  title: msg`${{ product: "Discord" }} message`,
  image: "bubble.left.and.bubble.right",
};
const CHECKOUT_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "checkout",
  title: msg({ context: "attach a local checkout of a repository" })`Checkout`,
  image: "laptopcomputer",
};
const REPOSITORY_ACTION: Omit<MenuAction, "title"> & { title: string | Msg } = {
  id: "repository",
  title: msg({ context: "attach a repository" })`Repository`,
  image: "arrow.triangle.branch",
};
const SECRET_MENU_ACTION: MenuAction = { id: "secret", title: msg("Add Secret"), image: "lock" };

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Omit to hide the Linear action. See `useLinearIssuePicker`. */
  readonly onPickLinearIssue?: () => void;
  /** Omit to hide the GitHub issue action. See `useGitHubIssuePicker`. */
  readonly onPickGitHubIssue?: () => void;
  /** Omit to hide the Notion action. See `useNotionPagePicker`. */
  readonly onPickNotionPage?: () => void;
  readonly onPickGoogleFile?: () => void;
  /** Omit to hide the Granola action. See `useGranolaNotePicker`. */
  readonly onPickGranolaNote?: () => void;
  /** Omit to hide the Slack action. See `useSlackMessagePicker`. */
  readonly onPickSlackMessage?: () => void;
  /** Omit to hide the Discord action. See `useDiscordMessagePicker`. */
  readonly onPickDiscordMessage?: () => void;
  /** Omit to hide the checkout action. See `useCheckoutPicker`. */
  readonly onPickCheckout?: () => void;
  /** Omit to hide the repository action. See `useRepositoryPicker`. */
  readonly onPickRepository?: () => void;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { camera, captureMedia } = useComposerCamera();
  const label = props.children ? gt`Add image` : gt`Add attachment`;
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  const actions = [
    ...MEDIA_MENU_ACTIONS,
    ...(props.supportsFiles && props.onPickFiles ? [FILES_MENU_ACTION] : []),
    ...(props.onPickLinearIssue ? [LINEAR_ACTION] : []),
    ...(props.onPickGitHubIssue ? [GITHUB_ISSUE_ACTION] : []),
    ...(props.onPickNotionPage ? [NOTION_ACTION] : []),
    ...(props.onPickGoogleFile ? [GOOGLE_ACTION] : []),
    ...(props.onPickGranolaNote ? [GRANOLA_ACTION] : []),
    ...(props.onPickSlackMessage ? [SLACK_ACTION] : []),
    ...(props.onPickDiscordMessage ? [DISCORD_ACTION] : []),
    ...(props.onPickCheckout ? [CHECKOUT_ACTION] : []),
    ...(props.onPickRepository ? [REPOSITORY_ACTION] : []),
    ...(props.onAddSecret ? [SECRET_MENU_ACTION] : []),
  ];

  return (
    <>
      {camera}
      {props.disabled ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions.map((action) => ({
            ...action,
            title: m(
              action.id === "camera" && props.supportsFiles
                ? msg("Take Photo or Video")
                : action.title,
            ),
          }))}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ captureMedia });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            } else if (nativeEvent.event === "linear") {
              props.onPickLinearIssue?.();
            } else if (nativeEvent.event === "github-issue") {
              props.onPickGitHubIssue?.();
            } else if (nativeEvent.event === "notion") {
              props.onPickNotionPage?.();
            } else if (nativeEvent.event === "google") {
              props.onPickGoogleFile?.();
            } else if (nativeEvent.event === "granola") {
              props.onPickGranolaNote?.();
            } else if (nativeEvent.event === "slack") {
              props.onPickSlackMessage?.();
            } else if (nativeEvent.event === "discord") {
              props.onPickDiscordMessage?.();
            } else if (nativeEvent.event === "checkout") {
              props.onPickCheckout?.();
            } else if (nativeEvent.event === "repository") {
              props.onPickRepository?.();
            } else if (nativeEvent.event === "secret") {
              props.onAddSecret?.();
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
