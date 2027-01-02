"use client";

// Render the SVG and its path together. Streamed SVG fragments can add inline styles.
import { cn } from "@/lib/utils";

// Original line drawings under the repository license (AGPL-3.0-only).
// The solid brand and GitHub marks follow the supplied DevAxis design.
const paths = {
  logo: "M1 6 4 2h11l9 9-10 11H0l9-11h6l-6 7h3l6-7-5-5Z",
  layers: "m2 7 10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5",
  clapperboard: "M3 9h18v12H3z M3 9 2 5l18-4 1 4z M7 4l4 3m2-4 4 3",
  dumbbell: "m8 16 8-8 M2 13l9 9m2-20 9 9 M2 18l4 4M18 2l4 4 M4 15l3-3 5 5-3 3m6-16-3 3 5 5 3-3",
  folders: "M6 17V4h6l2 3h8v10z M2 8v13h16",
  githubMark:
    "M12 .7a11.5 11.5 0 0 0-3.63 22.41c.58.1.79-.25.79-.56v-2.2c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.35.95.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.16 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.4-5.25 5.68.41.36.78 1.06.78 2.14v3.21c0 .31.21.67.79.56A11.5 11.5 0 0 0 12 .7",
  github:
    "M9 22v-3c-4 1-4-2-6-2m12 5v-4c0-1-.3-1.6-1-2 4-.5 7-2 7-7 0-1.5-.6-3-1.6-4 .2-1 .2-2-.2-3-1.3 0-2.7.6-4 1.4a14 14 0 0 0-6.4 0C7.5 2.6 6 2 4.8 2c-.4 1-.4 2-.2 3A6 6 0 0 0 3 9c0 5 3 6.5 7 7-.6.4-1 1-1 2v1",
  orbit: "M21 12a9 9 0 1 1-9-9 M16 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  activity: "M2 12h5l3-9 4 18 3-9h5",
  sun: "M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  bug: "M6 12a6 6 0 0 1 12 0v3a6 6 0 0 1-12 0zM6 11h12M12 11v9M9 6 7 3m8 3 2-3M3 8l3 2m12 0 3-2M2 14h4m12 0h4M3 20l4-3m10 0 4 3",
  "grid-2x2": "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  panel: "M3 4h18v16H3zM9 4v16",
  tasks: "M9 5h12M9 12h12M9 19h12M2 5l1 1 2-3M2 12l1 1 2-3M2 19h3",
  board: "M3 4h18v16H3z M9 4v16 M15 4v16",
  menu: "M3 5h18M3 12h18M3 19h18",
  check: "m5 12 4 4L19 6",
  play: "M6 4v16l13-8Z",
  pause: "M5 4h4v16H5z M15 4h4v16h-4z",
  stop: "M5 5h14v14H5z",
  plus: "M5 12h14M12 5v14",
  arrow: "M3 12h18m-7-7 7 7-7 7",
  warning: "M10.3 4a2 2 0 0 1 3.4 0l8.4 14.5a2 2 0 0 1-1.7 3H3.6a2 2 0 0 1-1.7-3Z M12 9v5m0 3v.2",
  down: "m5 9 7 7 7-7",
  refresh: "M20 10a8 8 0 1 0-1.6 7M20 4v6h-6",
  pencil: "m15 5 4 4M4 20l4-1L21 6l-4-4L4 15z",
  close: "M5 5l14 14M19 5 5 19",
  switch: "m8 8 4-4 4 4m-8 8 4 4 4-4",
  person: "M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0 M4 21v-2a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v2",
  team: "M5 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0 M2 20a7 5 0 0 1 14 0 M17 5a3 3 0 0 1 0 6m1 4q4 1 4 5",
  time: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M12 6v6l4 2",
  clients: "M3 7h18v13H3zM8 7V4h8v3 M3 12q9 4 18 0M12 13v3",
  report: "M3 3v18h18M8 16v-4m5 4V5m5 11V9",
  device: "M3 4h18v13H3zM12 17v4m-5 0h10",
  bot: "M12 8V4H8 M5 8h14a2 2 0 0 1 2 2v9H3v-9a2 2 0 0 1 2-2 M1 13h2m18 0h2M9 12v3m6-3v3",
  wallet: "M20 8V5H5a2 2 0 0 0 0 4h16v11H5a2 2 0 0 1-2-2V7 M22 13h-4a2 2 0 0 0 0 4h4z",
  archive: "M3 4h18v4H3z M5 8v12h14V8 M10 12h4",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3",
  shield: "M12 2q4 3 9 4v6q-1 6-9 10Q4 18 3 12V6q5-1 9-4Z",
  bell: "M5 10a7 7 0 0 1 14 0q0 5 2 7H3q2-2 2-7M10 21h4",
  calendar: "M3 5h18v16H3z M7 3v4m10-4v4M3 10h18",
  settings:
    "M10 2h4l.6 2.5 2.4 1.4 2.5-.6 2 3.4-1.8 2v2.6l1.8 2-2 3.4-2.5-.6-2.4 1.4L14 22h-4l-.6-2.5L7 18.1l-2.5.6-2-3.4 1.8-2v-2.6l-1.8-2 2-3.4 2.5.6 2.4-1.4Z M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0",
  help: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0 M9 9a3 3 0 1 1 5 2q-2 1-2 3m0 3v.2",
  feedback: "M3 4h18v13H9l-6 4zM7 9h10M7 13h6",
  exit: "M11 4H4v16h7M9 12h13m-5-5 5 5-5 5",
  filter: "M2 4h20l-8 9v8l-4-2v-6z",
  sort: "M7 3v18m-4-14 4-4 4 4M17 3v18m-4-4 4 4 4-4",
  list: "M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1",
  search: "M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0 M15 15l6 6",
};
export type IconName = keyof typeof paths;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  const filled = name === "logo" || name === "githubMark";
  return (
    <svg
      aria-hidden="true"
      className={cn("size-[1.125rem] shrink-0", className)}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke={filled ? "none" : "currentColor"}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
