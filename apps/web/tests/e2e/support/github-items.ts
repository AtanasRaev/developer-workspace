export const linkedWork = { tasks: [], sessions: [], hasMoreTasks: false, hasMoreSessions: false };
const common = {
  linkedWork,
  author: null,
  labels: [],
  labelCount: 0,
  createdAt: null,
  updatedAt: null,
};
export const prFields = {
  ...common,
  state: "open",
  headBranch: null,
  baseBranch: null,
  isFork: null,
  headSha: null,
  reviewers: [],
  reviewerCount: 0,
  review: null,
  closedAt: null,
  mergedAt: null,
};
export const issueFields = { ...common, assignees: [], assigneeCount: 0 };
