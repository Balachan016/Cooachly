"use client";

import { useActionState, useRef, useTransition } from "react";
import type { Attachment, AttachmentKind } from "@prisma/client";
import { uploadAttachment, deleteAttachment } from "@/actions/attachments";
import { Button } from "@/components/ui";

export function AttachmentPanel({
  bookingId,
  attachments,
  canUploadTest,
  canUploadAnswer,
  canDelete = false,
}: {
  bookingId: string;
  attachments: Attachment[];
  canUploadTest: boolean;
  canUploadAnswer: boolean;
  /** Admin-only — shows a Delete control next to each file. */
  canDelete?: boolean;
}) {
  const testFiles = attachments.filter((a) => a.kind === "TEST");
  const answerFiles = attachments.filter((a) => a.kind === "ANSWER");

  if (!canUploadTest && !canUploadAnswer && testFiles.length === 0 && answerFiles.length === 0) {
    return null;
  }

  return (
    <div className="mt-3 space-y-2 text-sm">
      <FileList label="Documents" files={testFiles} canDelete={canDelete} />
      <FileList label="Answers" files={answerFiles} canDelete={canDelete} />
      {canUploadTest && <UploadForm bookingId={bookingId} kind="TEST" label="Share a document" />}
      {canUploadAnswer && <UploadForm bookingId={bookingId} kind="ANSWER" label="Upload your answer" />}
    </div>
  );
}

function FileList({ label, files, canDelete }: { label: string; files: Attachment[]; canDelete: boolean }) {
  if (files.length === 0) return null;
  return (
    <div>
      <span className="font-medium text-black/60 dark:text-white/60">{label}: </span>
      {files.map((f, i) => (
        <span key={f.id} className="inline-flex items-center gap-1.5">
          {i > 0 && <span>,&nbsp;</span>}
          <a
            href={f.fileUrl}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand-700 hover:underline dark:text-brand-400"
          >
            {f.fileName}
          </a>
          {canDelete && <DeleteFileButton attachmentId={f.id} fileName={f.fileName} />}
        </span>
      ))}
    </div>
  );
}

function DeleteFileButton({ attachmentId, fileName }: { attachmentId: string; fileName: string }) {
  const [isPending, startTransition] = useTransition();

  function handleDelete() {
    const confirmed = window.confirm(`Permanently delete "${fileName}"? This cannot be undone.`);
    if (!confirmed) return;
    startTransition(() => {
      void deleteAttachment(attachmentId);
    });
  }

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={isPending}
      className="text-xs text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
    >
      {isPending ? "Deleting…" : "Delete"}
    </button>
  );
}

function UploadForm({ bookingId, kind, label }: { bookingId: string; kind: AttachmentKind; label: string }) {
  const action = uploadAttachment.bind(null, bookingId, kind);
  const [state, formAction, pending] = useActionState(action, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={formRef}
      action={async (fd) => {
        await formAction(fd);
        formRef.current?.reset();
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="file" name="file" required className="text-xs" />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Uploading…" : label}
      </Button>
      {state?.message && (
        <span className={state.success ? "text-brand-700 dark:text-brand-400" : "text-red-600 dark:text-red-400"}>
          {state.message}
        </span>
      )}
    </form>
  );
}
