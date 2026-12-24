import styles from "./reportShell.module.css";
import type { LucideIcon } from "lucide-react";

export type DossierNavigationItem<T extends string> = {
  id: T;
  label: string;
  icon: LucideIcon;
};

export default function DossierNavigation<T extends string>({
  items,
  active,
  count,
  onSelect,
}: {
  items: DossierNavigationItem<T>[];
  active: T;
  count: (item: T) => number;
  onSelect: (item: T) => void;
}) {
  const groups = [
    ["Decide", ["overview", "changes", "alerts"]],
    ["Inspect", ["readme", "capabilities", "dependencies", "files"]],
    ["Verify", ["versions", "publisher", "provenance", "coverage", "raw"]],
  ] as const;
  return (
    <aside
      className={`dossierRail ${styles.rail}`}
      aria-label="Analysis Report index"
    >
      <label className={styles.switcher}>
        Section
        <select
          value={active}
          onChange={(event) => onSelect(event.currentTarget.value as T)}
        >
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
              {count(item.id) ? " (" + count(item.id) + ")" : ""}
            </option>
          ))}
        </select>
      </label>
      {groups.map(([label, ids]) => (
        <div className={styles.group} key={label}>
          <span>{label}</span>
          {ids.map((id) => {
            const item = items.find((candidate) => candidate.id === id);
            if (!item) return null;
            const Icon = item.icon;
            return (
              <a
                key={item.id}
                href={`#${item.id}`}
                className={active === item.id ? "active" : ""}
                aria-current={active === item.id ? "location" : undefined}
                title={item.label}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onSelect(item.id);
                }}
              >
                <Icon aria-hidden="true" />
                <span>{item.label}</span>
                {count(item.id) ? <b>{count(item.id)}</b> : null}
              </a>
            );
          })}
        </div>
      ))}
    </aside>
  );
}
