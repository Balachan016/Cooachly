import "server-only";
import type { Site } from "@prisma/client";
import { SITE_CONFIG } from "@/lib/site";

const apiKey = process.env.OPENAI_API_KEY;

export const isSupportBotConfigured = Boolean(apiKey);

export type SupportBotMessage = { role: "user" | "assistant"; content: string };

export type KnowledgeBaseEntry = { title: string; text: string };

/**
 * Rule #1 for this bot: it never gets access to any live, per-person data —
 * no booking, account, or payment record. The system prompt below is built
 * only from (a) the hardcoded FAQ derived from SITE_CONFIG and (b) whatever
 * static reference documents an admin has chosen to upload to the
 * knowledge base (see @/lib/knowledge-base and the KnowledgeBaseDocument
 * model) — the caller (@/actions/support-bot.ts) fetches those by site and
 * passes them in here as plain title/text pairs. That's the one place this
 * file's prompt-building touches anything admin-curated; it still never
 * queries a user, booking, or payment, and has no tool-calling, so it has
 * no way to look up anything beyond what's in these two static sources.
 */
function buildSystemPrompt(site: Site, knowledgeBase: KnowledgeBaseEntry[]): string {
  const config = SITE_CONFIG[site];
  const lines = [
    `You are a customer-support assistant for ${config.brandName}, a platform for ${config.description}`,
    `This is an internal admin tool for testing how you answer enquiries — you are NOT connected to any database, booking system, or user account, and you must never claim otherwise.`,
    `How ${config.brandName} works, in general terms:`,
    `- Students book scheduled 1:1 sessions with professors/gurus across timezones.`,
    `- Sessions happen over video call; completed sessions get an AI-generated summary.`,
    `- Payments and billing are handled per site policy; you don't have visibility into any specific student's or professor's account, balance, or booking.`,
    `- A free demo session is available for prospective students before they commit.`,
  ];

  if (knowledgeBase.length > 0) {
    lines.push(
      `Reference material uploaded by the support team (policies, FAQs, pricing, etc.) — prefer this over the generalities above when it's relevant, but it still never covers a specific person's booking, account, or payment:`
    );
    for (const doc of knowledgeBase) {
      lines.push(`--- ${doc.title} ---`, doc.text);
    }
  }

  lines.push(
    `Ground rules:`,
    `- Answer only general questions about how the platform works, policies, and how to get help.`,
    `- If asked about a specific booking, payment, account, or anything that would require looking something up, say you can't access that and point them to a human: ${config.supportEmail} or ${config.supportPhone}.`,
    `- Never invent specific facts (prices, dates, names) you weren't given here.`,
    `- Keep answers short and friendly.`
  );
  return lines.join("\n");
}

export async function getSupportBotReply(
  site: Site,
  history: SupportBotMessage[],
  knowledgeBase: KnowledgeBaseEntry[] = []
): Promise<string | null> {
  if (!apiKey) return null;

  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "system", content: buildSystemPrompt(site, knowledgeBase) }, ...history],
        temperature: 0.4,
      }),
    });

    if (!res.ok) {
      console.error("Failed to get support bot reply", await res.text());
      return null;
    }

    const data = (await res.json()) as { choices: { message: { content: string } }[] };
    return data.choices[0]?.message?.content ?? null;
  } catch (err) {
    console.error("Failed to reach OpenAI for support bot reply", err);
    return null;
  }
}
