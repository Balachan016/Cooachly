"use client";

import { useState } from "react";

/**
 * A dropdown that looks like <Select> but lets several values be checked at
 * once — each checked box shares `name`, so a surrounding `<form method="get">`
 * submits it as a repeated query param (?student=a&student=b), which Next's
 * searchParams already parses as a string[] with no extra wiring needed.
 * Client-only (like AutoSubmitSelect) so the summary label can update live as
 * boxes are checked, before the form is actually submitted.
 */
export function CheckboxMultiSelect({
  name,
  options,
  defaultSelected,
  placeholder,
  className = "",
}: {
  name: string;
  options: { value: string; label: string }[];
  defaultSelected: string[];
  placeholder: string;
  className?: string;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set(defaultSelected));

  function toggle(value: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  const summaryLabel =
    selected.size === 0
      ? placeholder
      : selected.size === 1
        ? (options.find((o) => o.value === [...selected][0])?.label ?? placeholder)
        : `${selected.size} selected`;

  return (
    <details className={`group relative ${className}`}>
      <summary
        className="flex cursor-pointer list-none items-center justify-between rounded-lg border border-black/15 bg-white px-3 py-2 text-sm outline-none focus:border-brand-600 focus:ring-1 focus:ring-brand-600 dark:border-white/15 dark:bg-neutral-800 [&::-webkit-details-marker]:hidden"
      >
        <span className="truncate">{summaryLabel}</span>
        <span aria-hidden className="ml-2 shrink-0 text-black/40 dark:text-white/40">
          ▾
        </span>
      </summary>
      <div className="absolute z-10 mt-1 max-h-60 w-full min-w-max overflow-y-auto rounded-lg border border-black/15 bg-white p-1 shadow-lg dark:border-white/15 dark:bg-neutral-800">
        {options.length === 0 && (
          <p className="px-2 py-1 text-sm text-black/40 dark:text-white/40">No options.</p>
        )}
        {options.map((o) => (
          <label
            key={o.value}
            className="flex cursor-pointer items-center gap-2 whitespace-nowrap rounded px-2 py-1 text-sm hover:bg-black/5 dark:hover:bg-white/10"
          >
            <input
              type="checkbox"
              name={name}
              value={o.value}
              checked={selected.has(o.value)}
              onChange={() => toggle(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </details>
  );
}
