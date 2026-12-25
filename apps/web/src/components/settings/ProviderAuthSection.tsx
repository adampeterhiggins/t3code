import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ProviderSetupAuthMethod,
  type ProviderAuthState,
} from "@t3tools/contracts/providerSetup";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { m as resolveNow } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

interface ProviderAuthSectionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  readonly onEnable: () => void;
  /** `dialog` drops the two-column settings rows for a stacked layout that fits inside a wizard popup. */
  readonly variant?: "panel" | "dialog";
}

const PHASE_LABELS: Record<ProviderAuthState["phase"], string> = {
  idle: msg("Not signed in."),
  starting: msg("Starting sign-in."),
  waiting: msg("Waiting for sign-in."),
  verifying: msg("Checking credentials."),
  succeeded: msg("Signed in."),
  failed: msg("Sign-in failed."),
  cancelled: msg("Sign-in cancelled."),
};

/**
 * Sign-in for providers whose credentials live in their CLI. Antigravity keeps its own
 * `ProviderSetupSection` because it also manages a downloadable runtime. Setup state belongs
 * to the environment and is never saved in client settings.
 */
export function ProviderAuthSection(props: ProviderAuthSectionProps) {
  const gt = useGT();
  const providerName = props.provider?.displayName ?? gt`This provider`;
  return (
    <section
      aria-label={gt`${{ provider: providerName }} sign-in`}
      className="@container/setup divide-y divide-border/50 text-xs"
    >
      {!props.enabled ? (
        <div className="flex flex-wrap items-center gap-2 px-3 py-3 sm:px-4">
          <span className="text-muted-foreground">
            <T>Enable it to use it in threads.</T>
          </span>
          {!props.readOnly ? (
            <Button size="sm" variant="outline" onClick={props.onEnable}>
              <T>
                Enable <Var>{providerName}</Var>
              </T>
            </Button>
          ) : null}
        </div>
      ) : null}
      {props.readOnly ? (
        <div className="px-3 py-3 sm:px-4">
          <p className="text-muted-foreground">
            <T>This connection cannot change provider setup.</T>
          </p>
        </div>
      ) : props.provider === undefined ||
        (props.provider.setup?.authMethods?.length ?? 0) === 0 ? null : (
        <ProviderAuthActions
          key={`${props.environmentId}:${props.instanceId}`}
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          instanceId={props.instanceId}
          provider={props.provider}
          enabled={props.enabled}
          variant={props.variant ?? "panel"}
        />
      )}
    </section>
  );
}

