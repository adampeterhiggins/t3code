import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

// Titles a user-made group like the built-in sections. Click to collapse; right-click to rename or
// restyle.
export function SidebarGroupHeader(props: {
  name: string;
  count: number;
  collapsed: boolean;
  onEdit: (name: string) => void;
  onToggle: () => void;
}) {
  return (
    <CollapsibleSectionHeader
      expanded={!props.collapsed}
      onClick={props.onToggle}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onEdit(props.name);
      }}
    >
      {props.collapsed ? `${props.name} (${props.count})` : props.name}
    </CollapsibleSectionHeader>
  );
}
