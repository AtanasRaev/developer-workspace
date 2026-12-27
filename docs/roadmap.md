# Roadmap

Each version must be usable alone and has a completion criterion. The product goals are in [docs/vision.md](vision.md). The release history is in [CHANGELOG.md](../CHANGELOG.md).

## v0.0 — Technical foundation (Implemented, v0.0.1 to v0.0.7)

Goal: the architecture, the development environment, the tests and the deployment, without product features.

| Milestone | Content                                                                                                  | Status                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v0.0.1    | Repository, pnpm monorepo, Next.js, TypeScript, Tailwind CSS, ESLint, Prettier                           | Implemented                                                                                                                                                                 |
| v0.0.2    | Prisma, migrations, Neon branches, test database guard                                                   | Implemented                                                                                                                                                                 |
| v0.0.3    | Better Auth, restricted registration, sessions, rate limits, personal workspace bootstrap                | Implemented                                                                                                                                                                 |
| v0.0.4    | Workspace authorization, `/api/v1` foundation, OpenAPI, structured logs                                  | Implemented                                                                                                                                                                 |
| v0.0.5    | Sign-up, sign-in, overview page, Content Security Policy                                                 | Implemented                                                                                                                                                                 |
| v0.0.6    | Unit, integration and E2E tests, fresh-migration test, security fixes                                    | Implemented                                                                                                                                                                 |
| v0.0.7    | CI, manual deployment of the development environment with a deploy guard, migration check, documentation | Implemented. The development environment is active. The hosted trusted-proxy check passed for the deployment tested on 2026-12-02. See [docs/deployment.md](deployment.md). |

