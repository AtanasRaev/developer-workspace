export const emptyWork = { tasks: [], sessions: [], hasMoreTasks: false, hasMoreSessions: false };
export const issueHidden = "synthetic-private-value";
const privateFields = {
  name: issueHidden,
  email: issueHidden,
  avatar_url: issueHidden,
  html_url: issueHidden,
};
const person = (login: string, type = "User") => ({ login, type, ...privateFields });
const row = (number: number, extra: object) => ({
  number,
  title: "Synthetic issue " + number,
  state: "open",
  html_url: issueHidden,
  body: issueHidden,
  user: person("issue-author"),
  milestone: { title: issueHidden },
  comments: 3,
  ...extra,
});

// One page with issues and pull requests, as GitHub mixes them.
export const issueRows = [
  row(9, {
    labels: [{ name: "Sample", color: "a1B2c3", description: issueHidden }, "plain"],
    assignee: person(issueHidden),
    assignees: [person("reader"), person("check[bot]", "Bot"), person("reader@example.com"), null],
  }),
  row(8, { pull_request: {}, labels: issueHidden, assignees: [person(issueHidden)] }),
  row(7, {
    user: null,
    state: "closed",
    labels: Array.from({ length: 15 }, (_, i) => ({ name: "label-" + i, color: null })),
    assignees: [],
  }),
];
export const issuePage = (repository: string) => ({
  items: [
    {
      number: 9,
      author: { login: "issue-author", type: "user" },
      createdAt: null,
      updatedAt: null,
      linkedWork: emptyWork,
      title: "Synthetic issue 9",
      state: "open",
      labels: [
        { name: "Sample", color: "a1B2c3" },
        { name: "plain", color: null },
      ],
      labelCount: 2,
      assignees: [
        { login: "reader", type: "user" },
        { login: "check[bot]", type: "bot" },
      ],
      assigneeCount: 4,
      url: "https://github.com/" + repository + "/issues/9",
    },
    {
      number: 7,
      author: null,
      createdAt: null,
      updatedAt: null,
      linkedWork: emptyWork,
      title: "Synthetic issue 7",
      state: "closed",
      labels: Array.from({ length: 10 }, (_, i) => ({ name: "label-" + i, color: null })),
      labelCount: 15,
      assignees: [],
      assigneeCount: 0,
      url: "https://github.com/" + repository + "/issues/7",
    },
  ],
  filteredPullRequests: 1,
  hasNext: false,
  limitReached: false,
});
