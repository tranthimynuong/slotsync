import React from "react";

export type BrandLogoSurface = "light" | "dark" | "lime" | "stone";
export type BrandLogoKind = "badge" | "mark";

interface BrandLogoProps {
  /** Surface the logo sits on — automatically picks the highest-contrast variant */
  surface?: BrandLogoSurface;
  /** "badge" renders the rounded-square brand tile; "mark" renders the transparent S mark */
  kind?: BrandLogoKind;
  /** Width & height in pixels */
  size?: number;
  className?: string;
  alt?: string;
}

export function BrandLogo({
  surface = "light",
  kind = "badge",
  size = 32,
  className,
  alt = "SlotSync",
}: BrandLogoProps) {
  const onDark = surface === "dark";

  if (kind === "badge" && !onDark) {
    return <img src="/brand/slotsync.svg" alt={alt} width={size} height={size} className={className} draggable={false} style={{ display: "block", flexShrink: 0 }} />;
  }

  return (
    <span
      role="img"
      aria-label={alt}
      className={className}
      style={{
        width: size,
        height: size,
        display: "block",
        flexShrink: 0,
        borderRadius: kind === "badge" ? Math.round(size * 0.25) : 0,
        background: kind === "badge" ? (onDark ? "white" : "var(--accent)") : "transparent",
        padding: kind === "badge" ? Math.round(size * 0.18) : 0,
        userSelect: "none",
      }}
    ><span style={{ display: "block", width: "100%", height: "100%", background: onDark || kind === "mark" ? "var(--accent)" : "white", mask: "url('/brand/logo-mark-white.png') center / contain no-repeat" }} /></span>
  );
}
