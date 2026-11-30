import {
  type McpPermission,
  type McpTokenDto,
  type SpaceDto,
} from "@merak/shared";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  EmptyState,
  Field,
  FieldLabel,
  Inline,
  Input,
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
  Stack,
  toast,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { useIsMobile } from "../../lib/use-is-mobile.js";
import {
  createMcpToken,
  deleteMcpToken,
  fetchMcpTokens,
  fetchSpaces,
  workspaceQueryKeys,
} from "../api/workspace-api.js";
import { McpSetupGuide } from "./McpSetupGuide.js";

export interface McpTokensPanelProps {
  spaces?: SpaceDto[];
}

const MOBILE_MCP_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: space.xl,
    maxWidth: "880px",
    width: "100%",
    marginInline: "auto",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
    paddingBottom: space.lg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  headerText: {
    flex: "1 1 auto",
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: {
      default: font.sizeXl,
      [MOBILE_MCP_MEDIA]: font.sizeLg,
    },
    fontWeight: 600,
    letterSpacing: "-0.02em",
    textWrap: "balance",
  },
  primaryAction: {
    minHeight: "34px",
    paddingInline: "12px",
    fontSize: font.sizeSm,
    borderRadius: radius.md,
    flexShrink: 0,
  },
  revealCard: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    paddingBlock: space.md,
    paddingInline: space.lg,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.warning,
    backgroundColor: "rgba(217, 119, 6, 0.08)",
  },
  revealWarning: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    color: colors.warning,
    fontSize: font.sizeSm,
    fontWeight: 600,
  },
  tokenCodeBox: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingTop: space.xs,
    fontFamily: font.mono,
    fontSize: font.sizeSm,
    wordBreak: "break-all",
  },
  tokenList: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  tokenRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBlock: space.md,
    paddingInline: space.sm,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgSubtle,
    },
    transition: "background-color 140ms ease",
  },
  tokenMeta: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
    minWidth: 0,
    flex: "1 1 min(280px, 100%)",
  },
  tokenName: {
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  tokenPrefix: {
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
  tokenDates: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  dialogContent: {
    width: "min(480px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    marginTop: space.md,
  },
  dialogFooter: {
    marginTop: "4px",
    paddingTop: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
    gap: "10px",
  },
  spacePicker: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
    maxHeight: "180px",
    overflowY: "auto",
    padding: space.sm,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgSubtle,
  },
  spaceOption: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    fontSize: font.sizeSm,
    color: colors.text,
    cursor: "pointer",
  },
  errorBanner: {
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.md,
    backgroundColor: "rgba(220, 38, 38, 0.1)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.danger,
    color: colors.danger,
    fontSize: font.sizeSm,
  },
  mobileRoot: {
    display: "flex",
    flexDirection: "column",
    gap: space.xl,
    width: "100%",
    paddingInline: "6px",
    paddingTop: "2px",
    paddingBottom: space.xl,
  },
  mobileTabControl: {
    width: "100%",
  },
  mobileSection: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
  },
  mobileSectionHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
  },
  mobileEyebrow: {
    margin: 0,
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.textMuted,
  },
  mobileCompactAction: {
    minHeight: "30px",
    width: "auto",
    paddingInline: "10px",
    fontSize: font.sizeXs,
    borderRadius: radius.md,
    flexShrink: 0,
  },
  mobileList: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  mobileRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    paddingBlock: "12px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  mobileRowText: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    flex: "1 1 auto",
    minWidth: 0,
  },
  mobileRowPrimary: {
    display: "flex",
    alignItems: "baseline",
    gap: space.sm,
    minWidth: 0,
    flexWrap: "wrap",
  },
  mobileRowTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  mobilePermWrite: {
    fontSize: "11px",
    fontWeight: 600,
    color: colors.warning,
    flexShrink: 0,
  },
  mobilePermRead: {
    fontSize: "11px",
    fontWeight: 600,
    color: colors.accent,
    flexShrink: 0,
  },
  mobileRowSecondary: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    lineHeight: 1.45,
    overflowWrap: "anywhere",
  },
  mobileIconBtnDanger: {
    width: "36px",
    height: "36px",
    minHeight: "36px",
    paddingInline: 0,
    paddingBlock: 0,
    justifyContent: "center",
    color: colors.danger,
    flexShrink: 0,
  },
  quietEmpty: {
    margin: 0,
    paddingBlock: space.sm,
    fontSize: font.sizeSm,
    color: colors.textSubtle,
  },
});

