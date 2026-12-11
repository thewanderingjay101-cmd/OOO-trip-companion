import type { ReactNode } from 'react';

/** A line icon in the app's style (stroke, round caps), sized like the template's inline SVGs. */
export function Icon({ size, stroke, join = true, children }: { size: number; stroke: string; join?: boolean; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin={join ? 'round' : undefined} aria-hidden="true">{children}</svg>
  );
}
