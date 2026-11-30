# Developer Workspace

Developer Workspace is an open-source workspace for developers. It will connect projects, tasks, time tracking, development activity, AI agents, team collaboration and finances in one application.

## Status

**Version v0.0 (technical foundation). Work in progress.**

| Area                                                  | Status                    |
| ----------------------------------------------------- | ------------------------- |
| Repository, toolchain, web app shell                  | Implemented (v0.0.1)      |
| Database, authentication, workspaces, API foundation  | Planned (v0.0.2 – v0.0.4) |
| Frontend foundation, tests, deployment, documentation | Planned (v0.0.5 – v0.0.7) |
| Projects, tasks, time tracking, earnings              | Planned (v0.1)            |

Product features are not available yet.

## Requirements

- Node.js 24 (see `.nvmrc`).
- pnpm 10.34.9. Corepack installs the correct version from the `packageManager` field.

## Local development

1. Enable Corepack:

   ```sh
   corepack enable pnpm
   ```

2. Install the dependencies:

   ```sh
   pnpm install --frozen-lockfile
   ```

3. Start the development server:

   ```sh
   pnpm dev
   ```

4. Open http://localhost:3000.

## Commands

| Command             | Purpose                                 |
| ------------------- | --------------------------------------- |
| `pnpm dev`          | Start the web app in development mode   |
| `pnpm build`        | Make a production build of the web app  |
| `pnpm lint`         | Run ESLint in all packages              |
| `pnpm typecheck`    | Run the TypeScript compiler (no output) |
| `pnpm format`       | Format all files with Prettier          |
| `pnpm format:check` | Check the format of all files           |

## Repository structure

```
apps/web/    Next.js web app (user interface and REST API)
```

Other packages (for example `packages/contracts` and `apps/cli`) are added when a version needs them.

## License

Developer Workspace is licensed under the GNU Affero General Public License v3.0. See `LICENSE`.
