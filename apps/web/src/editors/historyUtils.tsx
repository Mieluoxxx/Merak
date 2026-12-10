import type {
  InlineDiffSpan,
  MarkdownBlock,
  NodeRevisionDto,
} from "@merak/shared";
import type { ReactNode } from "react";
import { getCollabColorForUser } from "../lib/collab-provider.js";

export type RevisionGroupingMode = "1m" | "15m" | "1h" | "bookmarks";

export interface RevisionGroupActor {
  id: string;
  name: string;
  actorType: "human" | "agent";
  color: string;
}

export interface RevisionGroup {
  id: string;
  /** Newest (representative) revision shown when clicking this group. */
  head: NodeRevisionDto;
  /** Oldest revision inside this bucket (used to find the baseline right before this group). */
  tail: NodeRevisionDto;
  revisions: NodeRevisionDto[];
  actors: RevisionGroupActor[];
  totalEdits: number;
  timestamp: string;
}

const GROUP_WINDOW_MS: Record<Exclude<RevisionGroupingMode, "bookmarks">, number> = {
  "1m": 60 * 1000,
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
};

export function getRevisionActorName(rev: NodeRevisionDto): string {
  if (rev.actorType === "agent") {
    return rev.tokenName || rev.actorName || rev.actorId;
  }
  return rev.actorName || rev.actorId;
}

export function getRevisionActorColor(actorId: string, actorType: "human" | "agent"): string {
  if (actorType === "agent") {
    return "#9a6dd7";
  }
  return getCollabColorForUser(actorId);
}

/**
 * Formats timestamps in Notion's clean Chinese style:
 * - Today: "今天 00:31"
 * - Yesterday: "昨天 21:14"
 * - Same year: "11月8日 02:41"
 * - Earlier year: "2025年7月22日 12:44"
 */
export function formatNotionTimestamp(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const date = new Date(time);
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const hhmm = `${hh}:${mm}`;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / (24 * 60 * 60 * 1000));

  if (dayDiff === 0) return `今天 ${hhmm}`;
  if (dayDiff === 1) return `昨天 ${hhmm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
}

export function formatNotionShortDate(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const date = new Date(time);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / (24 * 60 * 60 * 1000));

  if (dayDiff === 0) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `今天 ${hh}:${mm}`;
  }
  if (dayDiff === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function groupRevisions(
  revisions: readonly NodeRevisionDto[],
  mode: RevisionGroupingMode,
): RevisionGroup[] {
  if (mode === "bookmarks") {
    return revisions
      .filter((r) => Boolean(r.isPinned))
      .map((rev) => ({
        id: rev.id,
        head: rev,
        tail: rev,
        revisions: [rev],
        actors: [
          {
            id: rev.actorId,
            name: getRevisionActorName(rev),
            actorType: rev.actorType,
            color: getRevisionActorColor(rev.actorId, rev.actorType),
          },
        ],
        totalEdits: rev.editCount ?? 1,
        timestamp: rev.updatedAt ?? rev.createdAt,
      }));
  }

  const windowMs = GROUP_WINDOW_MS[mode];
  const groups: RevisionGroup[] = [];

  for (const rev of revisions) {
    const ts = rev.updatedAt ?? rev.createdAt;
    const revTime = Date.parse(ts);
    const prev = groups[groups.length - 1];

    // Never swallow pinned milestones, restores, or the newest revision when grouping into coarser buckets.
    const canMerge =
      prev &&
      mode !== "1m" &&
      !rev.isPinned &&
      !prev.head.isPinned &&
      Number.isFinite(revTime) &&
      Number.isFinite(Date.parse(prev.timestamp)) &&
      Math.abs(Date.parse(prev.timestamp) - revTime) <= windowMs;

    if (canMerge) {
      prev.revisions.push(rev);
      prev.tail = rev;
      prev.totalEdits += rev.editCount ?? 1;
      const actorKey = `${rev.actorType}:${rev.actorId}:${rev.tokenName ?? ""}`;
      if (!prev.actors.some((a) => `${a.actorType}:${a.id}:${a.name}` === actorKey || a.id === rev.actorId)) {
        prev.actors.push({
          id: rev.actorId,
          name: getRevisionActorName(rev),
          actorType: rev.actorType,
          color: getRevisionActorColor(rev.actorId, rev.actorType),
        });
      }
    } else {
      groups.push({
        id: rev.id,
        head: rev,
        tail: rev,
        revisions: [rev],
        actors: [
          {
            id: rev.actorId,
            name: getRevisionActorName(rev),
            actorType: rev.actorType,
            color: getRevisionActorColor(rev.actorId, rev.actorType),
          },
        ],
        totalEdits: rev.editCount ?? 1,
        timestamp: ts,
      });
    }
  }

  return groups;
}

/**
 * Lightweight, safe inline Markdown renderer (bold, italic, inline code, links, strikethrough)
 * using React elements only (no raw HTML injection).
 */
export function renderInlineMarkdown(text: string): ReactNode {
  if (!text) return null;
  const parts: ReactNode[] = [];
  const tokenRe =
    /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|\[([^\]]+)\]\(([^)\s]+)\))/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(text.slice(lastIdx, match.index));
    }
    const token = match[0]!;
    const k = `m_${keyIdx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={k} className="merak-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      parts.push(<strong key={k}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      parts.push(<del key={k}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(<em key={k}>{token.slice(1, -1)}</em>);
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const href = match[3];
      const safeHref = /^(https?:|mailto:|\/)/i.test(href) ? href : "#";
      parts.push(
        <a
          key={k}
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "inherit", textDecoration: "underline", opacity: 0.9 }}
        >
          {match[2]}
        </a>,
      );
    } else {
      parts.push(token);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts;
}

