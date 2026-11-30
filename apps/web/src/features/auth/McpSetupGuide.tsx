import { API_ROUTES } from "@merak/shared";
import {
  Badge,
  Button,
  Inline,
  Stack,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  toast,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Terminal } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState } from "react";

export interface McpSetupGuideProps {
  rawToken?: string | null;
  tokenName?: string | null;
  hasTokens: boolean;
  /** Omit section title & top divider when rendered inside the mobile Setup Guide tab. */
  embedded?: boolean;
}

type ClientGuideId = "claude-code" | "cursor" | "codex" | "vscode" | "curl";

interface CopyState {
  outcome: "copied" | "failed";
  announcement: string;
}

let lastAnnouncement = "";

function formatAnnouncement(baseMessage: string): string {
  const next = baseMessage === lastAnnouncement ? `${baseMessage}\u00A0` : baseMessage;
  lastAnnouncement = next;
  return next;
}

function legacyCopy(text: string): boolean {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none;";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

const MOBILE_GUIDE_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  guideShell: {
    minWidth: 0,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space.lg,
    paddingTop: space.xl,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
    minWidth: 0,
  },
  cardEmbedded: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    minWidth: 0,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    flex: "1 1 min(260px, 100%)",
    minWidth: 0,
  },
  iconBox: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    color: colors.textMuted,
  },
  title: {
    margin: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
    letterSpacing: "-0.015em",
  },
  stepsStrip: {
    display: "flex",
    flexDirection: {
      default: "row",
      [MOBILE_GUIDE_MEDIA]: "column",
    },
    flexWrap: "wrap",
    alignItems: {
      default: "center",
      [MOBILE_GUIDE_MEDIA]: "flex-start",
    },
    gap: {
      default: space.md,
      [MOBILE_GUIDE_MEDIA]: space.sm,
    },
  },
  stepItem: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    minWidth: 0,
  },
  stepNum: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "20px",
    height: "20px",
    flexShrink: 0,
    borderRadius: radius.full,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    color: colors.textMuted,
    fontSize: font.sizeXs,
    fontWeight: 600,
  },
  stepNumActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
    color: colors.accentText,
  },
  stepTitle: {
    fontSize: font.sizeXs,
    fontWeight: 600,
    color: colors.text,
    lineHeight: 1.35,
  },
  endpointBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBlock: "8px",
    paddingInline: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.bgSubtle,
  },
  endpointMeta: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    flexWrap: "wrap",
    minWidth: 0,
    flex: "1 1 auto",
  },
  methodPill: {
    display: "inline-flex",
    alignItems: "center",
    paddingBlock: "2px",
    paddingInline: "6px",
    borderRadius: radius.sm,
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    fontFamily: font.mono,
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: "0.02em",
    flexShrink: 0,
  },
  endpointLabel: {
    fontSize: font.sizeXs,
    fontWeight: 500,
    color: colors.textMuted,
    flexShrink: 0,
  },
  endpointUrl: {
    fontFamily: font.mono,
    fontSize: font.sizeSm,
    color: colors.text,
    wordBreak: "break-all",
  },
  tabs: {
    minWidth: 0,
  },
  tabsList: {
    display: "flex",
    flexWrap: "nowrap",
    overflowX: "auto",
    overscrollBehaviorX: "contain",
    scrollSnapType: "x proximity",
    scrollbarWidth: "none",
    gap: space.xs,
  },
  tabButton: {
    flex: "0 0 auto",
    whiteSpace: "nowrap",
    scrollSnapAlign: "start",
  },
  tabPanel: {
    paddingTop: space.lg,
    minWidth: 0,
  },
  snippetSection: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    minWidth: 0,
  },
  snippetTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  codeFrame: {
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgSubtle,
    overflow: "hidden",
  },
  codeHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingBlock: "6px",
    paddingInline: space.md,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgHover,
  },
  codeTag: {
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    color: colors.textMuted,
    lineHeight: 1.2,
  },
  codeBox: {
    margin: 0,
    paddingBlock: space.md,
    paddingInline: space.md,
    backgroundColor: "transparent",
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    lineHeight: 1.6,
    color: colors.text,
    overflowX: "auto",
    whiteSpace: "pre",
    outline: "none",
  },
  codeReset: {
    padding: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    fontFamily: "inherit",
  },
  tokenHighlightPlaceholder: {
    color: colors.warning,
    fontWeight: 500,
  },
  tokenHighlightLive: {
    color: colors.success,
    fontWeight: 500,
  },
  copyActionWrap: {
    display: "inline-flex",
    alignItems: "center",
    gap: space.xs,
    flexShrink: 0,
  },
  copyButton: {
    minWidth: "28px",
    minHeight: "28px",
    height: "28px",
    paddingInline: "8px",
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
  copyButtonActive: {
    color: colors.success,
  },
  statusTip: {
    fontSize: font.sizeXs,
    color: colors.success,
    opacity: 0,
    transition: "opacity 150ms ease",
    whiteSpace: "nowrap",
  },
  statusTipVisible: {
    opacity: 1,
  },
  statusTipError: {
    color: colors.danger,
  },
});

