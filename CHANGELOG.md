# Changelog

All notable changes to this project are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The versions follow the roadmap in [docs/roadmap.md](docs/roadmap.md). The v0.0.x milestones are internal milestones of v0.0. They are not published releases. The comparison links for published versions follow the order of the tag commits. The v0.6.0 tag precedes the v0.5.0 tag.

## [Unreleased]

### Projects (Implemented)

- Use filters and sortable headings on **Projects**. Tracked time starts with **This month**. Check exact time and budget values in the hints. The progress bar counts completed tasks only.
- In a Team, the initials show only members who share their status and project. Open **Finances** to manage **Clients**.

- Filter the project search by repository or open tasks. The Owner can also filter by budget. Sort by repository name or task completion.

### Application frame

- App and admin pages use the available width. The top bar shows the page title or the link to the parent page. It also shows page actions and connection status. Open **GitHub** to check connections with an unknown status.
- The open project and the bar compare the verified repository name. If the names differ, each side can read again once, starting with the side that received its answer first. A new check time leaves text, filters and dialogs in place. **Projects**, the main **Overview** and **Devices** keep their own results.
- Each GitHub row in `GET /api/v1/connection-status` includes the workspace ID. A request for one workspace also returns `repositoryName` for connections with verified access.
- **Time tracking** and **Settings** keep their existing addresses. Use **Team** in Personal to open the team list. The workspace switch includes **Workspace settings** for accounts with access.
- Open **Help & feedback** to send feedback or read your messages. Open your profile to sign out.

### Forms

- Forms that need JavaScript keep the submit button disabled until the handler is ready. Sign-in fields still accept input and browser autofill. Enter cannot send the form early.
- The browser can ask before you leave a draft through a page link, Back or Forward. Project and task dialogs and account names ask before you discard changes. Restoring the original value clears the warning, including for repository links.
- Discard questions say “Anything that is not saved yet will be lost.” Locked payment, Team and task forms give instructions if the server did not confirm the save.
- Unsent feedback can trigger a warning when you leave a page or sign out, even after you close the dialog. The app discards unsent feedback without a question when it changes pages after an action, session expiry or loss of access. This includes the app’s **Reload** buttons. Other forms keep their warnings.
- If you type a search during client creation, the search keeps the text and focus. If you stay after a keyboard selection in the workspace menu, focus returns to the menu button.
- A short code distinguishes client names that look the same. The client link keeps focus when totals arrive. **Hide token** returns focus to the button that created the token.
- Invoice lines scroll to the inserted text after a multiline paste. The caret can still be out of view when the text changes direction.

### Overview

- An earnings retry checks the active timer. A project link keeps keyboard focus after a minute update. The month menu closes when its button leaves the window. Billable and project shares round exact halves up.
- **Show checklist** in **Settings** uses the same completion check as **Overview**, even before you return to Overview.

- **Daily activity** shows commits and pull request events for the connected GitHub account. The symbol for a group shows the event type with the highest priority and the event count. **Incomplete** identifies partial results. Select **Show details** for links and limits. **Projects** shows **Open PRs** for all authors. The minute update makes no GitHub request for this data. The page waits half a second after a day change. It keeps complete results for earlier days and the latest open counts. At the read limit, it tries once in the next UTC minute.
- The closed **AI agents** chart uses up to three rows. Working and waiting sessions have priority. On a phone, **You** shows the running interval and saved work. **Show all** gives the agent count. Narrow work blocks keep the project border and show the name if space permits.
- The timer keeps its layout when you open the dialog or keep a draft. The header keeps **Log time** and **New project** together.

- The current day shows the running interval. Only saved intervals contribute to the totals. A change to the selected day keeps the current figures.
- **Continue draft** appears only for changed timer fields. The timer dialog keeps the controls for recovery after a failed change.
- **AI agents** shows active sessions first. Select **Show all** for more than five sessions. Select **Show details** to read all observation gaps.

- The Personal timer and **Daily activity** share a card. Select **Start session** to open the timer form. Select **AI agents** to see the individual sessions. Select **Show details** to open the work and agent lists.

- Personal **Overview** shows the date, compact figures and the next required step. The checklist closes when all required steps are complete. **Show checklist** in **Settings** opens it again.
- Select a month or a day in **Work activity**. Open **Daily values** for exact times. **Billable** has a color key. **Projects** shows task completion and repository status. The project with a running timer comes first. **AI agents** shows saved links and the time of the last observation in your time zone.

- Personal **Overview** shows your timer, saved work, monthly earnings, recent projects and current AI agent sessions. Use **Team** in the sidebar or the workspace switch to open a Team.
- **Daily activity** shows saved work and AI agent observations on the same time scale. Separate rows show overlapping work. Patterns identify projects that have the same color. **Work activity** and **Time by project** show the same month. You can group daily time by billing decision.
- **Overview** accepts dates from January 1, 1970. Use **Time tracking** for earlier work. Updates keep incomplete date edits and open rows. A list opens if an update would hide the row with keyboard focus.
- Each work block shows the time for its interval. If session details disagree with work history, the page reads the day again once. If the difference remains, the row keeps its total and you can retry. A clock warning appears only if all rows have consistent intervals and the browser and server disagree about the day limits.
- Monthly charts keep small shares visible. The project list and **Daily values** show project names and times at double text size on narrow screens.
- The page updates current data on return and every minute while visible. You can retry a failed section separately. Each project keeps its reported time if a different project is unavailable.
- If the server does not confirm a new project, a message links to **Projects** after you close the dialog. Check the first project before you try again.
- The checklist updates without a page request after the first project or a confirmed web timer session. Project **Overview** hides the old totals after you stop a timer. The timer reports changes from another window. Both Overview pages clear private content when the shared session check reports sign-out.

### Account

- The public pages and account emails use the DevAxis name. The start page links to the guide and beta notice. The guide shows how to select a project in **Timer project** and save a time entry with **Stop**. Verification and password reset emails give the link expiry time and instructions for an unexpected email.
- Account forms keep the server message during local checks. A new response replaces it. An edit clears it only if the message applies to that field. Local errors appear beside the fields. The first invalid field gets focus.

- A reopened feedback message keeps focus after the account check if you did not move focus.

- The app checks the account when you return to a tab or another tab reports a session change. A different account clears the page and its drafts. When the browser restores a document, its content stays hidden until the account check succeeds. If the check fails, select **Try again**. If the server confirms sign-out, each open app and admin window uses its usual session expiry behavior.
- Back and Forward check access to cached sessions, time entries, tasks, invoices and print pages. The page stays visible during the check.
- The tab title and top bar show **Page not found** when the server refuses access.
- When **Security** or **Tasks** stays open after sign-out, the frame removes account and workspace details. Focus moves to the notice. **Send feedback** stays available for a refused message. After a successful retry, **Feedback sent.** gets focus. When you close the dialog, the control disappears. Focus returns to the session notice.
- On **All entries**, a timer action and **Create time entry** give focus to the same notice if the project was archived. The page keeps the form open and stops automatic list updates. You can edit the entry and save it after the Owner restores the project. A successful save or **Start timer** clears the notice. If a previous save had no confirmation, check the list before you add more time.
- If the page does not refresh after the timer stops, the timer panel tells you to reload the page or links to **All entries** in the other project. This also applies after a retry.
- On a new visit, project **Settings** follows a known bookmark when the section loads late and the page is still at the top. Back, Forward and reload leave the scroll position to the browser.
- **Send feedback** checks the account again before it shows a refused message in a reopened dialog. Leaving the document cancels a pending send. The server can still save a message that it has received.
- After the browser restores a page, focus returns to the previous control or moves to **Try again** if the check fails. Project Settings stays visible if you cancel its reload. A change of account clears pending page content without removing controls that React still manages.
- The signed-in web app checks the account on all API reads, writes and retries. If another account signs in, the server refuses the old page's API requests without renewing the new session or repairing its preferences.
- When a refresh detects a different account, the app and admin pages clear the old content and reload the document. The new account's content appears only in the new document. If the same person signs in again, the refresh keeps the text they entered.

