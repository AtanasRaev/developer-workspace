export const ciSha = (i: number) => i.toString(16).padStart(40, "c");
type Rows = Record<string, number>;
const sum = (rows: Rows) => Object.values(rows).reduce((a, b) => a + b, 0);
const byState = (rows: Rows) => Object.entries(rows).map(([state, count]) => ({ state, count }));
export const rollup = (state: string, checks: Rows = {}, statuses: Rows = {}, extra = {}) => ({
  state,
  contexts: {
    checkRunCount: sum(checks),
    checkRunCountsByState: byState(checks),
    statusContextCount: sum(statuses),
    statusContextCountsByState: byState(statuses),
    ...extra,
  },
});
export const ciCommit = (sha: string, statusCheckRollup: unknown) => ({
  type: "Commit",
  oid: sha,
  statusCheckRollup,
});
export const ciAnswer = (entries: unknown[], extra: object = {}) => ({
  data: {
    repository: {
      databaseId: 44,
      ...Object.fromEntries(entries.map((entry, i) => ["c" + i, entry])),
      ...extra,
    },
  },
});
export const counts = (
  total: number,
  passed = 0,
  failed = 0,
  pending = 0,
  skippedOrNeutral = 0,
) => ({ total, passed, failed, pending, skippedOrNeutral });
