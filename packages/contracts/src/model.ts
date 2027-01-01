import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { ForwardCompatibleArray, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const ProviderOptionDescriptorType = Schema.Literals(["select", "boolean"]);
export type ProviderOptionDescriptorType = typeof ProviderOptionDescriptorType.Type;

export const ProviderOptionSelectionValue = Schema.Union([TrimmedNonEmptyString, Schema.Boolean]);
export type ProviderOptionSelectionValue = typeof ProviderOptionSelectionValue.Type;

export const ProviderOptionSelection = Schema.Struct({
  id: TrimmedNonEmptyString,
  value: ProviderOptionSelectionValue,
});
export type ProviderOptionSelection = typeof ProviderOptionSelection.Type;

/** A choice condition: the named option's current value is one of `values`. */
export const ProviderOptionChoiceRequirement = Schema.Struct({
  id: TrimmedNonEmptyString,
  values: Schema.Array(TrimmedNonEmptyString),
});
export type ProviderOptionChoiceRequirement = typeof ProviderOptionChoiceRequirement.Type;

export const ProviderOptionChoice = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  isDefault: Schema.optional(Schema.Boolean),
  /** Offer this choice only while every requirement holds. */
  requires: Schema.optional(Schema.Array(ProviderOptionChoiceRequirement)),
  /** Values of the model's other options that cannot run with this choice. One side names the pair. */
  conflictsWith: Schema.optional(Schema.Array(ProviderOptionSelection)),
});
export type ProviderOptionChoice = typeof ProviderOptionChoice.Type;

const ProviderOptionDescriptorBase = {
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  /** Render as its own composer control rather than inside the traits menu. */
  standalone: Schema.optional(Schema.Boolean),
} as const;

export const SelectProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("select"),
  options: Schema.Array(ProviderOptionChoice),
  currentValue: Schema.optional(TrimmedNonEmptyString),
  promptInjectedValues: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /**
   * `reasoning` marks the reasoning control when its id is an agent's own, such as an ACP
   * `thought_level`. `mode` marks the agent's own session mode, which can skip approvals.
   */
  role: Schema.optional(Schema.Literals(["reasoning", "mode"])),
});
export type SelectProviderOptionDescriptor = typeof SelectProviderOptionDescriptor.Type;

export const BooleanProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("boolean"),
  currentValue: Schema.optional(Schema.Boolean),
  role: Schema.optional(Schema.Literal("mode")),
});
export type BooleanProviderOptionDescriptor = typeof BooleanProviderOptionDescriptor.Type;

export const ProviderOptionDescriptor = Schema.Union([
  SelectProviderOptionDescriptor,
  BooleanProviderOptionDescriptor,
]);
export type ProviderOptionDescriptor = typeof ProviderOptionDescriptor.Type;

const LegacyProviderOptionSelectionsObject = Schema.Record(Schema.String, Schema.Unknown);

const ProviderOptionSelectionsFromLegacyObject = LegacyProviderOptionSelectionsObject.pipe(
  Schema.decodeTo(
    Schema.Array(ProviderOptionSelection),
    SchemaTransformation.transformEffect({
      decode: (record) => Effect.succeed(coerceLegacyOptionsObjectToArray(record)),
      encode: (selections) => Effect.succeed(canonicalSelectionsToLegacyObject(selections)),
    }),
  ),
);

export const ProviderOptionSelections = Schema.Union([
  Schema.Array(ProviderOptionSelection),
  ProviderOptionSelectionsFromLegacyObject,
]);
export type ProviderOptionSelections = typeof ProviderOptionSelections.Type;

function coerceLegacyOptionsObjectToArray(
  record: Record<string, unknown>,
): ReadonlyArray<ProviderOptionSelection> {
  const entries: Array<ProviderOptionSelection> = [];
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const id = typeof rawKey === "string" ? rawKey.trim() : "";
    if (id.length === 0) continue;
    if (typeof rawValue === "string") {
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) entries.push({ id, value: trimmed });
    } else if (typeof rawValue === "boolean") {
      entries.push({ id, value: rawValue });
    }
  }
  return entries;
}

