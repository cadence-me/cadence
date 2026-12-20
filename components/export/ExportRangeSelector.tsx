"use client";

import { useState } from "react";

import type { ExportRangeKey, ExportRangeOption } from "@/lib/types/export";

export const EXPORT_RANGE_OPTIONS: ExportRangeOption[] = [
  { key: "7", label: "7 days" },
  { key: "30", label: "30 days" },
  { key: "90", label: "90 days" },
  { key: "all", label: "All time" },
];

type ExportRangeSelectorProps = Readonly<{
  selectedRangeKey: ExportRangeKey;
  disabled?: boolean;
}>;

export function ExportRangeSelector({
  selectedRangeKey,
  disabled = false,
}: ExportRangeSelectorProps) {
  const [activeRangeKey, setActiveRangeKey] = useState(selectedRangeKey);

  return (
    <fieldset className="grid gap-3">
      <legend className="text-sm font-bold text-muted-readable">Range</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {EXPORT_RANGE_OPTIONS.map((option) => {
          const isActive = activeRangeKey === option.key;

          return (
            <label key={option.key} className="cursor-pointer">
              <input
                type="radio"
                name="range"
                value={option.key}
                checked={isActive}
                disabled={disabled}
                onChange={() => setActiveRangeKey(option.key)}
                className="peer sr-only"
              />
              <span
                className={[
                  "product-action min-h-11 py-2 text-sm font-bold peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-3",
                  isActive
                    ? "product-action-primary"
                    : "product-action-secondary",
                ].join(" ")}
              >
                {option.label}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
