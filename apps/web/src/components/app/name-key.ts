export function nameKey(name: string) {
  return name
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim()
    .replace(/\s+/g, " ")
    .normalize()
    .toLowerCase();
}
