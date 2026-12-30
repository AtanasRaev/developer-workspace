export function nameKey(name: string) {
  return name.trim().replace(/\s+/g, " ").normalize().toLowerCase();
}