### Projects

- If another tab stops the project timer, focus returns to the **Project timer** heading on **Overview**.
- **Tasks** checks the account before it shows draft text in the recovery panel. It discards the draft if a different account signs in.
- If an **Overview** update removes a control that has focus, focus moves to the section heading. If the section disappears, focus moves to the project heading.
- **Working now** updates after each confirmed Team timer change. The project header keeps the last confirmed GitHub connection if an activity list fails. Overview checks inconsistent task counts or time totals once more before it shows **Unknown**.
- Project **Overview** shows tasks, GitHub activity, time and a timer for active projects. Owners see finances. Personal Owners see linked AI agents. Team members can see who shares work status for this project. Each section can recover from a failed read. Overview reads GitHub activity once when you open an active project with a verified connection. Select **Refresh** to update it. **In period** identifies the part of a work entry that falls in this month.
- **Settings** keeps the confirmed archive or restore message when a return to the tab finds the same saved state before the page reloads.

- The project header links to project work, GitHub and received reports. Tasks and Time open with the project selected. Owners can still open **All entries** to see individual intervals across all dates.
- Owners can manage the project, client, rates, budget and archive state in **Settings**. Personal project settings include repository links and CLI tokens. Each change has its own result. Settings permits one change at a time. Bookmarks to rates and project settings sections still work for the Owner.
- Overview, GitHub and Reports check your account and role on return and each minute while visible. A return replaces a pending check. After a reload, the page confirms access for the current account.
- When you return to project **Settings**, the app checks your account again. If an action is in progress, the check follows that action. Automatic checks keep keyboard focus on the current control. **Edit project** skips fields that already match the saved values. Settings ignores outer spaces in project names and trailing decimal zeros in amounts. Each edited field shows **Saved now** when its saved value changes. A save updates the project header and lists. If the next read fails, you can continue to work. **Try again** reads the current values without sending another change.
- If you cannot create tasks in the selected project, **New task** asks you to select a workspace and a project. Escape and **Cancel** return focus to **New task**.
- Team pages check ownership during changes. Canceling a membership check keeps the next confirmation separate. Keyboard focus stays in the dialog while the page checks access.

### Team

- **Teams** lists your Teams and incoming invitations. You can create a Team or accept an invitation to open **Members**. Sharing starts off.
- Owners can rename a Team, transfer ownership, remove Members and manage invitations. Members can leave from **Management**. A transfer or removal confirmation replaces **Member details**. You can cancel while the app checks the current members. The page names the person after a transfer or removal. Each result receives focus once.
- If the page detects a change to your role, it cancels any Team change that it has yet to send. For a request already sent, the app waits for the server reply.
- After a lost reply, the app checks Team creation. If session storage is unavailable, stay on the page to retry. If you leave, check **My teams** before you create the Team again. Confirm **Cancel** to start a separate attempt.
- If you lose the email verification reply, select **Verify email** again with the same code. The server accepts a repeat for the current verified address.
- Current Team members can search the member list, check shared status and open assigned tasks. The work status and project filters pause while live values are unavailable. Open member details refresh the assignments when you return to the tab.
- **Tasks** uses Team roles to distinguish members with the same name. Links to your own assignments select **Me**. If the assignee in a link is unavailable, **Tasks** tells you that it did not apply the filter.
- **Sharing** has separate settings for online presence, work status, active project and last active. Members can check their own entry. Each request to stop sharing last active requires confirmation for the current membership and setting. Activity on a Team page can update last active even when online presence is off. A role update sends no activity signal.
- The previous presence and work status addresses open **Sharing**. Owners can still manage members and invitations.

### Finances

<!-- api-breaking-change-approved: sha256:f3ef9990e0decca876c2b71355a122123c78934b4a8b206961a8d5799646e0b2 Optional expected values on invoice updates and finalization. Existing requests need no changes. -->

- Owners can use `projectId` in the JSON and CSV development cost reports to select one project before the server checks the 500-project limit.
- Project invoice links open **Invoices** in **Finances** with the project filter. Owners can check line text, local work times, rates and the draft total before they create an invoice. The eligible entries API includes the proposed text, rate parts and amount for each entry.
- After a paste with line breaks, the invoice line field scrolls to the caret in Chromium.
- Owners can edit draft lines and the due date. The invoice page checks for changes before it saves or finalizes a draft. It shows payments, reversals and overdue balances in Finances.
- Invoice lines keep the full text and show a warning above 200 characters. Pasted line breaks keep words separate. In Chromium, undo and redo apply only to the edited line. Payment and reversal errors move focus to the message. Cancel returns focus to the action button or **Payment history**. Escape asks once before it discards payment or budget input. If a payment result is unknown, **Retry payment** keeps the original request. The warning stays visible and the values stay locked until the server confirms the payment or you confirm cancellation. A new payment gets a new request ID. The confirmation shows if the payment was already reversed.
- Workspace owners can open **Finances** to check earnings, work ready to invoice, draft work, payments and open balances by currency.
- **Invoices** lists invoices from all projects for the workspace owner. Filter by status, client, project, currency or dates. Search saved names and invoice numbers. Check all-time balances, open a project to prepare an invoice or download matching invoices as CSV. The page identifies the applied filters and shows pending changes. It reports a canceled download if the search changes. It also shows when you must restore an archived project to assign a client.
- The server refuses invoice CSV files that exceed the file size limit. Select fewer invoices to try again.
- **Clients** shows totals by currency for all time. Open a client to rename it or to check current projects and recent invoices.
- **Budgets** shows project spending, amounts over budget and work outside the budget currency. Owners can set, change and remove budgets on active projects.
- **Clients** and **Budgets** clear private data after loss of access. They ask before they discard unsaved changes. Each save moves focus to the confirmation and applies the report limit to the updated list.
- **Budgets** clears the previous confirmation when you send a change. After a lost reply or conflict, the affected project shows **Reload budgets** in place of the action buttons. A lost reply also hides the old figures.
- **Timesheet export** moves focus to the heading only on a new visit. A heading in view keeps its position.
- **Reports** and **Download CSV** use account dates for the whole workspace. Existing report links now use local dates. The **Download CSV** button checks the time zone and both dates before it saves the file. **Timesheet export** opens **Week** at the form heading. The API without `dates=local` and the timesheet export still use UTC.
- In Settings, the project list for CLI tokens now distinguishes a project name that matches a generated label.
- Use **Choose dates** to select a month or a date range. Each earnings chart shows the scale in its currency.
- Name labels now include an identifier when invisible characters are the only difference between names.

### Sign-out

- **Sign out** shows “Anything that is not saved yet will be lost.” once for all forms with unsaved changes. A confirmed sign-out needs no second question.

### AI agents

<!-- api-breaking-change-approved: sha256:24f2eb63359c6756b8b57c100be1d533750b18ebb32dd02491e4f68edaa9447e Add the project monitor response only for the new projectId option. Existing clients need no changes. -->

- Personal workspace owners can request agent readings and links for one project. The history API limits groups and lanes to the selected project. Each linked session counts once with its full time in the period.

<!-- api-breaking-change-approved: sha256:53ac076a93c29702c9113c2d962ea00905bf5a821c02ab88ce14d015bbc7cfe0 Only optional profile checks for assign and dismiss were added. Existing requests need no changes. -->