function renderHighlightedCode(
  content: string,
  tokenValue: string,
  isLiveToken: boolean,
) {
  if (!tokenValue || !content.includes(tokenValue)) {
    return content;
  }

  const parts = content.split(tokenValue);
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 ? (
        <span
          {...stylex.props(
            isLiveToken ? styles.tokenHighlightLive : styles.tokenHighlightPlaceholder,
          )}
        >
          {tokenValue}
        </span>
      ) : null}
    </Fragment>
  ));
}

interface CopySnippetProps {
  label: string;
  codeTag: string;
  content: string;
  copyAriaLabel: string;
  tokenValue: string;
  isLiveToken?: boolean;
}

function CopySnippet({
  label,
  codeTag,
  content,
  copyAriaLabel,
  tokenValue,
  isLiveToken = false,
}: CopySnippetProps) {
  const codeId = useId();
  const [copyState, setCopyState] = useState<CopyState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }

    const ok = await copyTextWithFallback(content);
    const baseMsg = ok ? "Copied" : "Copy failed";
    setCopyState({
      outcome: ok ? "copied" : "failed",
      announcement: formatAnnouncement(baseMsg),
    });

    if (ok) {
      toast.success(`${label} copied`);
    } else {
      toast.error("Unable to access clipboard — copy manually");
    }

    timerRef.current = setTimeout(() => {
      setCopyState(null);
      timerRef.current = null;
    }, 2000);
  };

  const isCopied = copyState?.outcome === "copied";
  const isFailed = copyState?.outcome === "failed";

  return (
    <div {...stylex.props(styles.snippetSection)}>
      <span {...stylex.props(styles.snippetTitle)}>{label}</span>

      <div {...stylex.props(styles.codeFrame)}>
        <div {...stylex.props(styles.codeHeader)}>
          <span {...stylex.props(styles.codeTag)}>{codeTag}</span>
          <div {...stylex.props(styles.copyActionWrap)}>
            <span
              role="status"
              {...stylex.props(
                styles.statusTip,
                copyState !== null && styles.statusTipVisible,
                isFailed && styles.statusTipError,
              )}
            >
              {copyState?.announcement ?? ""}
            </span>
            <Button
              type="button"
              data-variant="ghost"
              aria-label={copyAriaLabel}
              data-copied={isCopied ? "" : undefined}
              data-failed={isFailed ? "" : undefined}
              {...stylex.props(styles.copyButton, isCopied && styles.copyButtonActive)}
              onClick={() => void handleCopy()}
            >
              {isCopied ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              <span>{isCopied ? "Copied" : isFailed ? "Retry" : "Copy"}</span>
            </Button>
          </div>
        </div>

        <pre
          id={codeId}
          tabIndex={0}
          data-agent-secret={isLiveToken ? "" : undefined}
          {...stylex.props(styles.codeBox)}
        >
          <code {...stylex.props(styles.codeReset)}>
            {renderHighlightedCode(content, tokenValue, isLiveToken)}
          </code>
        </pre>
      </div>
    </div>
  );
}

