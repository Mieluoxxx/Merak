import * as stylex from "@stylexjs/stylex";
import merakLogoUrl from "../assets/merak-logo.webp";

export type BrandLogoSize = "xs" | "sm" | "md" | "lg";

const SIZE_PX: Record<BrandLogoSize, number> = {
  xs: 20,
  sm: 22,
  md: 32,
  lg: 56,
};

export interface BrandLogoProps {
  size?: BrandLogoSize;
  /** Mark decorative when an adjacent label already names the product. */
  decorative?: boolean;
  alt?: string;
  xstyle?: stylex.StyleXStyles;
}

const styles = stylex.create({
  logo: {
    display: "block",
    maxWidth: "none",
    objectFit: "contain",
    flexShrink: 0,
    userSelect: "none",
  },
  xs: { width: "20px", height: "20px" },
  sm: { width: "22px", height: "22px" },
  md: { width: "32px", height: "32px" },
  lg: { width: "56px", height: "56px" },
});

export function BrandLogo({
  size = "sm",
  decorative = false,
  alt = "Merak",
  xstyle,
}: BrandLogoProps) {
  const px = SIZE_PX[size];

  return (
    <img
      src={merakLogoUrl}
      alt={decorative ? "" : alt}
      aria-hidden={decorative || undefined}
      width={px}
      height={px}
      decoding="async"
      draggable={false}
      {...stylex.props(styles.logo, styles[size], xstyle)}
    />
  );
}
