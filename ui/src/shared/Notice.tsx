import { cx } from "@/shared/ui/kit";

/** One line of status or error text inside a panel. */
export function Notice({
  children,
  error = false,
}: {
  children: React.ReactNode;
  error?: boolean;
}) {
  return (
    <p
      role={error ? "alert" : "status"}
      className={cx(
        "px-4 py-6 text-sm leading-relaxed",
        error ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}
