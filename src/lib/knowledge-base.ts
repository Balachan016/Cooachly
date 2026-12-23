import "server-only";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { XMLParser } from "fast-xml-parser";

// Caps how much of one uploaded document's text ends up in every support
// bot system prompt — a huge spreadsheet or document shouldn't blow up
// token usage (or cost) on every single chat turn. Comfortably past what
// any realistic FAQ/policy doc needs; the extracted text is still saved
// truncated (not re-derived per message), so re-uploading a trimmed file is
// the fix if this is ever actually hit.
const MAX_EXTRACTED_TEXT_LENGTH = 20_000;

function truncate(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_EXTRACTED_TEXT_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_EXTRACTED_TEXT_LENGTH)}\n\n[...truncated — file is longer than ${MAX_EXTRACTED_TEXT_LENGTH} characters]`;
}

type OrderedNode = Record<string, unknown>;

function tagOf(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ":@") return key;
  }
  return null;
}

function childrenOf(node: OrderedNode, tag: string): OrderedNode[] {
  const value = node[tag];
  return Array.isArray(value) ? (value as OrderedNode[]) : [];
}

function textOfTextNode(tNode: OrderedNode): string {
  let text = "";
  for (const child of childrenOf(tNode, "t")) {
    if (typeof child === "object" && child !== null && "#text" in child) {
      text += String((child as Record<string, unknown>)["#text"] ?? "");
    }
  }
  return text;
}

function textOfRun(rNode: OrderedNode): string {
  let text = "";
  for (const child of childrenOf(rNode, "r")) {
    const tag = tagOf(child);
    if (tag === "t") text += textOfTextNode(child);
    else if (tag === "tab") text += "\t";
    else if (tag === "br") text += "\n";
  }
  return text;
}

/** Collects the visible text of a paragraph (<w:p>) across all its runs, including inside hyperlinks. */
function paragraphText(pChildren: OrderedNode[]): string {
  let text = "";
  for (const child of pChildren) {
    const tag = tagOf(child);
    if (tag === "r") text += textOfRun(child);
    else if (tag === "hyperlink") text += paragraphText(childrenOf(child, "hyperlink"));
  }
  return text;
}

/** Every non-empty table cell's text, for a simple (no merged-cell) table. */
function tableCellTexts(tblChildren: OrderedNode[]): string[] {
  const cells: string[] = [];
  for (const trNode of tblChildren) {
    if (tagOf(trNode) !== "tr") continue;
    for (const tcNode of childrenOf(trNode, "tr")) {
      if (tagOf(tcNode) !== "tc") continue;
      const paragraphs: string[] = [];
      for (const tcChild of childrenOf(tcNode, "tc")) {
        if (tagOf(tcChild) === "p") paragraphs.push(paragraphText(childrenOf(tcChild, "p")).trim());
      }
      const cellText = paragraphs.filter(Boolean).join(" ");
      if (cellText) cells.push(cellText);
    }
  }
  return cells;
}

/**
 * Plain-text dump of a .docx file's body — every paragraph and table cell,
 * in document order. Unlike parseQuestionPaperDocx (src/lib/test-paper-docx.ts),
 * this makes no attempt at the question-paper structure (sections, answer
 * keys, ...) — it's generic reference material for the support bot, so
 * "readable, in order" is all it needs to be.
 */
export async function extractDocxText(buffer: Buffer): Promise<{ text: string } | { error: string }> {
  let xml: string;
  try {
    const zip = await JSZip.loadAsync(buffer);
    const file = zip.file("word/document.xml");
    if (!file) return { error: "This doesn't look like a Word (.docx) file." };
    xml = await file.async("string");
  } catch {
    return { error: "Couldn't open this file — please upload the .docx file as downloaded, without converting or re-saving it." };
  }

  // parseTagValue defaults to true, which would coerce a numeric-looking
  // text node into a JS number, silently mangling anything that starts with
  // digits (a numbered list item, a price, ...). Must stay off.
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    preserveOrder: true,
    textNodeName: "#text",
    parseTagValue: false,
  });

  let body: OrderedNode[];
  try {
    const parsed = parser.parse(xml) as OrderedNode[];
    const docNode = parsed.find((n) => tagOf(n) === "document");
    const docChildren = docNode ? childrenOf(docNode, "document") : [];
    const bodyNode = docChildren.find((n) => tagOf(n) === "body");
    if (!bodyNode) throw new Error("no body");
    body = childrenOf(bodyNode, "body");
  } catch {
    return { error: "Couldn't read this document's contents." };
  }

  const lines: string[] = [];
  for (const node of body) {
    const tag = tagOf(node);
    if (tag === "p") {
      const text = paragraphText(childrenOf(node, "p")).trim();
      if (text) lines.push(text);
    } else if (tag === "tbl") {
      lines.push(...tableCellTexts(childrenOf(node, "tbl")));
    }
  }

  const text = truncate(lines.join("\n"));
  if (!text) return { error: "Couldn't find any text in this document." };
  return { text };
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((r) => r.text).join("");
    if ("result" in value) return cellToString(value.result as ExcelJS.CellValue);
    if ("text" in value) return String(value.text ?? "");
  }
  return String(value).trim();
}

/**
 * Plain-text dump of every worksheet in an .xlsx file — each non-empty
 * row's cells joined with " | ", sheets separated by a "# <sheet name>"
 * heading. A formula cell reads as its last-calculated value, not
 * re-evaluated.
 */
export async function extractXlsxText(buffer: Buffer): Promise<{ text: string } | { error: string }> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs's bundled types predate current @types/node's Buffer generic.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await workbook.xlsx.load(buffer as any);
  } catch {
    return { error: "Couldn't open this file — please upload the .xlsx file as downloaded, without converting or re-saving it." };
  }

  const sheetBlocks: string[] = [];
  for (const worksheet of workbook.worksheets) {
    const rowLines: string[] = [];
    worksheet.eachRow((row) => {
      const values = row.values as ExcelJS.CellValue[]; // 1-indexed; values[0] is unused
      const cells = values
        .slice(1)
        .map((v) => cellToString(v))
        .filter((v) => v.length > 0);
      if (cells.length > 0) rowLines.push(cells.join(" | "));
    });
    if (rowLines.length > 0) sheetBlocks.push(`# ${worksheet.name}\n${rowLines.join("\n")}`);
  }

  const text = truncate(sheetBlocks.join("\n\n"));
  if (!text) return { error: "Couldn't find any data in this spreadsheet." };
  return { text };
}

export type KnowledgeBaseFileType = "docx" | "xlsx";

export function knowledgeBaseFileTypeFor(fileName: string): KnowledgeBaseFileType | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".xlsx")) return "xlsx";
  return null;
}

export async function extractKnowledgeBaseText(
  fileType: KnowledgeBaseFileType,
  buffer: Buffer
): Promise<{ text: string } | { error: string }> {
  return fileType === "docx" ? extractDocxText(buffer) : extractXlsxText(buffer);
}