Completion criterion: the application is deployed to a development environment, users can authenticate, migrations work, the automated tests run and workspaces are isolated. The definition of done has 12 items. Items 8 and 9 require a green CI result on `main`, the review procedure, and a manual deployment behind Vercel Deployment Protection. On 2026-12-19, the second manual deployment waited for the first to finish. Both runs passed. See [item 10](deployment.md#item-10-implemented).

## v0.1 — Personal workspace (Implemented)

The first version for daily use.

The first slice is [Projects and hourly-rate history](projects-slice.md). The second slice is [Tasks in Projects](tasks-slice.md). The third slice is [Manual time entries and corrections](manual-time-slice.md). The fourth slice is [Project timers](project-timers-slice.md). The fifth slice is [Time summaries and calendar](time-summaries-slice.md). The sixth slice is [Billable hours and estimated earnings](billable-earnings-slice.md). The seventh slice is the Monthly Personal workspace dashboard. It is deployed to the development environment. The owner accepted it. The eighth slice is [Manual repository and pull-request links](manual-links-slice.md). It is implemented and deployed to development. The `v0.1.0` tag includes the eighth slice.

- Projects: create, edit, archive, hourly rates with history.
- Tasks: features, bugs, priorities, descriptions, statuses.
- Time tracking: start, pause, resume, stop. Manual entries and corrections.
- Dashboard: today, this week, this month, the active session. Calendar with daily hours for each project.
- Finances: billable hours and estimated earnings.
- Manual links to pull requests and repositories.

Completion criterion: the application can replace spreadsheets and other time-tracking tools. The dashboard passed owner acceptance. Daily-use acceptance for the full Personal workspace remains open.

## v0.2 — CLI, API tokens and agent skills (Implemented and owner-accepted for local Linux)

- The [first slice](terminal-start-slice.md) covers explicit project setup, terminal timer start, project tokens, and the saved branch at start. The [second slice](cli-timer-lifecycle-slice.md) adds status, pause, resume, and non-billable stop with opt-in timer control tokens.
- CLI (`workspace login`, `logout`, `setup`, `start`, `pause`, `resume`, `stop`, `status`, `tasks`). It finds Git repositories and the current project and branch. It uses the REST API.
- Revocable API tokens. The [CLI task reads slice](cli-tasks-slice.md) adds list and detail commands for the mapped project with an explicit task read token.
- [CLI login](cli-login-slice.md) saves existing project tokens in a Linux keyring for explicit use with `--saved`. The hidden prompt remains available. Token issuance and revocation use the browser.
- The [Codex timer skill](../.agents/skills/workspace-timer/SKILL.md) guides the developer through timer commands in their own terminal.

The owner verified saved login, task reads, and the timer workflow on local Linux. Saved credentials are available only on Linux. Owner acceptance did not include macOS or Windows.

The owner approved [hosted CLI access](terminal-start-slice.md#hosted-development-access-implemented) through the stable development URL. Vercel Standard Protection keeps Preview deployments protected. The app checks scoped bearer tokens on the stable URL. The owner verified hosted setup and an authenticated timer status read with a project-scoped token at that time. Further hosted CLI access remains deferred. An unauthenticated workspace API request returned HTTP 401. A separate Preview deployment check remains unverified. The local Linux check covered timer changes.

Completion criterion: a developer can manage a complete work session without the web dashboard.

## GitHub project connections (Implemented in the repository, G1)

The [project slot](database.md#github-project-connections-implemented-g1) can store a GitHub App connection. The server resolver permits only the existing Personal workspace pilot. The production check blocks GitHub configuration.

### Personal connection API (Implemented in the repository, G2)

The [API](api.md#personal-github-app-connections-implemented-g2) supports authorization, repository choice, access checks and offline disconnect. The connection stores the effective base permission. A loss keeps the last successful role and verification time. The [development App](github-app-development.md) requires separate owner setup. Live checks remain open.

### Personal repository lists (Implemented in the repository, G3 part 1)

The [saved list API](api.md#saved-repository-lists-implemented-g3-part-1) supports open pull requests, branches, default branch commits and issues. It checks access, restricts each token to one repository and shares installation limits across servers. Production stays off.

### Personal links and attachments (Implemented in the repository, G3 part 2)

The [item API](api.md#saved-links-and-attachments-implemented-g3-part-2) supports task and completed session PR links and issue, branch and commit attachments. The server separates saved session links from pilot merge results. Live checks and deployment remain open.

### Personal access events (Implemented in the repository, G4 part 1)

The [App webhook](github-merge-webhook.md#personal-app-access-events-implemented-in-the-repository-g4-part-1) can require a new check on saved Personal connections. The hourly worker removes old GitHub pauses. Development setup and live checks remain open.

### Personal App merges (Implemented in the repository, G4 part 2)

The [App receiver](github-merge-webhook.md#personal-app-merges-implemented-g4-part-2) records each linked merge once in each eligible Personal workspace. The session list shows the marker on commit. Development activation and live checks remain open.

### Team connections and lists (Implemented in the repository, G5 part 1)

The [Team API](api.md#team-github-app-connections-implemented-g5-part-1) records the Owner's confirmation and permits current Members to read the four lists. Transfer stops access. The App functions support both workspace types. Deployment and live checks remain open.

### Team GitHub items (Implemented in the repository, G5 part 2)

The [Team API](api.md#team-github-items-implemented-g5-part-2) supports task and session links, attachments and session merge markers. The Owner can use all sessions. Other Members see only their own sessions. Deployment and live checks remain open.

### GitHub pull request details (Implemented in the repository, G6a)

The [list API](api.md#github-pull-request-details-implemented-g6a) includes drafts, closed and merged pull requests, authors, labels and review requests. Saved Personal and Team connections also support review results. The pilot uses REST only. The page requests open pull requests by default. Live checks and deployment remain open.

### GitHub commit authors and branch details (Implemented in the repository, G6b)

The [list API](api.md#github-commit-authors-and-branch-details-implemented-g6b) shows the linked GitHub account of each commit and can list another branch. The branch list shows the last commit and the distance to the default branch. The pilot has no branch details. Live checks and deployment remain open.

### GitHub issue labels and assignees (Implemented in the repository, G6c)

The [list API](api.md#github-issue-labels-and-assignees-implemented-g6c) shows the labels and assignees of each issue for Personal, Team and pilot connections. It needs no additional GitHub request. Live checks and deployment remain open.

### GitHub CI status (Implemented in the repository, G6d)

The [CI status API](api.md#github-ci-status-implemented-g6d) tells if CI passed, failed, is running or does not exist for up to 20 commits. It combines GitHub checks and commit statuses. The lists do not wait for it. The pilot has no CI status.

The read-only GitHub details (G6a to G6d) are now complete in the repository. Live checks and deployment remain open. The live check must confirm the permissions of the CI query.

### GitHub list items (Implemented in the repository, G7)

The [four lists](api.md#github-list-items-and-linked-work-implemented-g7) show linked tasks and visible completed sessions. Pull requests and issues include dates. Pull requests include branch names and a fork flag. Issues include the author. Live checks remain open.

### Project GitHub page (Implemented in the repository, U2)

The [GitHub page](frontend.md#project-github-page-implemented-u2) uses the application frame. The project header shows the repository and its state. Personal and Team users can open the four views and link items to work within their permissions. Task details and completed sessions on the Time page show the saved links. The pilot remains available.

### Next phases (Planned)

After a production release that includes G2, check that every rollback target includes G2 before changing the attachment database constraint. Then enable writes for owner names with underscores in attachments, manual repository links and task and completed session pull request links. Test the G2 readers on the new rows before deployment.

The pilot remains until the owner moves the existing project.

## AI Agents monitoring (Implemented part)

The CLI can read agent states from herdr-core on the same computer. `workspace herdr check` shows the readings and sends nothing. Gate 1 passed on 2026-12-26. The server accepts version 1 readings from both providers for Personal devices. The monitoring API includes the provider. The [herdr-core connector](herdr-core.md) sends readings after a separate login. The installed connector keeps session IDs for one connector run. The owner can install a [systemd user service](herdr-core.md#user-service-implemented-a3) for background collection.

Personal owners can set, change and clear Herdr device names (B1). The CLI's MCP reader ignores unknown response fields in monitoring data. Restart each local MCP process with the new CLI.

The [B2 server](api.md#durable-agent-sessions-implemented-b2-part-1) accepts durable agent sessions and terminal slot hashes. One session keeps its links and counts once across streams. Earlier submissions keep their original counts.

### AI Agents connector (Planned)

In B2 part 2, save local process proof and random IDs across connector restarts. Request local consent before sending slot hashes.

Complete [Gate 2](herdr-core.md#gate-2-planned-owner) on the development server. Check background collection on the target computer. Show agent profiles, project associations, history and indicators for finished turns and errors. Add in-app notifications.

## Financial backend improvements (Planned)

List workspace invoices with payment status, due dates and overdue status. Show the total outstanding, uninvoiced time, used and remaining lifetime budget, client totals and earnings history. Mark time entries that an invoice contains. Add CSV exports for reports and invoices. Add currency and time zone settings. Use one date range rule.

Postpone member breakdowns, expenses, profitability, taxes, currency conversion and online payments.

## Team additions (Planned)

These additions follow the financial backend improvements.

- Show all current Members one member overview with names and roles. Online presence, work status and shared project stay voluntary and off by default.
- Add an optional last active range with separate consent. It is off by default. The API gives only a range such as "last 24 hours", never a time.
- List Team tasks by member across active projects.
- Explain the financial access changes and the GitHub reconnection in the ownership transfer confirmation.

Postpone work durations, a current task from the timer, financial breakdowns per member and Team sharing of AI agents.

## Projects and Settings (Planned)

These improvements follow the Team additions.

- Give Personal and Team project lists the same task counts, search, sorting and connected repository name. Reuse the existing financial and time totals with their present permissions.
- Restore archived Personal projects. Project statuses stay Active and Archived.
- Edit the display name. Select a System, Light or Dark appearance.
- Change the password while signed in. Sign out other sessions.
- Rename a Team.

Account deletion, additional roles, project templates, tags and advanced authentication are out of scope.

## v0.3 — GitHub integration (Implemented and owner-accepted)

### Implemented

The [GitHub repository pilot](github-repository-pilot.md) uses a private GitHub App and one explicitly selected repository. The owner of the configured Personal workspace can connect that repository to a project. The project can list open pull requests, branches, default-branch commits, and issues on request. The owner can also link a pull request to a task or to a completed timer session.

The signed-in relay verified the repository connection, access check, disconnect, and archive in development. It verified that the branch list loaded on request and that keyboard navigation showed all 30 branch names across two pages. It verified empty results for the open pull-request list, task picker, completed-session picker, and Issues. The relay also verified that a practice timer saved two work intervals with the pause excluded, and that the completed session remained after archive.

The [owner acceptance checks](github-repository-pilot.md#v03-acceptance-evidence-implemented) confirmed the populated pull-request list and a task link to PR #2 that remained after reload. The first three default-branch commits matched `git log`. The checklist did not repeat the completed-session link action. Populated issue results and the 50-page caps remain unverified in live use. Synthetic tests cover those cases.

The [development merge webhook](github-merge-webhook.md#first-live-merge-result-implemented) recorded the merge of [PR #1](https://github.com/AtanasRaev/developer-workspace/pull/1). The owner saw the **Merged** marker on the linked 13-second session. This verifies GitHub delivery through the receiver, Neon ingest, and app display for this merge. The GitHub App **Recent Deliveries** status and delivery latency remain unverified.

The owner delegated the final acceptance decision to the relay, which accepted v0.3. Developers can select the pull-request links they normally copied for tasks and sessions. The webhook shows merge state automatically. The repository panels show branches, default-branch commits, and issues with GitHub links. This meets the criterion that developers no longer copy most GitHub links manually.

### Background processing and synchronization (Implemented part, v0.5)

The [outbox worker](v0.5-outbox.md#worker-workflow-implemented-v05) delivers merge and report events. [Report status sync](v0.5-outbox.md#report-status-sync-implemented-in-development) is implemented in development. Scheduled worker delivery evidence remains planned.

### Repository synchronization and additional links (Planned part)

Each hosted change requires separate approval. General background repository synchronization remains planned.

The [attachment controls](github-attachments.md) also support issues, branches and commits in the repository. File, line, and comment links are out of scope.

## v0.4 — Teams and collaboration (Implemented)

Signed-in users can [create a Team workspace](frontend.md#team-workspace-creation-implemented-v04) from the overview. The owner can open the [Team member roster](frontend.md#team-member-roster-implemented-v04) to see member names and roles, remove Members, and transfer ownership to a Member. The former Owner becomes a Member. Members can leave from the overview. A departure clears active assignments and keeps completed task attribution. Owners can issue and revoke [Team invitations](frontend.md#team-invitations-implemented-v04). Invited users can join as Members from the invitation inbox.

Team Owners can create, edit, archive, and restore [shared projects](api.md#team-projects-implemented-v04). Current Team members can list projects and read their details.

Team Owners can create, edit, archive, restore, and [assign tasks](api.md#team-task-assignment-implemented-v04). Through the API, Members can create tasks in active projects, claim unassigned tasks and release their own assignments. Member controls for these actions remain planned. Current Team members can [list and read tasks](api.md#team-task-reads-implemented-v04) in active and archived Team projects. Members can [change the status](api.md#team-task-status-implemented-v04) of an active task assigned to them in an active project.

Team Owners use the rate, time entry, and earnings summary routes for Team finances. Team Admins can read Team financial data in a [workspace export](data-export.md#workspace-export-implemented-v08).

Current Team members can see [task counts by status](frontend.md#team-project-status-overview-implemented-v04) for each active Team project.

### Work status sharing preference (Implemented, v0.4)

Each Team member can [set their own sharing preference](frontend.md#work-status-sharing-preference-implemented-v04) for each Team. Sharing is off by default. When a member leaves a Team, the app removes their preference. If they join again, sharing starts off.

### Work project sharing API (Implemented in the repository)

A current Team member can [share the project on their unfinished timer](api.md#work-status-and-project-sharing-implemented-in-the-repository) through the API. Project sharing starts off. With both preferences on, other current Team members can see the project ID and name for **Working** and **Paused** timers. Turning off status sharing also turns off project sharing.

### Work project sharing page controls (Planned)

No page can turn on project sharing yet. The control and the project display will wait for the owner's design.

### Team project timers (Implemented, v0.4)

Each Team member can [run one timer in the Team](frontend.md#team-project-timers-implemented-v04). Team members can work at the same time. The app saves time entries when a member stops a timer. The Team Owner can read Team time and financial data in the Team reports. Owners and Admins can download these records in a [workspace export](data-export.md#workspace-export-implemented-v08). Users can download their own Team timer entries in a [personal export](data-export.md#personal-export-implemented-v08). Current Team members can see **Working** or **Paused** for a member who enabled sharing and has an unfinished Team timer.

When a member leaves a Team or the Team Owner removes the member, the app closes the member's running Team timer. The app saves the worked intervals as non-billable time.

### Online presence (Implemented, v0.4)

Each Team member can [share online presence](frontend.md#online-presence-implemented-v04) with current members of that Team. Sharing is off by default. Activity in a Team page can show the member as online for five minutes. The app keeps one expiry value for each membership and no activity history.

Team analytics use the existing aggregate task counts.

Completion criterion: a team can use a shared workspace. Personal projects and financial data without permission stay private.

## v0.5 — Event system and external integrations (Implemented in development)

Transactional outbox, background processing with retries and idempotency, external reports, webhooks, status synchronization, notifications (refer to [docs/architecture.md](architecture.md), "Event model").

Completion criterion: a report from an external application becomes a workspace task automatically, with reliable synchronization and no duplicates.

The [live receiver and outbox check](v0.5-outbox.md#live-merge-delivery-on-2026-12-16-implemented-in-development) passed on 2026-12-16 (UTC). The `v0.5.0` tag includes that record. Scheduled delivery evidence remains planned.

## v0.6 — Advanced finances (Implemented)

### Timesheet CSV export (Implemented, v0.6)

Personal and Team workspace owners can [download saved time entries for a range of dates](frontend.md#timesheet-csv-export-implemented-v06-first-slice).

### Client records and project assignment (Implemented, v0.6)

Personal and Team workspace owners can [manage client names and assign one client to an active project](frontend.md#clients-and-project-assignment-implemented-v06-second-slice).

### Project budgets (Implemented, v0.6)

Personal and Team workspace owners can [set, change, or clear a budget on a project](frontend.md#project-budgets-implemented-v06-third-slice).

### Invoice preparation (Implemented, v0.6)

Personal and Team workspace owners can [prepare, print, discard, or finalize an invoice](frontend.md#invoice-preparation-implemented-v06-fourth-slice) from saved billable time.

### Manual invoice payments (Implemented, v0.6)

Personal and Team workspace owners can [record or reverse manual payments](frontend.md#manual-invoice-payments-implemented-v06-fifth-slice) on finalized invoices. The detail page shows the payment history, balance, and payment status.

### Development cost report (Implemented, v0.6)

Personal and Team workspace owners can [compare saved time, billable amounts, invoice balances, and budget usage](v0.6-closeout.md#report-rules-implemented) for a range of UTC dates. The report includes up to 500 projects. Chromium verified the billing flow and checked report access after an ownership transfer. [Development owner acceptance is pending.](v0.6-closeout.md#development-owner-acceptance-planned)

### Remaining work (Planned)

Voiding finalized invoices, invoice email, PDF services, tax calculation, bank and payment integrations, currency conversion, and budgets with more than one currency.

<a name="v07--advanced-ai-integration-planned"></a>

## v0.7 — Advanced AI integration (Implemented)

Read-only local MCP, opt-in observation hooks, more than one agent for each completed work session, observed activity summaries and private agent monitoring are implemented. Model statistics, token usage, reliable completion and failure signals, automatic links and remote execution remain planned. See the Herdr guide for the limits.

Herdr is the first optional external agent-management provider. The [v0.7 integration guide](v0.7-herdr.md) covers read-only monitoring, activity history, analytics, notifications, and links to projects, tasks, and work sessions across connected devices. Remote development and agent control are [unversioned future work](v0.7-herdr.md#remote-development-planned-without-a-release-version).

See the [Herdr closeout and owner acceptance checklist](v0.7-closeout.md) for the six implemented slices and the pending live checks.

Completion criterion: the application collects most development metadata automatically, with explicit user consent.

Herdr completion criterion. A developer can connect a machine that runs Herdr and see supported agents, their status, and their links to projects, tasks, and work sessions in Devaxis. The developer can receive notifications and review available activity statistics without recording each agent session by hand. Collection requires explicit consent. The integration provides read-only monitoring and no remote execution.

### Herdr fixture-backed discovery (Implemented, v0.7 slice 1)

The local adapter checks approval for one endpoint and a selected workspace set. It uses synthetic Herdr replies to test agent discovery and the observation fields. [Fixture coverage and pending live checks](v0.7-herdr.md#fixture-backed-discovery-implemented-v07-slice-1)

### Herdr connector lifecycle and intake (Implemented, v0.7 slices 2–3)

The local connector reads Herdr after approval. An owner can enroll or revoke a device in their Personal workspace. The connector sends normalized observations and heartbeats to the configured Devaxis origin. [Setup and verification limits](v0.7-herdr.md#personal-device-enrollment-and-outbound-intake-implemented-v07-slice-3)

### Herdr private monitoring and links (Implemented, v0.7 slice 4)

The Personal owner can read device freshness, current observations, and recent history. The owner can link observed sessions to projects, tasks, and completed work sessions. [Monitoring and link behavior](v0.7-herdr.md#private-monitoring-and-links-implemented-locally-v07-slice-4)

### Herdr observed activity and attention (Implemented, v0.7 slice 5)

The Personal owner can review recent observed activity by agent type and linked project. The monitor shows private attention notifications for recent confirmed changes to Blocked. [Summary and notification rules](v0.7-herdr.md#recent-observed-activity-and-attention-implemented-locally-v07-slice-5)

### Read-only MCP and local observation hooks (Implemented, v0.7 slice 6)

The local MCP process reads private monitoring data through the existing monitor. An opted-in connector accepts typed hints and confirms agent states through its inventory. [Local setup and planned live checks](v0.7-herdr.md#local-mcp-and-observation-hooks-implemented-locally-v07-slice-6)

## v0.8 — Distribution and production hardening (Implemented)

### Self-hosting with Docker Compose (Implemented, v0.8 slice 1)

Compose builds and starts the web app and PostgreSQL. A separate service applies database migrations. The first user registers with an email address on the allowlist. See the [self-hosting guide](self-hosting.md).

### Runtime database role with minimum permissions (Implemented for self-hosting, v0.8 slice 2)

The Compose web app uses `devws_app_runtime`. The migration service uses a separate database owner login. See [Self-hosting with Docker Compose](self-hosting.md).

### Reverse proxy for self-hosting (Implemented, v0.8 slice 3)

Compose supports a fixed trusted proxy path for authentication rate limits and session IPs. The default hop count is zero. The public HTTPS origin sets the cookie flags and the early sign-in redirect. See the [Caddy and nginx configurations](self-hosting.md#reverse-proxy-implemented-v08).

### Hosted production setup (Implemented in the repository, v0.8 slice 4)

The `production` environment permits only `release/v1.0`. The manual workflow checks the review and push CI for the branch tip. It migrates the production database and deploys to a separate Vercel project. The `production-backup` environment permits only `main`. The app requires an email allowlist for registration. A separate workflow encrypts backups with age. [Production setup and recovery](deployment.md#production-implemented-in-the-repository-v08)

### Registration email verification and password recovery (Implemented in the repository, v0.8 slice 5)

New accounts need email verification before sign-in. Existing accounts keep access after the migration. Users can reset a password by email. Both flows use the shared mail transport. See [Authentication](security.md#registration-email-and-password-recovery-implemented-v08).

### Data export (Implemented in the repository, v0.8 slice 6)

Verified users can download their account data. Owners and Admins can download workspace data. Each ZIP file contains a manifest and JSON files. It also contains CSV files for time entries and, in workspace exports, invoices. See [Download your data](data-export.md).

### Onboarding (Implemented in the repository, v0.8 slice 7)

The overview shows **Get started** for verified accounts. It uses Personal workspace records to show project, task, timer, and connection status. The account can hide the checklist and show it again from **Help / Get started**. Empty lists name the next available action. The [getting started guide](getting-started.md) covers hosted registration, Compose setup, and CLI sign-in.

### Accessibility and performance (Implemented in the repository, v0.8)

CI scans the primary pages with axe and checks the production-build JavaScript budget. Browser tests check keyboard navigation, light and dark contrast, and reduced motion. The client directory loads one page at a time. See the [accessibility coverage](accessibility.md) and [performance checks](testing.md#accessibility-and-performance-checks-implemented-v08).

### Security hardening (Implemented in the repository, v0.8)

The web app enforces a nonce CSP on pages and a restrictive CSP on other responses. HTTPS sessions use host-prefixed cookies. The API checks write origins and limits request bodies. CI checks the route inventory, dependency advisories and changed lines for secrets. See [Security](security.md), the [threat model](threat-model.md) and the [private reporting procedure](../SECURITY.md).

<a name="owner-production-setup-planned-owner"></a>

### Owner production setup (Implemented)

Production is active on a separate Vercel project and Neon database. Registration still requires an email address on the allowlist. See the [v1.0.0 deployment record](#v100-release-and-production-deployment-implemented) and [open owner checks](#open-owner-checks-planned-owner).

Completion criterion: a developer who does not know the project can install or register, connect a project and start work without help.

## v0.9 slice 1 — Platform roles and plans (Implemented)

The owner can assign the platform admin role with the guarded database script. A platform admin can find users, grant Free or Pro, revoke grants, and read the grant history. Account settings show the current plan and grant end time. Both plans allow the existing features and limits. [Admin API](api.md#platform-administration-implemented-v09-slice-1)

## v0.9 slice 2 — Beta notice and feedback (Implemented)

The app header links to a public beta notice and opens a feedback form for signed-in users. Users can see their submissions and status in Account settings and download them in the personal export. Platform admins can filter, review, and update submissions. The app records status changes in the platform audit table. See [Feedback access and retention](security.md#feedback-access-and-retention-implemented-v09-slice-2).

## v0.9 slice 3 — Herdr monitor usability and accessibility (Implemented)

The Herdr pages show readable UTC times, durations, device labels, and grouped history and activity. Revoke controls identify the device and require confirmation. Enrollment in the web app and CLI includes a consent statement. See [Herdr pages](accessibility.md#herdr-pages-implemented-v09-slice-3) and [enrollment consent](v0.7-herdr.md#enrollment-consent-implemented-v09-slice-3).

## v0.9 — Herdr identity lookup (Implemented)

The link guard uses an indexed record of accepted agent identities. The intake transaction updates the record and retains observations in history. The accessibility tests wait for page metadata before the title check. See [Herdr agent identity index](database.md#herdr-agent-identity-index-implemented-v09).

## v1.0 preparation slice 1 — API stability and maintenance (Implemented)

The OpenAPI document includes the report and Herdr operations. The route coverage test checks each API operation, authentication, status codes, and schemas. CI compares the generated API document with the base commit. The [API stability policy](api.md#v1-stability-and-deprecation-policy-implemented) and [maintenance procedure](maintenance.md) define compatible changes, deprecation, releases, dependency updates, security patches, and restore checks.

## v1.0 preparation slice 2 — Security boundary inventory (Implemented)

The [authorization matrix](security.md#authorization-matrix-implemented-v10-preparation-slice-2) records the access rules of the published API operations and the app and admin pages. Unit tests check the inventory. Integration and browser tests check the common authentication, platform role, workspace access and Origin boundaries with synthetic data. The integration suite checks successful calls to 39 additional operations with the applicable signed-in accounts. It also checks machine credentials and pairs saved foreign IDs with absent IDs across the workspace operations. Browser tests check Team membership changes, workspace types and nested resource IDs.

## v1.0 preparation slice 3 (Implemented)

The session tests execute 1,090 authorization cases. They cover all 109 published API operations for the ten session principals in the [authorization matrix](security.md#authorization-matrix-implemented-v10-preparation-slice-2). They check response status, error codes, successful response schemas, and the business and event records after denied writes. The domain tests continue to check operation-specific access rules.

## v1.0 preparation slice 4 (Implemented)

The [deployment options](deployment.md#deployment-options-implemented) compare hosted Vercel and Neon, Docker Compose, and local development.

## v1.0.0 release and production deployment (Implemented)

The owner published the [GitHub release](https://github.com/AtanasRaev/developer-workspace/releases/tag/v1.0.0) on 2026-12-22 (UTC+02:00). The tag `v1.0.0` points to commit `91848d1`.

On 2026-12-22, `backup-production.yml` completed successfully (run `50920794602`). Then `deploy-production.yml` deployed `91848d1` to production (run `50921071119`). The deployment applied the pending migrations for Stripe test billing tables (#63) and Herdr observation ID deduplication (#69).

After promotion, `/api/v1/ready`, `/api/v1/health` and `/sign-in` each returned HTTP 200. An unauthenticated request to `/admin` returned HTTP 404.

[Stripe test-mode billing](security.md#stripe-test-mode-billing-implemented-in-the-repository-v10) includes Checkout, the customer portal and subscription grants from verified webhook events (#63 and #64). Production billing remains disabled. Production has no Stripe secrets.

### Owner checks on 2026-12-22 (Implemented)

- After the v1.0.0 deployment, the owner confirmed production sign-in and access to `/admin`. The owner confirmed that `91848d1` was the current Vercel deployment.
- The owner verified a [scheduled production backup and isolated restore](deployment.md#verify-the-production-backup-implemented). The table counts and migration checksums matched.
- The owner verified [Stripe Checkout, the customer portal and cancellation](deployment.md#stripe-checkout-verification-implemented) on hosted development in the Stripe sandbox.

<a name="remaining-v09-work-and-v10-planned-owner"></a>

### Open owner checks (Planned, owner)

- Complete the [owner production checks](threat-model.md#owner-production-checks-planned-owner) and [maintenance owner actions](maintenance.md#owner-actions-planned-owner). Decide when to enable public registration. Additional production integrations require separate approval.
- Complete [v0.1 daily-use acceptance](#v01--personal-workspace-implemented), [v0.6 development acceptance](v0.6-closeout.md#development-owner-acceptance-planned-owner) and the open [v0.7 Herdr checks](v0.7-closeout.md#development-owner-acceptance-planned-owner). Verify v0.4 email delivery to a real inbox. Complete a Team invitation. Record evidence of [scheduled outbox delivery](v0.5-outbox.md#scheduled-delivery-evidence-planned-owner).
- Check the records for [items 8 and 9](deployment.md#items-8-and-9-planned-owner) of the v0.0.7 definition of done.

## Post v1.0 (Planned)

These candidates have no assigned release version.

- Show the scheduled subscription end in **Account settings**. When a customer schedules cancellation for the end of the billing period, the page still shows **Pro** and **Active** without the scheduled end.
- Herdr model statistics, token usage, completion and failure signals, automatic links and [remote development](v0.7-herdr.md#remote-development-planned).
- [Further finance features](#remaining-work-planned), including voiding finalized invoices, tax calculation and currency conversion.
- A [preview deployment policy](deployment.md#preview-database-policy-planned).
- [GitHub issue, branch and commit attachments for tasks and completed timer sessions](github-attachments.md) are implemented in the repository. Slice 3 adds the GitHub page and the Task and Time page controls. Production verification stays disabled until the owner approves an App installation and binding.
- Further hosted CLI access remains deferred.

## Not built in v0.0

| Feature                                                       | Version |
| ------------------------------------------------------------- | ------- |
| Projects, tasks, time tracking, earnings dashboard            | v0.1    |
| CLI, API tokens, agent skills                                 | v0.2    |
| GitHub integration                                            | v0.3    |
| Team invitations, live presence                               | v0.4    |
| Event system, external reports, webhooks                      | v0.5    |
| Advanced billing                                              | v0.6    |
| MCP, agent monitoring                                         | v0.7    |
| Docker self-hosting, email verification, production hardening | v0.8    |
