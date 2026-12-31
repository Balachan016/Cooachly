"use client";

import { useTransition } from "react";
import { cancelOpenSlot } from "@/actions/availability";

export function CancelSlotButton({ startAtIso }: { startAtIso: string }) {
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    const confirmed = window.confirm("Cancel this open slot? Students won't be able to book it anymore.");
    if (!confirmed) return;
    startTransition(() => {
      void cancelOpenSlot(startAtIso);
    });
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      className="shrink-0 text-[10px] font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
    >
      {isPending ? "…" : "Cancel"}
    </button>
  );
}
