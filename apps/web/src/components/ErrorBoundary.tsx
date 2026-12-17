import { Button } from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

const styles = stylex.create({
  wrapper: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "100%",
    width: "100%",
    padding: space.xl,
    backgroundColor: colors.bg,
    color: colors.text,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: space.md,
    maxWidth: "440px",
    width: "100%",
    padding: space.xl,
    borderRadius: radius.lg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
  },
  iconWrap: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "40px",
    height: "40px",
    borderRadius: radius.full,
    backgroundColor: colors.bgSubtle,
    color: colors.danger,
  },
  title: {
    margin: 0,
    fontSize: font.sizeLg,
    fontWeight: 600,
    color: colors.text,
  },
  description: {
    margin: 0,
    fontSize: font.sizeSm,
    lineHeight: 1.5,
    color: colors.textMuted,
  },
  errorDetail: {
    margin: 0,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    paddingBlock: space.xs,
    paddingInline: space.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.bgSubtle,
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: space.sm,
    marginTop: space.xs,
  },
});

function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  const msg = `${error.name} ${error.message}`;
  return (
    /ChunkLoadError/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading chunk [\d\w-]+ failed/i.test(msg)
  );
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  scope?: "app" | "editor";
  resetKey?: string | number | null;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[merak:${this.props.scope ?? "app"}] uncaught render error:`, error, info);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const isChunk = isChunkLoadError(error);
    const isEditor = this.props.scope === "editor";
    const heading = isChunk
      ? "A new version of Merak is available"
      : isEditor
        ? "This document failed to render"
        : "Something went wrong";
    const description = isChunk
      ? "A module failed to load, likely because the app was updated. Reload the page to continue."
      : isEditor
        ? "The editor encountered an unexpected error. You can retry, reload the page, or switch to another document from the sidebar."
        : "An unexpected error occurred in the interface. Try recovering or reload the page.";

    return (
      <div role="alert" {...stylex.props(styles.wrapper)}>
        <div {...stylex.props(styles.card)}>
          <div {...stylex.props(styles.iconWrap)} aria-hidden="true">
            <AlertTriangle size={20} />
          </div>
          <h2 {...stylex.props(styles.title)}>{heading}</h2>
          <p {...stylex.props(styles.description)}>{description}</p>
          {error.message ? (
            <p {...stylex.props(styles.errorDetail)} title={error.message}>
              {error.message}
            </p>
          ) : null}
          <div {...stylex.props(styles.actions)}>
            {!isChunk ? (
              <Button type="button" data-variant="outline" onClick={this.handleRetry}>
                <RotateCcw size={14} aria-hidden="true" />
                <span>Try again</span>
              </Button>
            ) : null}
            <Button type="button" data-variant="solid" onClick={this.handleReload}>
              <RefreshCw size={14} aria-hidden="true" />
              <span>Reload page</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
