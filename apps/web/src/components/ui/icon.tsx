import { cn } from "@/lib/utils";

// Original line drawings under the repository license (AGPL-3.0-only).
// The solid brand mark follows the supplied DevAxis design.
const paths = {
  logo: "M1 6 4 2h11l9 9-10 11H0l9-11h6l-6 7h3l6-7-5-5Z",
  layers: "m2 7 10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5",
  clapperboard: "M3 9h18v12H3z M3 9 2 5l18-4 1 4z M7 4l4 3m2-4 4 3",
  dumbbell: "m8 16 8-8 M2 13l9 9m2-20 9 9 M2 18l4 4M18 2l4 4 M4 15l3-3 5 5-3 3m6-16-3 3 5 5 3-3",
  folders: "M6 17V4h6l2 3h8v10z M2 8v13h16",
  orbit: "M21 12a9 9 0 1 1-9-9 M16 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  activity: "M2 12h5l3-9 4 18 3-9h5",
  sun: "M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  bug: "M6 12a6 6 0 0 1 12 0v3a6 6 0 0 1-12 0zM6 11h12M12 11v9M9 6 7 3m8 3 2-3M3 8l3 2m12 0 3-2M2 14h4m12 0h4M3 20l4-3m10 0 4 3",
  "grid-2x2": "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  panel: "M3 4h18v16H3zM9 4v16",
  tasks: "M9 5h12M9 12h12M9 19h12M2 5l1 1 2-3M2 12l1 1 2-3M2 19h3",
  board: "M3 4h18v16H3z M9 4v16 M15 4v16",
  menu: "M3 5h18M3 12h18M3 19h18",
  plus: "M5 12h14M12 5v14",
  down: "m5 9 7 7 7-7",
  close: "M5 5l14 14M19 5 5 19",
  switch: "m8 8 4-4 4 4m-8 8 4 4 4-4",
  person: "M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0 M4 21v-2a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v2",
  team: "M5 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0 M2 20a7 5 0 0 1 14 0 M17 5a3 3 0 0 1 0 6m1 4q4 1 4 5",
  time: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M12 6v6l4 2",
  clients: "M3 7h18v13H3zM8 7V4h8v3 M3 12q9 4 18 0M12 13v3",
  report: "M3 3v18h18M8 16v-4m5 4V5m5 11V9",
  device: "M3 4h18v13H3zM12 17v4m-5 0h10",
  settings:
    "M3 7h3m5 0h10M3 17h10m5 0h3 M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  help: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0 M9 9a3 3 0 1 1 5 2q-2 1-2 3m0 3v.2",
  feedback: "M3 4h18v13H9l-6 4zM7 9h10M7 13h6",
  exit: "M11 4H4v16h7M9 12h13m-5-5 5 5-5 5",
  search: "M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0 M15 15l6 6",
};
export type IconName = keyof typeof paths;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  const logo = name === "logo";
  return (
    <svg
      aria-hidden="true"
      className={cn("size-[1.125rem] shrink-0", className)}
      viewBox="0 0 24 24"
      fill={logo ? "currentColor" : "none"}
      stroke={logo ? "none" : "currentColor"}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
