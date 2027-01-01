"use client";

import { useState, useTransition } from "react";
import { repairStaleBlockedSlotsAction } from "@/actions/admin";
import { Button } from "@/components/ui";

export function RepairBlockedSlotsButton() {
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <div>
      <Button
        variant="secondary"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            const result = await repairStaleBlockedSlotsAction();
            setMessage(result.message);
          })
        }
      >
        {isPending ? "Checking…" : "Run repair now"}
      </Button>
      {message && <p className="mt-3 text-sm text-black/70 dark:text-white/70">{message}</p>}
    </div>
  );
}
