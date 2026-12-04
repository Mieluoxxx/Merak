import type { MediaDto } from "../schemas/media.js";
import type {
  NodeAppearance,
  NodeDetailDto,
  NodeProperties,
  NodePropertiesPatch,
  NodeType,
} from "../schemas/node.js";

export interface AssetEditorProps {
  node: NodeDetailDto;
  readOnly?: boolean;
  theme: "light" | "dark";
  onChange: (nextContent: string) => void;
  onSave?: (
    nextContent: string,
    meta?: { collabGeneration?: number; collabSeq?: number },
  ) => Promise<void>;
  onCollabProject?: (
    nextContent: string,
    meta: { collabGeneration: number; collabSeq: number },
  ) => void;
  onEditActivity?: () => void;
  onTitleChange?: (nextTitle: string) => void;
  onTitleCommit?: () => void | Promise<void>;
  onUpdateMeta?: (patch: {
    isLocked?: boolean;
    appearance?: Partial<NodeAppearance>;
    properties?: NodeProperties;
    propertiesPatch?: NodePropertiesPatch;
  }) => Promise<void>;
  headerActionsContainer?: HTMLElement | null;
  onUploadMedia: (file: File) => Promise<MediaDto>;
  onCreateChild: (input: {
    type: NodeType;
    title: string;
    content?: string;
  }) => Promise<NodeDetailDto>;
  onOpenNode: (nodeId: string) => void;
  resolveNode?: (nodeId: string) => Promise<NodeDetailDto | null>;
}
