import { Link } from 'wouter';

type WorkspaceTab = {
  label: string;
  active: boolean;
} & (
  | { href: string; onSelect?: never }
  | { href?: never; onSelect: () => void }
);

export function WorkspaceTabs({ label, items }: { label: string; items: WorkspaceTab[] }) {
  return (
    <nav className="workspace-tabs" aria-label={label}>
      {items.map((item) => item.href !== undefined ? (
        <Link key={item.label} href={item.href} className="workspace-tab" aria-current={item.active ? 'page' : undefined}>
          {item.label}
        </Link>
      ) : (
        <button key={item.label} type="button" className="workspace-tab" aria-pressed={item.active} onClick={item.onSelect}>
          {item.label}
        </button>
      ))}
    </nav>
  );
}
