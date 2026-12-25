import type {
  ChatGptReconnectProfile,
  ChatGptTransferredProfile,
  ProviderAuthRespondInput,
  ProviderAuthState,
  ProviderSetupError,
} from "@t3tools/contracts/providerSetup";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

/** Shared-process providers stop sessions before changing credentials; CLI sessions keep their own. */
export interface ProviderAuthStartOptions {
  readonly methodId?: string | undefined;
  readonly credential?: string | undefined;
  readonly stopSessions?: Effect.Effect<void, ProviderSetupError> | undefined;
  /** Where a browser sign-in returns to, and who receives its callback. */
  readonly returnUrl?: string | undefined;
  readonly callbackMode?: "server" | "client" | undefined;
}

export interface ProviderAuthController {
  readonly credentialBinding?: { readonly owner: "provider" | "t3"; readonly key: string };
  readonly reconnectProfile?: (
    methodId: string,
  ) => Effect.Effect<ChatGptReconnectProfile | null, ProviderSetupError>;
  readonly importProfile?: (
    profile: ChatGptTransferredProfile,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly adoptCredentials?: (
    update: Effect.Effect<void, ProviderSetupError>,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly isChangingCredentials?: Effect.Effect<boolean>;
  readonly invalidate?: Effect.Effect<void>;
  readonly refreshMethods?: Effect.Effect<void>;
  readonly removeMethod?: (
    methodId: string,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly withAccess?: <A, E, R>(
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
  readonly start: (
    ownerSessionId: string,
    options?: ProviderAuthStartOptions,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly complete: (
    ownerSessionId: string,
    input: { readonly flowId: string; readonly callbackUrl: string },
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly cancel: (
    ownerSessionId: string,
    flowId: string,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly respond?: (
    ownerSessionId: string,
    input: ProviderAuthRespondInput,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly logout: (
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly subscribe: (ownerSessionId: string) => Stream.Stream<ProviderAuthState>;
  readonly isLogoutPrompt?: (text: string, hasAttachments: boolean) => boolean;
}
