"use client";

import { useTransition } from "react";
import type { Attachment, Booking, User } from "@prisma/client";
import { deleteAttachment } from "@/actions/attachments";
import { Badge, Button } from "@/components/ui";

type AttachmentWithParties = Attachment & {
  booking: Booking & { student: User; professor: User };
  uploadedBy: { name: string };
};

export function DocumentRow({
  attachment,
  viewerTimezone,
}: {
  attachment: AttachmentWithParties;
  viewerTimezone: string;
}) {
  const [isDeleting, startDelete] = useTransition();

  function handleDelete() {
    const confirmed = window.confirm(`Permanently delete "${attachment.fileName}"? This cannot be undone.`);
    if (!confirmed) return;
    startDelete(() => {
      void deleteAttachment(attachment.id);
    });
  }

  return (
    <tr className="border-b border-black/5 last:border-0 dark:border-white/5">
      <td className="py-2 pr-3">
        <a
          href={attachment.fileUrl}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-brand-700 hover:underline dark:text-brand-400"
        >
          {attachment.fileName}
        </a>
      </td>
      <td className="py-2 pr-3">
        <Badge tone={attachment.kind === "TEST" ? "default" : "success"}>
          {attachment.kind === "TEST" ? "Document" : "Answer"}
        </Badge>
      </td>
      <td className="py-2 pr-3">{attachment.booking.student.name}</td>
      <td className="py-2 pr-3">{attachment.booking.professor.name}</td>
      <td className="py-2 pr-3">{attachment.uploadedBy.name}</td>
      <td className="py-2 pr-3 whitespace-nowrap">
        {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone }).format(attachment.createdAt)}
      </td>
      <td className="py-2 pl-3">
        <Button variant="danger" disabled={isDeleting} onClick={handleDelete}>
          {isDeleting ? "Deleting…" : "Delete"}
        </Button>
      </td>
    </tr>
  );
}
