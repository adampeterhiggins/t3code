import { THREAD_LOCATION_KIND_LABELS } from "@t3tools/client-runtime/environment-identity";
import { LOCATION_SYMBOLS, type ThreadLocationKind } from "@t3tools/client-runtime/machine-symbols";
import { useMessages } from "gt-react-native";

import { SymbolView } from "./ui/AppSymbol";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "./environmentMachineIcons";
export { ENVIRONMENT_MACHINE_SYMBOLS };

export function EnvironmentMachineSymbol(props: {
  readonly kind: ThreadLocationKind;
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const m = useMessages();
  return (
    <SymbolView
      accessibilityLabel={m(THREAD_LOCATION_KIND_LABELS[props.kind])}
      name={LOCATION_SYMBOLS[props.kind]}
      size={props.size}
      tintColorClassName={props.tintColorClassName}
      type="monochrome"
    />
  );
}
