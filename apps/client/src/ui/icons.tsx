import type { JSX } from "preact";

/** Small stroke icons for the toolbar (decorative; buttons carry their own labels). */
const svg = (children: JSX.Element | JSX.Element[]): JSX.Element => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3">
    {children}
  </svg>
);

export const ICONS: Record<string, () => JSX.Element> = {
  select: () => svg(<path d="M3 1v11l3-3 2 4 2-1-2-4h4z" />),
  brush: () =>
    svg([
      <rect x="2" y="4" width="10" height="8" />,
      <path d="M2 4l3-3h7v8" />,
    ]),
  clip: () =>
    svg([
      <path d="M1 13L13 1" />,
      <circle cx="3" cy="11" r="1.6" fill="currentColor" />,
      <circle cx="11" cy="3" r="1.6" fill="currentColor" />,
    ]),
  vertex: () => svg([<rect x="2" y="2" width="10" height="10" stroke-width="1" />, <rect x=".5" y=".5" width="3" height="3" fill="currentColor" />]),
  edge: () => svg([<rect x="2" y="2" width="10" height="10" stroke-width="1" />, <path d="M2 2h10" stroke-width="3" />]),
  face: () => svg(<rect x="2" y="2" width="10" height="10" fill="currentColor" fill-opacity=".45" stroke-width="1" />),
  rotate: () => svg(<path d="M11 7a4 4 0 1 1-2-3.5M9 1v3h3" />),
  scale: () => svg([<rect x="1" y="5" width="8" height="8" stroke-width="1" />, <path d="M6 8l7-7M9 1h4v4" />]),
  shear: () => svg(<path d="M4 2h9l-3 10H1z" />),
  sweep: () => svg([<rect x="1" y="8" width="5" height="5" />, <path d="M6 8l6-6M6 13l6-6M12 2v5" />]),
};
