interface OnboardingEvidence {
  workspaceId: string;
  projectId?: string;
  taskProjectId?: string;
  activeTimerProjectId?: string;
  webSessionProjectId?: string;
  cliStart: boolean;
  repositoryProjectId?: string;
  device: boolean;
}

export function deriveOnboardingSteps(evidence: OnboardingEvidence) {
  const workspace = `/app/workspaces/${evidence.workspaceId}`;
  const projects = `${workspace}/projects`;
  const createProject = `${projects}#create-project-name`;
  const projectPath = (projectId?: string) => (projectId ? `${projects}/${projectId}` : undefined);
  const project = projectPath(evidence.projectId);
  const taskProject = projectPath(evidence.taskProjectId) ?? project;
  const timerProject =
    projectPath(evidence.webSessionProjectId ?? evidence.activeTimerProjectId) ?? taskProject;
  const repositoryProject = projectPath(evidence.repositoryProjectId) ?? project;
  return [
    {
      id: "workspace",
      label: "Create or open a workspace",
      action: "Open Personal workspace",
      href: projects,
      done: true,
    },
    {
      id: "project",
      label: "Create a project",
      action: project ? "Open project" : "Enter a project name",
      href: project ?? createProject,
      done: Boolean(project),
    },
    {
      id: "task",
      label: "Add a task",
      action: evidence.taskProjectId
        ? "Open tasks"
        : taskProject
          ? "Enter a task title"
          : "Create a project first",
      href: taskProject ? `${taskProject}/tasks#create-task` : createProject,
      done: Boolean(evidence.taskProjectId),
    },
    {
      id: "timer",
      label: "Start and stop a web timer",
      action: timerProject ? "Open project timer" : "Create a project first",
      href: timerProject ? `${timerProject}/time-entries#project-timer` : createProject,
      done: Boolean(evidence.webSessionProjectId),
    },
    {
      id: "cli",
      label: "Install the CLI and sign in",
      action: project ? "Open terminal tokens" : "Create a project first",
      href: project ? `${project}#terminal-tokens` : createProject,
      done: evidence.cliStart,
      optional: true,
      detail: "Start a timer with the CLI to mark this step Done.",
    },
    {
      id: "github",
      label: "Link a GitHub repository",
      action: repositoryProject ? "Open repository links" : "Create a project first",
      href: repositoryProject ? `${repositoryProject}#repository-links` : createProject,
      done: Boolean(evidence.repositoryProjectId),
      optional: true,
    },
    {
      id: "herdr",
      label: "Enroll a Herdr device",
      action: "Open device enrollment",
      href: `${workspace}/herdr-devices#enroll-device`,
      done: evidence.device,
      optional: true,
    },
  ];
}
