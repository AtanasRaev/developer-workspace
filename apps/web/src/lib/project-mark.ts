import {
  defaultProjectMark as defaultMark,
  type projectColors as colors,
} from "@devws/contracts/project-mark";
export { projectIcons } from "@devws/contracts/project-mark";

type Color = (typeof colors)[number];

// Named pairs keep the Projects palette and its light variants together.
export const projectColors = {
  Purple: "text-[light-dark(#6739be,#b599ff)]",
  Blue: "text-[light-dark(#295dc1,#80a8ff)]",
  Orange: "text-[light-dark(#a54908,#f4ac68)]",
  Mint: "text-[light-dark(#086c54,#5fd2b8)]",
  Pink: "text-[light-dark(#b32959,#ed91af)]",
  Gold: "text-[light-dark(#826000,#e3c765)]",
  Sky: "text-[light-dark(#00688a,#7acfee)]",
  Gray: "text-[light-dark(#5c5b70,#b7bacd)]",
} as const satisfies Record<Capitalize<Color>, string>;

export function projectColorName(color: Color) {
  return (color[0]!.toUpperCase() + color.slice(1)) as Capitalize<Color>;
}

export function defaultProjectMark(projectId: string) {
  const { color, icon } = defaultMark(projectId);
  return { color: projectColorName(color), icon };
}
