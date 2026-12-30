import { nameKey } from "../name-key";

type Project = { id: string; name: string };

export function projectNames(projects: readonly Project[]) {
  const groups = new Map<string, Project[]>();
  for (const project of projects) {
    const key = nameKey(project.name);
    const group = groups.get(key);
    if (group) group.push(project);
    else groups.set(key, [project]);
  }

  const names = new Map<string, string>();
  for (const [key, group] of groups) {
    // In ID order, only the adjacent projects can share the longest prefix.
    group.sort((a, b) => a.id.localeCompare(b.id));
    for (const [index, { id, name }] of group.entries()) {
      if (key && group.length === 1) {
        names.set(id, name);
        continue;
      }
      const before = group[index - 1]?.id;
      const after = group[index + 1]?.id;
      let prefix = id.slice(0, 8);
      while (
        prefix.length < id.length &&
        (before?.startsWith(prefix) || after?.startsWith(prefix))
      ) {
        prefix = id.slice(0, prefix.length + 1);
      }
      names.set(id, name.trim() + " · " + prefix);
    }
  }
  return names;
}
