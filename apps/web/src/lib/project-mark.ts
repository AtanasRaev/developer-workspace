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
} as const;
export const projectIcons = [
  "logo",
  "layers",
  "clapperboard",
  "dumbbell",
  "folders",
  "orbit",
  "activity",
  "sun",
  "bug",
  "grid-2x2",
] as const;
const colors = Object.keys(projectColors) as (keyof typeof projectColors)[];

// Stage 5 must retain the order above and this mapping for projects without a saved choice.
export function defaultProjectMark(projectId: string) {
  let hash = 0;
  for (const character of projectId) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return {
    color: colors[hash % colors.length]!,
    icon: projectIcons[Math.floor(hash / colors.length) % projectIcons.length]!,
  };
}
