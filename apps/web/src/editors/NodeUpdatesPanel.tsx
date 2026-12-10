import {
  computeMarkdownBlockDiff,
  computeTextDiff,
  type MarkdownBlockDiffItem,
  type NodeDetailDto,
  type NodeRevisionDto,
} from "@merak/shared";
import { Badge } from "@merak/ui";
import { colors, font, radius, shadow, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Bookmark,
  Bot,
  ChevronsRight,
  Clock,
  Database,
  FileText,
  History,
  User,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  fetchNodeRevision,
  fetchNodeRevisions,
  fetchNodeRevisionStats,
  formatBytes,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import { countWordsAndChars } from "./blockMetrics.js";
import {
  formatNotionShortDate,
  getBlockKindLabelZh,
  getRevisionActorColor,
  getRevisionActorName,
} from "./historyUtils.js";
import { formatFullTimestamp } from "./shared.js";

export interface NodeUpdatesPanelProps {
  open: boolean;
  onClose: () => void;
  node: NodeDetailDto;
  spaceName?: string;
  draftContent: string;
  onOpenVersionHistory: (version?: number) => void;
}

type UpdatesTab = "updates" | "analytics";

const UPDATES_PAGE_SIZE = 20;
const INITIAL_SNIPPETS_LIMIT = 5;
const NARROW_MEDIA = "@media (max-width: 899px)" as const;

const styles = stylex.create({
  panel: {
    position: {
      default: "relative",
      [NARROW_MEDIA]: "fixed",
    },
    top: {
      default: "auto",
      [NARROW_MEDIA]: 0,
    },
    right: {
      default: "auto",
      [NARROW_MEDIA]: 0,
    },
    bottom: {
      default: "auto",
      [NARROW_MEDIA]: 0,
    },
    zIndex: {
      default: "auto",
      [NARROW_MEDIA]: 260,
    },
    width: {
      default: "360px",
      [NARROW_MEDIA]: "min(380px, 100dvw)",
    },
    height: "100%",
    display: "flex",
    flexDirection: "column",
    backgroundColor: colors.bgSubtle,
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: colors.borderSubtle,
    boxShadow: {
      default: "none",
      [NARROW_MEDIA]: shadow.lg,
    },
    flexShrink: 0,
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingInline: "12px",
    height: "44px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    flexShrink: 0,
  },
  collapseBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    cursor: "pointer",
  },
  tabsBar: {
    display: "flex",
    alignItems: "center",
    gap: "16px",
    paddingInline: "16px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    flexShrink: 0,
  },
  tabBtn: {
    position: "relative",
    paddingBlock: "10px",
    paddingInline: "2px",
    borderWidth: 0,
    borderBottomWidth: "2px",
    borderBottomStyle: "solid",
    borderBottomColor: "transparent",
    backgroundColor: "transparent",
    color: colors.textMuted,
    fontSize: font.sizeSm,
    fontWeight: 500,
    fontFamily: font.sans,
    cursor: "pointer",
  },
  tabBtnActive: {
    color: colors.text,
    fontWeight: 600,
    borderBottomColor: colors.text,
  },
  scrollBody: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: "12px 14px 24px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  entryCard: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingBottom: "14px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  entryHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
  },
  entryActorRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
    minWidth: 0,
  },
  avatar: {
    width: "24px",
    height: "24px",
    borderRadius: radius.full,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "11px",
    fontWeight: 600,
    color: "#ffffff",
    flexShrink: 0,
    marginTop: "1px",
  },
  entryTitleWrap: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  entryTitle: {
    fontSize: font.sizeSm,
    color: colors.text,
    lineHeight: 1.4,
    wordBreak: "break-word",
  },
  entrySub: {
    fontSize: "11.5px",
    color: colors.textMuted,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
  },
  jumpHistoryBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    cursor: "pointer",
    flexShrink: 0,
  },
  snippetList: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingLeft: "34px",
  },
  snippetItem: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    fontSize: "12.5px",
    lineHeight: 1.5,
  },
  snippetLabel: {
    fontSize: "11px",
    color: colors.textSubtle,
  },
  snippetDeletedText: {
    color: colors.textMuted,
    textDecoration: "line-through",
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    wordBreak: "break-word",
  },
  snippetQuoteBox: {
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: colors.border,
    paddingLeft: "8px",
    color: colors.textMuted,
    fontSize: "12px",
  },
  snippetCodeBox: {
    margin: 0,
    padding: "8px 10px",
    borderRadius: radius.sm,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    fontFamily: font.mono,
    fontSize: "11px",
    lineHeight: 1.5,
    color: colors.text,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    maxHeight: "150px",
    overflow: "hidden",
  },
  snippetAddedText: {
    color: colors.text,
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    wordBreak: "break-word",
  },
  expandLink: {
    alignSelf: "flex-start",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.textMuted,
    fontSize: "12px",
    fontFamily: font.sans,
    cursor: "pointer",
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
  },
  loadMoreBtn: {
    width: "100%",
    paddingBlock: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontSize: "12px",
    fontFamily: font.sans,
    cursor: "pointer",
  },
  // Analytics styles
  kpiGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
  },
  kpiCard: {
    padding: "10px 12px",
    borderRadius: radius.md,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  kpiLabel: {
    fontSize: "11px",
    color: colors.textMuted,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
  },
  kpiValue: {
    fontSize: "20px",
    fontWeight: 700,
    color: colors.text,
    lineHeight: 1.2,
  },
  kpiSub: {
    fontSize: "11px",
    color: colors.textSubtle,
  },
  sectionCard: {
    padding: "12px",
    borderRadius: radius.md,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  sectionTitle: {
    fontSize: "12px",
    fontWeight: 600,
    color: colors.text,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  chartRow: {
    display: "grid",
    gridTemplateColumns: "repeat(14, minmax(0, 1fr))",
    alignItems: "end",
    gap: "4px",
    height: "68px",
    paddingTop: "8px",
  },
  chartBarCol: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-end",
    height: "100%",
    gap: "4px",
  },
  chartBar: {
    width: "100%",
    borderRadius: "3px 3px 1px 1px",
    backgroundColor: colors.accent,
    minHeight: "3px",
  },
  chartBarEmpty: {
    backgroundColor: colors.borderSubtle,
    height: "3px",
  },
  chartAxis: {
    display: "flex",
    justifyContent: "space-between",
    fontSize: "10.5px",
    color: colors.textSubtle,
  },
  contribList: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  contribRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    fontSize: "12.5px",
  },
  contribLeft: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
  },
  contribName: {
    fontWeight: 500,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  contribMeta: {
    fontSize: "11px",
    color: colors.textMuted,
    flexShrink: 0,
  },
  emptyText: {
    padding: space.lg,
    fontSize: font.sizeSm,
    color: colors.textMuted,
    textAlign: "center",
  },
});

