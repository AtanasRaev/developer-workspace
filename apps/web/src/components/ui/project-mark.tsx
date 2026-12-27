import { defaultProjectMark, projectColors } from "@/lib/project-mark";
import { Icon } from "./icon";

export function ProjectMark({ id, name }: { id: string; name: string }) {
  const mark = defaultProjectMark(id);
  return (
    <span className="flex items-center gap-2">
      <Icon name={mark.icon} className={projectColors[mark.color]} />
      <span className="min-w-0 wrap-anywhere">{name}</span>
    </span>
  );
}
