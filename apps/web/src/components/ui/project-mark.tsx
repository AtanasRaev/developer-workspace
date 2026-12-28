import type { ProjectItem } from "@devws/contracts";
import { defaultProjectMark, projectColors, projectColorName } from "@/lib/project-mark";
import { Icon } from "./icon";

export function ProjectMark({
  id,
  name,
  color,
  icon,
}: Pick<ProjectItem, "id" | "name" | "color" | "icon">) {
  const mark = defaultProjectMark(id);
  return (
    <span className="flex items-center gap-2">
      <Icon
        name={icon ?? mark.icon}
        className={projectColors[color === null ? mark.color : projectColorName(color)]}
      />
      <span className="min-w-0 wrap-anywhere">{name}</span>
    </span>
  );
}