function ProviderAuthActions({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  enabled,
  variant,
}: Pick<
  ProviderAuthSectionProps,
  "environmentId" | "environmentLabel" | "instanceId" | "enabled" | "variant"
> & { readonly provider: ServerProvider }) {
  const gt = useGT();
  const m = useMessages();
  const providerName = provider.displayName ?? gt`This provider`;
  const methods = provider.setup?.authMethods ?? [];
  const target = { environmentId, input: { instanceId } };
  const authQuery = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const auth = authQuery.data;
  const commandOptions = { reportFailure: false, reportDefect: false };
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, commandOptions);
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, commandOptions);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, commandOptions);
  const logoutAuth = useAtomCommand(serverEnvironment.logoutProviderAuth, commandOptions);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [credentialDrafts, setCredentialDrafts] = useState<Record<string, string>>({});
  const [selectedMethodId, setSelectedMethodId] = useState<string | null>(null);
  const [callbackDraft, setCallbackDraft] = useState({ flowId: null as string | null, value: "" });
  const [copiedFlowId, setCopiedFlowId] = useState<string | null>(null);
  const callbackValue = callbackDraft.flowId === auth?.flowId ? callbackDraft.value : "";
  const authActive =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const authenticated = provider.auth.status === "authenticated";
  const authorizationUrl = auth?.phase === "waiting" ? auth.authorizationUrl : null;
  const inputPrompt = auth?.phase === "waiting" ? auth.inputPrompt : undefined;
  const authStatusMessage =
    auth === null
      ? gt`Reading sign-in status.`
      : authActive || auth.phase === "failed" || auth.phase === "cancelled"
        ? (auth.message ?? m(PHASE_LABELS[auth.phase]))
        : authenticated
          ? provider.auth.label
            ? gt`Signed in: ${{ label: provider.auth.label }}.`
            : gt`Signed in.`
          : (auth.message ?? m(PHASE_LABELS.idle));
  const actionsDisabled = pendingLabel !== null || authQuery.error !== null;
  // Same default as the server: the first sign-in flow, else the first method.
  const defaultMethod =
    methods.find((method) => method.kind === "sign-in-flow") ?? methods[0] ?? null;
  const selectedMethod = methods.find((method) => method.id === selectedMethodId) ?? defaultMethod;
  // The server records which method produced the credential and drops it when an out-of-band
  // login replaces it; a just-finished flow carries the id until the next probe stamps it.
  // Without either, fall back to the credential kind.
  const recordedMethodId =
    provider.auth.methodId ?? (auth?.phase === "succeeded" ? auth.methodId : undefined);
  const recordedMethod = recordedMethodId
    ? methods.find((method) => method.id === recordedMethodId)
    : undefined;
  const signedInMethodLabel =
    recordedMethod?.kind === "paste-credential"
      ? (recordedMethod.credentialLabel ?? recordedMethod.label)
      : (recordedMethod?.label ??
        (provider.auth.external === true
          ? (provider.auth.label ?? gt`External credential`)
          : provider.auth.type === "apiKey" || provider.auth.type === "api_key"
            ? (methods.find((method) => method.kind === "paste-credential")?.credentialLabel ??
              gt`API key`)
            : provider.auth.type === "bedrock" || provider.auth.type === "amazonBedrock"
              ? (provider.auth.label ?? gt`External sign-in`)
              : gt`Account sign-in`));
  const showSignOut =
    !authActive &&
    authenticated &&
    provider.setup?.canAuthenticate === true &&
    provider.auth.external !== true;

  async function runCommand<A, E>(
    label: string,
    request: () => Promise<AtomCommandResult<A, E>>,
  ): Promise<boolean> {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPendingLabel(label);
    setError(null);
    const settled = await settlePromise(request);
    pendingRef.current = false;
    setPendingLabel(null);
    if (settled._tag === "Failure") {
      setError(resolveNow(msg("Provider setup failed. Try again.")));
      return false;
    }
    const result = settled.value;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error ? failure.message : resolveNow(msg("Provider setup failed.")),
        );
      }
      return false;
    }
    return true;
  }

  async function openSignInPage() {
    if (!authorizationUrl) return;
    try {
      await ensureLocalApi().shell.openExternal(authorizationUrl);
      setError(null);
    } catch {
      setError(
        resolveNow(
          msg("Could not open the sign-in page. Copy the link and open it in your browser."),
        ),
      );
    }
  }

  async function copySignInLink() {
    if (!authorizationUrl) return;
    try {
      await writeTextToClipboard(authorizationUrl, {
        target: "sign-in link",
        unavailableMessage: msg("Clipboard API is unavailable while copying sign-in link."),
        failureMessage: msg("Failed to copy sign-in link to the clipboard."),
      });
      setCopiedFlowId(auth?.flowId ?? null);
      setError(null);
    } catch {
      setError(resolveNow(msg("Could not copy the sign-in link. Use Open sign-in page.")));
    }
  }

  async function submitInput() {
    const flowId = auth?.flowId;
    if (!flowId || !callbackValue.trim() || auth.phase !== "waiting") return;
    const accepted = await runCommand(resolveNow(msg("Submitting")), () =>
      completeAuth({
        environmentId,
        input: { instanceId, flowId, callbackUrl: callbackValue },
      }),
    );
    if (accepted) {
      setCallbackDraft({ flowId: null, value: "" });
    }
  }

  async function startMethod(method: ProviderSetupAuthMethod) {
    const credential = credentialDrafts[method.id]?.trim();
    if (method.kind === "paste-credential" && !credential) return;
    const accepted = await runCommand(method.label, () =>
      startAuth({
        environmentId,
        input: {
          instanceId,
          methodId: method.id,
          ...(credential ? { credential } : {}),
        },
      }),
    );
    if (accepted && method.kind === "paste-credential") {
      setCredentialDrafts((drafts) => ({ ...drafts, [method.id]: "" }));
    }
  }

  async function signOut() {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      resolveNow(
        msg`Sign out of ${{ provider: providerName }} on ${{ environment: environmentLabel }}? Stored credentials are removed; running threads are unaffected.`,
      ),
    );
    if (confirmed) {
      await runCommand(resolveNow(msg("Signing out")), () => logoutAuth(target));
    }
  }

  const isDialog = variant === "dialog";
  const buttonRowClass = cn("flex flex-wrap gap-2", !isDialog && "sm:justify-end");
  const controlColumnClass = cn(
    "flex min-w-0 flex-col gap-2",
    !isDialog && "sm:max-w-56 sm:items-end sm:text-right xl:max-w-72",
  );

  const statusContent = (
    <>
      <p role="status" className="[overflow-wrap:anywhere]">
        {authStatusMessage}
      </p>
      {pendingLabel ? <p role="status">{pendingLabel}.</p> : null}
    </>
  );

  const flowControls =
    authorizationUrl || (authActive && auth?.flowId) || showSignOut ? (
      <div className={controlColumnClass}>
        {authorizationUrl ? (
          <div className={buttonRowClass}>
            <Button size="sm" variant="outline" onClick={() => void openSignInPage()}>
              <T>Open sign-in page</T>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void copySignInLink()}>
              {copiedFlowId === auth?.flowId ? gt`Link copied` : gt`Copy sign-in link`}
            </Button>
          </div>
        ) : null}
        {authActive && auth?.flowId ? (
          <div className={buttonRowClass}>
            <Button
              size="sm"
              variant="ghost"
              disabled={actionsDisabled}
              onClick={() => {
                const flowId = auth.flowId;
                if (!flowId) return;
                void runCommand(resolveNow(msg("Cancelling sign-in")), () =>
                  cancelAuth({ environmentId, input: { instanceId, flowId } }),
                );
              }}
            >
              <T>Cancel sign-in</T>
            </Button>
          </div>
        ) : null}
        {showSignOut ? (
          <div className={buttonRowClass}>
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled || auth === null}
              onClick={() => void signOut()}
            >
              <T>Sign out</T>
            </Button>
          </div>
        ) : null}
      </div>
    ) : null;

  const waitingDetails =
    authorizationUrl || inputPrompt ? (
      <div className={cn("space-y-2", !isDialog && "pb-2")}>
        {authorizationUrl && auth?.expiresAt ? (
          <p className="text-muted-foreground">
            <T>
              Link expires at{" "}
              <time dateTime={auth.expiresAt}>
                <Var>
                  {new Date(auth.expiresAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </Var>
              </time>
              .
            </T>
          </p>
        ) : null}
        {inputPrompt ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void submitInput();
            }}
          >
            <label htmlFor={`provider-auth-input-${instanceId}`}>{inputPrompt}</label>
            <Input
              id={`provider-auth-input-${instanceId}`}
              size="sm"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={callbackValue}
              maxLength={16_384}
              disabled={actionsDisabled}
              onChange={(event) =>
                setCallbackDraft({ flowId: auth?.flowId ?? null, value: event.target.value })
              }
            />
            <Button
              size="sm"
              variant="outline"
              type="submit"
              className="w-fit"
              disabled={actionsDisabled || !callbackValue.trim()}
            >
              <T>Continue</T>
            </Button>
          </form>
        ) : null}
      </div>
    ) : null;

  const methodSelect =
    selectedMethod !== null && methods.length > 1 ? (
      <Select
        value={selectedMethod.id}
        onValueChange={(value) => setSelectedMethodId(value)}
        disabled={actionsDisabled || !enabled}
      >
        <SelectTrigger size="sm" className="w-fit min-w-48" aria-label={gt`Sign-in method`}>
          <SelectValue>{selectedMethod.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {methods.map((method) => (
            <SelectItem key={method.id} value={method.id}>
              {method.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : null;

  const startMethodControl =
    selectedMethod !== null && selectedMethod.kind !== "paste-credential" ? (
      <div className={buttonRowClass}>
        <Button
          size="sm"
          variant="outline"
          disabled={actionsDisabled || !enabled || auth === null}
          onClick={() => void startMethod(selectedMethod)}
        >
          {selectedMethod.label}
        </Button>
      </div>
    ) : null;

  const pasteCredentialForm =
    selectedMethod !== null && selectedMethod.kind === "paste-credential" ? (
      <div className={cn("space-y-2", !isDialog && "pb-2")}>
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void startMethod(selectedMethod);
          }}
        >
          <label htmlFor={`provider-credential-${instanceId}-${selectedMethod.id}`}>
            {selectedMethod.credentialLabel ?? selectedMethod.label}
          </label>
          <Input
            id={`provider-credential-${instanceId}-${selectedMethod.id}`}
            size="sm"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={selectedMethod.credentialPlaceholder ?? gt`Paste key`}
            value={credentialDrafts[selectedMethod.id] ?? ""}
            maxLength={16_384}
            disabled={actionsDisabled || !enabled}
            onChange={(event) =>
              setCredentialDrafts((drafts) => ({
                ...drafts,
                [selectedMethod.id]: event.target.value,
              }))
            }
          />
          <Button
            size="sm"
            variant="outline"
            type="submit"
            className="w-fit"
            disabled={
              actionsDisabled || !enabled || !(credentialDrafts[selectedMethod.id] ?? "").trim()
            }
          >
            {selectedMethod.label}
          </Button>
        </form>
      </div>
    ) : null;

  const errorBlock =
    error || authQuery.error ? (
      <div className={cn("grid gap-2", !isDialog && "px-3 py-3 sm:px-4")}>
        <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
          {error ?? authQuery.error}
        </p>
        {authQuery.error ? (
          <Button size="sm" variant="outline" className="w-fit" onClick={() => authQuery.refresh()}>
            <T>Retry setup status</T>
          </Button>
        ) : null}
      </div>
    ) : null;

  if (isDialog) {
    return (
      <div className="grid gap-3">
        <div className="grid gap-1">{statusContent}</div>
        {waitingDetails}
        {!authActive && !authenticated && selectedMethod ? (
          <div className="grid gap-2">
            {selectedMethod.description ? (
              <p className="text-muted-foreground">{selectedMethod.description}</p>
            ) : null}
            {methodSelect}
            {pasteCredentialForm ?? startMethodControl}
          </div>
        ) : null}
        {flowControls}
        {!authActive && authenticated ? (
          <div className="grid gap-1">
            <p className="font-medium text-foreground">{signedInMethodLabel}</p>
            {provider.auth.external === true ? (
              <p className="text-muted-foreground">
                <T>This credential is managed outside T3 Code. Remove it there to sign out.</T>
              </p>
            ) : null}
          </div>
        ) : null}
        {errorBlock}
      </div>
    );
  }

  return (
    <div className="divide-y divide-border/50">
      <SettingsRow
        title={gt`${{ provider: providerName }} sign-in`}
        className="@max-lg/setup:[&>div:first-child]:flex @max-lg/setup:[&>div:first-child]:items-stretch @max-lg/setup:[&>div:first-child]:gap-3"
        status={statusContent}
        control={flowControls ?? undefined}
      >
        {waitingDetails}
      </SettingsRow>

      {!authActive && !authenticated && selectedMethod ? (
        <SettingsRow
          title={methods.length > 1 ? gt`Sign-in method` : selectedMethod.label}
          className="@max-lg/setup:[&>div:first-child]:flex @max-lg/setup:[&>div:first-child]:items-stretch @max-lg/setup:[&>div:first-child]:gap-3"
          description={selectedMethod.description}
          control={
            methods.length > 1 || selectedMethod.kind !== "paste-credential" ? (
              <div className={controlColumnClass}>
                {methodSelect}
                {startMethodControl}
              </div>
            ) : undefined
          }
        >
          {pasteCredentialForm}
        </SettingsRow>
      ) : null}

      {!authActive && authenticated ? (
        <SettingsRow
          title={gt`Sign-in method`}
          description={signedInMethodLabel}
          status={
            provider.auth.external === true
              ? gt`This credential is managed outside T3 Code. Remove it there to sign out.`
              : undefined
          }
        />
      ) : null}

      {errorBlock}
    </div>
  );
}
