"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/dal";
import { uploadFile, deleteFile, isBlobConfigured } from "@/lib/blob";
import { extractKnowledgeBaseText, knowledgeBaseFileTypeFor } from "@/lib/knowledge-base";
import { getSupportBotReply, isSupportBotConfigured, type SupportBotMessage } from "@/lib/support-bot";
import { logAudit } from "@/lib/audit";
import { sitePath } from "@/lib/site";

const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024; // 8MB

/**
 * requireRole below is the same session check every admin page uses — it's
 * not what "no live data" is about. The rule is about the bot itself: see
 * the doc comment on buildSystemPrompt in @/lib/support-bot — it only ever
 * sees the hardcoded FAQ plus these same site-scoped KnowledgeBaseDocument
 * rows, fetched here, never a user/booking/payment record.
 */
export async function sendSupportBotMessage(history: SupportBotMessage[]): Promise<{ reply: string | null; error?: string }> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  if (!isSupportBotConfigured) {
    return { reply: null, error: "OpenAI isn't configured, so the support bot can't reply yet." };
  }
  if (history.length === 0) return { reply: null, error: "Nothing to send." };

  const documents = await prisma.knowledgeBaseDocument.findMany({
    where: { site: session.site },
    orderBy: { createdAt: "asc" },
    select: { title: true, extractedText: true },
  });

  const reply = await getSupportBotReply(
    session.site,
    history,
    documents.map((d) => ({ title: d.title, text: d.extractedText }))
  );
  if (!reply) return { reply: null, error: "The bot couldn't generate a reply — try again." };
  return { reply };
}

export type KnowledgeBaseUploadState = { message?: string; success?: true } | undefined;

/**
 * Admin/superadmin: uploads a Word (.docx) or Excel (.xlsx) file, extracts
 * its plain text (see @/lib/knowledge-base), and stores both the original
 * file (for admins to re-download/review) and the extracted text (what the
 * support bot actually reads — see sendSupportBotMessage above) as one
 * KnowledgeBaseDocument row, scoped to the uploader's own site.
 */
export async function uploadKnowledgeBaseDocument(
  _state: KnowledgeBaseUploadState,
  formData: FormData
): Promise<KnowledgeBaseUploadState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { message: "Please choose a file." };
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return { message: "File is too large (max 8MB)." };
  }

  const fileType = knowledgeBaseFileTypeFor(file.name);
  if (!fileType) {
    return { message: "Only Word (.docx) or Excel (.xlsx) files are supported." };
  }

  if (!isBlobConfigured) {
    return { message: "File storage isn't configured yet. Ask an admin to set up Vercel Blob." };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const extracted = await extractKnowledgeBaseText(fileType, buffer);
  if ("error" in extracted) return { message: extracted.error };

  const uploaded = await uploadFile({ pathname: `knowledge-base/${session.site}/${Date.now()}-${file.name}`, file });
  if (!uploaded.url) return { message: "Upload failed. Please try again." };

  const title = String(formData.get("title") ?? "").trim() || file.name;

  const doc = await prisma.knowledgeBaseDocument.create({
    data: {
      site: session.site,
      title,
      fileUrl: uploaded.url,
      fileType,
      extractedText: extracted.text,
      uploadedById: session.userId,
    },
  });

  await logAudit({
    site: session.site,
    action: "KNOWLEDGE_BASE_DOCUMENT_UPLOADED",
    actorId: session.userId,
    targetType: "KnowledgeBaseDocument",
    targetId: doc.id,
    detail: `Uploaded "${title}" (${fileType})`,
  });

  revalidatePath(sitePath(session.site, "/admin/support-bot"));

  return { message: "Uploaded — the bot will use this starting with its next reply.", success: true };
}

/** Admin/superadmin: deletes a knowledge base document (its file and DB row), scoped to the caller's own site. */
export async function deleteKnowledgeBaseDocument(documentId: string): Promise<void> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const doc = await prisma.knowledgeBaseDocument.findUnique({ where: { id: documentId } });
  if (!doc) return;
  if (session.role !== "SUPERADMIN" && doc.site !== session.site) return;

  await deleteFile(doc.fileUrl);
  await prisma.knowledgeBaseDocument.delete({ where: { id: documentId } });

  await logAudit({
    site: doc.site,
    action: "KNOWLEDGE_BASE_DOCUMENT_DELETED",
    actorId: session.userId,
    targetType: "KnowledgeBaseDocument",
    targetId: documentId,
    detail: `Deleted "${doc.title}"`,
  });

  revalidatePath(sitePath(doc.site, "/admin/support-bot"));
}