function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function McpTokensPanel({ spaces: providedSpaces }: McpTokensPanelProps) {
  const queryClient = useQueryClient();

  const tokensQuery = useQuery({
    queryKey: workspaceQueryKeys.mcpTokens(),
    queryFn: fetchMcpTokens,
  });

  const spacesQuery = useQuery({
    queryKey: workspaceQueryKeys.spaces(),
    queryFn: () => fetchSpaces(),
    enabled: providedSpaces === undefined,
  });

  const spaces = providedSpaces ?? spacesQuery.data ?? [];
  const spaceNameMap = useMemo(
    () => new Map(spaces.map((item) => [item.id, item.name])),
    [spaces],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [permission, setPermission] = useState<McpPermission>("read");
  const [scopeMode, setScopeMode] = useState<"all" | "selected">("all");
  const [selectedSpaceIds, setSelectedSpaceIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const [revealedToken, setRevealedToken] = useState<{
    name: string;
    rawToken: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<McpTokenDto | null>(null);
  const [mobileTab, setMobileTab] = useState<"tokens" | "guide">("tokens");
  const isMobile = useIsMobile();

  const createMutation = useMutation({
    mutationFn: createMcpToken,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.mcpTokens() });
      setRevealedToken({ name: created.token.name, rawToken: created.rawToken });
      setCopied(false);
      setName("");
      setPermission("read");
      setScopeMode("all");
      setSelectedSpaceIds([]);
      setFormError(null);
      setCreateOpen(false);
      toast.success(`MCP token "${created.token.name}" created`);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Failed to create token");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteMcpToken,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.mcpTokens() });
      toast.success("MCP token deleted");
      setDeleteTarget(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete token");
    },
  });

  const toggleSpaceSelection = (spaceId: string) => {
    setSelectedSpaceIds((prev) =>
      prev.includes(spaceId) ? prev.filter((id) => id !== spaceId) : [...prev, spaceId],
    );
  };

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("Token name is required.");
      return;
    }

    if (scopeMode === "selected" && selectedSpaceIds.length === 0) {
      setFormError("Select at least one space or choose All Spaces.");
      return;
    }

    createMutation.mutate({
      name: trimmedName,
      scopes: {
        spaceIds: scopeMode === "all" ? "*" : selectedSpaceIds,
        permission,
      },
    });
  };

  const handleCopyToken = async () => {
    if (!revealedToken) return;
    try {
      await navigator.clipboard.writeText(revealedToken.rawToken);
      setCopied(true);
      toast.success("Token copied to clipboard");
    } catch {
      toast.error("Unable to access clipboard — copy the token manually");
    }
  };

  const tokens = tokensQuery.data ?? [];

  const openCreateDialog = () => {
    setFormError(null);
    setCreateOpen(true);
  };

  return (
    <section
      data-slot="merak-mcp-tokens"
      {...stylex.props(isMobile ? styles.mobileRoot : styles.root)}
    >
      {isMobile ? (
        <>
          <SegmentedControl<"tokens" | "guide">
            aria-label="MCP section"
            value={mobileTab}
            onValueChange={(next) => {
              if (next === "tokens" || next === "guide") {
                setMobileTab(next);
              }
            }}
            {...stylex.props(styles.mobileTabControl)}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="tokens">Tokens</SegmentedControlItem>
            <SegmentedControlItem value="guide">Setup Guide</SegmentedControlItem>
          </SegmentedControl>

          {mobileTab === "tokens" ? (
            <div {...stylex.props(styles.mobileSection)}>
              <div {...stylex.props(styles.mobileSectionHeader)}>
                <h2 {...stylex.props(styles.mobileEyebrow)}>
                  Tokens{tokens.length > 0 ? ` · ${tokens.length}` : ""}
                </h2>
                <Button
                  type="button"
                  data-variant="solid"
                  data-compact-touch="true"
                  {...stylex.props(styles.mobileCompactAction)}
                  onClick={openCreateDialog}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>New</span>
                </Button>
              </div>

              {revealedToken ? (
                <div {...stylex.props(styles.revealCard)}>
                  <div {...stylex.props(styles.revealWarning)}>
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>Copy &quot;{revealedToken.name}&quot; now — shown once.</span>
                  </div>
                  <div data-agent-secret="" {...stylex.props(styles.tokenCodeBox)}>
                    <span>{revealedToken.rawToken}</span>
                    <Inline gap="xs">
                      <Button
                        type="button"
                        data-compact-touch="true"
                        onClick={() => void handleCopyToken()}
                      >
                        {copied ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Copy size={14} aria-hidden="true" />
                        )}
                        <span>{copied ? "Copied" : "Copy"}</span>
                      </Button>
                      <Button
                        type="button"
                        data-variant="ghost"
                        onClick={() => setRevealedToken(null)}
                      >
                        Dismiss
                      </Button>
                    </Inline>
                  </div>
                </div>
              ) : null}

              {tokensQuery.isLoading ? (
                <p {...stylex.props(styles.quietEmpty)}>Loading…</p>
              ) : tokensQuery.isError ? (
                <div role="alert" {...stylex.props(styles.errorBanner)}>
                  <Inline gap="sm">
                    <ShieldAlert size={16} aria-hidden="true" />
                    <span>
                      {tokensQuery.error instanceof Error
                        ? tokensQuery.error.message
                        : "Failed to load MCP tokens."}
                    </span>
                  </Inline>
                </div>
              ) : tokens.length === 0 ? (
                <p {...stylex.props(styles.quietEmpty)}>No MCP tokens yet.</p>
              ) : (
                <div {...stylex.props(styles.mobileList)}>
                  {tokens.map((token) => {
                    const scopeLabel =
                      token.scopes.spaceIds === "*"
                        ? "All Spaces"
                        : token.scopes.spaceIds
                            .map((id) => spaceNameMap.get(id) ?? id)
                            .join(", ");

                    return (
                      <div key={token.id} {...stylex.props(styles.mobileRow)}>
                        <div {...stylex.props(styles.mobileRowText)}>
                          <div {...stylex.props(styles.mobileRowPrimary)}>
                            <span {...stylex.props(styles.mobileRowTitle)}>{token.name}</span>
                            <span
                              {...stylex.props(
                                token.scopes.permission === "write"
                                  ? styles.mobilePermWrite
                                  : styles.mobilePermRead,
                              )}
                            >
                              {token.scopes.permission}
                            </span>
                          </div>
                          <div {...stylex.props(styles.mobileRowSecondary)}>
                            {token.prefix}… · {scopeLabel}
                          </div>
                        </div>

                        <Button
                          type="button"
                          data-variant="ghost"
                          data-compact-icon-touch="true"
                          aria-label={`Delete token ${token.name}`}
                          {...stylex.props(styles.mobileIconBtnDanger)}
                          onClick={() => setDeleteTarget(token)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <McpSetupGuide
              embedded
              rawToken={revealedToken?.rawToken}
              tokenName={revealedToken?.name}
              hasTokens={tokens.length > 0}
            />
          )}
        </>
      ) : (
        <>
          <div {...stylex.props(styles.header)}>
            <div {...stylex.props(styles.headerText)}>
              <h1 {...stylex.props(styles.title)}>MCP Agent Tokens</h1>
            </div>

            <Button
              type="button"
              data-variant="solid"
              data-compact-touch="true"
              {...stylex.props(styles.primaryAction)}
              onClick={openCreateDialog}
            >
              <Plus size={15} aria-hidden="true" />
              <span>New Token</span>
            </Button>
          </div>

          {revealedToken ? (
            <div {...stylex.props(styles.revealCard)}>
              <div {...stylex.props(styles.revealWarning)}>
                <AlertTriangle size={16} aria-hidden="true" />
                <span>
                  Copy &quot;{revealedToken.name}&quot; now — shown once only.
                </span>
              </div>
              <div data-agent-secret="" {...stylex.props(styles.tokenCodeBox)}>
                <span>{revealedToken.rawToken}</span>
                <Inline gap="xs">
                  <Button type="button" onClick={() => void handleCopyToken()}>
                    {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    <span>{copied ? "Copied" : "Copy"}</span>
                  </Button>
                  <Button type="button" data-variant="ghost" onClick={() => setRevealedToken(null)}>
                    Dismiss
                  </Button>
                </Inline>
              </div>
            </div>
          ) : null}

          {tokensQuery.isLoading ? (
            <p {...stylex.props(styles.tokenDates)}>Loading MCP tokens…</p>
          ) : tokensQuery.isError ? (
            <div role="alert" {...stylex.props(styles.errorBanner)}>
              <Inline gap="sm">
                <ShieldAlert size={16} aria-hidden="true" />
                <span>
                  {tokensQuery.error instanceof Error
                    ? tokensQuery.error.message
                    : "Failed to load MCP tokens."}
                </span>
              </Inline>
            </div>
          ) : tokens.length === 0 ? (
            <EmptyState
              icon={<KeyRound size={22} />}
              title="No MCP tokens yet"
              action={
                <Button
                  data-variant="solid"
                  {...stylex.props(styles.primaryAction)}
                  onClick={openCreateDialog}
                >
                  <Plus size={14} />
                  <span>Create First Token</span>
                </Button>
              }
            />
          ) : (
            <div {...stylex.props(styles.tokenList)}>
              {tokens.map((token) => {
                const scopeLabel =
                  token.scopes.spaceIds === "*"
                    ? "All Spaces (*)"
                    : token.scopes.spaceIds
                        .map((id) => spaceNameMap.get(id) ?? id)
                        .join(", ");

                return (
                  <div key={token.id} {...stylex.props(styles.tokenRow)}>
                    <div {...stylex.props(styles.tokenMeta)}>
                      <Inline gap="sm" wrap>
                        <span {...stylex.props(styles.tokenName)}>{token.name}</span>
                        <span {...stylex.props(styles.tokenPrefix)}>{token.prefix}…</span>
                        <Badge tone={token.scopes.permission === "write" ? "warning" : "accent"}>
                          {token.scopes.permission}
                        </Badge>
                        <Badge tone="neutral">{scopeLabel}</Badge>
                      </Inline>
                      <div {...stylex.props(styles.tokenDates)}>
                        Created: {formatTimestamp(token.createdAt)} · Last used:{" "}
                        {formatTimestamp(token.lastUsedAt)}
                        {token.expiresAt ? ` · Expires: ${formatTimestamp(token.expiresAt)}` : ""}
                      </div>
                    </div>

                    <Button
                      type="button"
                      data-variant="destructive"
                      data-compact-touch="true"
                      onClick={() => setDeleteTarget(token)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          <McpSetupGuide
            rawToken={revealedToken?.rawToken}
            tokenName={revealedToken?.name}
            hasTokens={tokens.length > 0}
          />
        </>
      )}

      <Dialog open={createOpen} onOpenChange={(nextOpen) => setCreateOpen(nextOpen)}>
        <DialogBackdrop />
        <DialogContent {...stylex.props(styles.dialogContent)}>
          <DialogTitle>Create MCP Token</DialogTitle>

          <form onSubmit={handleCreateSubmit} {...stylex.props(styles.form)} noValidate>
            <Stack gap="md">
              <Field name="token-name">
                <FieldLabel>Token Name</FieldLabel>
                <Input
                  placeholder="Claude Code — Architecture Docs"
                  value={name}
                  onValueChange={(val) => setName(val)}
                  required
                />
              </Field>

              <Field name="token-permission">
                <FieldLabel>Permission</FieldLabel>
                <SegmentedControl<McpPermission>
                  value={permission}
                  onValueChange={(next) => {
                    if (next === "read" || next === "write") {
                      setPermission(next);
                    }
                  }}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="read">Read Only</SegmentedControlItem>
                  <SegmentedControlItem value="write">Read &amp; Write</SegmentedControlItem>
                </SegmentedControl>
              </Field>

              <Field name="token-scope">
                <FieldLabel>Space Scope</FieldLabel>
                <SegmentedControl<"all" | "selected">
                  value={scopeMode}
                  onValueChange={(next) => {
                    if (next === "all" || next === "selected") {
                      setScopeMode(next);
                    }
                  }}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="all">All Spaces (*)</SegmentedControlItem>
                  <SegmentedControlItem value="selected">Selected Spaces</SegmentedControlItem>
                </SegmentedControl>
              </Field>

              {scopeMode === "selected" ? (
                <div {...stylex.props(styles.spacePicker)}>
                  {spaces.length === 0 ? (
                    <span {...stylex.props(styles.tokenDates)}>
                      No projects available yet. Create a project first or select All Projects.
                    </span>
                  ) : (
                    spaces.map((item) => {
                      const checked = selectedSpaceIds.includes(item.id);
                      return (
                        <label key={item.id} {...stylex.props(styles.spaceOption)}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSpaceSelection(item.id)}
                          />
                          <span>{item.name}</span>
                          <Badge tone="neutral">
                            {item.visibility === "shared" ? "Shared" : "Private"}
                          </Badge>
                        </label>
                      );
                    })
                  )}
                </div>
              ) : null}

              {formError ? (
                <div role="alert" {...stylex.props(styles.errorBanner)}>
                  {formError}
                </div>
              ) : null}

              <Inline justify="end" gap="sm" xstyle={styles.dialogFooter}>
                <DialogClose disabled={createMutation.isPending}>Cancel</DialogClose>
                <Button
                  type="submit"
                  data-variant="solid"
                  disabled={createMutation.isPending}
                >
                  {createMutation.isPending ? "Generating..." : "Generate Token"}
                </Button>
              </Inline>
            </Stack>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Delete MCP Token?</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteTarget
              ? `Permanently delete "${deleteTarget.name}" (${deleteTarget.prefix}…)? Any agent using it will immediately lose access.`
              : "This token will be permanently deleted and immediately lose access."}
          </AlertDialogDescription>
          <Inline justify="end" gap="sm" xstyle={styles.dialogFooter}>
            <AlertDialogClose disabled={deleteMutation.isPending}>Cancel</AlertDialogClose>
            <Button
              type="button"
              data-variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate(deleteTarget.id);
                }
              }}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete Token"}
            </Button>
          </Inline>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
