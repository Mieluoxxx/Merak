import type { AssetEditorProps } from "@merak/shared";
import { lazy, Suspense } from "react";

const MarkdownEditor = lazy(() =>
  import("./MarkdownEditor.js").then((m) => ({ default: m.MarkdownEditor })),
);
const ExcalidrawEditor = lazy(() =>
  import("./ExcalidrawEditor.js").then((m) => ({ default: m.ExcalidrawEditor })),
);
const HtmlArtifactEditor = lazy(() =>
  import("./HtmlArtifactEditor.js").then((m) => ({ default: m.HtmlArtifactEditor })),
);
const CanvasEditor = lazy(() =>
  import("./CanvasEditor.js").then((m) => ({ default: m.CanvasEditor })),
);
const FolderView = lazy(() =>
  import("./FolderView.js").then((m) => ({ default: m.FolderView })),
);

function EditorFallback() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        width: "100%",
        opacity: 0.55,
        fontSize: 13,
      }}
    >
      Loading editor...
    </div>
  );
}

export function AssetEditorRouter(props: AssetEditorProps) {
  let editorNode: React.ReactNode;
  switch (props.node.type) {
    case "doc":
      editorNode = <MarkdownEditor {...props} />;
      break;
    case "excalidraw":
      editorNode = <ExcalidrawEditor {...props} />;
      break;
    case "html":
      editorNode = <HtmlArtifactEditor {...props} />;
      break;
    case "canvas":
      editorNode = <CanvasEditor {...props} />;
      break;
    case "folder":
      editorNode = <FolderView {...props} />;
      break;
  }

  return <Suspense fallback={<EditorFallback />}>{editorNode}</Suspense>;
}
