# Vision

This document gives the long-term product vision of Developer Workspace. It is a summary of the product vision document that started the project. The versions are in [docs/roadmap.md](roadmap.md). The architecture is in [docs/architecture.md](architecture.md).

Status: **Planned**. v0.0 implements only the technical foundation. Product features start in v0.1.

## Goal

Developer Workspace will be an open-source, AI-native workspace for developers. It will bring project management, time tracking, development activity, team collaboration and financial management into one application.

- It must be useful for one freelance developer.
- It must be able to grow into a shared platform for engineering teams.
- The main difference from other tools: it connects to the working environment of the developer (Git, GitHub, the terminal, AI coding agents). Developers spend their time on work, not on records of their work.

## Six core areas

| Area                 | Content                                                                    |
| -------------------- | -------------------------------------------------------------------------- |
| Project management   | Projects, features, bugs, tasks, priorities, assignments, external reports |
| Time tracking        | Work sessions, breaks, calendars, timesheets, billable hours               |
| Developer activity   | Repositories, branches, commits, pull requests, CI/CD activity             |
| AI integration       | Agent skills, CLI, models, reasoning effort, usage, automatic summaries    |
| Team collaboration   | Shared workspaces, live presence, assignments, team activity               |
| Financial management | Hourly rates, earnings, budgets, payments, development costs               |

## Ideal workflow

1. Open a project. The CLI finds the repository and the workspace.
2. Start work from the dashboard, the terminal or an AI agent.
3. Develop. The workspace connects branches, tasks, agents and development activity.
4. Take breaks. Pause and resume without loss of the session.
5. Complete a feature. Commits and pull requests are connected to the task.
6. Stop work. The workspace calculates the hours and prepares a summary.
7. Review earnings, progress, team activity and development history.

The application collects data that it can get reliably from Git, GitHub, the local environment or agent integrations. The developer always controls the recorded hours, the financial data and the shared activity.

## Audience

- First: individual developers and freelancers. The most important group is developers who use AI coding agents.
- Later: contractors, small software teams, agencies, open-source maintainers and engineering organizations.
- The owner's own daily work is the first test. A real development team is the first shared workspace.

## Key requirements

- **Workspaces:** each user gets a personal workspace. Projects, tasks and work sessions belong to a workspace. The server checks the access for each operation. It never trusts a workspace ID from the client.
- **Time:** the server and the database are the source of truth. One active work session for each user. A closed browser or agent does not stop a session. Sessions over midnight count correctly in daily statistics. Manual corrections are possible.
- **Money:** decimal values, durations in seconds, ISO 4217 currency codes. Each billable session keeps its rate and currency. A new project rate does not change earlier earnings. Different currencies are not added without a conversion rule.
- **Authentication:** session cookies for the browser, revocable API tokens for the CLI and agent skills, GitHub App authentication, scoped tokens or signed webhooks for external applications.
- **Events:** important operations have defined events. External delivery uses a transactional outbox with retries and idempotency (refer to [docs/architecture.md](architecture.md)).
- **Privacy:** members control what activity they share. Earnings and rates need separate permissions. Local paths, source code, AI prompts and credentials are never uploaded automatically. Project discovery needs an explicit selection by the user.

## Distribution

One codebase, two editions:

| Edition     | Content                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| Cloud       | Managed public application, public registration, no installation, automatic updates, possible paid team plans |
| Self-hosted | Docker Compose, own PostgreSQL, configurable integrations, full data ownership                                |

The license is AGPL-3.0 (decided in v0.0). The CLI can be published on npm. Agent skills can be distributed through the GitHub repository.

## Definition of success

A developer can:

- start work from each connected environment,
- connect work automatically to projects, tasks and development activity,
- track hours, breaks and earnings accurately,
- work with teammates without frequent status messages,
- connect external bug reports and feature requests,
- understand AI agent usage and development costs,
- see the complete work history in one dashboard.

Rule: build for the end goal architecturally, but build only for the next release functionally.

## AI agents on developer machines (Implemented, v0.7)

Devaxis gives developers a place to monitor supported AI coding agents on their own machines. The optional Herdr integration collects authorized metadata for read-only monitoring, observed activity summaries and attention alerts. Remote development and agent control require separate security design, explicit local authorization, and isolated execution. See the [v0.7 integration plan](v0.7-herdr.md).

## Open decisions

The vision document left these items open: the final database schema, the hosting costs and the commercial model. The project name (`developer-workspace`) and the license (AGPL-3.0) were decided in v0.0.
