import { type JsonCanvasDocument, jsonCanvasDocumentSchema } from "@merak/shared";

/**
 * Pure JSON parser for .canvas documents kept separate from @xyflow/react helpers
 * so MarkdownEditor embeds do not pull @xyflow/react into the Markdown bundle.
 */
export function parseCanvasContent(rawContent: string): JsonCanvasDocument {
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return { nodes: [], edges: [] };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    const validated = jsonCanvasDocumentSchema.safeParse(parsed);
    if (validated.success) {
      return validated.data;
    }
    return { nodes: [], edges: [] };
  } catch {
    return { nodes: [], edges: [] };
  }
}
