/** Stroke icons drawn for DT Mail (24×24 grid, 1.7 px stroke). Decorative unless `label` is given. */
const paths = {
  inbox: ["M3 13l3-8h12l3 8v6H3z", "M3 13h5l1 3h6l1-3h5"],
  starred: ["M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"],
  sent: ["M4 12l16-8-6 16-3-7z"],
  drafts: ["M6 3h9l4 4v14H6z", "M14 3v5h5"],
  archive: ["M3 5h18v4H3z", "M5 9v10h14V9", "M10 13h4"],
  junk: ["M12 3l9 16H3z", "M12 10v4", "M12 17v.5"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13"],
  compose: ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"],
  search: ["M15.5 15.5L20 20", "M11 17a6 6 0 1 0 0-12 6 6 0 0 0 0 12z"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  sun: ["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"],
  moon: ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"],
  monitor: ["M3 5h18v11H3z", "M8 20h8", "M12 16v4"],
  read: ["M4 6h16v12H4z", "M4 7l8 6 8-6"],
  opened: ["M4 10l8-6 8 6v10H4z", "M4 10l8 5 8-5"],
  clip: ["M8 12l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l7-7"],
  restore: ["M4 12a8 8 0 1 0 2.3-5.6", "M4 4v4h4"],
  back: ["M15 6l-6 6 6 6"],
  image: ["M3 5h18v14H3z", "M3 16l5-5 4 4 3-3 6 6"],
  folder: ["M3 7h7l2 2h9v10H3z"],
  download: ["M12 4v11", "M7 10l5 5 5-5", "M5 20h14"],
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, label, size = 20 }: { name: IconName; label?: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {paths[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