- Personal workspace Owners can open **AI agents** > **Devices** to enroll, rename and revoke devices. The page shows connection and coverage for the latest devices. Each device links to its history for this week. Save the credential before you hide it or leave the page. A confirmed name change or revocation stays visible if a later read fails. Revocation removes the connection instructions and the warning to save the credential.
- **History** uses the device status from the timeline for a group if the device list has no entry for that device.
- Personal workspace Owners can open **AI agents** > **History** to see agent time by day, week or month. **Names** links to the current month for each name.
- **History** identifies incomplete figures and shows the full applied filters. ID suffixes distinguish labels that differ only in spacing, case or Unicode form. Unnamed devices use the same short ID in lists, groups and the timeline. **Today** uses the current account time zone. The timeline keeps its labels separate and draws short intervals above adjacent fills.
- Personal workspace Owners can manage names and roles in **AI agents** > **Names**. They can confirm up to ten suggestions together. The server identifies missing fields in assignment requests.
- **Names** identifies each row action and its result by name. If a row disappears, the row that gets focus shows the result. The result scrolls with the page.
- After the list changes, row buttons and **Confirm selected** ignore pointer presses that started before the change or during the next half second. Keyboard actions remain available.
- Personal workspace Owners can open agent details from **Live** or from **Alerts** for an existing durable run. They can assign a name and role, answer a suggestion, manage links and see alerts for that run.
- Agent details show the last observation for the same run if the current reading is missing. The page checks the selected profile before assignment and the suggestion before dismissal.
- Agent details keep your text and open questions if an automatic check fails. Select **Show latest** to see a change to the agent name or suggestion.
- Preset alert periods ignore dates from a previous custom range.
- Personal workspace Owners can filter agent alerts by state, kind, device, profile and period. The unread count follows the notification settings. **Mark all as read** leaves later alerts unread.
- Back, Forward and reload restore the applied alert filters. If you submit **Custom range** before the date fields appear, **Alerts** uses **Last 30 days**.
- **Alerts** identifies the notification settings at page load. The unread count uses the latest settings. **Live** repeats a count request if a link change interrupts **Refresh**.
- **Live** requests missing device names again. A **Refresh** request during a read starts another read after the first one ends.
- Personal workspace Owners can check agent states, profiles, and links across devices. The list supports search and filters. It labels the state as **Unknown** when coverage is lost. Device alerts, activity, history, and link controls stay on the same page.
- Automatic updates reuse known device names and keep keyboard focus. Select **Refresh** to see device name changes. **Refresh** and link changes check the target ID and label again, even if a device request fails.
- Search accepts agent type and provider names or codes. Select a state count again to clear the state filter.

### Manual time (Implemented)

- Workspace Owners can add time from **Time tracking**. The form keeps the project after a save. The first change to the next entry clears the save message and link.
- Owners can select a task and enter a description on a manual entry. A session interval links to the work session for these details.

### Work descriptions (Implemented)

- Manual entries, completed sessions and timers check the description before they send it. If the text is too long, the field keeps the full text and shows the character count and limit.
- The Team timer and session forms tell the recorder that the Owner can read the description. Only the Owner can open a manual entry, so the entry form omits this hint.

### Time entry API (Implemented)

- GET and PATCH of one time entry give the Owner the completed session ID in `sessionId`. A manual entry has `sessionId: null`.

### Completed session details (Implemented)

- Open a completed session to see work, pauses and GitHub links. The recorder can change the task and description in an active project.
- The Owner can check billing, open an invoice and go to the entry for a correction.
- Open a session from **Time tracking** or **Stopped** on the project **Time** page. In both cases, the server checks access again when you return with **Back** or **Forward**. The browser warns you before you leave with unsaved changes. Enter in the task search field does not save the form.
- Buttons and input fields change color immediately to keep text readable when the theme changes.
- GET and PATCH return `canEditDetails` for a completed session. Only the Owner receives the `entryId` for each interval.

### Timer on Time tracking (Implemented)

- Start your workspace timer from **Sessions** or **Week**. You can select a task and enter a description.
- Change the details during work or a pause. Save or cancel changes before you stop. The page updates the list and totals after a confirmed stop.

### Work history (Implemented)

<!-- api-breaking-change-approved: sha256:8580866afd0df3046f6068701412050ca8772f50a521acb8cba4464962715813 The response union adds github to list items only. Clients can ignore the new field. No migration is necessary. -->

- Without `view`, `POST /api/v1/work-history/search` returns the first saved GitHub target for each session and the number of other targets. The `github` field is null for manual entries and sessions without a target.

<!-- api-breaking-change-approved: sha256:84f6275c3e0bed4b980b429513bbfcdc039b45d3b5508900e89e9c9744ba3fd8 The response union adds two optional views. Existing clients omit view and keep the same list. No migration is necessary. -->

- `POST /api/v1/work-history/search` accepts `view: "intervals"` for saved work intervals and `view: "days"` for daily totals per project. Both views cover up to 42 local dates in owned workspaces.

- Open **Time tracking** to search completed sessions and separate time entries. Filter by period or project. The totals cover the selected work in the period.
- Team Members see only their own work. Owners see all workspace work, billing filters, earnings by currency and invoice links.
- Owners can select **Week** for the calendar, daily entries and CSV export. Existing date links still open the calendar for Owners.

### Tasks across projects (Implemented)

- The task page shows who can see the task, its properties and its links. Owners can save changed fields together. Save or cancel edits before you archive a task.
- After a refusal, you can correct or cancel edits. After a conflict or an unknown result, use **Reload task**. The browser reloads the page and replaces unsaved entries with the saved values, including the status and assignee.
- **Back to tasks** opens **Archived** if the task or its project is archived. It keeps the project and Team. The empty list message in **Archived** applies to the selected Team. The recovery panel shows the correct archive or restore message.
- Team Members can take unassigned tasks and give them back on the task page. Owners can archive and restore tasks on the task page, in the list and on the board.
- Open **Tasks** to search task titles across projects. Filter the list or board by type, priority, project or Team assignee. Use the list to filter by status.
- Open a task from its title or card. Each board column has its own count, pages and retry control.
- Create Personal or Team tasks from **Tasks**. Use the task menu to change status or assignment. Drag a card to change its status on the Board. The page checks the results and counts again after each change.
- A change of view or sort keeps filters that still need a server check. The Board checks for differences in the counts by status before it shows a total.

### Projects

- Search by name or repository in **Active** and **Archived**. Select **Grid** or **List**. Each view shows task progress and saved repository status.
- Owners can check tracked time for completed sessions and lifetime budgets. Teams can see the work status of people who share their status and project.
- Owners can create, edit, archive and restore projects from the list. They can select an icon and color. The edit, archive and restore dialogs show the repository and full project ID.
- Projects reloads the list and both counts after a write and on return through browser history. After creation, the list shows the result and an **Open project** link. A server refresh updates the current search. If the final count changes during paging, the list starts again at the first page.
- Project, security and CLI token dialogs keep keyboard focus during an action. Each write, project search and report has a separate 30-second limit. A report failure keeps the other results visible. If access changes, the app clears the workspace and checks access again. Archived project tokens have a notice about revocation on restore.

### Settings (Implemented)

- Use **Account** to change your display name and verify your email.
- Use **Preferences** to set your theme, time zone, currency, setup checklist and agent notifications. The saved theme applies immediately.
- Use **Security** to change your password, request a reset link or sign out of this session or other sessions.
- The password row keeps validation errors after automatic dialog closure.
- Use **Integrations** to open projects and Herdr devices. You can create and revoke CLI tokens for your Personal projects.
- **Billing** shows the plan, source and saved subscription details. The page identifies test billing and shows when production billing is off.
- **Data and privacy** has direct downloads for personal and workspace exports, Team sharing links and **My feedback**. Existing checkout and export page links still work.

### Account security (Implemented, P5)

- Signed-in users can change their password through the API. The change replaces the current cookie, ends other sessions and cancels open reset links. Users can also revoke terminal tokens and Herdr devices in the same request.
- A separate API request ends other sessions without a password. It keeps the current cookie.

