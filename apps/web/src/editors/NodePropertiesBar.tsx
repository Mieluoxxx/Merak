import type {
  NodeProperties,
  NodePropertiesPatch,
  NodePropertyType,
  NodePropertyValue,
} from "@merak/shared";
import {
  Badge,
  Button,
  Checkbox,
  CheckboxIndicator,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  AlignLeft,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Link2,
  List,
  Plus,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";

export interface AddPropertyTriggerProps {
  onAdd: (name: string, value: NodePropertyValue) => void | Promise<void>;
  existingKeys: string[];
  compact?: boolean;
}

export interface NodePropertiesBarProps {
  properties: NodeProperties;
  readOnly?: boolean;
  onChange?: (next: NodeProperties) => void | Promise<void>;
  onPatch?: (patch: NodePropertiesPatch) => void | Promise<void>;
}

const PROPERTY_TYPE_OPTIONS: readonly {
  type: NodePropertyType;
  label: string;
}[] = [
  { type: "text", label: "Text" },
  { type: "select", label: "Select" },
  { type: "multi_select", label: "Multi-select" },
  { type: "date", label: "Date" },
  { type: "url", label: "URL" },
  { type: "checkbox", label: "Checkbox" },
];

const PROPERTY_PRESETS: readonly {
  name: string;
  type: NodePropertyType;
}[] = [
  { name: "tags", type: "multi_select" },
  { name: "status", type: "select" },
  { name: "category", type: "select" },
  { name: "date", type: "date" },
  { name: "summary", type: "text" },
  { name: "source", type: "url" },
];

function createEmptyValue(type: NodePropertyType): NodePropertyValue {
  switch (type) {
    case "text":
      return { type: "text", value: "" };
    case "select":
      return { type: "select", value: null };
    case "multi_select":
      return { type: "multi_select", value: [] };
    case "date":
      return { type: "date", value: null };
    case "url":
      return { type: "url", value: null };
    case "checkbox":
      return { type: "checkbox", value: false };
  }
}

function renderTypeIcon(type: NodePropertyType) {
  switch (type) {
    case "select":
      return <Tag size={12} />;
    case "multi_select":
      return <List size={12} />;
    case "date":
      return <Calendar size={12} />;
    case "url":
      return <Link2 size={12} />;
    case "checkbox":
      return <CheckSquare size={12} />;
    default:
      return <AlignLeft size={12} />;
  }
}

const NARROW_PROPS_MEDIA = "@media (max-width: 540px)" as const;

const styles = stylex.create({
  addTrigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "24px",
    paddingInline: "7px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    fontWeight: 500,
    cursor: "pointer",
  },
  popoverPanel: {
    width: "min(260px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
    padding: space.md,
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    backgroundColor: colors.bgElevated,
  },
  popoverLabel: {
    fontSize: "11px",
    fontWeight: 600,
    color: colors.textMuted,
  },
  presetRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  presetChip: {
    height: "22px",
    paddingInline: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: colors.bgSubtle,
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontFamily: font.sans,
    fontSize: "11px",
    cursor: "pointer",
  },
  typeGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "4px",
  },
  typeBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "28px",
    paddingInline: "8px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    cursor: "pointer",
  },
  typeBtnActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
  },
  container: {
    marginTop: space.sm,
    paddingTop: space.xs,
    paddingBottom: space.sm,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  headerStrip: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "4px",
  },
  collapseBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingBlock: "2px",
    paddingInline: "4px",
    marginLeft: "-4px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textSubtle,
    fontFamily: font.sans,
    fontSize: "11.5px",
    fontWeight: 500,
    cursor: "pointer",
  },
  rowsList: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  row: {
    display: "grid",
    gridTemplateColumns: {
      default: "140px minmax(0, 1fr) 24px",
      [NARROW_PROPS_MEDIA]: "minmax(88px, 36%) minmax(0, 1fr) 32px",
    },
    alignItems: "center",
    gap: space.sm,
    minHeight: "28px",
    paddingInline: "4px",
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
  },
  keyCell: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    color: colors.textMuted,
    fontFamily: font.sans,
    fontSize: font.sizeXs,
  },
  keyText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  valueCell: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "4px",
    minWidth: 0,
    fontSize: font.sizeXs,
    color: colors.text,
  },
  inlineInput: {
    width: "100%",
    minWidth: 0,
    height: "24px",
    paddingInline: "6px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":focus": colors.bgElevated,
    },
    color: colors.text,
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    outline: "none",
  },
  dateInput: {
    height: "24px",
    paddingInline: "4px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: colors.text,
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    outline: "none",
  },
  tagAddInput: {
    width: "92px",
    height: "20px",
    paddingInline: "6px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: colors.text,
    fontFamily: font.sans,
    fontSize: "11.5px",
    outline: "none",
  },
  pillRemove: {
    display: "inline-flex",
    alignItems: "center",
    padding: 0,
    marginLeft: "3px",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    cursor: "pointer",
    opacity: 0.7,
  },
  urlLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: colors.accent,
    fontSize: font.sizeXs,
    textDecoration: "none",
    maxWidth: "240px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  deleteBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "22px",
    height: "22px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgActive,
    },
    color: colors.textSubtle,
    cursor: "pointer",
  },
  errorText: {
    fontSize: "11px",
    color: colors.danger,
  },
});

