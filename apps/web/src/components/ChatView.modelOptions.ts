import type { ModelCapabilities, ProviderOptionSelection } from "@t3tools/contracts/model";

/**
 * Keeps only the selections the next model also exposes, so options it lacks are not sent
 * blindly. Returns `undefined` when nothing survives so callers can omit `options` entirely.
 */
export function preserveCompatibleOptions(
  currentOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  nextCaps: ModelCapabilities | null | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (!currentOptions || currentOptions.length === 0) return undefined;
  const descriptorIds = new Set(
    (nextCaps?.optionDescriptors ?? []).map((descriptor) => descriptor.id),
  );
  if (descriptorIds.size === 0) return undefined;
  const preserved = currentOptions.filter((option) => descriptorIds.has(option.id));
  return preserved.length > 0 ? preserved : undefined;
}
