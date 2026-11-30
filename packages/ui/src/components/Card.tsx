import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { colors, radius, shadow, space } from "../tokens.stylex.js";

export interface CardProps {
  variant?: "elevated" | "subtle" | "bordered";
  padding?: "none" | "sm" | "md" | "lg";
  children: ReactNode;
  xstyle?: stylex.StyleXStyles;
}

const COMPACT_CARD_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  base: {
    borderRadius: radius.lg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    color: colors.text,
    minWidth: 0,
  },
  elevated: {
    backgroundColor: colors.bgElevated,
    boxShadow: shadow.sm,
  },
  subtle: {
    backgroundColor: colors.bgSubtle,
  },
  bordered: {
    backgroundColor: colors.bg,
  },
  padNone: { padding: 0 },
  padSm: { padding: space.sm },
  padMd: {
    padding: {
      default: space.lg,
      [COMPACT_CARD_MEDIA]: space.md,
    },
  },
  padLg: {
    padding: {
      default: space.xl,
      [COMPACT_CARD_MEDIA]: space.lg,
    },
  },
});

const VARIANT_MAP = {
  elevated: styles.elevated,
  subtle: styles.subtle,
  bordered: styles.bordered,
} as const;

const PAD_MAP = {
  none: styles.padNone,
  sm: styles.padSm,
  md: styles.padMd,
  lg: styles.padLg,
} as const;

export function Card({
  variant = "elevated",
  padding = "md",
  children,
  xstyle,
}: CardProps) {
  return (
    <div
      data-slot="merak-card"
      {...stylex.props(styles.base, VARIANT_MAP[variant], PAD_MAP[padding], xstyle)}
    >
      {children}
    </div>
  );
}
