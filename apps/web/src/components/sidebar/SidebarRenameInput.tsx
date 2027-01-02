import { type ScopedThreadRef } from "@t3tools/contracts/environment";

import { useGT } from "gt-react";
import { useRef } from "react";
import { cn } from "~/lib/utils";

/** Inline title editor, mounted only while a row is being renamed. */
export function SidebarRenameInput(props: {
  threadRef: ScopedThreadRef;
  originalTitle: string;
  value: string;
  onChange: (title: string) => void;
  onCommit: (threadRef: ScopedThreadRef, title: string, originalTitle: string) => void;
  onCancel: () => void;
  className?: string | undefined;
}) {
  // Enter and Escape unmount the field, which blurs it; the blur must not commit a second time.
  const finishedRef = useRef(false);
  const gt = useGT();
  // The narrow sidebar's sheet takes focus if the focused input is removed first.
  const settle = (input: HTMLInputElement) => {
    finishedRef.current = true;
    input
      .closest<HTMLElement>('[data-mobile="true"] [data-sidebar-row]')
      ?.focus({ preventScroll: true });
  };
  return (
    <input
      autoFocus
      value={props.value}
      dir="auto"
      aria-label={gt`Thread title`}
      onChange={(event) => props.onChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          settle(event.currentTarget);
          props.onCommit(props.threadRef, props.value, props.originalTitle);
        } else if (event.key === "Escape") {
          event.preventDefault();
          settle(event.currentTarget);
          props.onCancel();
        }
      }}
      onBlur={() => {
        if (!finishedRef.current) props.onCommit(props.threadRef, props.value, props.originalTitle);
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground",
        props.className,
      )}
    />
  );
}