export function McpSetupGuide({
  rawToken,
  tokenName,
  hasTokens,
  embedded = false,
}: McpSetupGuideProps) {
  const [activeClient, setActiveClient] = useState<ClientGuideId>("claude-code");
  const [minShellHeight, setMinShellHeight] = useState(0);
  const [endpointCopyState, setEndpointCopyState] = useState<CopyState | null>(null);
  const endpointTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (endpointTimerRef.current !== null) {
        clearTimeout(endpointTimerRef.current);
      }
    };
  }, []);

  const endpointUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${API_ROUTES.mcp}`
      : `http://localhost:3000${API_ROUTES.mcp}`;
  const hasLiveToken = Boolean(rawToken);
  const effectiveToken = rawToken ?? "<YOUR_MERAK_MCP_TOKEN>";

  const handleCopyEndpoint = async () => {
    if (endpointTimerRef.current !== null) {
      clearTimeout(endpointTimerRef.current);
    }

    const ok = await copyTextWithFallback(endpointUrl);
    setEndpointCopyState({
      outcome: ok ? "copied" : "failed",
      announcement: formatAnnouncement(ok ? "Copied" : "Copy failed"),
    });
    if (ok) {
      toast.success("MCP endpoint URL copied");
    } else {
      toast.error("Unable to access clipboard — copy URL manually");
    }

    endpointTimerRef.current = setTimeout(() => {
      setEndpointCopyState(null);
      endpointTimerRef.current = null;
    }, 2000);
  };

  const claudeCliCommand = `claude mcp add --transport http merak "${endpointUrl}" --header "Authorization: Bearer ${effectiveToken}"`;
  const claudeJsonConfig = JSON.stringify(
    {
      mcpServers: {
        merak: {
          type: "http",
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2,
  );

  const cursorJsonConfig = JSON.stringify(
    {
      mcpServers: {
        merak: {
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2,
  );

  const codexCliCommand = `export MERAK_MCP_TOKEN="${effectiveToken}" && codex mcp add merak --url "${endpointUrl}" --bearer-token-env-var MERAK_MCP_TOKEN`;
  const codexTomlConfig = `[mcp_servers.merak]\nurl = "${endpointUrl}"\nhttp_headers = { Authorization = "Bearer ${effectiveToken}" }`;

  const vscodeJsonConfig = JSON.stringify(
    {
      servers: {
        merak: {
          type: "http",
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2,
  );

  const curlCommand = `curl -sS -X POST "${endpointUrl}" -H "Authorization: Bearer ${effectiveToken}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-check","version":"1.0"}}}'`;
  const genericHttpJsonConfig = JSON.stringify(
    {
      mcpServers: {
        merak: {
          type: "streamable-http",
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2,
  );

  const selectTab = (next: ClientGuideId) => {
    if (next === activeClient) {
      return;
    }
    const currentHeight = cardWrapRef.current?.getBoundingClientRect().height ?? 0;
    if (currentHeight > 0) {
      setMinShellHeight((prev) => Math.max(prev, Math.ceil(currentHeight)));
    }
    setActiveClient(next);
  };

  return (
    <div
      {...stylex.props(styles.guideShell)}
      style={minShellHeight > 0 ? { minBlockSize: `${minShellHeight}px` } : undefined}
    >
      <section ref={cardWrapRef} {...stylex.props(embedded ? styles.cardEmbedded : styles.card)}>
      {embedded ? (
        hasLiveToken && tokenName ? (
          <Inline gap="xs" wrap>
            <Badge tone="success">Auto-filled with &quot;{tokenName}&quot;</Badge>
          </Inline>
        ) : null
      ) : (
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.headerLeft)}>
            <span {...stylex.props(styles.iconBox)} aria-hidden="true">
              <Terminal size={14} />
            </span>
            <h2 {...stylex.props(styles.title)}>Quick Start &amp; Client Setup</h2>
          </div>
          <Inline gap="xs" wrap>
            <Badge tone="neutral">Streamable HTTP</Badge>
            <Badge tone="neutral">Bearer Auth</Badge>
            {hasLiveToken && tokenName ? (
              <Badge tone="success">Auto-filled with &quot;{tokenName}&quot;</Badge>
            ) : null}
          </Inline>
        </div>
      )}

      <div {...stylex.props(styles.stepsStrip)}>
        <div {...stylex.props(styles.stepItem)}>
          <span {...stylex.props(styles.stepNum, !hasTokens && styles.stepNumActive)}>1</span>
          <span {...stylex.props(styles.stepTitle)}>Generate a token</span>
        </div>
        <div {...stylex.props(styles.stepItem)}>
          <span {...stylex.props(styles.stepNum)}>2</span>
          <span {...stylex.props(styles.stepTitle)}>Copy setup snippet</span>
        </div>
        <div {...stylex.props(styles.stepItem)}>
          <span {...stylex.props(styles.stepNum)}>3</span>
          <span {...stylex.props(styles.stepTitle)}>Verify connection</span>
        </div>
      </div>

      <div {...stylex.props(styles.endpointBar)}>
        <div {...stylex.props(styles.endpointMeta)}>
          <span {...stylex.props(styles.methodPill)}>POST</span>
          <span {...stylex.props(styles.endpointLabel)}>Endpoint</span>
          <span {...stylex.props(styles.endpointUrl)}>{endpointUrl}</span>
        </div>
        <div {...stylex.props(styles.copyActionWrap)}>
          <span
            role="status"
            {...stylex.props(
              styles.statusTip,
              endpointCopyState !== null && styles.statusTipVisible,
              endpointCopyState?.outcome === "failed" && styles.statusTipError,
            )}
          >
            {endpointCopyState?.announcement ?? ""}
          </span>
          <Button
            type="button"
            data-variant="ghost"
            aria-label="Copy MCP endpoint URL"
            data-copied={endpointCopyState?.outcome === "copied" ? "" : undefined}
            data-failed={endpointCopyState?.outcome === "failed" ? "" : undefined}
            {...stylex.props(
              styles.copyButton,
              endpointCopyState?.outcome === "copied" && styles.copyButtonActive,
            )}
            onClick={() => void handleCopyEndpoint()}
          >
            {endpointCopyState?.outcome === "copied" ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            <span>{endpointCopyState?.outcome === "copied" ? "Copied" : "Copy URL"}</span>
          </Button>
        </div>
      </div>

      <Tabs<ClientGuideId>
        value={activeClient}
        {...stylex.props(styles.tabs)}
        onValueChange={(next) => {
          if (
            next === "claude-code" ||
            next === "cursor" ||
            next === "codex" ||
            next === "vscode" ||
            next === "curl"
          ) {
            selectTab(next);
          }
        }}
      >
        <TabsList aria-label="MCP client setup guides" {...stylex.props(styles.tabsList)}>
          <TabsTab value="claude-code" {...stylex.props(styles.tabButton)}>
            Claude Code
          </TabsTab>
          <TabsTab value="cursor" {...stylex.props(styles.tabButton)}>
            Cursor
          </TabsTab>
          <TabsTab value="codex" {...stylex.props(styles.tabButton)}>
            Codex
          </TabsTab>
          <TabsTab value="vscode" {...stylex.props(styles.tabButton)}>
            VS Code
          </TabsTab>
          <TabsTab value="curl" {...stylex.props(styles.tabButton)}>
            HTTP / cURL
          </TabsTab>
        </TabsList>

        <TabsPanel value="claude-code" {...stylex.props(styles.tabPanel)}>
          <Stack gap="lg">
            <CopySnippet
              label="One-line CLI Command"
              codeTag="bash"
              content={claudeCliCommand}
              copyAriaLabel="Copy Claude Code CLI command"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
            <CopySnippet
              label="Project Config File"
              codeTag=".mcp.json"
              content={claudeJsonConfig}
              copyAriaLabel="Copy Claude Code .mcp.json configuration"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
          </Stack>
        </TabsPanel>

        <TabsPanel value="cursor" {...stylex.props(styles.tabPanel)}>
          <CopySnippet
            label="Cursor MCP Configuration"
            codeTag=".cursor/mcp.json"
            content={cursorJsonConfig}
            copyAriaLabel="Copy Cursor MCP JSON configuration"
            tokenValue={effectiveToken}
            isLiveToken={hasLiveToken}
          />
        </TabsPanel>

        <TabsPanel value="codex" {...stylex.props(styles.tabPanel)}>
          <Stack gap="lg">
            <CopySnippet
              label="One-line CLI Command"
              codeTag="bash"
              content={codexCliCommand}
              copyAriaLabel="Copy Codex CLI command"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
            <CopySnippet
              label="Codex Config File"
              codeTag="~/.codex/config.toml"
              content={codexTomlConfig}
              copyAriaLabel="Copy Codex config.toml configuration"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
          </Stack>
        </TabsPanel>

        <TabsPanel value="vscode" {...stylex.props(styles.tabPanel)}>
          <CopySnippet
            label="VS Code Workspace Config"
            codeTag=".vscode/mcp.json"
            content={vscodeJsonConfig}
            copyAriaLabel="Copy VS Code mcp.json configuration"
            tokenValue={effectiveToken}
            isLiveToken={hasLiveToken}
          />
        </TabsPanel>

        <TabsPanel value="curl" {...stylex.props(styles.tabPanel)}>
          <Stack gap="lg">
            <CopySnippet
              label="Verify Endpoint with cURL"
              codeTag="cURL"
              content={curlCommand}
              copyAriaLabel="Copy cURL verification command"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
            <CopySnippet
              label="Generic Streamable HTTP Config"
              codeTag="mcp.json"
              content={genericHttpJsonConfig}
              copyAriaLabel="Copy generic Streamable HTTP MCP JSON configuration"
              tokenValue={effectiveToken}
              isLiveToken={hasLiveToken}
            />
          </Stack>
        </TabsPanel>
      </Tabs>
      </section>
    </div>
  );
}