export function renderInlineDiffSpans(spans: readonly InlineDiffSpan[]): ReactNode {
  return spans.map((span, idx) => {
    if (span.kind === "delete") {
      return (
        <del key={idx} className="merak-inline-del">
          {span.text}
        </del>
      );
    }
    if (span.kind === "insert") {
      return (
        <ins key={idx} className="merak-inline-ins" style={{ textDecoration: "none" }}>
          {span.text}
        </ins>
      );
    }
    return <span key={idx}>{renderInlineMarkdown(span.text)}</span>;
  });
}

export function renderMarkdownBlock(
  block: MarkdownBlock,
  overrideContent?: ReactNode,
): ReactNode {
  const body = overrideContent ?? renderInlineMarkdown(block.text);

  switch (block.kind) {
    case "heading": {
      const level = Math.min(Math.max(block.level ?? 2, 1), 6);
      if (level === 1) return <h1>{body}</h1>;
      if (level === 2) return <h2>{body}</h2>;
      if (level === 3) return <h3>{body}</h3>;
      if (level === 4) return <h4>{body}</h4>;
      if (level === 5) return <h5>{body}</h5>;
      return <h6>{body}</h6>;
    }
    case "code":
      return (
        <pre className="merak-history-code">
          {block.language ? (
            <div
              style={{
                fontSize: "11px",
                opacity: 0.55,
                marginBottom: "6px",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
              }}
            >
              {block.language}
            </div>
          ) : null}
          <code>{overrideContent ?? (block.codeBody ?? block.text)}</code>
        </pre>
      );
    case "table": {
      const rows = block.tableRows ?? [];
      if (rows.length === 0) return <p>{body}</p>;
      const header = rows[0]!;
      const bodyRows = rows.slice(1);
      return (
        <table className="merak-history-table">
          <thead>
            <tr>
              {header.map((cell, ci) => (
                <th key={ci}>{renderInlineMarkdown(cell)}</th>
              ))}
            </tr>
          </thead>
          {bodyRows.length > 0 ? (
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInlineMarkdown(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          ) : null}
        </table>
      );
    }
    case "quote":
      return <blockquote>{body}</blockquote>;
    case "listItem": {
      const marker = block.listMarker ?? "•";
      const isOrdered = /^\d+\.$/.test(marker);
      const isCheck = marker.startsWith("- [");
      const checked = marker.toLowerCase() === "- [x]";
      const indentPx = Math.min((block.indent ?? 0) * 10, 64);
      return (
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: "8px",
            paddingLeft: `${indentPx + 4}px`,
            marginBlock: "4px",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              flexShrink: 0,
              minWidth: isOrdered ? "18px" : "12px",
              opacity: 0.72,
              fontWeight: isOrdered ? 500 : 700,
              fontSize: isCheck ? "13px" : undefined,
            }}
          >
            {isCheck ? (checked ? "☑" : "☐") : isOrdered ? marker : "•"}
          </span>
          <div style={{ flex: "1 1 auto", minWidth: 0 }}>{body}</div>
        </div>
      );
    }
    case "divider":
      return <hr />;
    case "equation":
      return (
        <pre className="merak-history-code" style={{ textAlign: "center" }}>
          <code>{overrideContent ?? block.text}</code>
        </pre>
      );
    case "image":
    case "directive":
      return (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: "6px",
            background: "rgba(127, 127, 127, 0.09)",
            fontFamily:
              '"JetBrains Mono", "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
            fontSize: "12px",
            opacity: 0.85,
            marginBlock: "6px",
          }}
        >
          {body}
        </div>
      );
    default:
      return <p>{body}</p>;
  }
}

export function getBlockKindLabelZh(block: MarkdownBlock): string {
  switch (block.kind) {
    case "heading":
      return `标题 ${block.level ?? 1}`;
    case "code":
      return block.language ? `代码 - ${block.language}` : "代码块";
    case "table":
      return "表格";
    case "quote":
      return "引用";
    case "listItem":
      return "列表";
    case "equation":
      return "公式";
    case "image":
      return "图片";
    case "directive":
      return "嵌入块";
    case "divider":
      return "分割线";
    default:
      return "文本";
  }
}