function canonicalSelectionsToLegacyObject(
  selections: ReadonlyArray<ProviderOptionSelection>,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const { id, value } of selections) {
    out[id] = value;
  }
  return out;
}

export const ModelCapabilities = Schema.Struct({
  optionDescriptors: Schema.optional(Schema.Array(ProviderOptionDescriptor)),
  /** Sent in place of `optionDescriptors` to clients that ask for `modelCapabilityProfiles`. */
  optionProfileId: Schema.optionalKey(TrimmedNonEmptyString),
  // Missing modality flags preserve attachment support; providers opt out explicitly.
  inputImages: Schema.optional(Schema.Boolean),
  inputAudio: Schema.optional(Schema.Boolean),
  inputFiles: Schema.optional(Schema.Boolean),
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

export const ModelCapabilityProfiles = Schema.Record(
  TrimmedNonEmptyString,
  ForwardCompatibleArray(ProviderOptionDescriptor),
);
export type ModelCapabilityProfiles = typeof ModelCapabilityProfiles.Type;

/**
 * Provider-reported model pricing, expressed in USD per one million tokens.
 *
 * This is deliberately metadata rather than a billing record: it describes
 * the rate advertised by a provider at probe time and is used to calculate a
 * transparent local estimate when a transcript does not include a cost.
 */
export const ModelPricing = Schema.Struct({
  inputPerMillion: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  cachedInputPerMillion: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  cacheCreationPerMillion: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  outputPerMillion: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  /** The context advertised alongside the rate, when the provider supplies it. */
  contextWindowTokens: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(1))),
  currency: Schema.optional(TrimmedNonEmptyString),
  source: Schema.optional(TrimmedNonEmptyString),
});
export type ModelPricing = typeof ModelPricing.Type;

/**
 * A user-authored custom model. `name` and `capabilities` are optional so a
 * bare slug keeps its driver-default presentation; when `capabilities` is
 * set, its descriptors replace the driver default in the model picker.
 */
export const CustomModelEntry = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: Schema.optional(TrimmedNonEmptyString),
  capabilities: Schema.optional(ModelCapabilities),
});
export type CustomModelEntry = typeof CustomModelEntry.Type;

export const CustomModelSetting = Schema.Union([Schema.String, CustomModelEntry]);
export type CustomModelSetting = typeof CustomModelSetting.Type;

const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const COPILOT_DRIVER_KIND = ProviderDriverKind.make("githubCopilot");
const CURSOR_DRIVER_KIND = ProviderDriverKind.make("cursor");
const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");
const FX_DRIVER_KIND = ProviderDriverKind.make("fx");
const KIRO_DRIVER_KIND = ProviderDriverKind.make("kiro");
const MUSE_DRIVER_KIND = ProviderDriverKind.make("muse");
const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const OPENCODE_DRIVER_KIND = ProviderDriverKind.make("opencode");
const DEVIN_DRIVER_KIND = ProviderDriverKind.make("devin");
const CUSTOM_ACP_DRIVER_KIND = ProviderDriverKind.make("customAcp");
/** Keep a custom ACP agent's current model. Sent to the agent only if it advertises this id. */
export const CUSTOM_ACP_DEFAULT_MODEL = "default";

export const DEFAULT_MODEL = "gpt-6.3-astra";

/** First model present in model/list wins; otherwise use Codex's isDefault. */
export const PREFERRED_DEFAULT_CODEX_MODELS: ReadonlyArray<string> = [
  DEFAULT_MODEL,
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
];
export const DEFAULT_TEXT_GENERATION_MODEL = "gpt-6-luna";
/** The model an Antigravity instance advertises as its default. Never send this ID to ACP. */
export const ANTIGRAVITY_DEFAULT_MODEL = "antigravity-default";
export const DEFAULT_TEXT_GENERATION_REASONING_EFFORT = "low";