### Appearance (Implemented, P4b)

- The account preferences API accepts the optional `appearance` field. Both GET and PATCH return the saved value. Existing clients can ignore this field.
- Sign-in applies the saved theme. Sign-out keeps it on the device. Other active sessions get the change at the next sign-in. Printed invoices stay light.
- The personal export includes the saved appearance.

### Display names and Team names (Implemented, P4a and P7)

<!-- api-breaking-change-approved: sha256:aae3fa2ac65c01c6587cc197b2ba1f89653fa0361976e1b74e1b186c6af105d1 Check the length of names after trimming. The server already does this. -->

- OpenAPI now applies the length limits to the trimmed name. No server behavior changes.
- Signed-in users can change their display name with `PATCH /api/v1/me`. Registration and activation now reject control characters in the trimmed name.
- Team Owners can rename a Team with `PATCH /api/v1/workspaces/{id}`. Existing links, saved invoices and saved task attribution stay the same.
- Strict API queries reject unknown keys such as `__proto__`.

### Tracked time per project (Implemented, P3)

- Personal and Team Owners can read saved seconds for today, this week, this month and all time with `GET /api/v1/workspaces/{id}/project-figures`. The route includes archived projects and accepts up to 100 project IDs.
- The Projects page redirects to sign-in if the session ends during a read.

### Project search (Implemented, P2)

- Personal Owners and current Team members can search project and repository names in one workspace. They can sort by creation time, name or last project change.
- Project lists include `updatedAt` and the saved repository name and status. The server makes no GitHub request. The GET order and cursors stay the same.

### Current project names (Implemented, P6b)

<!-- api-breaking-change-approved: sha256:3aa2bce9b9d98960122b1e13f5281f1d06fed56dd06d90f60f281bef9493e356 JSON responses with current project names add the saved color and icon. Existing clients can ignore both fields. -->

- Project names in timers, work history, search, reports and Herdr now include the current color and icon. The same access rules apply to all three fields.
- The project page hides the copy field and instructions when the refreshed token list shows that another tab revoked the token.

### Project colors and icons (Implemented, P6a)

<!-- api-breaking-change-approved: sha256:72515708f3f697630078a6292bb5690e661af3466bfeeda0fea855920a075b7e Project PATCH accepts color and icon with or without a name. Existing requests stay valid. Clients need no migration. -->

- Owners can save a project name, color and icon in one request. A null color or icon restores its default.
- Project responses and workspace exports include both saved values. The project list, project page and project GitHub page show the saved color and icon with the name.
- Task counts stay correct if a project changes archive state during a list request. The project page clears the new terminal token when the archive state changes.

### Personal and Team project directories (Implemented, P1)

<!-- api-breaking-change-approved: sha256:14235b601de6c3cc6cee7cc5ece74e1c710e7f1e3a4a4461b5bbe5cf7520c169 Project PATCH removes Team from the archive description. Personal Owners can now restore projects. All request fields and values stay the same. -->

- The Personal Owner can restore an archived project. A restore revokes the active terminal tokens for that project.
- Active and archived project lists include task counts by status. The counts exclude archived tasks. Project lists and details include `createdAt`.

### Task search across projects (Implemented, T3)

- Use `POST /api/v1/tasks/search` to filter and sort tasks across Personal and current Team projects. The first page includes counts by status. Each task includes its current assignee and up to three saved pull request links.
- A delayed presence signal can no longer shorten the online period.

### Personal task archive and restore (Implemented, R5)

- The Personal Owner can archive and restore tasks in an active project. Use the task page or send a separate `PATCH` with `revision` and `archive`.
- Personal task responses include `archivedAt`. Archived tasks keep their sessions, invoice lines and links.

### Team last active (Implemented, T2)

- The server saves online presence and the last active hour in one update. An opt-out between two writes can no longer leave the old hour in the Team overview. Ownership transfer reads only the user ID from the updated membership.
- `GET` and `PATCH /api/v1/workspaces/{id}/last-active` control a separate preference for each membership. The default is off. The Team overview adds `lastActive` as a relative range or `null`.
- The personal export includes the preference. Both exports omit the saved hour.
- The shared work status query can join all active projects in one pass.

### Team member overview (Implemented, T1)

- All current Team members can read a page of names and roles with `GET /api/v1/workspaces/{id}/team-overview`. The response shows online presence, work status and project only when the member shares them.

### Finance CSV files (Implemented, F6)

- Personal and Team Owners can download the cost report and invoice search results as CSV files. The limits are 500 projects and 10,000 invoices.
- Daily work checks linked sessions in one join. Invalid date ranges now identify the error on `to`.

<!-- api-breaking-change-approved: sha256:761e58d7f032898a1535aae85da9e121884c060113ea855ff20c6235b3f63e7f Add INVOICE_EXPORT_LIMIT for the new invoice CSV operation. Existing operations keep their error codes. -->

### Daily work per project (Implemented, F5b)

- Owners can read daily work and billing time per project for up to 92 local days. Other Team members can read their own time. Daily totals include work on archived projects and projects beyond the first 100.

### Financial history and client totals (Implemented, F5a)

- Owners can read daily, weekly and monthly financial history and all-time client totals by currency.
- Time entry reads refresh active sessions again. Period reports use a simpler calculation for complete draft lines.

<!-- api-breaking-change-approved: sha256:ed302aea3b6c791b7ff26878cc10716d5d9a11e9f901b2afede58fdbcb7e59c2 Add CLIENT_TOTALS_LIMIT for the new client totals operation. Existing operations keep their error codes. -->

### Uninvoiced work and lifetime budgets (Implemented, F4)

- Owners can read ready, draft and blocked work by project. They can compare lifetime costs with current project budgets.
- Owner reads of time entries, completed session intervals and work history now show invoice claims and revision changes.
- Invoice search accepts the first local day of year 1 in time zones east of UTC.

### Workspace invoices (Implemented, F3)

- Owners can search saved invoices and read all-time balances by currency. Each project invoice list now includes payment status and balances.

### Invoice line text (Implemented, F2b)

- A task title with only spaces and format characters uses the project name on invoice line creation and reset. The OpenAPI schema now requires a field to change in a draft update.

<!-- api-breaking-change-approved: sha256:9f86c52f4b890fc3e9fbb943f06bb9e5d5216026fbf60aac8a85177ff9eb2572 Invoice PATCH adds minProperties to document the existing rule for draft updates. No accepted request changes. -->

- The server saves the task title or project name on each new invoice line. Owners can edit draft lines through the API. Finalization freezes the text. The invoice document and workspace ZIP use the saved text.
- Apply the migrations before the server update. Earlier lines keep null text. The database also limits due dates to years 0001 through 9999.

<!-- api-breaking-change-approved: sha256:7602421a63eb6a1e3de76127b164a3bf27d535b0c9e63515d3d749aa7edd54f1 Invoice PATCH accepts optional line edits. Existing date updates and finalization requests need no changes. -->

### Invoice due dates (Implemented, F2)

- Owners can set or remove a draft due date through the API. Finalization fixes the date and rejects a date before the Owner's local day. Apply the invoice migration before the server update.
- Invoice details include the overdue flag for finalized invoices. The invoice document and the workspace export include the due date.
- Account preferences reject the `SystemV/` time zone prefix in any case.

<!-- api-breaking-change-approved: sha256:96bb12aa034ee79a66465f9efd5e41970fefac0cc963f8005b8dfe4076297044 Invoice PATCH adds a draft update form and keeps the finalize form. The payment summary adds overdue. Existing clients need no changes. -->

### Account preferences and local cost reports (Implemented, F1)

