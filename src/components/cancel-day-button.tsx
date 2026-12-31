"use client";

import { useTransition } from "react";
import { cancelOpenSlotsForDate } from "@/actions/availability";

export function CancelDayButton({ dateKey, openCount }: { dateKey: string; openCount: number }) {
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    const confirmed = window.confirm(
      `Cancel all ${openCount} open slot${openCount === 1 ? "" : "s"} on this day? Students won't be able to book ${
        openCount === 1 ? "it" : "them"
      } anymore.`
    );
    if (!confirmed) return;
    startTransition(() => {
      void cancelOpenSlotsForDate(dateKey);
    });
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      className="text-[10px] font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
    >
      {isPending ? "Cancelling…" : "Cancel day"}
    </button>
  );
}
