export const projectColors = [
  "purple",
  "blue",
  "orange",
  "mint",
  "pink",
  "gold",
  "sky",
  "gray",
] as const;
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

// Stage 5 must retain the order above and this mapping for projects without a saved choice.
export function defaultProjectMark(projectId: string) {
  let hash = 0;
  for (const character of projectId) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return {
    color: projectColors[hash % projectColors.length]!,
    icon: projectIcons[Math.floor(hash / projectColors.length) % projectIcons.length]!,
  };
}
