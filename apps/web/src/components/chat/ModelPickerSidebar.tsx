import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { memo, type Dispatch, type SetStateAction, useLayoutEffect, useRef, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { providerBrandLabel } from "./providerAccountSelection";

/**
 * Rail tooltip for a provider (one icon per driver). Account names live in the
 * account picker, so this uses the brand label.
 */
function describeUnavailableProvider(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = providerBrandLabel(entry.driverKind);
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none";

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  isSelected: boolean;
  isHovered: boolean;
  disabledDriverKinds: ReadonlySet<ProviderDriverKind> | undefined;
  selectableUnavailableDriverKinds: ReadonlySet<ProviderDriverKind> | undefined;
  newBadgeDriverKinds: ReadonlySet<ProviderDriverKind> | undefined;
  getDisabledProviderTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  m: MessageResolver;
  onSelectDriver: (driverKind: ProviderDriverKind | "favorites") => void;
  setHoveredDriverKind: Dispatch<SetStateAction<ProviderDriverKind | null>>;
}) {
  const { entry, m, isSelected, isHovered } = props;
  const brandLabel = providerBrandLabel(entry.driverKind);
  const isUnavailable = !isProviderInstancePickerReady(entry);
  const isContextDisabled = props.disabledDriverKinds?.has(entry.driverKind) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableDriverKinds?.has(entry.driverKind) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showNewBadge = props.newBadgeDriverKinds?.has(entry.driverKind) ?? false;

  const tooltip = isUnavailable
    ? describeUnavailableProvider(entry, m)
    : isContextDisabled
      ? (props.getDisabledProviderTooltip?.(entry) ?? brandLabel)
      : showNewBadge
        ? `${brandLabel} (New)`
        : brandLabel;

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      onClick={() => !isDisabled && props.onSelectDriver(entry.driverKind)}
      onMouseEnter={() => props.setHoveredDriverKind(entry.driverKind)}
      onMouseLeave={() =>
        props.setHoveredDriverKind((current) => (current === entry.driverKind ? null : current))
      }
      onFocus={() => props.setHoveredDriverKind(entry.driverKind)}
      onBlur={() =>
        props.setHoveredDriverKind((current) => (current === entry.driverKind ? null : current))
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={isSelected}
      type="button"
      aria-label={
        isUnavailable || isContextDisabled
          ? tooltip
          : showNewBadge
            ? m(msg`${{ provider: brandLabel }}, new`)
            : brandLabel
      }
    >
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={brandLabel}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          isHovered && !isDisabled
            ? "var(--muted)"
            : isSelected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={entry.driverKind}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedDriverKind: ProviderDriverKind | "favorites";
  onSelectDriver: (driverKind: ProviderDriverKind | "favorites") => void;
  onFocusSearch: () => void;
  /**
   * One entry per provider driver (already deduped by the caller). Account
   * switching is a separate composer control.
   */
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  showFavorites?: boolean;
  /** Drivers shown in the rail but unavailable for the current picker context. */
  disabledDriverKinds?: ReadonlySet<ProviderDriverKind>;
  /** Non-ready drivers whose selected unavailable model remains reachable. */
  selectableUnavailableDriverKinds?: ReadonlySet<ProviderDriverKind>;
  getDisabledProviderTooltip?: (entry: ProviderInstanceEntry) => string;
  /**
   * Driver kinds that should render the "new" sparkle badge.
   */
  newBadgeDriverKinds?: ReadonlySet<ProviderDriverKind>;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const showFavorites = props.showFavorites ?? true;
  const [hoveredDriverKind, setHoveredDriverKind] = useState<ProviderDriverKind | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedDriverKind);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- adding, removing or reordering providers moves the selected item, so the indicator re-measures
    props.instanceEntries,
    props.selectedDriverKind,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className="flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out forced-colors:bg-[Highlight] motion-reduce:transition-none"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={RAIL_BUTTON_CLASS_NAME}
                        onClick={() => props.onSelectDriver("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedDriverKind === "favorites"}
                      >
                        <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.instanceEntries.map((entry) => (
            <ModelPickerSidebarItem
              key={entry.driverKind}
              entry={entry}
              isSelected={props.selectedDriverKind === entry.driverKind}
              isHovered={hoveredDriverKind === entry.driverKind}
              disabledDriverKinds={props.disabledDriverKinds}
              selectableUnavailableDriverKinds={props.selectableUnavailableDriverKinds}
              newBadgeDriverKinds={props.newBadgeDriverKinds}
              getDisabledProviderTooltip={props.getDisabledProviderTooltip}
              m={m}
              onSelectDriver={props.onSelectDriver}
              setHoveredDriverKind={setHoveredDriverKind}
            />
          ))}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className="shrink-0 p-1 pt-0">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-5 shrink-0" aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
