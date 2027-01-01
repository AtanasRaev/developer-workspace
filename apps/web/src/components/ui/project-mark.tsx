import type { ProjectItem } from "@devws/contracts";
import { defaultProjectMark, projectColors, projectColorName } from "@/lib/project-mark";
import { Icon } from "./icon";

export function ProjectMark({
  id,
  name,
  color,
  icon,
  clamp,
}: Pick<ProjectItem, "id" | "name" | "color" | "icon"> & { clamp?: boolean }) {
  const mark = defaultProjectMark(id);
  return (
    <span className="flex items-center gap-2">
      <Icon
        name={icon ?? mark.icon}
        className={projectColors[color === null ? mark.color : projectColorName(color)]}
      />
      <span
        title={clamp ? name : undefined}
        className={clamp ? "line-clamp-2 min-w-0 wrap-anywhere" : "min-w-0 wrap-anywhere"}
      >
        {name}
      </span>
    </span>
  );
}
