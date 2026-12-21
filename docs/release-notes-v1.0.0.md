# Devaxis v1.0.0 release notes

## Release scope (Implemented in the repository)

Devaxis helps developers track projects, tasks, time and costs in Personal and Team workspaces. This release brings together the published beta releases and the subsequent development work. See the [changelog](../CHANGELOG.md) for the full list of changes.

- Manage projects, tasks, manual time entries, timers, hourly rates and earnings. Review time summaries, calendars, budgets and development costs. Export timesheets and prepare invoices from saved billable time. Record payments and reversals.
- Work with Team members through invitations, task assignment, per-member timers and optional work status and online presence sharing. Financial data has restricted access.
- Use the CLI to control project timers and read tasks. Connect the selected GitHub repository to a project in the configured Personal workspace, link pull requests and receive merge updates through the outbox. Receive external reports as tasks and synchronize their status.
- Opt in to Herdr monitoring in your Personal workspace. Approve each device. View agent status, observed activity, attention alerts and links to projects, tasks and completed work sessions. Read monitoring data with the local MCP tools. Remote agent control remains planned.
- Install with Docker Compose or use the documented hosted deployment. New accounts require email verification. Accounts support password recovery, data export and a first-run checklist. The app includes accessibility and security improvements.
- The Prisma dependency override updates `mysql2` to 3.27.0 to correct GHSA-f763-mv98-7rv9. The web app uses PostgreSQL and does not load `mysql2` at runtime.
- Production backups support post-quantum age recipients and existing X25519 recipients. To restore a backup with a post-quantum identity, use age 1.3.0 or later.
- View Free or Pro plan grants in Account settings. Submit and track feedback. Platform admins can manage grants and feedback. Optional Stripe test-mode Checkout, the customer portal and subscription-based grants are implemented. Stripe live mode is not enabled. Both plans allow the existing features and limits.
- The v1 API stability and deprecation policy, authorization tests, compatibility checks and maintenance procedure support future v1 releases.

## Known limitations (Implemented)

The ESLint team ended support for ESLint 9 on 6 August 2026. ESLint 9 no longer receives security fixes. The project accepts this risk for development and CI until the [Next.js plugins for imports, React and JSX accessibility](maintenance.md#major-versions-on-hold-implemented) support ESLint 10.

## Upgrade and migrations (Implemented)

1. Make a database backup before the upgrade. Check that you can restore it in a separate database. Use the [backup and recovery procedures](deployment.md#5-check-the-encrypted-backup-and-restore-implemented-in-the-repository-v08) for hosted production or the [self-hosting guide](self-hosting.md#upgrade-implemented-v08) for Compose.
2. Review the [database guide](database.md) and [migration checks](deployment.md). The release includes the previously merged migrations for onboarding, Herdr identity and observation ID records, platform plans, feedback and Stripe grant records. The [Herdr observation ID ledger backfill](database.md#herdr-observation-ids-implemented) can stop if it finds an existing duplicate. Follow the documented recovery procedure. Run backfills when database activity is low.
3. For hosted upgrades, use the approved deployment workflow. For self-hosted upgrades, check out the approved release and follow the Compose upgrade procedure. Apply the migrations with the migration database login before you start the new web app with the restricted runtime login. Keep the existing authentication secret and persistent PostgreSQL volume.
4. Check the email transport and the registration allowlist. Existing accounts keep their access after the email verification migration. New accounts need a verification link before sign-in. Review HTTPS and proxy configuration before public access.
5. Users who signed in over HTTPS with the previous session cookie name must sign in again after the upgrade. HTTPS now uses a host-prefixed session cookie. See [session cookies](security.md#sessions-implemented-v003). The sign-in prompt is expected after this change and does not indicate a failed database migration.
6. Update the CLI to the same release. The v1 REST API stays at `/api/v1`. Check health, readiness, sign-in and the features that you use. Keep billing disabled unless the owner approves the development test-mode setup.

## Owner acceptance and activation (Planned, owner)

The owner accepted the v1.0 release scope. The following checks and activation steps remain open. See [Remaining v0.9 work and v1.0](roadmap.md#remaining-v09-work-and-v10-planned-owner) for the complete list.

- Complete v0.1 daily-use acceptance, v0.6 development acceptance and the open v0.7 Herdr development checks. Record scheduled outbox delivery evidence and the remaining integration checks, including the v0.4 real-inbox email and Team invitation checks. Further hosted CLI access remains deferred.
- If approved, configure and verify the Stripe test-mode development setup and protected webhook access. Production billing remains disabled. Stripe live mode requires separate approval.
- Before public production use, complete the separate database and Vercel project setup, mail setup, first deployment and platform admin bootstrap. Verify the backup workflow and an isolated restore. Complete the production security checks and maintenance owner actions, including private vulnerability reporting. Decide when to enable public registration. Additional production integration registration requires separate approval.
- Complete the pending development deployment checks. Dispatch two manual deployments in quick succession. Make sure that the second waits for the first and that both pass.

## Release procedure (Planned, owner)

Follow the [release procedure](maintenance.md#release-procedure-implemented-v10-preparation-slice-1) and the [review before merge procedure](deployment.md#review-before-merge-implemented-v007-procedure).

1. Check that the v1.0.0 heading in `CHANGELOG.md` shows the tag date `2026-12-22`. Get an independent review of the release branch. Check that the CI **Verify** job passes for the reviewed commit. Check the OpenAPI and migration reports.
2. Merge the reviewed release branch into `main` with `git merge --ff-only origin/release/v1.0.0`. Push `main`. Wait for **Verify** to pass for that exact commit on `main`. If the release date changes before merge, update the release branch and repeat the review and CI checks.
3. On the verified `main` commit, make and push the annotated tag:

   ```sh
   git tag -a v1.0.0 -m "Release v1.0.0"
   git push origin v1.0.0
   ```

4. Publish the GitHub release for `v1.0.0` with the dated v1.0.0 section of `CHANGELOG.md` as its release notes. The tag and the release are owner actions.
5. If the owner approves deployment, use the [hosted deployment procedure](deployment.md) or the [self-hosting procedure](self-hosting.md). Check health, readiness and the changed features. Record the deployed version and commit. Follow the documented recovery procedure if a check fails.
