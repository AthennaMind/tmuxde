import { useEffect, useId } from "react";
import { Select } from "@/shared/ui/kit";
import { configurePreviews } from "./terminalPreviewStore";

const SIZES = [
  { value: "16rem", label: "Small" },
  { value: "20rem", label: "Medium" },
  { value: "32rem", label: "Large" },
];

export function PreviewControls({
  size,
  setSize,
}: {
  size: string;
  setSize: (size: string) => void;
}) {
  const sizeId = useId();
  useEffect(() => {
    configurePreviews({ open: true, hidden: document.hidden });
    return () => configurePreviews({ open: false, hidden: document.hidden });
  }, []);
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <label htmlFor={sizeId}>Preview size</label>
      <Select
        id={sizeId}
        size="sm"
        align="end"
        className="w-28"
        value={size}
        onValueChange={setSize}
        options={SIZES}
      />
    </div>
  );
}
