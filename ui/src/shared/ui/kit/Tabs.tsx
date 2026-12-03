import type { ReactNode } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cx } from "./cx";

export interface TabsProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  children: ReactNode;
  /** Layout only: flex or grid placement of the tab set. */
  className?: string;
}

/** Views of one surface, switched by a tab list. Panels keep their own content. */
export function Tabs<T extends string>({
  value,
  onValueChange,
  children,
  className,
}: TabsProps<T>) {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => onValueChange(next as T)}
      className={className}
    >
      {children}
    </BaseTabs.Root>
  );
}

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
}

export interface TabListProps<T extends string> {
  items: readonly TabItem<T>[];
  "aria-label": string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

/** The tabs of a Tabs set, drawn as a segmented bar of equal parts. */
export function TabList<T extends string>({ items, className, ...aria }: TabListProps<T>) {
  return (
    <BaseTabs.List
      {...aria}
      className={cx(
        "grid auto-cols-fr grid-flow-col gap-0.5 rounded-xl border border-line-subtle",
        "bg-surface-sunken p-1",
        className,
      )}
    >
      {items.map((item) => (
        <BaseTabs.Tab
          key={item.value}
          value={item.value}
          className={cx(
            "flex min-h-9 items-center justify-center rounded-lg px-3 text-sm font-medium",
            "text-text-muted transition-colors hover:text-text-strong pointer-coarse:min-h-11",
            "data-active:bg-brand-subtle data-active:text-brand",
            "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
          )}
        >
          {item.label}
        </BaseTabs.Tab>
      ))}
    </BaseTabs.List>
  );
}

export interface TabPanelProps {
  value: string;
  children: ReactNode;
  /** Layout only: spacing of the panel content. */
  className?: string;
}

/** The content of one tab. It mounts only while its tab is active. */
export function TabPanel({ value, children, className }: TabPanelProps) {
  return (
    <BaseTabs.Panel
      value={value}
      className={cx("outline-none focus-visible:outline-2 focus-visible:outline-brand", className)}
    >
      {children}
    </BaseTabs.Panel>
  );
}
