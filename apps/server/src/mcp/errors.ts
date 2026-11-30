import { TextEditError } from "@merak/shared";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ZodError } from "zod";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
  NotFoundError,
  UnprocessableEntityError,
} from "../services/errors.js";

export class McpToolError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly hint?: string;

  constructor(code: string, message: string, opts?: { details?: unknown; hint?: string }) {
    super(message);
    this.name = "McpToolError";
    this.code = code;
    this.details = opts?.details;
    this.hint = opts?.hint;
  }
}

export class McpScopeError extends McpToolError {
  constructor(message: string) {
    super("FORBIDDEN_SCOPE", message, {
      hint: "Check token scopes (read/write, spaceIds, toolGroups) or call get_workspace to inspect accessible spaces.",
    });
    this.name = "McpScopeError";
  }
}

export class McpValidationError extends McpToolError {
  constructor(message: string, details?: unknown, hint?: string) {
    super("VALIDATION_ERROR", message, { details, hint });
    this.name = "McpValidationError";
  }
}

export class McpNotFoundError extends McpToolError {
  constructor(message: string, hint?: string) {
    super("NOT_FOUND", message, { hint });
    this.name = "McpNotFoundError";
  }
}

export class ToolReceipt {
  readonly structured: Record<string, unknown>;
  readonly textPayload: unknown;

  constructor(
    structured: Record<string, unknown>,
    opts?: { textPayload?: unknown },
  ) {
    this.structured = structured;
    this.textPayload = opts?.textPayload !== undefined ? opts.textPayload : structured;
  }
}

export function toolReceipt(
  structured: Record<string, unknown>,
  opts?: { textPayload?: unknown },
): CallToolResult {
  const payload = opts?.textPayload !== undefined ? opts.textPayload : structured;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: structured,
  };
}

function buildHintForError(code: string, details: unknown): string | undefined {
  if (code === "VERSION_CONFLICT") {
    const d = (details ?? {}) as { currentVersion?: unknown };
    return d.currentVersion !== undefined
      ? `Read the changed slice via read_node(mode: "slice") and retry with expectedVersion: ${String(d.currentVersion)} if safe.`
      : 'Read the latest node via read_node(mode: "slice") before retrying.';
  }
  if (code === "PATCH_NOT_FOUND") {
    return 'Use read_node(mode: "slice") to inspect exact lines and retry with replace_lines or updated find text.';
  }
  if (code === "PATCH_AMBIGUOUS") {
    return "Include more surrounding lines in `find`, set `replaceAll: true`, or switch to `replace_lines`.";
  }
  if (code === "SECTION_NOT_FOUND") {
    return "Pick a heading from `details.availableHeadings` or use `insert_section`.";
  }
  if (code === "INVALID_LINE_RANGE") {
    return 'Check totalLines via read_node(mode: "meta" | "outline") before calling replace_lines.';
  }
  if (code === "NODE_LOCKED") {
    return "This node is locked by a workspace member. Do not retry or change token scopes; ask the user to unlock the page in Merak first.";
  }
  return undefined;
}

export function toolError(err: unknown): CallToolResult {
  if (err instanceof McpToolError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: err.message,
            code: err.code,
            ...(err.hint ? { hint: err.hint } : {}),
            ...(err.details !== undefined ? { details: err.details } : {}),
          }),
        },
      ],
    };
  }

  if (err instanceof TextEditError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: err.message,
            code: err.code,
            hint: buildHintForError(err.code, err.details),
            details: err.details,
          }),
        },
      ],
    };
  }

  if (err instanceof HttpError) {
    let code = err.code ?? "HTTP_ERROR";
    if (err instanceof ConflictError) {
      code = "VERSION_CONFLICT";
    } else if (err instanceof UnprocessableEntityError) {
      const details = err.details as { editCode?: string } | undefined;
      code = details?.editCode ?? "UNPROCESSABLE_ENTITY";
    } else if (err instanceof ForbiddenError) {
      code = err.code && err.code !== "FORBIDDEN" ? err.code : "FORBIDDEN_SCOPE";
    } else if (err instanceof NotFoundError) {
      code = "NOT_FOUND";
    } else if (err instanceof BadRequestError) {
      code = "BAD_REQUEST";
    }

    const hint = buildHintForError(code, err.details);
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: err.message,
            code,
            ...(hint ? { hint } : {}),
            ...(err.details !== undefined ? { details: err.details } : {}),
          }),
        },
      ],
    };
  }

  if (err instanceof ZodError) {
    const details = err.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: `Validation failed: ${details.join("; ")}`,
            code: "VALIDATION_ERROR",
            details: err.issues,
          }),
        },
      ],
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: message, code: "INTERNAL_ERROR" }),
      },
    ],
  };
}

export async function runTool(fn: () => Promise<ToolReceipt>): Promise<CallToolResult> {
  try {
    const result = await fn();
    return toolReceipt(result.structured, { textPayload: result.textPayload });
  } catch (err) {
    return toolError(err);
  }
}
