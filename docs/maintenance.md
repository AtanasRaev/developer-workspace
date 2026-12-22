# Maintenance

<a name="release-procedure-implemented"></a>

## Release procedure (Implemented, v1.0 preparation slice 1)

1. Select the release scope in [roadmap.md](roadmap.md). Use a milestone branch.
2. Use semantic version numbers `MAJOR.MINOR.PATCH`. Use a new major version for an incompatible public API or release change. Use a minor version for compatible features. Use a patch version for compatible corrections.
3. Record user-visible changes in `CHANGELOG.md` under `Unreleased`. Before a release, move the entries to a section with the release version and date. Set the versions of the release packages to the same release version.
4. Follow [Review before merge](deployment.md#review-before-merge-implemented-v007-procedure). Check the API compatibility report and the migration report. Check `Verify` for the exact branch commit. Get an independent review.
5. The owner merges the reviewed branch. After `Verify` passes on `main`, the owner makes an annotated `vMAJOR.MINOR.PATCH` tag for that commit and publishes the release notes from `CHANGELOG.md`.
6. Use the approved [deployment procedure](deployment.md) or [self-hosting procedure](self-hosting.md). Check health, readiness, and the changed features. Record the deployed version and commit. Use the recovery procedure in the deployment document if a check fails.

## Supported versions (Implemented, v1.0 preparation slice 1)

For v1.0 and later, the latest stable release is the supported release. Fix security problems in that release and in the current development branch. Keep the v1 API compatible in all v1 releases. See the [API stability policy](api.md#v1-stability-and-deprecation-policy-implemented).

For a beta installation, follow the [v1.0.0 upgrade procedure](release-notes-v1.0.0.md#upgrade-and-migrations-implemented). If a later major release replaces v1, announce its support dates and migration procedure in the changelog before the end of v1 support.

## Dependency updates (Implemented, v1.0 preparation slice 1)

- Review the weekly Dependabot groups for packages and GitHub Actions. Check release notes, peer dependencies, supported runtime versions, and advisories.
- Use pnpm and exact versions. Prefer versions that are at least 14 days old. Update the lockfile with the dependency change. Keep actions and containers pinned as specified in `AGENTS.md`.
- For a major version update, use a separate reviewed branch. Check API compatibility, migrations, and the complete test suite. For each update, run the checks in [testing.md](testing.md). Review the CI dependency audit before merge.

### Prisma dependency override (Implemented)

Prisma 7.10.1 requires `mysql2` 3.24.4. The override in `pnpm-workspace.yaml` selects 3.27.0 to correct [GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9).

The selector `prisma@7.10.1>mysql2` matches only Prisma 7.10.1. When you update Prisma, check which version of `mysql2` it requires.

- If the new Prisma version still requires an affected version of `mysql2`, change `7.10.1` in the selector to the new Prisma version.
- If Prisma no longer requires `mysql2` or uses version 3.25.0 or later, remove the override.

Update the lockfile. Run `pnpm why -r mysql2` to check that no affected version remains. Run `node .github/scripts/check-audit.mjs`.

### Major versions on hold (Implemented)

The npm group in `.github/dependabot.yml` has three ignore rules. These rules permit compatible updates when available.

The ESLint team [ended support for ESLint 9](https://eslint.org/version-support/) on 6 August 2026. The team no longer provides security fixes for ESLint 9. The project accepts this risk for development and CI until the Next.js lint plugins support ESLint 10.

| Package       | Reason                                                                      | Condition to remove the rule                                                                            |
| ------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `eslint`      | The import, React and JSX accessibility plugins do not support ESLint 10.   | The Next.js ESLint configuration uses plugins that all support ESLint 10.                               |
| `typescript`  | Next.js and typescript-eslint use the TypeScript 6 JavaScript compiler API. | Both tools support TypeScript 7 and its compiler API with one compiler installation.                    |
| `@types/node` | The runtime uses Node 24 as specified in `.nvmrc` and `engines`.            | An approved runtime upgrade changes the Node major. Use types that correspond to the new runtime major. |

When a condition is met, remove or update the applicable ignore rule in the dependency update branch. Check the peer dependencies again. Run the complete checks for that branch before review.

## Security patches (Implemented, v1.0 preparation slice 1)

1. Use the private reporting procedure in [SECURITY.md](../SECURITY.md). Keep the report and its details private during the investigation.
2. Identify the affected versions. Give priority to a confirmed security problem. Prepare a patch on a review branch. Use synthetic data for verification. A security patch can use a dependency version less than 14 days old if the fix needs it.
3. Run the required checks and get an independent review. The owner approves the release and any deployment. Record the corrected version in the changelog. Agree on disclosure with the maintainers.

## Backup and restore checks (Implemented, v1.0 preparation slice 1)

On 2026-12-22, the owner verified a scheduled production backup. The [isolated restore test](deployment.md#verify-the-production-backup-implemented) passed.

- Check the backup run history each week. Keep an offline copy of a verified encrypted backup.
- Every three months, and after a database upgrade or backup key change, use the [encrypted backup and restore procedure](deployment.md#5-check-the-encrypted-backup-and-restore-implemented-in-the-repository-v08). Restore into the isolated cluster. Record the date, backup version, result, and recovery time. Correct failures and repeat the check.
- For a self-hosted installation, the operator uses their own PostgreSQL backup procedure and tests a restore in a separate database. See [backup responsibilities](self-hosting.md#backups-implemented-part-v08-operator-responsibilities). The [project Compose backup and restore procedure](self-hosting.md#project-compose-backup-and-restore-procedure-planned-part) remains planned.

<a name="owner-actions-planned"></a>

## Owner actions (Planned, owner)

- Verify private vulnerability reporting.
- Decide if repository rules must require review and successful CI. Keep the documented review and fast-forward merge procedure until a rule change has approval.
- For a new key, follow the [backup key procedure](deployment.md#3-set-up-github-environments-and-the-backup-key-implemented-procedure). Use age 1.3.0 or later. Generate a post-quantum key pair with `age-keygen -pq` (recommended). Keep the identity offline. Set `PRODUCTION_BACKUP_RECIPIENT` to the public `age1pq1…` recipient only. Existing X25519 recipients remain supported.