- A signed-in user can change the time zone and suggested currency with `PATCH /api/v1/me/preferences`. Apply the column grant migration before the server update.
- Workspace Owners can add `dates=local` to the development cost report. The report counts work inside the selected local dates. The default report and timesheet CSV keep their UTC rules.

### Work history (Implemented, S3)

- Browser sessions can search completed work by local date, project, task and text. The read-only POST request keeps search text out of URLs. Team members can read their own work. Owners can read all work in the workspace and filter by billing status or missing rates.
- The first page includes totals for the selected range. Only Owners receive amounts from saved price segments.

### Work session details (Implemented, S2)

- A browser session can set an optional task and a one-line description on a timer or manual entry. The recorder can correct a completed session. The Team Owner can read the details after the timer stops.
- Personal exports retain the recorder's own session details after Team removal. They omit the task ID, description and billing flag on Team entries without billing access. Owner workspace exports include saved details.

<!-- api-breaking-change-approved: sha256:672665b562d3cf0cb8c280577078911a5790c0e7487803139d094b4c39985e11 Timer GET and PATCH add optional task and description fields to browser responses. Browser start accepts optional taskId and description. Existing clients need no migration. -->

### Herdr agent history (Implemented, E2a)

- Personal owners can read agent time by day, week or month through the API. Day detail includes intervals and event marks while readings remain available. The Personal export includes saved dates and session totals.
- The server checks for a concurrent save before it locks a device. A day with more than 20,000 receipts now counts as incomplete.

### Work sessions (Implemented, S1)

- Read the work intervals and pauses of a completed session. The session list shows the start time and totals when entries have a session link. Only Owners can read saved amounts.
- The caller's Team timer response includes the time sample, running start and recorded seconds. The browser reads the fields that it uses. Terminal responses stay the same.

<!-- api-breaking-change-approved: sha256:ee4f34b365af2d8f1b37e344ddc8d104b65b6e18a4d457659ef7cf5a7bdd0a72 GET and PATCH add timing fields to the caller's Team timer. Existing pages ignore the extra fields. No client migration is necessary. -->

### Saved Herdr daily totals (Implemented, E1b)

- After a new baseline, the server saves up to two finished local days per device. Session totals remain available without the raw readings. This change adds no page and deletes no readings.

### In-app agent alerts (Implemented, D3 API)

- Personal owners can list agent alerts for 30 days, get the unread count and mark alerts as read. Account preferences select which kinds count as unread. The Personal export includes the alerts and preferences.
- Alerts depend on observed readings. The server does not create alerts for earlier receipts or report errors yet. The connector and the monitoring response stay the same.

### Herdr daily totals (Implemented, E1a)

- The internal daily total calculation uses the same duration rules as the Herdr monitor. The monitor output stays the same.

### Herdr finished turns (Implemented, D1)

<!-- api-breaking-change-approved: sha256:d0ca7cca0e934264f2abd994d49355a387fc8f83d13591dda701d19603065b37 The Herdr monitoring response adds finishedTurns. Existing fields keep their names, types and meanings. The client reader accepts responses without finishedTurns. Clients need no migration. -->

- **Recent observed activity** shows finished turns by agent type and linked project. A finished turn is an observed change from Working to Done. It gives no information about the result. The monitor can miss short turns. The server cannot distinguish an interrupt that the program reports as Done.
- The server sends `finishedTurns` in activity totals. The database trigger saves marks on new receipts only. There is no backfill. The connector and submission format stay the same.

### Herdr report ownership (Implemented)

- The herdr-core connector accepts a replacement report after a backward clock change, even if the list arrives late. A change of foreground program cannot transfer the first report while the process start time is unavailable. A known program cannot use an agent alias to keep a run.
- The connector rejects a pending plan that changes the source or proof of a retained session. The monitor shows the stream count warning only for readings without durable sessions.

### Agent session links (Implemented, C)

