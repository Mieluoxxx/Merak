import {
  DEFAULT_NODE_APPEARANCE,
  type DocFontStyle,
  type NodeAppearance,
  type NodeDetailDto,
} from "@merak/shared";
import { Popover, PopoverContent, PopoverTrigger, toast } from "@merak/ui";
import { colors, font, radius } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeftRight,
  Bot,
  Check,
  Clock,
  Copy,
  History,
  Lock,
  MoreHorizontal,
  Type,
  Unlock,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { countWordsAndChars } from "./blockMetrics.js";
import { formatFullTimestamp, formatRelativeTimestamp } from "./shared.js";

const FONT_STYLE_OPTIONS: readonly {
  id: DocFontStyle;
  label: string;
}[] = [
  { id: "sans", label: "Default" },
  { id: "serif", label: "Serif" },
  { id: "mono", label: "Mono" },
];

export interface NodeMenuPopoverProps {
  node: NodeDetailDto;
  draftContent: string;
  onUpdateMeta: (patch: {
    isLocked?: boolean;
    appearance?: Partial<NodeAppearance>;
  }) => Promise<void>;
  onOpenHistory: () => void;
  onOpenUpdates?: () => void;
}

const styles = stylex.create({
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    cursor: "pointer",
  },
  panel: {
    width: "min(268px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
    gap: 0,
    rowGap: 0,
    paddingTop: "8px",
    paddingBottom: "8px",
    paddingLeft: "4px",
    paddingRight: "4px",
    backgroundColor: colors.bgElevated,
    borderWidth: 0,
    borderRadius: "10px",
    display: "flex",
    flexDirection: "column",
  },
  sectionLabel: {
    paddingTop: "2px",
    paddingBottom: "4px",
    paddingLeft: "8px",
    paddingRight: "8px",
    fontSize: "11px",
    fontWeight: 500,
    lineHeight: 1.2,
    color: colors.textMuted,
    userSelect: "none",
  },
  fontGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: "6px",
    paddingTop: "2px",
    paddingBottom: "6px",
    paddingLeft: "8px",
    paddingRight: "8px",
  },
  fontCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    paddingTop: "8px",
    paddingBottom: "8px",
    paddingLeft: "4px",
    paddingRight: "4px",
    borderRadius: radius.sm,
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.textMuted,
    },
    backgroundColor: {
      default: colors.bgSubtle,
      ":hover": colors.bgHover,
    },
    color: colors.text,
    cursor: "pointer",
    transitionProperty: "border-color, background-color, color",
    transitionDuration: "120ms",
  },
  fontCardActive: {
    borderColor: colors.accent,
    color: colors.accent,
  },
  fontSampleSans: {
    fontFamily: font.sans,
    fontSize: "20px",
    fontWeight: 600,
    lineHeight: 1.1,
  },
  fontSampleSerif: {
    fontFamily: 'Georgia, "Times New Roman", "Songti SC", "Noto Serif SC", serif',
    fontSize: "20px",
    fontWeight: 600,
    lineHeight: 1.1,
  },
  fontSampleMono: {
    fontFamily: font.mono,
    fontSize: "19px",
    fontWeight: 600,
    lineHeight: 1.1,
  },
  fontCardCaption: {
    fontSize: "11px",
    fontWeight: 500,
    color: colors.textMuted,
  },
  fontCardCaptionActive: {
    color: colors.accent,
  },
  toggleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    width: "100%",
    height: "30px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: "8px",
    paddingRight: "8px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    fontFamily: font.sans,
    fontSize: font.sizeSm,
    textAlign: "left",
    cursor: "pointer",
  },
  rowLeft: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
  },
  rowIcon: {
    display: "inline-flex",
    alignItems: "center",
    color: colors.textMuted,
    flexShrink: 0,
  },
  switchTrack: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    width: "30px",
    height: "17px",
    borderRadius: radius.full,
    backgroundColor: colors.bgActive,
    transitionProperty: "background-color",
    transitionDuration: "150ms",
    flexShrink: 0,
  },
  switchTrackOn: {
    backgroundColor: colors.accent,
  },
  switchThumb: {
    width: "13px",
    height: "13px",
    borderRadius: radius.full,
    backgroundColor: "#ffffff",
    transform: "translateX(2px)",
    transitionProperty: "transform",
    transitionDuration: "150ms",
  },
  switchThumbOn: {
    transform: "translateX(15px)",
  },
  divider: {
    height: "1px",
    marginTop: "5px",
    marginBottom: "5px",
    marginLeft: "-4px",
    marginRight: "-4px",
    backgroundColor: colors.borderSubtle,
  },
  metaSection: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "4px",
    paddingBottom: "2px",
    paddingLeft: "8px",
    paddingRight: "8px",
    fontSize: "11px",
    lineHeight: 1.4,
    color: colors.textMuted,
  },
  metaRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  },
  metaActor: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  idCopyBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingTop: "1px",
    paddingBottom: "1px",
    paddingLeft: "4px",
    paddingRight: "4px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontFamily: font.mono,
    fontSize: "10.5px",
    cursor: "pointer",
  },
  srOnlyStatus: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
});

