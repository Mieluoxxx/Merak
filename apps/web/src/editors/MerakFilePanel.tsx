import { filenameFromURL } from "@blocknote/core";
import { FilePanelExtension } from "@blocknote/core/extensions";
import { type FilePanelProps, useBlockNoteEditor, useExtension } from "@blocknote/react";
import { Button, Input, Tabs, TabsList, TabsPanel, TabsTab } from "@merak/ui";
import { colors, font, radius, shadow } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link2, Upload } from "lucide-react";
import {
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";

type FilePanelTab = "upload" | "embed";

const MEDIA_LABEL_MAP: Record<string, string> = {
  image: "image",
  video: "video",
  audio: "audio",
  file: "file",
};

const styles = stylex.create({
  card: {
    width: "340px",
    maxWidth: "calc(100dvw - 24px)",
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: "10px",
    boxShadow: shadow.lg,
    overflow: "hidden",
    fontFamily: font.sans,
    color: colors.text,
  },
  tabBar: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    paddingTop: "4px",
    paddingBottom: 0,
    paddingLeft: "12px",
    paddingRight: "12px",
    borderBottomColor: colors.borderSubtle,
  },
  tabButton: {
    height: "34px",
    paddingLeft: "2px",
    paddingRight: "2px",
    fontSize: "13px",
  },
  body: {
    paddingTop: "12px",
    paddingBottom: "12px",
    paddingLeft: "12px",
    paddingRight: "12px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  hiddenInput: {
    display: "none",
  },
  dropzone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    width: "100%",
    minHeight: "88px",
    paddingTop: "14px",
    paddingBottom: "14px",
    paddingLeft: "12px",
    paddingRight: "12px",
    borderRadius: radius.sm,
    borderWidth: "1px",
    borderStyle: "dashed",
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
    transitionProperty: "background-color, border-color",
    transitionDuration: "120ms",
  },
  dropzoneActive: {
    borderColor: colors.accent,
    backgroundColor: colors.bgHover,
  },
  dropzoneTitle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontSize: "13px",
    fontWeight: 500,
    color: colors.text,
  },
  dropzoneHint: {
    fontSize: "11.5px",
    color: colors.textMuted,
  },
  errorText: {
    fontSize: "12px",
    color: colors.danger,
    textAlign: "center",
  },
  embedForm: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  submitButton: {
    width: "100%",
  },
});

export function MerakFilePanel({ blockId }: FilePanelProps) {
  const editor = useBlockNoteEditor();
  const filePanel = useExtension(FilePanelExtension);
  const block = editor.getBlock(blockId);

  const [tab, setTab] = useState<FilePanelTab>("upload");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [embedUrl, setEmbedUrl] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploadFile = useCallback(
    async (file: File) => {
      if (!editor.uploadFile) return;
      setUploading(true);
      setUploadFailed(false);
      try {
        let updateData = await editor.uploadFile(file, blockId);
        if (!editor.getBlock(blockId)) return;
        if (typeof updateData === "string") {
          updateData = {
            props: {
              name: file.name,
              url: updateData,
            },
          };
        }
        editor.updateBlock(blockId, updateData as Parameters<typeof editor.updateBlock>[1]);
        filePanel.closeMenu();
      } catch {
        setUploadFailed(true);
      } finally {
        setUploading(false);
      }
    },
    [blockId, editor, filePanel],
  );

  const handleFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) {
        void uploadFile(file);
      }
    },
    [uploadFile],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLButtonElement>) => {
      event.preventDefault();
      setDragOver(false);
      const file = event.dataTransfer.files?.[0];
      if (file) {
        void uploadFile(file);
      }
    },
    [uploadFile],
  );

  const handleEmbedSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const trimmed = embedUrl.trim();
      if (!trimmed || !editor.getBlock(blockId)) return;
      editor.updateBlock(blockId, {
        props: {
          name: filenameFromURL(trimmed),
          url: trimmed,
        } as Record<string, unknown>,
      } as Parameters<typeof editor.updateBlock>[1]);
      filePanel.closeMenu();
    },
    [blockId, editor, embedUrl, filePanel],
  );

  if (!block) {
    return null;
  }

  const spec = editor.schema.blockSpecs[block.type];
  const acceptTypes = spec?.implementation.meta.fileBlockAccept;
  const accept = acceptTypes?.length ? acceptTypes.join(",") : "*/*";
  const mediaLabel = MEDIA_LABEL_MAP[block.type] ?? "file";
  const hasUrl = embedUrl.trim().length > 0;

  return (
    <div data-merak-file-panel="true" {...stylex.props(styles.card)}>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          if (next === "upload" || next === "embed") {
            setTab(next);
          }
        }}
      >
        <TabsList {...stylex.props(styles.tabBar)}>
          <TabsTab value="upload" {...stylex.props(styles.tabButton)}>
            <Upload size={13} aria-hidden="true" />
            <span>Upload</span>
          </TabsTab>
          <TabsTab value="embed" {...stylex.props(styles.tabButton)}>
            <Link2 size={13} aria-hidden="true" />
            <span>Embed link</span>
          </TabsTab>
        </TabsList>

        <TabsPanel value="upload" {...stylex.props(styles.body)}>
          <input
            ref={fileInputRef}
            type="file"
            accept={accept}
            onChange={handleFileChange}
            {...stylex.props(styles.hiddenInput)}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            {...stylex.props(styles.dropzone, dragOver && styles.dropzoneActive)}
          >
            <span {...stylex.props(styles.dropzoneTitle)}>
              <Upload size={14} aria-hidden="true" />
              <span>{uploading ? "Uploading..." : `Upload ${mediaLabel}`}</span>
            </span>
            <span {...stylex.props(styles.dropzoneHint)}>
              Click to browse or drag &amp; drop
            </span>
          </button>
          {uploadFailed ? (
            <div {...stylex.props(styles.errorText)}>Upload failed. Please try again.</div>
          ) : null}
        </TabsPanel>

        <TabsPanel value="embed" {...stylex.props(styles.body)}>
          <form onSubmit={handleEmbedSubmit} {...stylex.props(styles.embedForm)}>
            <Input
              type="url"
              value={embedUrl}
              onValueChange={setEmbedUrl}
              placeholder={`Paste the ${mediaLabel} link...`}
              autoFocus
            />
            <Button
              type="submit"
              data-variant="solid"
              disabled={!hasUrl}
              {...stylex.props(styles.submitButton)}
            >
              {`Embed ${mediaLabel}`}
            </Button>
          </form>
        </TabsPanel>
      </Tabs>
    </div>
  );
}
