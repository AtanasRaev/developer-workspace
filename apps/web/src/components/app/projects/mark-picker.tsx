import { projectColors, projectIcons } from "@devws/contracts/project-mark";
import { Icon } from "@/components/ui/icon";
import { projectColorName, projectColors as palette } from "@/lib/project-mark";
import type { Project } from "./directory";

const options = {
  icon: projectIcons.map((value) => ({
    value,
    name: value === "grid-2x2" ? "Grid" : value[0]!.toUpperCase() + value.slice(1),
    preview: <Icon name={value} />,
  })),
  color: projectColors.map((value) => ({
    value,
    name: projectColorName(value),
    preview: (
      <span className={"size-4 rounded-full bg-current " + palette[projectColorName(value)]} />
    ),
  })),
};
const automatic = { value: null, name: "Default", preview: "Default" };

type Mark = Pick<Project, "color" | "icon">;
export function MarkPicker({
  project,
  pick,
  saved,
}: {
  project: Mark;
  pick: (mark: Partial<Mark>) => void;
  saved?: Mark;
}) {
  return (["icon", "color"] as const).map((field) => (
    <fieldset key={field}>
      <legend className="mb-2 font-medium">{field === "icon" ? "Icon" : "Color"}</legend>
      {saved && saved[field] !== project[field] && (
        <p>
          Saved {field}: {options[field].find((o) => o.value === saved[field])?.name ?? "Default"}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {[automatic, ...options[field]].map(({ value, name, preview }) => (
          <label
            key={name}
            title={name}
            className="relative flex min-h-9 min-w-9 items-center justify-center rounded-lg border px-2 hover:bg-muted has-checked:border-primary has-checked:bg-accent has-checked:ring-1 has-checked:ring-primary"
          >
            <input
              type="radio"
              name={field}
              aria-label={name}
              value={value ?? ""}
              checked={value === project[field]}
              onChange={() => pick({ [field]: value })}
              className="absolute inset-0 size-full cursor-pointer appearance-none rounded-lg"
            />
            {preview}
          </label>
        ))}
      </div>
    </fieldset>
  ));
}
