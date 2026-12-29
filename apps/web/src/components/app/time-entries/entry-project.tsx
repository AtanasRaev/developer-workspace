import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DirectorySearch } from "../directory-search";
import { Icon } from "@/components/ui/icon";

export type ProjectChoice = { id: string; name: string };

export function EntryProject({
  projects,
  projectId,
  choose,
}: {
  projects: ProjectChoice[];
  projectId: string;
  choose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState("");
  const selected = projects.find(({ id }) => id === projectId);
  const matches = projects.filter(({ name }) =>
    name.toLowerCase().includes(text.trim().toLowerCase()),
  );
  return (
    <div className="grid min-w-0 justify-items-start gap-2 text-sm">
      <span>Project</span>
      <Button ref={button} aria-expanded={open} variant="outline" onClick={() => setOpen(!open)}>
        {selected?.name ?? "Select project"} <Icon name="down" />
      </Button>
      {open && (
        <div className="grid w-full min-w-0 gap-2">
          <div className="flex min-w-0">
            <DirectorySearch label="Search projects" text={text} search={setText} ready />
          </div>
          <div className="grid max-h-56 min-w-0 gap-1 overflow-y-auto">
            {matches.map(({ id, name }) => (
              <Button
                key={id}
                className="justify-start text-left"
                variant="outline"
                onClick={() => {
                  choose(id);
                  setText("");
                  setOpen(false);
                  button.current?.focus();
                }}
              >
                {name}
              </Button>
            ))}
            {!matches.length && <p role="status">No projects found.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
