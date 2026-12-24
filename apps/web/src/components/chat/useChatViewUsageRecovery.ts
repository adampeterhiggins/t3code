import type { RefObject } from "react";
import { useMessages } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { USAGE_LIMIT_CONTINUATION_TEXT } from "@t3tools/shared/orchestrationV2ThreadError";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ChatComposerHandle } from "./ChatComposer";
import { resolveModelForAccountSwitch } from "./providerAccountSelection";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

export function useChatViewUsageRecovery({
  thread,
  environmentId,
  errorCode,
  resetAt,
  requestPending,
  timestampFormat,
  supportsResume,
  forkModel,
  providerInstanceEntries,
  composerRef,
  onForkModel,
}: {
  thread: EnvironmentThreadShell | null;
  environmentId: EnvironmentId;
  errorCode: string | null;
  resetAt: string | null;
  requestPending: boolean;
  timestampFormat: TimestampFormat;
  supportsResume: boolean;
  forkModel: string | null;
  providerInstanceEntries: readonly ProviderInstanceEntry[];
  composerRef: RefObject<ChatComposerHandle | null>;
  onForkModel: (instanceId: ProviderInstanceId, model: string, prompt: string) => void;
}) {
  const messages = useMessages();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const resumeUsageLimitedThread = useOrchestrationCommand(threadEnvironment.resumeUsageLimited, {
    reportFailure: false,
  });
  const resumeUsageLimitNow = useStableCallback(async () => {
    if (!thread?.latestRun) return;
    const modelSelection = composerRef.current?.getSendContext()?.selectedModelSelection;
    const result = await resumeUsageLimitedThread({
      environmentId,
      input: {
        threadId: thread.id,
        runId: thread.latestRun.runId,
        ...(modelSelection === undefined ? {} : { modelSelection }),
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  });
  const chooseUsageLimitModel = useStableCallback(() => composerRef.current?.openModelPicker());
  const continueUsageLimitElsewhere = useStableCallback(
    (instanceId: ProviderInstanceId, model: string) =>
      void onForkModel(instanceId, model, USAGE_LIMIT_CONTINUATION_TEXT),
  );
  return useUsageLimitRecoveryBannerItem(
    thread?.latestRun
      ? {
          runId: thread.latestRun.runId,
          errorCode,
          resetAt,
          isRetry: resetAt !== (thread.runtime?.usageLimitResetAt ?? null),
          stoppedAt: thread.latestRun.completedAt ?? thread.updatedAt,
          settled: thread.settledOverride === "settled",
          requestPending,
          recovery: thread.limitRecovery ?? null,
          snoozedUntil: thread.snoozedUntil,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: thread.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
          onResumeNow: supportsResume ? resumeUsageLimitNow : null,
          // Other ready accounts, of any provider, can pick the chat up in a new tab.
          continueElsewhere:
            forkModel !== null
              ? {
                  alternatives: providerInstanceEntries
                    .filter(
                      (entry) =>
                        entry.instanceId !== thread.providerInstanceId &&
                        isProviderInstancePickerReady(entry),
                    )
                    .map((entry) => ({
                      entry,
                      model: resolveModelForAccountSwitch({
                        currentModel: forkModel,
                        destinationModels: entry.models,
                      }),
                    })),
                  onContinueWith: continueUsageLimitElsewhere,
                  onChooseModel: chooseUsageLimitModel,
                }
              : null,
        }
      : null,
    messages,
  );
}
