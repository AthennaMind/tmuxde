import type { ComponentType } from "react";

/** An icon component, such as one from lucide-react. The kit sets its size. */
export type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
