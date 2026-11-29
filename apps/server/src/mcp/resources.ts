import { MERAK_ARTIFACT_CSS, UI_SDK_MANIFEST } from "@merak/ui/artifact";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const UI_SDK_MANIFEST_RESOURCE_URI = "merak://ui-sdk/manifest";
export const UI_SDK_CSS_RESOURCE_URI = "merak://ui-sdk/merak-ui.css";
export const AUTHORING_GUIDE_RESOURCE_URI = "merak://guide/authoring";

export type AuthoringTopic = "markdown" | "html_sdk" | "excalidraw" | "canvas" | "all";

export function buildAuthoringGuide(topic: AuthoringTopic = "all"): Record<string, unknown> {
  const sections: Record<string, unknown> = {};

  if (topic === "markdown" || topic === "all") {
    sections.markdown = {
      syntax: {
        childCard: '::child{node="<nodeId>" type="doc|excalidraw|html|canvas|folder" title="..."}',
        inlineEmbed: '::embed{node="<nodeId>" height="460"} (height 160..1200)',
        columns: ':::columns\n::col{width="1"}\nLeft\n::col{width="2"}\nRight\n:::',
        imageWithAttrs: '![caption](/api/media/<id>){width=640 align=center} (align: left|center|right)',
        equationBlock: "$$\nE = mc^2\n$$",
      },
      properties: {
        types: ["text", "select", "multi_select", "date", "url", "checkbox"],
        example: {
          status: { type: "select", value: "active" },
          tags: { type: "multi_select", value: ["agent", "rl"] },
          summary: { type: "text", value: "One-line takeaway" },
          published: { type: "date", value: "2026-11-29" },
          source: { type: "url", value: "https://example.com" },
          reviewed: { type: "checkbox", value: true },
        },
        howToSet:
          'Pass `properties` when creating via `create_nodes`, or update anytime via `manage_node(action: "set_properties", propertiesPatch: {...})` (pass null for a key to remove it). Indexed by search_workspace.',
        frontmatterRule:
          "Never leave Obsidian/YAML frontmatter (`--- ... ---`) at the top of Markdown content; map tags/status/category/date/source into structured `properties` before writing.",
      },
      locking:
        'Nodes marked `[locked]` in get_workspace or `isLocked: true` cannot be modified by agents. Edits return `NODE_LOCKED` — ask a workspace member to unlock the page in Merak instead of retrying.',
      editingTips: [
        "Use read_node(mode: 'outline') then read_node(mode: 'slice') instead of reading huge docs whole.",
        "Prefer edit_doc with replace_section, replace_lines, or insert_block instead of hand-formatting directives.",
        "Use create_upload_ticket(files: [...]) to upload batches of local images via curl; the upload response includes ready-to-embed `markdown`.",
        "Always pass expectedVersion to avoid overwriting concurrent human edits.",
      ],
    };
  }

  if (topic === "html_sdk" || topic === "all") {
    sections.htmlSdk = {
      sandbox: 'Rendered inside <iframe sandbox="allow-scripts"> without allow-same-origin.',
      constraints: [
        "No external CDN scripts/styles (write self-contained HTML + vanilla ES2023 JS).",
        "No localStorage, sessionStorage, document.cookie, or same-origin /api/* fetch.",
        "Always upload images via create_upload_ticket or upload_media and reference /api/media/<id>.",
        "Prefer patch_html_artifact for small changes instead of republishing full HTML.",
      ],
      manifest: UI_SDK_MANIFEST,
      resourceUri: UI_SDK_MANIFEST_RESOURCE_URI,
      cssResourceUri: UI_SDK_CSS_RESOURCE_URI,
    };
  }

  if (topic === "excalidraw" || topic === "all") {
    sections.excalidraw = {
      recommendedWorkflow: [
        "For new diagrams or topology redesigns, call edit_excalidraw(mode: 'layout_graph', graph: { direction: 'LR'|'TB', groups, nodes, edges }) — the server computes non-overlapping coordinates, label sizing, and edge bindings automatically.",
        "For incremental edits (rename a node, move a box, add/delete one edge), call edit_excalidraw(mode: 'patch', ops: [...]).",
        "Use read_node(mode: 'outline') to inspect element IDs and labels without downloading noise fields.",
      ],
    };
  }

  if (topic === "canvas" || topic === "all") {
    sections.canvas = {
      recommendedWorkflow: [
        "Use edit_canvas(mode: 'layout_graph') for auto-arranged boards, or mode: 'patch' for surgical add_node/update_node/delete_node/add_edge/delete_edge.",
        "When adding an image node, pass mediaId and omit width/height to let the server auto-scale from stored image dimensions.",
        "Link existing workspace nodes via type: 'file' with nodeId.",
      ],
    };
  }

  return sections;
}

/**
 * Registers read-only MCP resources exposing Merak's @merak/ui SDK manifest,
 * HTML Artifact CSS tokens, and concise authoring guide.
 */
export function registerMcpResources(server: McpServer): void {
  server.registerResource(
    "ui-sdk-manifest",
    UI_SDK_MANIFEST_RESOURCE_URI,
    {
      title: "Merak UI SDK Manifest",
      description:
        "Machine-readable manifest of @merak/ui primitives, .mk-* artifact classes, design tokens, and HTML Artifact runtime endpoints.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(UI_SDK_MANIFEST, null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    "ui-sdk-merak-css",
    UI_SDK_CSS_RESOURCE_URI,
    {
      title: "Merak Artifact Stylesheet (merak-ui.css)",
      description:
        "Reference stylesheet defining var(--mk-*) design tokens and .mk-* utility classes loaded at /ui-sdk/merak-ui.css.",
      mimeType: "text/css",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/css",
          text: MERAK_ARTIFACT_CSS,
        },
      ],
    }),
  );

  server.registerResource(
    "merak-authoring-guide",
    AUTHORING_GUIDE_RESOURCE_URI,
    {
      title: "Merak Authoring Guide",
      description:
        "Compact reference for Merak Markdown directives, HTML Artifact sandbox rules, Excalidraw graph layout, and JSON Canvas patching.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(buildAuthoringGuide("all"), null, 2),
        },
      ],
    }),
  );
}
