import { Icon } from "@/components/ui/icon";

export function stateColor(text: string, problem = false) {
  return problem || text.includes("problem")
    ? "bg-warning"
    : text === "Connected" || text.endsWith("online")
      ? "bg-success"
      : "bg-muted-foreground";
}

export function ConnectionLabel({ github, text = "Checking" }: { github: boolean; text?: string }) {
  const tone = stateColor(text);
  return (
    <>
      <Icon name={github ? "githubMark" : "device"} className="size-4" />
      <span className="status-text">
        {github ? "GitHub" : "Herdr"}{" "}
        <span className={"mx-1.5 inline-block size-[7px] rounded-full align-middle " + tone} />
        {text}
      </span>
      <span aria-hidden className={"status-dot size-[7px] rounded-full " + tone} />
    </>
  );
}