interface UpdateFeedCardProps {
  node: NodeDetailDto;
  spaceName?: string;
  revision: NodeRevisionDto;
  prevVersion: number | null;
  autoLoadDiff: boolean;
  onOpenVersionHistory: (version: number) => void;
}

function summarizeActionVerb(rev: NodeRevisionDto): string {
  if (rev.summary === "created") return "创建了";
  if (rev.summary?.startsWith("restored")) return "恢复了";
  return "编辑了";
}

function UpdateFeedCard({
  node,
  spaceName,
  revision,
  prevVersion,
  autoLoadDiff,
  onOpenVersionHistory,
}: UpdateFeedCardProps) {
  const [diffEnabled, setDiffEnabled] = useState(autoLoadDiff);
  const [expandedAll, setExpandedAll] = useState(false);

  const curQuery = useQuery({
    queryKey: workspaceQueryKeys.revision(node.id, revision.version),
    queryFn: () => fetchNodeRevision(node.id, revision.version),
    enabled: diffEnabled,
    staleTime: 5 * 60 * 1000,
  });

  const prevQuery = useQuery({
    queryKey: workspaceQueryKeys.revision(node.id, prevVersion ?? 0),
    queryFn: () => fetchNodeRevision(node.id, prevVersion!),
    enabled: diffEnabled && prevVersion !== null,
    staleTime: 5 * 60 * 1000,
  });

  const actorName = getRevisionActorName(revision);
  const actorColor = getRevisionActorColor(revision.actorId, revision.actorType);
  const initial = actorName.trim().slice(0, 1).toUpperCase() || "?";
  const ts = revision.updatedAt ?? revision.createdAt;

  const snippetItems = useMemo(() => {
    if (!curQuery.data) return null;
    if (prevVersion !== null && !prevQuery.data) return null;
    const beforeContent = prevQuery.data?.content ?? "";
    const afterContent = curQuery.data.content;

    if (node.type === "doc") {
      const diff = computeMarkdownBlockDiff(beforeContent, afterContent);
      const changed: Array<
        | { kind: "deleted"; blockKind: string; text: string; isQuote: boolean; isCode: boolean }
        | { kind: "added"; blockKind: string; text: string; isQuote: boolean; isCode: boolean }
        | { kind: "modified"; blockKind: string; beforeText: string; afterText: string }
      > = [];

      for (const item of diff.items as MarkdownBlockDiffItem[]) {
        if (item.kind === "deleted") {
          for (const b of item.blocks) {
            changed.push({
              kind: "deleted",
              blockKind: getBlockKindLabelZh(b),
              text: b.text || b.raw,
              isQuote: b.kind === "quote",
              isCode: b.kind === "code",
            });
          }
        } else if (item.kind === "inserted") {
          changed.push({
            kind: "added",
            blockKind: getBlockKindLabelZh(item.block),
            text: item.block.codeBody ?? item.block.text ?? item.block.raw,
            isQuote: item.block.kind === "quote",
            isCode: item.block.kind === "code",
          });
        } else if (item.kind === "modified") {
          changed.push({
            kind: "modified",
            blockKind: getBlockKindLabelZh(item.after),
            beforeText: item.before.text,
            afterText: item.after.text,
          });
        }
      }
      return { kind: "blocks" as const, items: changed };
    }

    const lineDiff = computeTextDiff(beforeContent, afterContent, { contextLines: 1 });
    return {
      kind: "lines" as const,
      additions: lineDiff.additions,
      deletions: lineDiff.deletions,
      identical: lineDiff.identical,
    };
  }, [curQuery.data, prevQuery.data, prevVersion, node.type]);

  return (
    <article {...stylex.props(styles.entryCard)}>
      <div {...stylex.props(styles.entryHead)}>
        <div {...stylex.props(styles.entryActorRow)}>
          <span
            {...stylex.props(styles.avatar)}
            style={{ backgroundColor: actorColor }}
            aria-hidden="true"
          >
            {revision.actorType === "agent" ? <Bot size={13} /> : initial}
          </span>
          <div {...stylex.props(styles.entryTitleWrap)}>
            <div {...stylex.props(styles.entryTitle)}>
              <strong>{actorName}</strong> {summarizeActionVerb(revision)}{" "}
              <strong>{revision.title}</strong>
            </div>
            <div {...stylex.props(styles.entrySub)} title={formatFullTimestamp(ts)}>
              <span>{formatNotionShortDate(ts)}</span>
              {spaceName ? <span>· {spaceName}</span> : null}
              <span>· v{revision.version}</span>
              {revision.isPinned ? (
                <Badge tone="accent">
                  <Bookmark size={10} aria-hidden="true" />
                  <span>{revision.pinLabel || "书签"}</span>
                </Badge>
              ) : null}
            </div>
          </div>
        </div>

        <button
          type="button"
          aria-label={`在版本历史中查看 v${revision.version}`}
          title={`在版本历史中查看 v${revision.version}`}
          onClick={() => onOpenVersionHistory(revision.version)}
          {...stylex.props(styles.jumpHistoryBtn)}
        >
          <Clock size={14} aria-hidden="true" />
        </button>
      </div>

      <div {...stylex.props(styles.snippetList)}>
        {!diffEnabled ? (
          <button
            type="button"
            onClick={() => setDiffEnabled(true)}
            {...stylex.props(styles.expandLink)}
          >
            查看更改详情
          </button>
        ) : curQuery.isLoading || (prevVersion !== null && prevQuery.isLoading) ? (
          <span {...stylex.props(styles.snippetLabel)}>正在计算更改摘要…</span>
        ) : snippetItems?.kind === "blocks" ? (
          snippetItems.items.length === 0 ? (
            <span {...stylex.props(styles.snippetLabel)}>仅标题或元信息更新</span>
          ) : (
            <>
              {(expandedAll
                ? snippetItems.items
                : snippetItems.items.slice(0, INITIAL_SNIPPETS_LIMIT)
              ).map((item, idx) => {
                if (item.kind === "deleted") {
                  return (
                    <div key={idx} {...stylex.props(styles.snippetItem)}>
                      <span {...stylex.props(styles.snippetLabel)}>已删除</span>
                      {item.isQuote ? (
                        <div {...stylex.props(styles.snippetQuoteBox)}>
                          <div {...stylex.props(styles.snippetLabel)}>{item.blockKind}</div>
                          <div {...stylex.props(styles.snippetDeletedText)}>{item.text}</div>
                        </div>
                      ) : (
                        <div {...stylex.props(styles.snippetDeletedText)}>{item.text}</div>
                      )}
                    </div>
                  );
                }

                if (item.kind === "modified") {
                  return (
                    <div key={idx} {...stylex.props(styles.snippetItem)}>
                      <span {...stylex.props(styles.snippetLabel)}>已修改 · {item.blockKind}</span>
                      <div {...stylex.props(styles.snippetDeletedText)}>{item.beforeText}</div>
                      <div {...stylex.props(styles.snippetAddedText)}>{item.afterText}</div>
                    </div>
                  );
                }

                return (
                  <div key={idx} {...stylex.props(styles.snippetItem)}>
                    <span {...stylex.props(styles.snippetLabel)}>{item.blockKind}</span>
                    {item.isCode ? (
                      <pre {...stylex.props(styles.snippetCodeBox)}>{item.text}</pre>
                    ) : item.isQuote ? (
                      <div {...stylex.props(styles.snippetQuoteBox)}>{item.text}</div>
                    ) : (
                      <div {...stylex.props(styles.snippetAddedText)}>{item.text}</div>
                    )}
                  </div>
                );
              })}

              {snippetItems.items.length > INITIAL_SNIPPETS_LIMIT ? (
                <button
                  type="button"
                  onClick={() => setExpandedAll((prev) => !prev)}
                  {...stylex.props(styles.expandLink)}
                >
                  {expandedAll
                    ? "收起更改项"
                    : `查看其余 ${snippetItems.items.length - INITIAL_SNIPPETS_LIMIT} 项`}
                </button>
              ) : null}
            </>
          )
        ) : snippetItems?.kind === "lines" ? (
          <span {...stylex.props(styles.snippetLabel)}>
            {snippetItems.identical
              ? "无内容差异"
              : `+${snippetItems.additions} 行 / -${snippetItems.deletions} 行`}
          </span>
        ) : null}
      </div>
    </article>
  );
}

