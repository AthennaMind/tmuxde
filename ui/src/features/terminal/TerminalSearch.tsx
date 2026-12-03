import { useState, useCallback } from "react";
import { Search, X, ChevronUp, ChevronDown } from "lucide-react";
import { IconButton, TextInput, cx } from "@/shared/ui/kit";

interface TerminalSearchProps {
  onSearch: (term: string) => void;
  onNext?: () => void;
  onPrevious?: () => void;
  onClose: () => void;
  className?: string;
}

export function TerminalSearch({
  onSearch,
  onNext,
  onPrevious,
  onClose,
  className,
}: TerminalSearchProps) {
  const [query, setQuery] = useState("");

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setQuery(e.target.value);
      onSearch(e.target.value);
    },
    [onSearch],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "Enter") {
        if (e.shiftKey) {
          onPrevious?.();
        } else {
          onNext?.();
        }
      }
    },
    [onClose, onNext, onPrevious],
  );

  return (
    <div
      className={cx(
        "flex items-center gap-1 rounded-control border border-line bg-surface-panel px-2 py-1 shadow-float",
        className,
      )}
    >
      <Search className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
      {/* The kit input keeps 16px text on a phone. Below 16px iOS zooms the
          whole page on focus, and the zoom would land on the output you were
          trying to search. A pointer device gets the compact size. */}
      <TextInput
        variant="bare"
        className="flex-1"
        value={query}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder="Search..."
        aria-label="Search terminal output"
        autoFocus
      />
      {/* 44px on a touch screen. A tap that slips off lands on the live
          terminal behind this bar. */}
      <IconButton size="sm" icon={ChevronUp} label="Previous match" onClick={onPrevious} />
      <IconButton size="sm" icon={ChevronDown} label="Next match" onClick={onNext} />
      <IconButton size="sm" icon={X} label="Close search" onClick={onClose} />
    </div>
  );
}