export function AddPropertyTrigger({
  onAdd,
  existingKeys,
}: AddPropertyTriggerProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<NodePropertyType>("text");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Property name is required");
      return;
    }
    if (existingKeys.includes(trimmed)) {
      setError(`"${trimmed}" already exists`);
      return;
    }
    void onAdd(trimmed, createEmptyValue(type));
    setName("");
    setType("text");
    setError(null);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <PopoverTrigger {...stylex.props(styles.addTrigger)}>
        <Plus size={12} aria-hidden="true" />
        <span>Add property</span>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" sideOffset={4} {...stylex.props(styles.popoverPanel)}>
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <span {...stylex.props(styles.popoverLabel)}>New property</span>
          <Input
            placeholder="Property name (e.g. tags)"
            value={name}
            onValueChange={(val) => {
              setName(val);
              setError(null);
            }}
            autoFocus
          />

          <div {...stylex.props(styles.presetRow)}>
            {PROPERTY_PRESETS.filter((p) => !existingKeys.includes(p.name)).map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() => {
                  setName(preset.name);
                  setType(preset.type);
                  setError(null);
                }}
                {...stylex.props(styles.presetChip)}
              >
                {preset.name}
              </button>
            ))}
          </div>

          <span {...stylex.props(styles.popoverLabel)}>Type</span>
          <div {...stylex.props(styles.typeGrid)}>
            {PROPERTY_TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.type}
                type="button"
                onClick={() => setType(opt.type)}
                {...stylex.props(styles.typeBtn, type === opt.type && styles.typeBtnActive)}
              >
                {renderTypeIcon(opt.type)}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          {error ? <span {...stylex.props(styles.errorText)}>{error}</span> : null}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px", marginTop: "2px" }}>
            <Button type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" data-variant="solid">
              Add
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function PropertyValueEditor({
  propKey,
  value,
  readOnly,
  onCommit,
}: {
  propKey: string;
  value: NodePropertyValue;
  readOnly: boolean;
  onCommit: (next: NodePropertyValue) => void;
}) {
  const [textDraft, setTextDraft] = useState(
    value.type === "text" || value.type === "select" || value.type === "url"
      ? (value.value ?? "")
      : "",
  );
  const [tagDraft, setTagDraft] = useState("");
  const [editingUrl, setEditingUrl] = useState(false);

  if (value.type === "checkbox") {
    return (
      <Checkbox
        aria-label={propKey}
        checked={value.value}
        disabled={readOnly}
        onCheckedChange={(next) => onCommit({ type: "checkbox", value: next === true })}
      >
        <CheckboxIndicator />
      </Checkbox>
    );
  }

  if (value.type === "date") {
    return (
      <input
        type="date"
        aria-label={propKey}
        value={value.value ?? ""}
        disabled={readOnly}
        onChange={(e) =>
          onCommit({ type: "date", value: e.target.value ? e.target.value : null })
        }
        {...stylex.props(styles.dateInput)}
      />
    );
  }

  if (value.type === "multi_select") {
    return (
      <>
        {value.value.map((tag) => (
          <Badge key={tag} tone="neutral">
            <span>{tag}</span>
            {!readOnly ? (
              <button
                type="button"
                aria-label={`Remove ${tag}`}
                onClick={() =>
                  onCommit({
                    type: "multi_select",
                    value: value.value.filter((item) => item !== tag),
                  })
                }
                {...stylex.props(styles.pillRemove)}
              >
                <X size={10} />
              </button>
            ) : null}
          </Badge>
        ))}
        {!readOnly ? (
          <input
            type="text"
            aria-label={`Add value to ${propKey}`}
            placeholder="+ Tag"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const trimmed = tagDraft.trim();
                if (trimmed && !value.value.includes(trimmed)) {
                  onCommit({ type: "multi_select", value: [...value.value, trimmed] });
                }
                setTagDraft("");
              }
            }}
            onBlur={() => {
              const trimmed = tagDraft.trim();
              if (trimmed && !value.value.includes(trimmed)) {
                onCommit({ type: "multi_select", value: [...value.value, trimmed] });
              }
              setTagDraft("");
            }}
            {...stylex.props(styles.tagAddInput)}
          />
        ) : value.value.length === 0 ? (
          <span style={{ color: "var(--ui-muted-foreground)" }}>Empty</span>
        ) : null}
      </>
    );
  }

  if (value.type === "url") {
    const hasUrl = Boolean(value.value && value.value.trim());
    if (hasUrl && !editingUrl) {
      return (
        <>
          <a
            href={value.value!}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(styles.urlLink)}
          >
            <span>{value.value}</span>
            <ExternalLink size={11} aria-hidden="true" />
          </a>
          {!readOnly ? (
            <button
              type="button"
              onClick={() => {
                setTextDraft(value.value ?? "");
                setEditingUrl(true);
              }}
              {...stylex.props(styles.presetChip)}
            >
              Edit
            </button>
          ) : null}
        </>
      );
    }

    return (
      <input
        type="url"
        aria-label={propKey}
        placeholder="https://..."
        value={textDraft}
        readOnly={readOnly}
        onChange={(e) => setTextDraft(e.target.value)}
        onBlur={() => {
          setEditingUrl(false);
          const trimmed = textDraft.trim();
          onCommit({ type: "url", value: trimmed || null });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
        {...stylex.props(styles.inlineInput)}
      />
    );
  }

  if (value.type === "select") {
    return (
      <input
        type="text"
        aria-label={propKey}
        placeholder="Empty"
        value={textDraft}
        readOnly={readOnly}
        onChange={(e) => setTextDraft(e.target.value)}
        onBlur={() => {
          const trimmed = textDraft.trim();
          const nextVal = trimmed || null;
          if (nextVal !== value.value) {
            onCommit({ type: "select", value: nextVal });
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
        {...stylex.props(styles.inlineInput)}
      />
    );
  }

  return (
    <input
      type="text"
      aria-label={propKey}
      placeholder="Empty"
      value={textDraft}
      readOnly={readOnly}
      onChange={(e) => setTextDraft(e.target.value)}
      onBlur={() => {
        if (textDraft !== value.value) {
          onCommit({ type: "text", value: textDraft });
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        }
      }}
      {...stylex.props(styles.inlineInput)}
    />
  );
}

export function NodePropertiesBar({
  properties,
  readOnly = false,
  onChange,
  onPatch,
}: NodePropertiesBarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const entries = Object.entries(properties);

  if (entries.length === 0) {
    return null;
  }

  const updateProperty = (key: string, nextValue: NodePropertyValue) => {
    if (readOnly) return;
    if (onPatch) {
      void onPatch({ [key]: nextValue });
      return;
    }
    if (onChange) {
      void onChange({ ...properties, [key]: nextValue });
    }
  };

  const removeProperty = (key: string) => {
    if (readOnly) return;
    if (onPatch) {
      void onPatch({ [key]: null });
      return;
    }
    if (onChange) {
      const next = { ...properties };
      delete next[key];
      void onChange(next);
    }
  };

  return (
    <div {...stylex.props(styles.container)} data-merak-properties="true">
      <div {...stylex.props(styles.headerStrip)}>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          {...stylex.props(styles.collapseBtn)}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <span>Properties · {entries.length}</span>
        </button>
      </div>

      {!collapsed ? (
        <div {...stylex.props(styles.rowsList)}>
          {entries.map(([key, val]) => (
            <div key={key} {...stylex.props(styles.row)}>
              <div {...stylex.props(styles.keyCell)} title={key}>
                {renderTypeIcon(val.type)}
                <span {...stylex.props(styles.keyText)}>{key}</span>
              </div>

              <div {...stylex.props(styles.valueCell)}>
                <PropertyValueEditor
                  key={`${key}:${val.type}:${JSON.stringify(val.value)}`}
                  propKey={key}
                  value={val}
                  readOnly={readOnly}
                  onCommit={(nextVal) => updateProperty(key, nextVal)}
                />
              </div>

              {!readOnly ? (
                <button
                  type="button"
                  aria-label={`Delete property ${key}`}
                  onClick={() => removeProperty(key)}
                  {...stylex.props(styles.deleteBtn)}
                >
                  <Trash2 size={12} />
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