export function NodeMenuPopover({
  node,
  draftContent,
  onUpdateMeta,
  onOpenHistory,
  onOpenUpdates,
}: NodeMenuPopoverProps) {
  const [open, setOpen] = useState(false);
  const [idCopied, setIdCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const appearance = node.appearance ?? DEFAULT_NODE_APPEARANCE;
  const isDoc = node.type === "doc";
  const stats = open && isDoc ? countWordsAndChars(draftContent) : null;

  const updatedActor = node.updatedByActor;
  const createdActor = node.createdByActor;
  const updatedActorLabel = updatedActor
    ? updatedActor.type === "agent"
      ? `Agent · ${updatedActor.name}`
      : updatedActor.name
    : node.updatedBy;
  const createdActorLabel = createdActor?.name ?? node.createdBy;

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(draftContent);
      toast.success("Copied page Markdown");
    } catch {
      toast.error("Failed to copy page Markdown");
    }
    setOpen(false);
  };

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(node.id);
      setIdCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setIdCopied(false), 1600);
    } catch {
      toast.error("Failed to copy node ID");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Page actions and metadata"
        data-merak-trigger="node-menu"
        {...stylex.props(styles.trigger)}
      >
        <MoreHorizontal size={16} />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        data-merak-popover="node-menu"
        {...stylex.props(styles.panel)}
      >
        {isDoc ? (
          <>
            <div {...stylex.props(styles.sectionLabel)}>Font style</div>
            <div {...stylex.props(styles.fontGrid)}>
              {FONT_STYLE_OPTIONS.map((option) => {
                const isActive = appearance.fontStyle === option.id;
                const sampleStyle =
                  option.id === "serif"
                    ? styles.fontSampleSerif
                    : option.id === "mono"
                      ? styles.fontSampleMono
                      : styles.fontSampleSans;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() =>
                      void onUpdateMeta({ appearance: { fontStyle: option.id } })
                    }
                    {...stylex.props(styles.fontCard, isActive && styles.fontCardActive)}
                  >
                    <span {...stylex.props(sampleStyle)}>Ag</span>
                    <span
                      {...stylex.props(
                        styles.fontCardCaption,
                        isActive && styles.fontCardCaptionActive,
                      )}
                    >
                      {option.label}
                    </span>
                  </button>
                );
              })}
            </div>

            <div {...stylex.props(styles.sectionLabel)}>Customize</div>

            <button
              type="button"
              role="switch"
              aria-checked={appearance.smallText}
              onClick={() =>
                void onUpdateMeta({ appearance: { smallText: !appearance.smallText } })
              }
              {...stylex.props(styles.toggleRow)}
            >
              <span {...stylex.props(styles.rowLeft)}>
                <span {...stylex.props(styles.rowIcon)}>
                  <Type size={14} />
                </span>
                <span>Small text</span>
              </span>
              <span
                aria-hidden="true"
                {...stylex.props(styles.switchTrack, appearance.smallText && styles.switchTrackOn)}
              >
                <span
                  {...stylex.props(
                    styles.switchThumb,
                    appearance.smallText && styles.switchThumbOn,
                  )}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={appearance.fullWidth}
              onClick={() =>
                void onUpdateMeta({ appearance: { fullWidth: !appearance.fullWidth } })
              }
              {...stylex.props(styles.toggleRow)}
            >
              <span {...stylex.props(styles.rowLeft)}>
                <span {...stylex.props(styles.rowIcon)}>
                  <ArrowLeftRight size={14} />
                </span>
                <span>Full width</span>
              </span>
              <span
                aria-hidden="true"
                {...stylex.props(styles.switchTrack, appearance.fullWidth && styles.switchTrackOn)}
              >
                <span
                  {...stylex.props(
                    styles.switchThumb,
                    appearance.fullWidth && styles.switchThumbOn,
                  )}
                />
              </span>
            </button>

            <div {...stylex.props(styles.divider)} />
          </>
        ) : null}

        <button
          type="button"
          role="switch"
          aria-checked={node.isLocked}
          onClick={() => void onUpdateMeta({ isLocked: !node.isLocked })}
          {...stylex.props(styles.toggleRow)}
        >
          <span {...stylex.props(styles.rowLeft)}>
            <span {...stylex.props(styles.rowIcon)}>
              {node.isLocked ? <Lock size={14} /> : <Unlock size={14} />}
            </span>
            <span>Lock page</span>
          </span>
          <span
            aria-hidden="true"
            {...stylex.props(styles.switchTrack, node.isLocked && styles.switchTrackOn)}
          >
            <span
              {...stylex.props(styles.switchThumb, node.isLocked && styles.switchThumbOn)}
            />
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onOpenHistory();
          }}
          {...stylex.props(styles.toggleRow)}
        >
          <span {...stylex.props(styles.rowLeft)}>
            <span {...stylex.props(styles.rowIcon)}>
              <History size={14} />
            </span>
            <span>版本历史</span>
          </span>
        </button>

        {onOpenUpdates ? (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenUpdates();
            }}
            {...stylex.props(styles.toggleRow)}
          >
            <span {...stylex.props(styles.rowLeft)}>
              <span {...stylex.props(styles.rowIcon)}>
                <Clock size={14} />
              </span>
              <span>所有更新和数据分析</span>
            </span>
          </button>
        ) : null}

        {isDoc ? (
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            {...stylex.props(styles.toggleRow)}
          >
            <span {...stylex.props(styles.rowLeft)}>
              <span {...stylex.props(styles.rowIcon)}>
                <Copy size={14} />
              </span>
              <span>Copy page Markdown</span>
            </span>
          </button>
        ) : null}

        <div {...stylex.props(styles.divider)} />

        <div {...stylex.props(styles.metaSection)}>
          <div {...stylex.props(styles.metaRow)} title={formatFullTimestamp(node.updatedAt)}>
            <span {...stylex.props(styles.metaActor)}>
              {updatedActor?.type === "agent" ? <Bot size={11} aria-hidden="true" /> : null}
              <span>Edited by {updatedActorLabel}</span>
            </span>
            <span>{formatRelativeTimestamp(node.updatedAt)}</span>
          </div>

          <div {...stylex.props(styles.metaRow)} title={formatFullTimestamp(node.createdAt)}>
            <span {...stylex.props(styles.metaActor)}>Created by {createdActorLabel}</span>
            <span>{formatRelativeTimestamp(node.createdAt)}</span>
          </div>

          <div {...stylex.props(styles.metaRow)}>
            <span>
              v{node.version}
              {stats
                ? ` · ${stats.words} ${stats.words === 1 ? "word" : "words"} · ${stats.chars} ${stats.chars === 1 ? "char" : "chars"}`
                : ""}
            </span>
            <button
              type="button"
              aria-label="Copy node ID"
              onClick={() => void handleCopyId()}
              {...stylex.props(styles.idCopyBtn)}
            >
              <span>{node.id.slice(0, 11)}…</span>
              {idCopied ? <Check size={11} /> : <Copy size={11} />}
            </button>
            <span role="status" {...stylex.props(styles.srOnlyStatus)}>
              {idCopied ? "Node ID copied" : ""}
            </span>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
