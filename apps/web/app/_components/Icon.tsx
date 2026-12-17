/** Stroke icons drawn for DT Mail (24×24 grid, 1.7 px stroke). Decorative unless `label` is given. */
const paths = {
  inbox: ["M3 13l3-8h12l3 8v6H3z", "M3 13h5l1 3h6l1-3h5"],
  unread: ["M14 6H4v12h16v-6", "M4 7l8 6 3.5-2.6", "M19 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"],
  starred: ["M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"],
  // Snooze (TASK-059): a clock.
  snoozed: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  sent: ["M4 12l16-8-6 16-3-7z"],
  drafts: ["M6 3h9l4 4v14H6z", "M14 3v5h5"],
  archive: ["M3 5h18v4H3z", "M5 9v10h14V9", "M10 13h4"],
  junk: ["M12 3l9 16H3z", "M12 10v4", "M12 17v.5"],
  alert: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7.5v5.5", "M12 16.5v.5"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13"],
  trashForever: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13", "M10 11l4 5", "M14 11l-4 5"],
  compose: ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"],
  search: ["M15.5 15.5L20 20", "M11 17a6 6 0 1 0 0-12 6 6 0 0 0 0 12z"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  more: ["M5 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0z", "M11 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0z", "M17 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0z"],
  plus: ["M12 5v14", "M5 12h14"],
  flag: ["M5 21V4", "M5 4h12l-2.5 4.5L17 13H5"],
  sun: ["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"],
  moon: ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"],
  monitor: ["M3 5h18v11H3z", "M8 20h8", "M12 16v4"],
  read: ["M4 6h16v12H4z", "M4 7l8 6 8-6"],
  opened: ["M4 10l8-6 8 6v10H4z", "M4 10l8 5 8-5"],
  clip: ["M8 12l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l7-7"],
  restore: ["M4 12a8 8 0 1 0 2.3-5.6", "M4 4v4h4"],
  // "Preveri novo pošto" (TASK-071): a circular arrow, clockwise.
  refresh: ["M20 12a8 8 0 1 1-2.3-5.6", "M20 4v4h-4"],
  back: ["M15 6l-6 6 6 6"],
  next: ["M9 6l6 6-6 6"],
  chevron: ["M6 9l6 6 6-6"],
  chevronDown: ["M6 9l6 6 6-6"],
  chevronUp: ["M6 15l6-6 6 6"],
  filter: ["M3 5h18", "M6 12h12", "M10 19h4"],
  image: ["M3 5h18v14H3z", "M3 16l5-5 4 4 3-3 6 6"],
  calendar: ["M4 6h16v14H4z", "M4 10h16", "M8 3v5", "M16 3v5"],
  folder: ["M3 7h7l2 2h9v10H3z"],
  download: ["M12 4v11", "M7 10l5 5 5-5", "M5 20h14"],
  bold: ["M7 5h6a3.5 3.5 0 0 1 0 7H7z", "M7 12h7a3.5 3.5 0 0 1 0 7H7z"],
  italic: ["M10 5h8", "M6 19h8", "M14 5l-4 14"],
  underline: ["M7 4v7a5 5 0 0 0 10 0V4", "M5 20h14"],
  bullets: ["M9 6h11", "M9 12h11", "M9 18h11", "M4.5 6h.5", "M4.5 12h.5", "M4.5 18h.5"],
  numbers: ["M10 6h10", "M10 12h10", "M10 18h10", "M4 5l1.5-1v5", "M3.5 14.5a1.5 1.5 0 0 1 3 .5L4 19h3"],
  quote: ["M5 6v12", "M9 8h10", "M9 12h10", "M9 16h7"],
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
  unformat: ["M6 5h12", "M12 5l-3 14", "M4 4l16 16"],
  minimize: ["M5 18h14"],
  expand: ["M14 4h6v6", "M10 20H4v-6", "M20 4l-7 7", "M4 20l7-7"],
  collapse: ["M20 10h-6V4", "M4 14h6v6", "M14 10l7-7", "M10 14l-7 7"],
  reply: ["M10 7l-5 5 5 5", "M5 12h9a6 6 0 0 1 6 6"],
  replyAll: ["M11 7l-5 5 5 5", "M7 7l-5 5 5 5", "M6 12h8a6 6 0 0 1 6 6"],
  forward: ["M14 7l5 5-5 5", "M19 12h-9a6 6 0 0 0-6 6"],
  settings: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M12 2.5V5", "M12 19v2.5", "M2.5 12H5", "M19 12h2.5", "M5.3 5.3L7 7", "M17 17l1.7 1.7", "M5.3 18.7L7 17", "M17 7l1.7-1.7"],
  install: ["M12 3v11", "M7.5 9.5L12 14l4.5-4.5", "M5 15v4h14v-4"],
  person: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4.5 20a7.5 7.5 0 0 1 15 0"],
  // The AI assistant (TASK-028): a four-point spark and a small one.
  sparkle: ["M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6L10 16.5l-1.6-4.9L3.5 10l4.9-1.6z", "M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  // Načrtovano (scheduled send, TASK-065): a clock.
  scheduled: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3.5 2"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
} as const;

export type IconName = keyof typeof paths;

/** `filled`: the shape is painted with the current colour too (the star of a starred thread). */
export function Icon({ name, label, size = 20, filled = false }: { name: IconName; label?: string; size?: number; filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={filled ? "currentColor" : "none"}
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