- A [durable baseline](docs/api.md#agent-session-links-implemented-c-server) can propose a Personal project for a new session. The owner can replace or remove an automatic link. Manual links work across streams and after a session ends. The monitor, history and workspace export show the link origin. Use [`workspace herdr map`](docs/herdr-core.md#local-project-rules-implemented-c) to approve a tab or folder rule for new herdr-core runs. The names and folders stay on the device.
- Herdr 0.9.5 keeps the journal write error if approval changes during a write. The hidden token prompt explains why an unsupported key cancels entry.
- Single durable readings and continuous baselines now require the same ordered evidence for a new Blocked alert after a late Unknown.

<!-- api-breaking-change-approved: sha256:08ecd94ed63d4a694106d8108f73f25e08c791803b51957676f9c00f56e6b38d A durable baseline accepts an optional projectId. With profiles=true the monitor can return origin and firstStreamId on durable links. Earlier requests and MCP responses keep their format. Install the server first. -->

### Agent profiles (Implemented, B3)

- The Personal owner can [create and edit profiles](docs/api.md#agent-profiles-implemented-b3), assign durable sessions and confirm or dismiss suggestions. Replacements start unassigned. A move or archive keeps the previous label up to the release time. The workspace export includes profiles and session counts by device and profile. The API returns all matching profiles in one response. Session history uses cursor pagination. The profile pages are planned.

<!-- api-breaking-change-approved: sha256:ad934c227f40ecfc933ad528aa26b1844611f3f5a4f75cde0b9f81e26d37c2cc Only the optional fields profile, releasedAt, suggestion, firstStreamId and assignmentRevision changed inside the monitor response union. The server sends them only with profiles=true. Existing requests and MCP responses keep their original format. -->

### Added

- The [project GitHub page](docs/frontend.md#project-github-page-implemented-u2) shows pull requests, commits, branches and issues. Personal and Team users can link these items to tasks and completed sessions. Task details and the Time page show saved attachments. The Owner can manage the connection from the GitHub page.

- The [Herdr connector](docs/v0.7-herdr.md#durable-connector-mode-implemented-b2-part-2) can keep a run and its links when another agent starts or stops. A matching program name or an attached container `exec` command can prove the run. All container `run` commands use continuous observation. Missing process evidence leaves the accepted run open. Other agents continue to report during both retries and when a different pane closes or moves. A gap clears held statuses. The latest report owner and saved exits survive receipt recovery. If the connector cannot save a confirmed exit, it stops and tells you what to check. A new foreground program needs a new report, even after a pending request. With a shell or Herdr 0.9.5, the run continues until a gap, restart or occupant change. Type `AGREE` to change modes with a saved login. Use `herdr login --durable` to approve the extra fields. Use `herdr status` to check the mode. The connector saves pending requests for recovery. Service installation, removal and shutdown now check the service state.

- The [Herdr server](docs/api.md#durable-agent-sessions-implemented-b2-part-1) can keep one session and its links across streams. Existing logins keep the original stream rules. New device names must contain a visible character. Continuous heartbeats keep durable alerts and the start of Working valid between readings. The first new heartbeat must arrive before the previous coverage expires. A conflicting known state needs a later observation time. Alert pages can continue across a stream change and show the adjacent alerts when a page clears. The account export includes the stored session count for each eligible device.

- The [DevAxis application frame](docs/frontend.md#application-frame-implemented-u1) gives signed-in users a workspace switch, a sidebar and a menu for narrow screens. The sidebar can show only icons. Navigation stays available while a page loads or shows an error.

<!-- api-breaking-change-approved: sha256:e20943bdc1c40e7c515aafbce96835f446532929d68fe20cba325bbc6ea6c1ef The baseline and observation alternatives accept optional session fields. Existing submissions and monitor responses keep their format. Install the server before enabling durable submissions. -->

- The four GitHub lists now include [linked tasks and visible completed sessions](docs/api.md#github-list-items-and-linked-work-implemented-g7). Pull requests and issues include creation and update times. Pull requests also include branch names and a fork flag. Issues include the GitHub author.

- Personal owners can name Herdr devices at enrollment. They can change or clear a name with `PATCH /api/v1/workspaces/{id}/herdr-devices/{deviceId}`.

- The CLI's MCP reader ignores unknown response fields in Herdr monitoring data. Restart each local MCP process with the new CLI.

- Added an optional [systemd user service](docs/herdr-core.md#user-service-implemented-a3) for herdr-core. The owner can install, start, stop, check and remove it with `workspace herdr service`. The service retries temporary failures after one minute. The owner can stop collection even if the unit file changed. The connector also checks fish startup flags and the end of options.

- Added [herdr-core uploads](docs/herdr-core.md#setup-implemented) for enrolled Personal devices. Use `--provider herdr-core` with `login`, `run` and `logout`. Herdr 0.9.5 remains the default.

- Implemented [herdr-core intake](docs/herdr-core.md#server-intake-implemented-a2-part-1) for Personal devices. Version 1 accepts one provider per stream. The monitoring API returns the provider with each reading. Restart local MCP with the current CLI.

<!-- api-breaking-change-approved: sha256:cb4e0cfc40e0540224dd46d4ea004fb02f47001b23140a5151e3c463eac789ec The intake union accepts a second provider. Monitoring adds the provider to readings. Existing Herdr submissions stay valid. Update strict monitoring readers to accept the new field. -->

- Implemented a local read-only [herdr-core adapter](docs/herdr-core.md) and `workspace herdr check --provider herdr-core`. The command shows agent types, states and state change times. It sends nothing and saves nothing.

- Implemented the [CI status](docs/api.md#github-ci-status-implemented-g6d) of up to 20 commits for Personal and Team projects with a saved App connection. It combines GitHub checks and commit statuses. Pull request items include the ID of the last commit.

- Implemented [issue labels and assignees](docs/api.md#github-issue-labels-and-assignees-implemented-g6c) in the issue list for Personal, Team and pilot connections.

- Implemented [commit authors and branch details](docs/api.md#github-commit-authors-and-branch-details-implemented-g6b) for Personal and Team projects. The commit list accepts a branch. Saved App connections can also show the last commit of each branch and its distance to the default branch.

- Implemented [pull request details](docs/api.md#github-pull-request-details-implemented-g6a) for Personal and Team projects. The list accepts a state filter. Saved App connections can also show review decisions and counts.

- Implemented [Team GitHub items](docs/api.md#team-github-items-implemented-g5-part-2). Members can read task links and attachments, change items on assigned tasks and use their own completed sessions. Session PRs can show merge markers.

- Implemented [Team GitHub connections](docs/api.md#team-github-app-connections-implemented-g5-part-1). The Owner confirms sharing. Current Members can read the state and four lists. Transfer stops access.
- Implemented [merge markers](docs/api.md#session-merge-status-implemented-g4-part-2) for completed sessions with saved Personal GitHub App connections. Each eligible workspace records the first merge time.
- Added [webhook access checks](docs/github-merge-webhook.md#personal-app-access-events-implemented-in-the-repository-g4-part-1) for saved Personal GitHub connections. The hourly worker also removes expired GitHub pauses.
- Implemented [task and session links and attachments](docs/api.md#saved-links-and-attachments-implemented-g3-part-2) for saved Personal GitHub App connections. The pilot merge receiver ignores session links from the App.
- Added the [four repository lists](docs/api.md#saved-repository-lists-implemented-g3-part-1) for saved Personal GitHub App connections. The server checks access and applies request limits.
- Added the [Personal GitHub App connection API](docs/api.md#personal-github-app-connections-implemented-g2). Owners can choose a repository, check access and disconnect.
- Implemented [GitHub project connection storage](docs/database.md#github-project-connections-implemented-g1) and a server resolver. The pilot keeps its existing behavior. The production check rejects GitHub connection settings.

- Team Members can use the [task API](docs/api.md#team-task-assignment-implemented-v04) to create tasks, claim unassigned tasks and release their own assignments. The task pages have no new controls.
- Added [optional project sharing](docs/api.md#work-status-and-project-sharing-implemented-in-the-repository) to the Team work status API. Project sharing starts off for all members. The personal export includes the new preference. No page can turn it on yet.
- Added [GitHub attachment storage](docs/github-attachments.md) for tasks and completed timer sessions. The Personal workspace Owner's workspace ZIP includes active issue, branch and commit attachments.
- Added eight session-only [GitHub attachment API operations](docs/api.md#github-attachments-implemented-in-the-repository) for the Personal workspace Owner. Creation and opening verify the target with GitHub. Branches open at the current tip. Web controls remain planned.

<!-- api-breaking-change-approved: sha256:8aa8af57a73f4a27c44a308605e5874a3e50c0e4da353c2d9debb4727eb1d6bf The choose alternative adds sharing for new Team connections. Personal clients omit it as before. No client migration is necessary. -->

### Changed

- The [pull request list](docs/api.md#github-pull-request-details-implemented-g6a) reports `limitReached` after page 50. An unusual review author no longer hides the reviews of the page. The name of a secret GitHub team is not shown.
- Team Members see `owner_changed` only after a change of Team Owner. Automatic checks ignore a workspace timestamp ahead of the database clock.

- Task pull request and completed session lists now read the session without creating preferences. A manual GitHub check uses the latest saved visibility for confirmation.
- If a PostgreSQL or Node.js pull from Docker Hub fails, CI tries ECR Public once with the same tag and digest. CI stops if it cannot verify the local digest.
- CI runs four integration jobs, five E2E jobs, Compose and fast checks in parallel. Documentation-only pull requests run fast checks and keep the final `Verify` result.

### Fixed

- The GitHub page clears private data and reloads when a request reports sign-out or loss of workspace or project access.
- Sidebar hints stay in the window when you scroll or resize it. Long navigation labels wrap in the narrow menu at 200% text size.
- [Sign-out](docs/security.md#sessions-implemented-v003) now checks that the session is no longer active. If the check fails, the browser keeps the cookie so you can try again.

- [Recent observed activity](docs/v0.7-herdr.md#recent-observed-activity-and-attention-implemented-v07-slice-5) now counts the current agent state and long intervals during continuous heartbeat coverage.

### Documentation

- Recorded the [owner checks on 2026-12-22](docs/roadmap.md#owner-checks-on-2026-12-22-implemented) for production access, scheduled backup and restore, and Stripe Checkout in the development sandbox.
- Recorded the [v1.0.0 production deployment](docs/roadmap.md#v100-release-and-production-deployment-implemented), smoke test results and open owner checks.

## [1.0.0] - 2026-12-22

<!-- api-breaking-change-approved: sha256:c5470e28e57f6b330c0ee0c0f30759d85b53402eece56ce36975530ca2b72d14 Document the existing terminal control response, feedback message limit after trim, and task title validation. -->

### Added

- Self-host the web app and PostgreSQL with Docker Compose. A separate service applies database migrations. Use a configured reverse proxy for HTTPS access. The [self-hosting guide](docs/self-hosting.md) includes setup and upgrade procedures. (#41–#43)
- GitHub Actions workflows for manual production deployment and scheduled or manual encrypted backups. The owner runs the separate `.github/scripts/test-production-restore.sh` script locally to verify a backup in an isolated database. Production activation requires owner approval. (#44)
- Download personal data as a ZIP archive. Workspace Owners and Admins can download workspace data. Archives include JSON records and timesheet and invoice CSV exports where applicable. (#46)
- A **Get started** checklist for verified accounts, with next actions for empty lists. Hide the checklist or open it again from **Get started** in **Help & feedback**. (#47)
- Platform admins can search users, grant Free or Pro, revoke grants and review grant history. Settings show the current plan and grant end time. (#53)
- A public Beta notice and a feedback form in **Help & feedback**. Users can review their feedback in Settings and download it in their personal export. Platform admins can review submissions, add notes and change status with an audit record. (#54)
- Optional Stripe test-mode billing with Checkout, a customer portal and subscription-based Pro grants. Settings show the current plan and subscription. Production billing is disabled. (#63, #64)

### Changed

- Recorded more Herdr development checks for scope filtering, agent status and attention alerts, saved links, local MCP reads, observation hooks and device revocation. The [v0.7 closeout](docs/v0.7-closeout.md) lists the results and the remaining development checks. (#40)
- Improved keyboard navigation, control names, focus handling and contrast. CI checks accessibility and the first-load JavaScript budget. The client directory loads one page at a time, and Herdr monitoring uses fewer database reads. (#48)
- Herdr pages show readable UTC times, durations, device labels and grouped history and activity. Saved links show the available agent type. Device revocation requires confirmation, and enrollment in the app and CLI includes a consent statement. (#55)
- Herdr link lookups use an indexed record of accepted agent identities, including observations in history. (#56)
- The API documentation includes report and Herdr operations. CI checks API route and schema coverage and compatibility with the base commit. The [API stability policy](docs/api.md#v1-stability-and-deprecation-policy-implemented) and [maintenance procedure](docs/maintenance.md) describe compatible changes, deprecation, releases and restore checks. (#58, #59)
- The deployment guides describe hosted Vercel and Neon, Docker Compose and local development. The rollback procedure explains the effect of workflow cancellation on database changes and Vercel operations. (#57, #67)
- Updated Better Auth, Next.js, Stripe, Playwright and development dependencies. The project keeps ESLint 9 because the current Next.js lint plugins for imports, React and JSX accessibility do not support ESLint 10. It keeps TypeScript 6 because Next.js and typescript-eslint do not support TypeScript 7 with the current compiler API. The Node.js 24 types match the runtime. (#74, #77)

### Fixed

- Corrected the documented terminal timer control response and project query parameter, the HTTP 400 response for mixed authentication on account and invitation reads, and the task title and Herdr input validation rules. The feedback form counts Unicode code points after it removes leading and trailing whitespace. (#58, #59)
- Herdr connector tests check recovery after offline operation, an in-flight upload, HTTP 503, a connection reset, revocation, local stop, restart and a lost acknowledgment. (#57)
- The production backup workflow installs PostgreSQL 17 tools from the PostgreSQL package repository. (#62)
- The Herdr alert list hides **Newer alerts** on an empty older page when no newer alert remains. (#68)
- Herdr intake rejects duplicate observation IDs in different receipts. A retry of the original receipt remains valid. (#69)
- The deployment guard can search more than one page of CI runs for a successful **Verify** job on the required commit. The deployment guide describes the paging checks. (#70, #72)
- The Herdr connector starts a fresh observation stream after a device clock change and reconciles the current inventory when the baseline time is valid. (#71)
- Herdr monitoring reads, including MCP reads, do not repair account setup, refresh sessions or delete expired sessions. Read-only session checks use the read-only authentication instance even when the caller supplies another instance. (#73, #76)
- Improved the reliability of the onboarding timer and Herdr identity lookup tests, the email verification accessibility test and the webhook ledger check in shallow clones. (#49, #56, #57, #60)
- Accessibility tests now wait for the page title before each Axe scan.

### Security

- New accounts require email verification before sign-in. Existing accounts keep access after the migration. Users can reset their passwords by email. A successful reset revokes existing sessions. (#45)
- The self-hosted web app uses a restricted database login. Database migrations use a separate login. (#42)
- Extended Content Security Policy and HTTP security header coverage. HTTPS sessions use host-prefixed cookies. Users who signed in over HTTPS with the previous cookie name must sign in again after the upgrade. The API checks write origins and limits request bodies. CI checks dependency advisories and changed lines for secrets. (#50)
- The authorization matrix and tests cover API operations, app pages, session principals, workspace roles, machine credentials, project and device access, credential revocation, and signed report retries. Tests check response schemas and the database state after denied writes. (#60, #61, #66)
- Stripe billing verifies webhook signatures, processes events without duplicate grants and rejects live-mode keys. Workspace and platform permissions continue to apply. (#63, #64)
- Production backups now support post-quantum age recipients. Existing X25519 recipients still work. To restore a backup with a post-quantum identity, use age 1.3.0 or later. (#81)
- Updated `mysql2` to 3.27.0 for GHSA-f763-mv98-7rv9. The web app uses PostgreSQL and does not load `mysql2` at runtime.

## [0.6.0] - 2026-12-15 — Billing preparation

### Added

- Personal and Team workspace Owners can download timesheet CSV files for a UTC date range. (#20, #21)
- Workspace Owners can manage clients, assign clients to projects, and set project budgets. (#22, #23)
- Prepare, print, discard and finalize invoices from saved billable time. Record or reverse manual payments and view invoice balances and payment history. (#24, #25)
- The **Development cost report** compares saved time, billable amounts, finalized invoices, net payments and budget usage for a UTC date range. (#26)

The tag also includes the v0.5 outbox, signed report intake, report status sync and owner notifications. All billing preparation slices passed review and CI and ran in development. The [development owner acceptance checklist](docs/v0.6-closeout.md#development-owner-acceptance-planned-owner) remains open.

## [0.5.0] - 2026-12-16 — Events and GitHub merge delivery

### Added

- A transactional outbox with background delivery, retries and idempotent processing. Merged pull requests linked to work sessions update those sessions automatically, without duplicate events.
- Accept signed external reports as workspace bug tasks. Show received reports on projects, synchronize task status and notify workspace Owners when a report creates a bug task. These changes and the initial outbox were also present in v0.6.0.
- Optional Herdr monitoring (v0.7). Enroll or revoke a device in a Personal workspace and approve local collection. View agent status, device freshness and recent history. Link agents to projects, tasks and completed work sessions. View observed activity summaries and private attention alerts. Use the local read-only MCP tools and opt-in observation hooks. (#27–#31, #36)

### Fixed

- The GitHub webhook receiver verifies signatures before database access, keeps fixed response shapes and tolerates a database cold start within the function time limit. The outbox worker retries a database connection failure. (#33–#35)

The v0.5.0 tag is a descendant of v0.6.0 and also includes the initial v0.7 Herdr implementation. The development check on 2026-12-16 confirmed that the receiver accepted a redelivered merge event and a manual outbox run delivered it. A merge without a linked session was ignored. [Scheduled delivery evidence](docs/v0.5-outbox.md#scheduled-delivery-evidence-planned-owner) remains open.

## [0.4.0] - 2026-12-15 — Teams

### Added

- Create Team workspaces. Owners can view the member roster, create and revoke invitations, remove Members and transfer ownership. To invite a member, the Owner enters the email address of an existing verified account. The invitee accepts in the app under **Team invitations**. The app does not send an invitation email. Members can leave a Team.
- Team Owners can manage shared projects and tasks, assign tasks and access Team financial data. Team Members can read projects and tasks and change only the status of their assigned active tasks. View task totals by status for active projects.
- Each Team member can run a project timer. If a member leaves or the Owner removes the member, the app closes their timer and saves the worked time as non-billable time.
- Members can opt in to share work status and online presence with current members of their Team.
- Account email verification uses the Resend transport. Verification fails with HTTP 503 if no transport is configured.

All slices ran in development. Owner acceptance remains open for delivery of a verification email to a real inbox and a complete Team invitation.

## [0.3.0] - 2026-12-12 — GitHub integration

### Added

- Connect a project in the configured Personal workspace to the selected GitHub repository. View open pull requests, branches, default-branch commits, and issues on request.
- Select pull requests for tasks and completed timer sessions. The GitHub webhook updates the merge state on linked sessions.
- Verified the development webhook end to end for [PR #1](https://github.com/AtanasRaev/developer-workspace/pull/1). The linked 13-second session showed **Merged**. GitHub App **Recent Deliveries** status and delivery latency remain unverified.
- The relay accepted v0.3 on the owner's behalf. The [acceptance evidence](docs/github-repository-pilot.md#v03-acceptance-evidence-implemented) records the live checks and the remaining link limits.

## [0.2.0] - 2026-12-12 — CLI, API tokens and agent skills

### Added

- Added explicit project setup, terminal timer controls, project task reads, Linux keyring login and logout, and a guided Codex timer skill. The owner accepted the local Linux workflow.
- Verified hosted CLI setup and timer status at the stable development URL with a scoped **Read and start** bearer token. An unauthenticated workspace API request returned HTTP 401. The generated deployment URL challenged anonymous requests. A separate Preview deployment check remains unverified.

## [0.1.0] - 2026-12-09 — Personal workspace

### Added

- Manage Personal workspace projects, hourly-rate history and tasks.
- Record and correct manual time entries. Start, pause, resume and stop project timers.
- View weekly summaries, the calendar, billable hours, estimated earnings and the monthly Personal workspace dashboard.
- Add manual repository and pull-request links.

The published release records owner approval for daily use and release of all eight slices. The [roadmap](docs/roadmap.md#v01--personal-workspace-implemented) still lists full Personal workspace daily-use acceptance as open.

## [0.0.7] - 2026-12-01 — Deployment and documentation

### Fixed after the first hosted deployment

- Resolve the generated deployment URL and stable origin through the Vercel API with a project-scoped token. Vercel CLI 65.16.0 `inspect` requests account identity and fails with this token even when upload succeeds. The check requires matching READY deployment IDs from the expected project and keeps API responses out of logs.

### Added

- CI workflow `.github/workflows/ci.yml` (job `Verify`): frozen install, lint, typecheck, format check, migration check for pull requests, migrations on a new PostgreSQL service container, unit, integration and E2E tests, and a build without secrets.
- Deploy workflow `.github/workflows/deploy-dev.yml`: a manual run on `main` (refer to "Changed" below), one deployment at a time, migration compatibility check, `prisma migrate deploy` on Neon `development`, Vercel `pull` / `build` / `deploy --prebuilt --prod`, smoke tests through Vercel Deployment Protection.
- Migration compatibility check `apps/web/scripts/check-migrations.ts` (`pnpm --filter @devws/web db:check-migrations`) with unit tests. It stops new migrations with `DROP`, `RENAME` or `ALTER ... TYPE` without the `-- expand-contract-approved` marker, and changed applied migrations.
- `apps/web/vercel.json` (Git deployments off, Next.js, frozen install) and `engines.node: 24.x` in `apps/web/package.json`.
- Documentation: `docs/deployment.md`, `docs/architecture.md`, `docs/vision.md`, `docs/roadmap.md`, this changelog.

### Changed

- `tests/e2e/no-javascript.spec.ts` checks all response headers for the credentials and fails after 15 seconds with a clear message when a form does not send a native `POST`.
- `tests/e2e/support/start-server.ts` prints the path of the server output file when `next start` stops with an error.
- `docs/security.md`: Next.js keeps the body of a native form `POST` in memory (up to 10 MB) for the proxy. A larger body gives one warning line without form values.
- `docs/testing.md`: recovery steps for "Process from config.webServer was not able to start" and the CI test run.

### Fixed (review of the first v0.0.7 commit)

- CI checked out one commit for pull requests (`fetch-depth` expression with a falsy `0`), so the migration check failed on each pull request. CI now uses `fetch-depth: 0`. A unit test guards `ci.yml`.
- CI concurrency on `main` could cancel a waiting run. Each commit on `main` now has its own group.
- The migration check accepts the approval marker only as a real `--` line comment, not in strings, block comments, dollar-quoted bodies or identifiers.
- The deploy workflow hides Vercel URLs, IDs and the team scope from the public logs (`.github/scripts/vercel-cli.sh`, masks, fixed messages).

### Changed (owner decision: private repository on GitHub Free)

- The deploy workflow is manual only (`workflow_dispatch`), without a GitHub environment, with repository secrets. It refuses a run that is not on `main`, a commit that is not the tip of `main` (checked at the start, before the migration and before the deployment) and a commit without a successful CI `Verify` run on a push to `main` (`apps/web/scripts/deploy-guard.ts`, with unit tests).
- Review before merge is a documented procedure (no branch protection): milestone branch, independent review, green `Verify` on the branch head, fast-forward merge, no force push to `main`. Definition of done items 8 to 10 are changed to match.
- CI runs the migration check for pushes too (base: the merge base with `origin/main`, or the previous tip of `main`).
- The migration check ends a `--` comment at `\r` (as PostgreSQL does) and ignores a UTF-8 byte order mark.

## [0.0.6] - 2026-12-01 — Testing and security

### Added

- Vitest unit and integration tests for the v0.0.6 test plan, Playwright E2E tests (sign-up, overview, sign-out, sign-in, CSP, layout), the fresh-migration test.
- A safe native form submission: `method="post"` to the page itself and a `<noscript>` notice, so that credentials never go into a URL without JavaScript.

## [0.0.5] - 2026-12-01 — Frontend foundation

### Added

- Sign-up, sign-in, the signed-in overview (`/app`), the landing page, loading, error and 404 pages.
- Proxy with a nonce-based Content Security Policy and an optimistic session check for `/app`. Security headers on all responses.
- Page sessions without refresh (`getPageSession`, `requirePageSession`) and a session keep-alive request.
- Fixed form error messages for Better Auth errors.

### Fixed

- CSP on all pages and on `next/link` prefetch requests, no `'strict-dynamic'`, server component errors logged as name and code only, accessibility fixes.

## [0.0.4] - 2026-12-01 — Workspace authorization and API foundation

### Added

- `@devws/contracts` with Zod schemas, error codes and the OpenAPI 3.1 document.
- `/api/v1` handler with request IDs, envelopes, validation, cursor pagination, readiness check and pino logs.
- `requireAuth` with repair of an incomplete personal setup, `requireWorkspaceMember`, `requireWorkspaceRole`.
- Routes `/api/v1/health`, `/ready`, `/me`, `/workspaces`, `/workspaces/{id}`, `/openapi.json`, and error envelopes for unknown paths and wrong methods.

## [0.0.3] - 2026-11-30 — Authentication

### Added

- Better Auth 1.7.25 with email and password, restricted registration (allowlist), database sessions and database rate limits.
- Better Auth tables (migration `20261130200000_auth`), personal workspace bootstrap.
- Validation of the authentication variables, a trusted-proxy setting for the client IP, fixed log messages.

### Security

- Only the necessary Better Auth endpoints are enabled. Unknown authentication paths are rejected before Better Auth.

## [0.0.2] - 2026-11-30 — Database foundation

### Added

- Prisma 7 with `@prisma/adapter-pg`, the first migration `20261130170000_init` (users, preferences, workspaces, memberships, manual constraints).
- Neon branches `development` and `test`, and the test database guard for tests and `DB_TARGET=test`.

### Security

- Separate test database credentials, `sslmode=verify-full`, a guard against ambiguous database URLs.

## [0.0.1] - 2026-11-30 — Repository and toolchain

### Added

- pnpm monorepo, Next.js 16, React 19, TypeScript, Tailwind CSS 4, ESLint, Prettier, AGPL-3.0 license, exact dependency versions.

[Unreleased]: https://github.com/AtanasRaev/developer-workspace/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.5.0...v1.0.0
[0.6.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.4.0...v0.6.0
[0.5.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.6.0...v0.5.0
[0.4.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/AtanasRaev/developer-workspace/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/AtanasRaev/developer-workspace/releases/tag/v0.1.0
