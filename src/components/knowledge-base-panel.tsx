"use client";

import { useActionState, useRef, useTransition } from "react";
import type { KnowledgeBaseDocument, User } from "@prisma/client";
import { uploadKnowledgeBaseDocument, deleteKnowledgeBaseDocument } from "@/actions/support-bot";
import { Button, Input } from "@/components/ui";

type DocumentWithUploader = KnowledgeBaseDocument & { uploadedBy: Pick<User, "name"> };

const FILE_TYPE_LABEL: Record<string, string> = { docx: "Word", xlsx: "Excel" };

export function KnowledgeBasePanel({
  documents,
  viewerTimezone,
}: {
  documents: DocumentWithUploader[];
  viewerTimezone: string;
}) {
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: viewerTimezone });

  return (
    <div>
      <h2 className="font-semibold">Knowledge base</h2>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Upload a Word (.docx) or Excel (.xlsx) file — policies, FAQs, pricing sheets, anything the bot should know.
        Its text is read out and given to the bot above alongside every question, in addition to the built-in FAQ.
      </p>

      <div className="mt-4 space-y-2">
        {documents.map((doc) => (
          <DocumentRow key={doc.id} doc={doc} dateFormat={dateFormat} />
        ))}
        {documents.length === 0 && (
          <p className="text-sm text-black/50 dark:text-white/50">No knowledge base documents uploaded yet.</p>
        )}
      </div>

      <UploadForm />
    </div>
  );
}

function DocumentRow({
  doc,
  dateFormat,
}: {
  doc: DocumentWithUploader;
  dateFormat: Intl.DateTimeFormat;
}) {
  const [isPending, startTransition] = useTransition();

  function handleDelete() {
    const confirmed = window.confirm(`Remove "${doc.title}" from the knowledge base? This cannot be undone.`);
    if (!confirmed) return;
    startTransition(() => {
      void deleteKnowledgeBaseDocument(doc.id);
    });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-black/10 px-3 py-2 text-sm dark:border-white/10">
      <div>
        <a
          href={doc.fileUrl}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-brand-700 hover:underline dark:text-brand-400"
        >
          {doc.title}
        </a>
        <span className="ml-2 text-xs text-black/40 dark:text-white/40">
          {FILE_TYPE_LABEL[doc.fileType] ?? doc.fileType} · uploaded by {doc.uploadedBy.name} on{" "}
          {dateFormat.format(doc.createdAt)}
        </span>
      </div>
      <button
        type="button"
        onClick={handleDelete}
        disabled={isPending}
        className="text-xs text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
      >
        {isPending ? "Removing…" : "Remove"}
      </button>
    </div>
  );
}

function UploadForm() {
  const [state, formAction, pending] = useActionState(uploadKnowledgeBaseDocument, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={formRef}
      action={async (fd) => {
        await formAction(fd);
        formRef.current?.reset();
      }}
      className="mt-4 flex flex-wrap items-end gap-2 border-t border-black/5 pt-4 dark:border-white/5"
    >
      <div className="flex-1 min-w-[180px]">
        <label htmlFor="kb-title" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
          Title (optional)
        </label>
        <Input id="kb-title" name="title" placeholder="e.g. Refund policy" />
      </div>
      <input type="file" name="file" accept=".docx,.xlsx" required className="text-xs" />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Uploading…" : "Upload"}
      </Button>
      {state?.message && (
        <span className={`text-sm ${state.success ? "text-brand-700 dark:text-brand-400" : "text-red-600 dark:text-red-400"}`}>
          {state.message}
        </span>
      )}
    </form>
  );
}
