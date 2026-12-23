import { requireRole, getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { Card } from "@/components/ui";
import { KnowledgeBasePanel } from "@/components/knowledge-base-panel";
import { ChatPanel } from "./chat-panel";

export default async function SupportBotPage() {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";

  const documents = await prisma.knowledgeBaseDocument.findMany({
    where: { site: session.site },
    orderBy: { createdAt: "desc" },
    include: { uploadedBy: { select: { name: true } } },
  });

  return (
    <div>
      <h1 className="text-2xl font-semibold">Support bot</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        A test chatbot for handling general enquiries. It has no access to our database or any account/booking
        data — it only answers from the static FAQ and the knowledge base below, and will say so for anything it
        can&apos;t answer.
      </p>

      <Card className="mt-6">
        <ChatPanel />
      </Card>

      <Card className="mt-6">
        <KnowledgeBasePanel documents={documents} viewerTimezone={viewerTimezone} />
      </Card>
    </div>
  );
}