export function NodeUpdatesPanel({
  open,
  onClose,
  node,
  spaceName,
  draftContent,
  onOpenVersionHistory,
}: NodeUpdatesPanelProps) {
  const [activeTab, setActiveTab] = useState<UpdatesTab>("updates");

  const revisionsQuery = useInfiniteQuery({
    queryKey: workspaceQueryKeys.revisionsInfinite(node.id, false),
    queryFn: ({ pageParam }) =>
      fetchNodeRevisions(node.id, {
        limit: UPDATES_PAGE_SIZE + 1,
        beforeVersion: pageParam,
      }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.length <= UPDATES_PAGE_SIZE) return undefined;
      return lastPage[UPDATES_PAGE_SIZE - 1]?.version;
    },
    enabled: open && activeTab === "updates",
  });

  const statsQuery = useQuery({
    queryKey: workspaceQueryKeys.revisionStats(node.id),
    queryFn: () => fetchNodeRevisionStats(node.id),
    enabled: open && activeTab === "analytics",
    staleTime: 30_000,
  });

  const revisions = useMemo(() => {
    const pages = revisionsQuery.data?.pages ?? [];
    const out: NodeRevisionDto[] = [];
    const seen = new Set<string>();
    for (const page of pages) {
      const sliced =
        page.length > UPDATES_PAGE_SIZE ? page.slice(0, UPDATES_PAGE_SIZE) : page;
      for (const rev of sliced) {
        if (!seen.has(rev.id)) {
          seen.add(rev.id);
          out.push(rev);
        }
      }
    }
    return out;
  }, [revisionsQuery.data]);

  const liveMetrics = useMemo(
    () => (open && activeTab === "analytics" ? countWordsAndChars(draftContent) : null),
    [open, activeTab, draftContent],
  );

  if (!open) return null;

  const stats = statsQuery.data;
  const maxDailyEdits = stats
    ? Math.max(1, ...stats.dailyActivity.map((d) => d.edits))
    : 1;
  const compressionRatioPct =
    stats && stats.totalRawBytes > 0
      ? Math.max(
          0,
          Math.round((1 - stats.totalStoredBytes / stats.totalRawBytes) * 100),
        )
      : 0;

  return (
    <aside {...stylex.props(styles.panel)} aria-label="所有更新和数据分析">
      <div {...stylex.props(styles.header)}>
        <button
          type="button"
          aria-label="收起更新与分析面板"
          onClick={onClose}
          {...stylex.props(styles.collapseBtn)}
        >
          <ChevronsRight size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onOpenVersionHistory()}
          {...stylex.props(styles.expandLink)}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <History size={13} aria-hidden="true" />
          <span>打开完整版本历史</span>
        </button>
      </div>

      <div {...stylex.props(styles.tabsBar)} role="tablist" aria-label="页面更新与分析">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "updates"}
          onClick={() => setActiveTab("updates")}
          {...stylex.props(styles.tabBtn, activeTab === "updates" && styles.tabBtnActive)}
        >
          更新
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "analytics"}
          onClick={() => setActiveTab("analytics")}
          {...stylex.props(styles.tabBtn, activeTab === "analytics" && styles.tabBtnActive)}
        >
          分析
        </button>
      </div>

      <div {...stylex.props(styles.scrollBody)}>
        {activeTab === "updates" ? (
          revisionsQuery.isLoading ? (
            <div {...stylex.props(styles.emptyText)}>正在加载更新动态…</div>
          ) : revisions.length === 0 ? (
            <div {...stylex.props(styles.emptyText)}>暂无页面更新记录。</div>
          ) : (
            <>
              {revisions.map((rev, idx) => (
                <UpdateFeedCard
                  key={rev.id}
                  node={node}
                  spaceName={spaceName}
                  revision={rev}
                  prevVersion={idx + 1 < revisions.length ? revisions[idx + 1]!.version : null}
                  autoLoadDiff={idx < 4}
                  onOpenVersionHistory={(version) => onOpenVersionHistory(version)}
                />
              ))}
              {revisionsQuery.hasNextPage ? (
                <button
                  type="button"
                  disabled={revisionsQuery.isFetchingNextPage}
                  onClick={() => void revisionsQuery.fetchNextPage()}
                  {...stylex.props(styles.loadMoreBtn)}
                >
                  {revisionsQuery.isFetchingNextPage ? "正在加载…" : "加载更早更新"}
                </button>
              ) : null}
            </>
          )
        ) : statsQuery.isLoading ? (
          <div {...stylex.props(styles.emptyText)}>正在统计页面数据…</div>
        ) : !stats ? (
          <div {...stylex.props(styles.emptyText)}>暂无分析数据。</div>
        ) : (
          <>
            <div {...stylex.props(styles.kpiGrid)}>
              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>
                  <History size={12} aria-hidden="true" />
                  <span>历史版本</span>
                </span>
                <span {...stylex.props(styles.kpiValue)}>{stats.totalRevisions}</span>
                <span {...stylex.props(styles.kpiSub)}>累计 {stats.totalEdits} 次编辑</span>
              </div>

              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>
                  <FileText size={12} aria-hidden="true" />
                  <span>当前正文</span>
                </span>
                <span {...stylex.props(styles.kpiValue)}>
                  {liveMetrics ? liveMetrics.words : "-"}
                </span>
                <span {...stylex.props(styles.kpiSub)}>
                  {liveMetrics ? `${liveMetrics.chars} 字符` : "统计中"}
                </span>
              </div>

              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>
                  <Bookmark size={12} aria-hidden="true" />
                  <span>书签快照</span>
                </span>
                <span {...stylex.props(styles.kpiValue)}>{stats.pinnedCount}</span>
                <span {...stylex.props(styles.kpiSub)}>永久豁免清理</span>
              </div>

              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>
                  <Database size={12} aria-hidden="true" />
                  <span>历史压缩</span>
                </span>
                <span {...stylex.props(styles.kpiValue)}>{compressionRatioPct}%</span>
                <span {...stylex.props(styles.kpiSub)}>
                  {formatBytes(stats.totalStoredBytes)} / {formatBytes(stats.totalRawBytes)}
                </span>
              </div>
            </div>

            <section {...stylex.props(styles.sectionCard)}>
              <div {...stylex.props(styles.sectionTitle)}>
                <span>近 14 天编辑活跃度</span>
                <span style={{ fontSize: "11px", fontWeight: 400, opacity: 0.65 }}>
                  按日编辑次数
                </span>
              </div>
              <div {...stylex.props(styles.chartRow)}>
                {stats.dailyActivity.map((day) => {
                  const pct =
                    day.edits > 0 ? Math.max(12, Math.round((day.edits / maxDailyEdits) * 100)) : 0;
                  return (
                    <div
                      key={day.date}
                      {...stylex.props(styles.chartBarCol)}
                      title={`${day.date}: ${day.revisions} 个版本 / ${day.edits} 次编辑`}
                    >
                      <div
                        {...stylex.props(
                          styles.chartBar,
                          day.edits === 0 && styles.chartBarEmpty,
                        )}
                        style={day.edits > 0 ? { height: `${pct}%` } : undefined}
                      />
                    </div>
                  );
                })}
              </div>
              <div {...stylex.props(styles.chartAxis)}>
                <span>{stats.dailyActivity[0]?.date.slice(5)}</span>
                <span>今天</span>
              </div>
            </section>

            <section {...stylex.props(styles.sectionCard)}>
              <div {...stylex.props(styles.sectionTitle)}>
                <span>贡献者 ({stats.contributors.length})</span>
              </div>
              <div {...stylex.props(styles.contribList)}>
                {stats.contributors.map((c) => {
                  const color = getRevisionActorColor(c.actorId, c.actorType);
                  const initial = c.actorName.trim().slice(0, 1).toUpperCase() || "?";
                  return (
                    <div
                      key={`${c.actorType}:${c.actorId}:${c.tokenName ?? ""}`}
                      {...stylex.props(styles.contribRow)}
                    >
                      <div {...stylex.props(styles.contribLeft)}>
                        <span
                          {...stylex.props(styles.avatar)}
                          style={{ backgroundColor: color, width: "22px", height: "22px" }}
                          aria-hidden="true"
                        >
                          {c.actorType === "agent" ? <Bot size={12} /> : initial}
                        </span>
                        <span {...stylex.props(styles.contribName)}>{c.actorName}</span>
                        {c.actorType === "agent" ? (
                          <Badge tone="neutral">Agent</Badge>
                        ) : (
                          <User size={11} style={{ opacity: 0.45, flexShrink: 0 }} aria-hidden="true" />
                        )}
                      </div>
                      <span {...stylex.props(styles.contribMeta)}>
                        {c.revisionCount} 版 · {c.editCount} 编辑
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section {...stylex.props(styles.sectionCard)}>
              <div {...stylex.props(styles.sectionTitle)}>
                <span>CAS & Zstd 增量存储</span>
              </div>
              <div style={{ fontSize: "12px", color: "inherit", opacity: 0.8, lineHeight: 1.6 }}>
                <div>
                  去重对象块：<strong>{stats.uniqueBlobCount}</strong>（其中 Zstd 增量块{" "}
                  <strong>{stats.deltaBlobCount}</strong> 个）
                </div>
                <div>
                  原始快照总计：<strong>{formatBytes(stats.totalRawBytes)}</strong> → 实际占用{" "}
                  <strong>{formatBytes(stats.totalStoredBytes)}</strong>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
