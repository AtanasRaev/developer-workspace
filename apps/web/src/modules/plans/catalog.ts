import type { Plan } from "@devws/contracts";

type PlanDefinition = {
  name: Plan;
  label: string;
  entitlements: {
    personalWorkspaces: boolean;
    teamWorkspaces: boolean;
    timeTracking: boolean;
    integrations: boolean;
    finance: boolean;
    exports: boolean;
  };
  /** A null value means the plan adds no limit to the domain's existing rules. */
  limits: { teamWorkspaces: number | null; projects: number | null; members: number | null };
};

const free: PlanDefinition = {
  name: "FREE",
  label: "Free",
  entitlements: {
    personalWorkspaces: true,
    teamWorkspaces: true,
    timeTracking: true,
    integrations: true,
    finance: true,
    exports: true,
  },
  limits: { teamWorkspaces: null, projects: null, members: null },
};

export const PLAN_CATALOG = {
  FREE: free,
  PRO: { ...free, name: "PRO", label: "Pro" },
} as const satisfies Record<Plan, PlanDefinition>;
