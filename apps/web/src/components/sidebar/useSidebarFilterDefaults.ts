import { useLocalStorage } from "../../hooks/useLocalStorage";
import { SavedSidebarFilterDefaultsSchema } from "./filterDefaults.logic";

/** The filters this client saved as its default, or null while it uses the built-in one. */
export function useSidebarFilterDefaults() {
  const [filterDefaults, setFilterDefaults] = useLocalStorage(
    "t3code:sidebar:filter-defaults",
    null,
    SavedSidebarFilterDefaultsSchema,
  );
  return { filterDefaults, setFilterDefaults };
}
