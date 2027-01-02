import type { GitHubActivity } from "@devws/contracts";

export const repositories = [
  "Synthetic/Workspace",
  "Synthetic/Team",
  "Synthetic/Gym",
  "Synthetic/Movie",
];

export function sampleActivity(ids: string[], start: number): GitHubActivity {
  return {
    projects: ids.map((projectId, i) => {
      const base = "https://github.com/" + repositories[i];
      const at = (minute: number) => new Date(start + minute * 60000).toISOString();
      const commit = (minute: number, shortId: string, subject: string) => ({
        type: "commit" as const,
        shortId,
        subject,
        time: at(minute),
        url: base + "/commit/" + shortId.padEnd(40, "0"),
      });
      const pr = (minute: number, type: "opened" | "merged", number: number, title: string) => ({
        type,
        number,
        title,
        time: at(minute),
        url: base + "/pull/" + number,
      });
      return {
        projectId,
        status: "read",
        openPullRequests: i === 0 ? 1 : i === 1 ? 2 : 0,
        incomplete: [],
        events:
          [
            [
              commit(952, "a011bb2", "Update dashboard"),
              pr(987, "opened", 46, "Review layout"),
              commit(1020, "bc341ad", "Add keyboard tests"),
            ],
            [
              commit(510, "c320aaf", "Group exports"),
              commit(565, "d320abc", "Update headers"),
              pr(589, "opened", 132, "Export rows"),
              commit(740, "ac1c23f", "Check totals"),
              commit(796, "ca102b2", "Fix preview"),
              pr(805, "merged", 132, "Export rows"),
            ],
            [commit(660, "012acbc", "Update history"), pr(695, "merged", 18, "Sync activity")],
          ][i] ?? [],
      };
    }),
  };
}
