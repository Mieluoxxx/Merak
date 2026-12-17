import { extractExcalidrawText, type NodeDetailDto } from "@merak/shared";
import { Badge, Inline, Stack } from "@merak/ui";
import { colors, font, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolveApiUrl } from "../lib/runtime-config.js";
import {
  countActiveExcalidrawElements,
  hydrateExcalidrawFiles,
  parseExcalidrawContent,
} from "./excalidrawHelpers.js";

const styles = stylex.create({
  body: {
    padding: space.md,
    fontSize: font.sizeSm,
    lineHeight: 1.55,
    color: colors.textMuted,
  },
  excerptText: {
    margin: 0,
    whiteSpace: "pre-wrap",
    color: colors.textMuted,
    fontSize: font.sizeSm,
    lineHeight: 1.6,
  },
  previewWrap: {
    width: "100%",
    padding: space.md,
    backgroundColor: colors.bg,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  hidden: {
    display: "none",
  },
  svgHost: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
});

export interface EmbeddedExcalidrawPreviewProps {
  node: NodeDetailDto;
  height: number;
  theme: "light" | "dark";
}

/**
 * Lazily renders an embedded Excalidraw scene as an inline theme-aware SVG
 * preview, falling back to a metadata/text summary for empty or failed scenes.
 */
export function EmbeddedExcalidrawPreview({
  node,
  height,
  theme,
}: EmbeddedExcalidrawPreviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scene = useMemo(() => parseExcalidrawContent(node.content), [node.content]);
  const count = useMemo(() => countActiveExcalidrawElements(scene), [scene]);
  const textPreview = useMemo(() => extractExcalidrawText(node.content), [node.content]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(() =>
    count === 0 ? "ready" : "loading",
  );

  const maxSvgHeight = Math.max(120, height - 24);

  useEffect(() => {
    const host = hostRef.current;
    if (count === 0) {
      host?.replaceChildren();
      setStatus("ready");
      return;
    }

    let cancelled = false;
    setStatus("loading");

    const renderSvg = async () => {
      try {
        const { exportToSvg } = await import("@excalidraw/excalidraw");
        if (cancelled) return;

        type ExportSvgInput = Parameters<typeof exportToSvg>[0];
        const activeElements = scene.elements.filter((el) => el.isDeleted !== true);
        const hydratedFiles = hydrateExcalidrawFiles(scene.files, resolveApiUrl);

        const svg = await exportToSvg({
          elements: activeElements as unknown as ExportSvgInput["elements"],
          appState: {
            ...scene.appState,
            exportBackground: false,
            exportWithDarkMode: theme === "dark",
            theme,
          } as unknown as ExportSvgInput["appState"],
          files: hydratedFiles as unknown as ExportSvgInput["files"],
          exportPadding: 16,
        });

        if (cancelled) return;

        const naturalWidth = Number.parseFloat(svg.getAttribute("width") ?? "");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        svg.style.display = "block";
        svg.style.width = "100%";
        svg.style.height = "auto";
        if (Number.isFinite(naturalWidth) && naturalWidth > 0) {
          svg.style.maxWidth = `${naturalWidth}px`;
        }
        svg.style.maxHeight = `${maxSvgHeight}px`;

        hostRef.current?.replaceChildren(svg);
        setStatus("ready");
      } catch {
        if (cancelled) return;
        hostRef.current?.replaceChildren();
        setStatus("error");
      }
    };

    void renderSvg();

    return () => {
      cancelled = true;
    };
  }, [count, maxSvgHeight, scene, theme]);

  if (count === 0 || status === "error") {
    return (
      <div {...stylex.props(styles.body)}>
        <Stack gap="sm">
          <Inline gap="sm">
            <Badge tone="accent">Excalidraw Whiteboard</Badge>
            <Badge tone="neutral">
              {count} {count === 1 ? "element" : "elements"}
            </Badge>
          </Inline>
          {textPreview ? (
            <p {...stylex.props(styles.excerptText)}>{textPreview.slice(0, 240)}</p>
          ) : (
            <p {...stylex.props(styles.excerptText)}>
              {count === 0
                ? "Empty whiteboard — click Open to start drawing."
                : "Visual diagram ready — click Open to inspect or edit on the whiteboard."}
            </p>
          )}
        </Stack>
      </div>
    );
  }

  return (
    <>
      {status === "loading" ? (
        <div {...stylex.props(styles.body)}>Rendering whiteboard preview…</div>
      ) : null}
      <div
        style={{ maxHeight: `${height}px` }}
        {...stylex.props(styles.previewWrap, status !== "ready" && styles.hidden)}
      >
        <div
          ref={hostRef}
          aria-label={`Excalidraw preview: ${node.title}`}
          {...stylex.props(styles.svgHost)}
        />
      </div>
    </>
  );
}