/** Let Muse pick the account's default model. Never send this ID to Muse. */
export const MUSE_DEFAULT_MODEL = "default";

export const DEFAULT_MODEL_BY_PROVIDER: Partial<Record<ProviderDriverKind, string>> = {
  [CODEX_DRIVER_KIND]: DEFAULT_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-opus-5-6",
  [CURSOR_DRIVER_KIND]: "auto",
  [COPILOT_DRIVER_KIND]: "auto",
  [FX_DRIVER_KIND]: "default",
  // Keeps the Kiro session's current model; real models come from its `model` config option.
  [KIRO_DRIVER_KIND]: "default",
  [MUSE_DRIVER_KIND]: MUSE_DEFAULT_MODEL,
  [ACP_REGISTRY_DRIVER_KIND]: "default",
  // "default" defers to the user's own Pi settings.json model selection.
  [PI_DRIVER_KIND]: "default",
  [OPENCODE_DRIVER_KIND]: "openai/gpt-5",
  [ProviderDriverKind.make("antigravity")]: ANTIGRAVITY_DEFAULT_MODEL,
  // Devin's auto-router; the ACP model picker lists it as `adaptive`.
  [DEVIN_DRIVER_KIND]: "adaptive",
  [CUSTOM_ACP_DRIVER_KIND]: CUSTOM_ACP_DEFAULT_MODEL,
};

export const DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, string>
> = {
  [CODEX_DRIVER_KIND]: DEFAULT_TEXT_GENERATION_MODEL,
  [ProviderDriverKind.make("antigravity")]: ANTIGRAVITY_DEFAULT_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-haiku-5-5",
  [CURSOR_DRIVER_KIND]: "composer-2.5",
  [OPENCODE_DRIVER_KIND]: "opencode/big-pickle",
  [DEVIN_DRIVER_KIND]: "swe-1-6-fast",
};

export const MODEL_SLUG_ALIASES_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, Record<string, string>>
> = {
  [CODEX_DRIVER_KIND]: {
    "gpt-5-codex": "gpt-5.4",
    "5.4": "gpt-5.4",
    "5.3": "gpt-5.3-codex",
    "gpt-5.3": "gpt-5.3-codex",
    "5.3-spark": "gpt-5.3-codex-spark",
    "gpt-5.3-spark": "gpt-5.3-codex-spark",
  },
  [CLAUDE_DRIVER_KIND]: {},
  [CURSOR_DRIVER_KIND]: {
    composer: "composer-2.5",
    "composer-1.5": "composer-1.5",
    "composer-1": "composer-1.5",
    "opus-4.6-thinking": "claude-opus-4-6",
    "opus-4.6": "claude-opus-4-6",
    "sonnet-4.6-thinking": "claude-sonnet-4-6",
    "sonnet-4.6": "claude-sonnet-4-6",
    "opus-4.5-thinking": "claude-opus-4-5",
    "opus-4.5": "claude-opus-4-5",
  },
  [OPENCODE_DRIVER_KIND]: {},
};

export const PROVIDER_DISPLAY_NAMES: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("antigravity")]: "Antigravity",
  [CODEX_DRIVER_KIND]: "Codex",
  [CLAUDE_DRIVER_KIND]: "Claude",
  [CURSOR_DRIVER_KIND]: "Grok Build",
  [COPILOT_DRIVER_KIND]: "GitHub Copilot",
  [GROK_DRIVER_KIND]: "Grok Build ACP",
  [FX_DRIVER_KIND]: "fx",
  [KIRO_DRIVER_KIND]: "Kiro",
  [MUSE_DRIVER_KIND]: "Muse Code",
  [ACP_REGISTRY_DRIVER_KIND]: "ACP Registry",
  [PI_DRIVER_KIND]: "Pi",
  [OPENCODE_DRIVER_KIND]: "OpenCode",
  [DEVIN_DRIVER_KIND]: "Devin",
  [CUSTOM_ACP_DRIVER_KIND]: "Custom ACP",
};
