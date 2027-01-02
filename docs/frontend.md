# Frontend

This document describes the web user interface of `apps/web`. The security rules for the pages (Content Security Policy, page sessions, browser authentication client) are in [docs/security.md](security.md).

## Appearance (Implemented, P4b)

The root layout reads the appearance cookie for the initial HTML response. It sets `data-theme` on `<html>` only for `light` or `dark`. If the cookie is missing or has a different value, the page uses the system setting. The layout and proxy make no database request for appearance. The browser needs no script or inline style to select the theme. Printed invoices always use light colors.

In **Settings**, open **Preferences**. Select **System** (default), **Light** or **Dark**. The page uses the [preferences API](api.md#time-zone-currency-and-appearance-implemented-f1-and-p4b) to save the choice. The page applies the saved theme immediately. Sign-out keeps the theme. Another device with an active session gets the saved choice at the next sign-in.

## Pages (Implemented, v0.0.5)

| Path         | File                                    | Access          | Content                                                                                    |
| ------------ | --------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `/`          | `src/app/page.tsx`                      | All             | DevAxis, the guide and the beta notice. Sign in, create an account or go to the app.       |
| `/sign-up`   | `src/app/sign-up/page.tsx`              | All             | Registration form for your name and email address. With a valid session: a link to `/app`. |
| `/sign-in`   | `src/app/sign-in/page.tsx`              | All             | Sign-in form (email, password). With a valid session: a link to `/app`.                    |
| `/app`       | `src/app/(app)/app/(overview)/page.tsx` | Signed-in users | Personal workspace Overview, timer, time, earnings, projects and AI agents                 |
| `/app/tasks` | `src/app/(app)/app/tasks/page.tsx`      | Signed-in users | Search tasks across projects.                                                              |
| Unknown      | `src/app/not-found.tsx`                 | All             | "Page not found" (`404`) and a link to `/`                                                 |

- The layout for `/app` (`src/app/(app)/app/layout.tsx`) checks the session on the server. Without a valid session, it redirects to `/sign-in`. The admin layout checks platform access.
- The overview, tasks, workspace, settings, Teams and admin layouts show the application frame. The app pages show a loading message. The server sends the admin content in the first response so that you can read it without JavaScript. Each segment has a page error and a page for missing records. The frame stays available in each state. A frame error shows **Try again**, **Overview** and **Sign out**. Error pages do not show internal error details.

### Public pages and account mail (Implemented)

The start page, account forms, [guide](getting-started.md) and beta notice use `AuthPage`. Each page has one heading. The DevAxis logo links to the start page from each other page. The pages use the same controls and appearance as the app. A valid session replaces the sign-in and registration forms with **Go to app**.

- Open `/sign-up` to register. On `/check-your-email`, you can request a new verification link. Open the latest link within 24 hours. On `/verify-email`, set your name and password.
- Open `/forgot-password` to request a reset link. Open the latest link within 30 minutes. On `/reset-password`, set a new password.
- Each email gives the time limit. Ignore the email if you did not request it. A new link replaces the previous link for the same operation. Use each link only once. See [Account security](security.md) for the controls on these links.
- Open `/getting-started` for the first steps. On **Time**, select the project in **Timer project** under **Your timer**. Select **Start timer**. After at least one second, select **Stop** to save the entry. Use the plain text link for the full guide. Open `/beta` for information about feedback.

### Account checks and browser history (Implemented)

The app and admin layouts use one `AccountMarker` per document. The guard adds no request on open or during an idle minute. On Settings, the number of automatic `GET /api/v1/me` requests on open, in an idle minute and on return was 1, 0 and 0. It is now 1, 0 and 1. The frame shares the return request with automatic page checks. A focus event and a visibility event in the same frame use one request. A session message also starts a check. The check leaves the page and focus in place. If the account changes, the frame removes its content and loads a new document.

If the latest check for a session message returns `401`, the guard sends `SESSION_EXPIRED` immediately. The window does not need focus. A network failure or a server error does not cause sign-out.

If a view stays open after sign-out, the frame removes the account details, navigation, menus and badges. The same rule applies if the view detects expiry itself. **Security** keeps the results of your requests. **Tasks** can keep a draft or the result of a request. Focus moves to the notice. You can copy the text and select **Sign in**. Other views usually open **Sign in**.

The frame removes **Send feedback** and any unsent message. If the server refused the message after a Security change, the control and dialog stay available for recovery. The dialog checks the account before it shows the message. After a successful retry, focus moves to **Feedback sent.** When you close the dialog, the frame removes **Send feedback**. Focus returns to the session notice.

Links between signed-in pages that can have a draft load a new document. This lets the browser ask before you leave with unsaved changes. The same check applies to Back and Forward.

If a route uses the router cache, Back and Forward can restore a page in the same document. The session, time entry, task, invoice and print pages then check the account and workspace role. The session, time entry and task pages also check the project archive status. The previous content stays visible during the check and if the connection fails. If access changes, the frame removes its content and reloads the page. The server checks your current rights. If the router needs a server response, the guard discards a response for a different account.

When the server refuses access or cannot find the page, the tab title changes to **Page not found · DevAxis**. The top bar shows **Page not found** if the page has a top bar. The requested title can appear until the server reports the refusal.

When the browser restores a document from its cache, the frame hides the content until the account check finishes. This costs one request and the time for the server to answer. For the same account, the frame shows the saved page. Focus returns to the previous control if it is still available. Pages that require a reload still reload. If you cancel the reload in Project Settings, you can continue to edit the page. A different account or a signed-out session causes a new document load. If the server does not answer within 15 seconds, the network is offline or the check fails, the page shows **Could not check the account.** Focus moves to **Try again**. Select this button to repeat the check. The private content stays hidden until the check succeeds.

The Team creation key uses a digest of the account ID and Team name. Team results and project change notices use the account ID. Sharing preferences and activity use a channel for the account and workspace. Member search text stays in memory. The address can contain filter values and record IDs. The browser controls its own list of previous addresses.

## Project GitHub page (Implemented, U2)

Open a project. Select **GitHub** in the project header. The project shows the saved repository name and connection state. For manual links, open **Settings**. Go to **Repository links**.

The route is `/app/workspaces/{workspaceId}/projects/{projectId}/github`. The server checks access to the project. The browser reads the connection and loads only the selected list. The URL keeps the view, page number, pull request state and commit branch. Invalid values use the defaults. **Previous** and **Next** read a new page. On page 1, select **Reload** to read the list again. On a later page, select **Back to first page** to return to page 1. After an error, select **Retry** to read the same page. Changes on GitHub can move items between pages. Search, sort and the work filter apply to the current page only.

| View          | Operation                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------- |
| Pull requests | Select open, closed or all. Closed results can include merged pull requests.                        |
| Commits       | Enter a branch name or use the default branch.                                                      |
| Branches      | Compare each branch with the default branch. Select a branch to open its commits.                   |
| Issues        | Check the author, assignees and labels. A page can be empty after the server removes pull requests. |

Select an item to see its details. The panel uses the data from the list. GitHub links open in a new tab without a referrer. For a saved App connection, the page requests CI status for up to 20 different commits after the list loads. The pilot has no CI data. If the CI request fails, the list stays available unless the server reports an archive, loss of project or workspace access, or sign-out. A list failure clears the rows. If access or the connection changes, the page reads the connection again. The page does not poll GitHub.

**A to Z** sorts issues and pull requests by title. The number sets the order for equal titles. The page keeps emoji together in titles, labels, user names, task names and commit subjects.

In a branch name, the page shows an escape for each invisible character. This includes format characters, variation selectors, joiners and tags in emoji. For example, `\u{200D}` identifies a zero width joiner. The page shows a literal backslash as two backslashes. The same rules apply to saved branches and the Git context of a session. You can search for the original branch name or the name on the screen. Requests use the original name.

Only the Owner can manage the connection. **Connect GitHub** starts authorization in the same tab. On return, the page reads the current flow and removes the return parameter. For a Team, the Owner must confirm the sharing text for the selected repository. A different selection clears the confirmation. **Change repository** requires a confirmed disconnect first. Tasks, sessions and links stay in the project. After a transfer, the new Owner must reconnect. The [Personal pilot](github-repository-pilot.md) also supports **Review repository**.

Select **Link work** or **Manage links**. The dialog loads one page of tasks. Select **Completed sessions** to load the first page of sessions. A Member can change links on assigned tasks and on sessions that the Member started. Only open pull requests accept new links. Each session can have one pull request.

When you add or remove a link, the dialog shows **Saving…**. Wait for the result. You cannot close the dialog during this time. If the server does not confirm the change within 15 seconds, the dialog shows **Not confirmed**. Select **Retry** to send the same request with the same ID. Select **Close** to check the list again. After a confirmed change or conflict, close the dialog to read the current list. If the connection changed, the page also checks the connection.

If the server reports an archived project, the page removes the list immediately. If you have not started a change, the dialog closes. During a change, the dialog stays open until you close the result or the **Not confirmed** message. **Retry** is unavailable. When the dialog closes, focus moves to **GitHub App repository**. The page does not read the list again. The Owner can still select **Disconnect**.

If any GitHub page request reports loss of workspace or project access, the page immediately clears the application frame. It closes all dialogs and cancels pending requests. Focus moves to **Checking access…**. If the server reports sign-out, focus moves to **You are signed out. Sign in again.** The browser reloads the document. You see **Page not found** or the sign-in page. Back and Forward cannot restore the old GitHub data.

A missing task, session, link or pull request affects only that operation. Loss of GitHub repository access does not end your DevAxis session.

If you leave the page during a change, the server can still complete the request. The browser does not keep the request for a retry. Check the list when you return.

Task details and the Time page show [saved attachments](github-attachments.md#slice-3--web-controls-implemented-u2). Use **Link work on GitHub page** to add a link. If the page cannot verify that you can add the same link again, it asks you to confirm removal. The Time page cannot verify that a saved pull request is still open.

## My teams and Team management (Implemented)

Open **Team** in the Personal sidebar. **My teams** at `/app/teams` lists all your Teams and your role in each one. Select **Switch to team** to open **Members**.

To create a Team, enter a name in **Team workspace name**. Select **Create team workspace**. You become the Owner. Sharing starts off. Your Personal workspace stays separate. If the reply is lost, the app checks your Teams for the creation key. **Retry creation** uses the same key. To end the attempt, select **Cancel** and confirm. The app deletes the key. You can then create another Team with the same name.

- If the app saves the key in session storage, you can retry after a reload or Back in the same tab. Enter the same name. If the Team already exists from that attempt, the app opens it and tells you.
- If the app cannot save the key, stay on the page and select **Retry creation**. If you leave, check **My teams** before you create the Team again. The Team can open without a confirmation message.

Open **Management** in a Team to check your role. The Owner can open **Members** and **Invitations** from this page. The old `/app/workspaces/{workspaceId}/members` address opens **Members** for the Owner only.

- To rename a Team, select **Rename Team**. The dialog reads the current name. If a later check finds a different name, the dialog shows it and keeps your input. The last save sets the name. If the reply is lost, check the name that the app reads from the server.
- To transfer ownership, select **Transfer ownership**. Select a Member. You can also start the transfer in **Member details**. Check the name and the changes to financial access and GitHub connections. Select **Confirm transfer**. You become a Member. You keep access to your own sessions.
- To remove a Member, open **Member details**. Select **Remove member**. Check the name and select **Confirm removal**.
- To leave as a Member, select **Leave Team** in **Management**. Select **Confirm leave**. An Owner must transfer ownership first.

The confirmation opens immediately. If you start from **Member details**, the confirmation replaces the panel. Wait for the app to check the current members. To stop the check, select **Cancel** or press Escape.

The dialog shows changes to names when the page reads them. If a Member leaves or the membership changes, the app clears the selection when it detects the change. For a transfer from **Management**, select a current Member. For a transfer or removal from **Member details**, close the dialog and check the member list.

If the page detects a change to your role before it sends a rename, transfer, removal or departure request, it closes the dialog and tells you to check the current details. If the app already sent the request, it waits for the reply. The page shows the result. A successful transfer or removal names the person. Opening **Member details** or starting another action clears the result.

Removal and departure end access immediately. The app closes any unfinished timer and saves the time as non-billable. Recorded sessions stay with the Team. Rejoining does not restore the timer, open task assignments or sharing settings.

## Team members and sharing (Implemented)

Open **Team** in a Team workspace. All current members can open **Members** and **Sharing**. The old work status and presence addresses open **Sharing** after the same access check.

**Members** shows up to 100 names and roles. Use **Next page** or **First page** to change pages. Name search and the role, project and work status filters apply to the loaded page. The address keeps the filters. Reload clears the search text.

Select a name to open **Member details**. The panel shows shared information and up to 50 assigned tasks in this Team. Open tasks come first. When you return to the tab, the panel reads the assignments again. It keeps the list until the new list or an error message arrives. Select **View all assigned tasks** to keep the Team and assignee filters on **Tasks**. Assignments do not identify the work in progress.

The list, panel and preview use the same member overview. A dash means that the field has no value to show. A visible page checks every four seconds. It clears live values after five seconds or if the check fails. The page stops these checks while hidden. When you return, the work status and project filters pause until the page gets live values. These filters also pause if a check fails. The name and role filters stay active.

On **Sharing**, each switch saves separately for this Team. All switches start off. Check **How you appear to teammates** to see your own overview entry.

- **Share online presence** shows a green dot for five minutes after activity.
- **Share working or paused status** shows the state of a Team timer. If you turn this off, the app also turns off project sharing.
- **Share active project** adds the project to the shared work status.
- **Share last-active range** shows a time range. Confirm the change to turn this off and delete the stored value.

The confirmation dialog closes if this tab reads that last active is off, detects a new membership version or cannot verify the settings. This includes checks before an activity signal and membership changes after a role update. Focus returns to the switch or, if the switch is unavailable, to the preferences panel. If someone stops and restarts sharing elsewhere between checks, the dialog stays open. Confirmation then deletes the current value.

When online presence or last active is on, a visible Team page with focus can send an activity signal. Opening the page, pressing a key or pointer button, using the scroll wheel or turning on either switch in this tab counts as activity. The page checks both settings before each signal. A server refresh can change the role or settings without sending a signal. The page sends at most one signal every five seconds. Personal pages and idle tabs send no signals.

## Team invitations (Implemented, v0.4)

- As the Owner, open **Invitations** in a Team. Select **Invite member**. Enter the verified email address of an existing account. The app sends no invitation email. If the reply is lost, check the list of pending invitations. The app does not send the request again.
- To revoke an invitation, select **Revoke invitation**. Check the address and select **Confirm revocation**. Each list shows expiry in your saved time zone.
- Open **Team invitations** from the workspace menu or **Incoming invitations** in **Teams**. The old `/app/invitations` address opens `/app/teams/invitations`.
- If necessary, select **Send verification code**. Enter the code from your mailbox. Select **Verify email**. Use the code within 15 minutes. A new code replaces the previous code. If you lose the reply, select **Verify email** again with the same code. If the server already verified the code, the inbox opens even after the time limit.
- Select **Accept invitation** within 7 days to open **Members**. You join as a Member with sharing off. A Team role gives no access to another person's Personal workspace.
- For local tests, use [local mail capture](self-hosting.md#capture-mail-without-network-access-implemented-v08).
- To use Resend in the `devws-development` Vercel project, verify the sender domain in Resend. Set `EMAIL_VERIFICATION_TRANSPORT=resend` and `EMAIL_VERIFICATION_FROM=verification@auth.example.com` on the Production target. Replace the example with one email address on the verified domain. Set `RESEND_API_KEY` as a Secret with a domain-restricted Sending access key (`re_…`). [Resend verified domains](https://resend.com/docs/dashboard/domains/introduction) · [Resend API keys](https://resend.com/changelog/new-api-key-permissions)
- Incomplete Resend settings give a `503` before the app creates a code. The app does not log the key, the code, or the recipient address. Resend receives the code and recipient address to deliver the message.

## Projects and hourly-rate history (Implemented, v0.1 first slice)

- Open **Projects** in a Personal or Team workspace. **Active** and **Archived** show the number of matches. The first page shows the most recently updated projects first.
- Select **Grid** or **List**. Use the sort menu to change the order. The first page, tabs and sort links work without JavaScript.
- Enter 2 to 100 characters of a project name or repository name. The browser sends the text in the search request body. Select **Show more** for the next page. If the number of different projects on the last page and all previous pages does not match the total, the list starts again at the first page. The next action clears the list change notice. The repository status comes from the saved connection.
- Owners can select **Today**, **This week**, **This month** or **All time** for tracked time. Only completed sessions count. The budget always covers the life of the project. Only saved prices in the budget currency count toward usage. The page shows unpriced time and amounts in other currencies separately. If a report fails or exceeds its project limit, the page shows **Unavailable** for that report. If the session ends, the page opens sign-in. If access ends, the page checks workspace access again.
- To create a project as the Owner, select **New project** on **Active**. Enter a name. Select an icon and color if necessary. Select **Create project**. The list shows **Project created.** and a link to **Open project**. If the server does not confirm the icon or color, check the message above the list. Use **Edit project** to set them again. The next action clears the message.
- Use the actions menu to edit, archive or restore a project. Check the repository and full project ID in the dialog. Finish all running and paused timers before you archive a project. If you cannot confirm a change, select **Reload projects**. Check the result before you try again.
- After you send a change, the list reloads when the dialog closes. This includes **Cancel** and Escape after a refusal. If creation succeeds, the result is unknown, or the server reports a duplicate request, the list opens on **Active** in **Recently updated** order with an empty search field. If the result is unknown, check the first project before you create another one. A retry in the open dialog uses the same creation key.
- Back and Forward restore the controls from the address. When you return to Projects, the page reads the rows and both totals again. A server refresh starts a new read with the current controls and search text.
- The two totals come from separate requests. If a project moves between the requests, the totals can disagree until the next read.
- The browser has 30 seconds to get the search results. If the search times out, select **Try again**. Each report has a separate 30-second limit. The rows and the other reports stay visible if one report fails.
- The server prepares the first page. For later pages the browser requests shared status for a Team. For Owners it also requests figures for the projects on the page and the workspace budget report. If a report or change shows that you lost access, the app clears the workspace and checks access again.
- Select a project to open **Overview**. The project header shows the mark, name, status, workspace and saved GitHub repository status. Only the Owner sees the client. Each active project has a timer on **Overview**. When you return to **Overview**, **GitHub** or **Reports**, the app checks your account and workspace role. Each return starts a new check. The app also checks each minute while the page is visible. A role change reloads the page.
- **GitHub**, **Reports**, **Settings** and **All entries** keep the project header. **Reports** lists received reports and links to tasks. Only the Owner can open **Settings** and **All entries**.
- **Tasks** opens the project in **Personal**, **Team** or **Archived**. **Time** opens **Sessions** for the project. For the Owner, **Finances** opens the financial overview for this project. In a Personal workspace, **AI agents** opens the project history.
- In project **Settings**, select **Edit project** to change the name, icon or color. Save the client, rate and budget separately. A save keeps changes in the other fields. If the server does not confirm a change, check the saved values before you try again. You can type in other fields during a save. Wait for the result before you start another change. An automatic check keeps the controls available. If you start a change, Settings cancels the automatic check and checks again before it saves. To remove a repository link, check the URL in the dialog and select **Confirm remove**.
- In **Projects** and project **Settings**, **Edit project** sends only the fields you change. The other fields show the latest saved values. Spaces at the start or end of the name do not count as a change.
- In **Settings**, **Saved now** shows the current value beside an edit if the saved value changed since you started that edit. This also applies to the client, rate and budget. You can continue to type. Settings compares amounts in the same currency by value. For example, 250 and 250.00 are equal. You can keep the text you typed. If another tab saved the same value, Settings skips that field and saves the other changes. If no changes remain, Settings shows **No changes to save.** If the check finds a different new value for an edited field, it stops the save. Check the value before you save again. A change to a different field does not stop the save.
- After a save, the header and the list show the confirmed change. Settings reads the current values together. If this read fails, select **Try again**. This reads the values without sending the change again. You can continue to edit or save while Settings reads the values. Archive and restore reload the project and discard drafts. If the browser loads an error page, the next successful load can show the saved state without the result message.
- **Settings** shows the current hourly rate and its history. Each history entry shows the amount and currency. The effective time appears in UTC when Settings receives the history. The latest entry is first. For the Owner, bookmarks to earlier rates and to project settings sections open the same places in **Settings**. If the section arrives late on a new visit, Settings scrolls to it when the controls become active. Back, Forward and reload leave the position to the browser. Settings skips the scroll if the page is below the top.
- The Owner can change a project name, set a rate, or archive a project. A change to the amount or currency adds a history entry. The rate history stays available after archive.
- To restore a Personal or Team project, open **Archived** as the Owner. Select **Restore project** in the actions menu. This revokes active CLI tokens for the project. Issue new terminal tokens if necessary.
- To discard the draft after a conflict in the project list, select **Reload projects**. If a create request conflicts after a retry, select **Reload projects** to see the result.
- The browser sends project writes as JSON to `/api/v1`. Enable JavaScript to create or change a project. A direct POST to the page cannot change project or rate data.

The server renders the initial project header and rate history. Settings keeps the saved values together and reads updates through the API. The project pages share the account and role check. The Tasks dialog checks the project before it selects a destination. The JavaScript budget for **Settings** includes the project dialog, access checks, field comparisons and updates to the header, rate history, repository links and terminal tokens. Settings loads the shared fields. Projects and Personal Overview load the project creation dialog. The task list redirect needs no task editor. Overview shares the timer, task table and dialog, calendar calculations, GitHub list checks, agent labels and budget bar. The JavaScript budget includes these components and the code for independent updates. The build also changes the shared JavaScript files for Team and finance pages. The budget includes those files and keeps the same margin.

## Tasks across projects (Implemented)

Open **Tasks** below **Overview**. **My tasks** shows your active Personal tasks and the active Team tasks assigned to you. Select **Personal**, **Team** or **All tasks** to change the scope. If you have more than one Team, select a Team name. **Archived** includes tasks in archived projects across your workspaces. If you select a Team, **Archived** shows only tasks in that Team. The other tabs exclude archived tasks.

- Select a title or a card to open the task in its project.
- Select **New task**. Select a workspace and an active project. Enter a title of up to 200 characters. Select the type, priority and status. You can also enter a description. Personal tasks are private. All members of the Team can see new Team tasks. These tasks start unassigned.
- On first use, the page shows **Loading…** while it gets the dialog for **New task** or **Assign task**. If the download fails, select **Try again**.
- After creation, select **Open task** to see the task even if the filters hide it.
- If the app cannot confirm creation, it locks the fields. **Try again** sends the same workspace, project, entries and creation key. Only a confirmation gives the message **Task created.** A refusal or a conflict cannot tell you if the first request created the task. The fields stay locked.
- Check the list before you create another task. **Start a new task** lets you edit the entries in the open dialog. The next request uses a new key.
- **Cancel** and Escape ask for confirmation if the task fields changed. If you confirm, the dialog discards the entries and the key. If the result is still unknown, the page tells you to check the list. **New task** always opens with an empty title and description.
- If names are the same, check the project creation date in UTC or the Team role. For equal dates, equal roles or equal Team names, compare the last characters of the IDs. If a Team has the name **Personal**, only the Team label includes part of its ID.
- Use the task menu to change the status of a Personal task. On a Team, the Owner and the assigned Member can change the status. You can also drag a card to another column. The card stays in its column while the app shows **Saving…**.
- Select **Take task** for an unassigned Team task. Select **Give back** to remove your assignment. The Owner can use **Assign task** to change the assignment.
- In **List** or **Board**, the Owner can select **Archive** from the task menu. To reverse this change, open **Archived** and select **Restore**. Tasks in archived projects have no menu.
- Each write has one 30-second limit. The app shows the saved value or the reason for a refusal. If an assignment fails, the app can check whether the person is still a Team member. The app never sends a write again automatically.
- A link in the task area that loads a page in the same tab waits for confirmation of the write. A refusal or an unknown result cancels the link. A different link in the same tab, **Back** or **Forward** also cancels it. The side menu works immediately. A link to another tab or window does not cancel the waiting link.
- When you stay on **Tasks** and still have access, the app clears the results and counts after a write. It reads the list or all three columns again. A new search cancels a card drag.
- Enter 2 to 100 characters in **Search by title**. The browser sends the text in the search request body. The text stays out of the address and page title. Reload clears the text.
- Filter by type or priority. In **Personal** and **Team**, you can select an active project. In **Archived**, you can also select a project with the label **(archived)**. When you change tabs, select the project again. In **Team**, select **Me**, **Unassigned** or another current member.
- **List** also has a status filter and status sort. The count on the selected tab includes all statuses. **Board** has one column for each status. Each column has a separate count and a separate search.
- Select a filter chip to remove one filter. **Clear filters** also clears the search text. The address keeps the tab, Team, view, sort and filters. Back and Forward restore these choices.
- If a Team link names you as the assignee, **Tasks** selects **Me**. This also applies when you use **Back** or **Forward**.
- If the assignee in a saved address is missing from the Team list, **Tasks** omits the assignee filter. A message tells you this until you select another filter. The message gives no name or reason.
- If the server cannot get the project or member choices, select **Try again**. The server checks the filters in the current address again. The view and sort links keep only unchecked IDs and your current selections. A filter that you remove stays out of the address. A change of tab or Team removes them. The page shows and uses only filters that the server verified.
- The server sends the first 20 results for the list or for each column. Select **Show more** to get the next page of that list or column. If the final count changes, the list or the full Board starts again at the first page.
- If a column search fails, the other columns stay available. **Try again** reads all three columns from the beginning. The tab shows no total until all three searches succeed.
- If two columns return the same task or different counts by status, the Board reads all three columns again once. If the conflict continues, the Board shows only the newer revision. The tab shows no total.
- Each browser search also gets all pages of your workspace list. The requests start together and have one 30-second limit. Board searches that start together share one workspace check. If the check fails, the search fails. Select **Try again**.
- The browser checks workspace IDs, types and roles against the list from the server before it shows new results. A name change alone has no effect on this check. If a membership or role changes, access is lost or the session ends, the app clears the workspace data.
- If access changes, the panel can recover the text in the open dialog and any result that the page has not yet shown. For example, after **Task created.**, the panel cannot show the saved text or the confirmation again. This applies even while the list loads. The app keeps the draft only in memory.
- The panel hides the text while it checks your account. It repeats the check each time you return to the tab. You can copy the text if you have the same account or you are signed out. If the check fails, select **Try again**. If a different account is signed in, the panel discards the text. Only the heading and **Reload page** remain.
- The panel stays open if another request fails or the session ends again. A pending result appears in the same panel. For archive and restore, the panel shows the same confirmation as the task menu. Copy your text and read the result. Select **Reload page** to leave the panel.
- Without text or a pending result, the app does not show the panel. It can reload once per history entry. If the session check shows that you are signed out, the app opens the sign-in page.

## Task details (Implemented)

Open a task from its title, card or **Open task** link. You can copy the page address or open it in a new tab. **Back to tasks** selects the same project and keeps the Team for a Team task. If the task or its project is archived, the link opens **Archived**.

The page shows the task, its project and who can see it. Creation and update times use UTC. On a Team task you can see the assignee and previous assignees on completed work. The page also shows pull requests and saved GitHub attachments.

- The Owner can change the title, description, type, priority and status in **Edit task**. **Save task** sends the revision and only the fields that changed. **Cancel** asks before it discards changed entries, including after a refusal. Save or cancel your edits before you select **Archive task**.
- If the server refuses a change or the result is unknown, the fields keep your entries. The app waits up to 30 seconds for a task change. It does not send the request again automatically.
- After a conflict or an unknown result, you cannot save or cancel. Copy any text you need. Select **Reload task**. The browser reloads the page. You lose unsaved entries. The task page shows the saved values, including the status and assignee. If the connection fails, the browser can show an error page. When the connection is available, reload the page again.
- Select **Archive task** to archive the task immediately. On an archived task, the Owner can select **Restore task** if the project is active. Tasks in archived projects are read-only.

## Tasks in Projects (Implemented, v0.1 second slice)

- Open **Tasks** in the project header. The old project task list address opens the same filtered list. The most recently updated tasks come first. Open a task to read its full description and change its fields.
- To create a task, select **New task**. Check the project. If the project is archived, unavailable or does not permit you to create tasks, the dialog explains why. Select a workspace. Then select an active project. **Create task** stays disabled until you select both. Enter a title and select **Feature** or **Bug**. The default priority is **Normal**. The default status is **To do**. Use **Save task** to mark a task **Done** or to reopen it.
- A description can contain up to 4,000 Unicode code points and keeps its line breaks. The form and the REST API use the same text validation.
- If the server does not confirm creation, select **Try again** in the dialog. Check the list before you start another task. If an edit conflicts, select **Reload task** and check its saved values.
- Tasks in archived projects are read-only.

## Manual time entries (Implemented, v0.1 third slice)

Only the Personal or Team Owner can add or correct time. A manual entry has one start and one end.

1. Open **Time tracking**. In **Sessions**, select **Add time**. **Back to Time** keeps the period and filters. It excludes the search text.
2. Select an active project. The form selects the project in the address or the only active project. If there are no active projects, open **Projects**.
3. If necessary, select a task and enter a description. Use one line of up to 200 characters. A change of project clears the task. The description and times stay in the form.
4. Enter **Start** and **End** in the account time zone. You can enter different dates. If a local time does not exist, enter a different time. If it occurs twice, select the UTC offset. An unsupported time zone prevents changes.
5. Select **Billable** if applicable. Select **Create time entry**. After confirmation, the form keeps the project. The link shows the duration from the server and opens the entry. The first change to the next entry removes the message and link.

As Owner, use **All entries** to see individual intervals and completed sessions across all dates. The project time entry address opens this list. This form opens the new entry after you save it. The list shows the latest start first. Select an entry to correct it. An archived project permits reads only. For an interval of a completed session, use **Open work session** for the task and description. The entry shows its invoice link if applicable.

The entry, timer and session forms check the description before they send a request. Use one line without tabs or other control characters. The forms count Unicode characters after they remove spaces at both ends. If the description exceeds 200 characters, the message shows the limit and the current count. The field keeps all your text. Shorten it and try again.

If the server does not confirm creation, retry from the open form. The request keeps the same key and values. After a conflict, check the project time entries. If the interval overlaps an entry or an unfinished timer, change the times. Copy your text before you reload a stale entry or check an unconfirmed correction. After **Save correction** succeeds, the page reloads. The document body gets focus.

## Project Overview (Implemented)

The figures show completed tasks, saved work this month and open pull requests. The page uses your account time zone. If the server uses UTC because the time zone is unavailable, the page shows a notice. **Unknown** means that the page has no result. A running timer does not add to saved time.

If the task counts differ between searches, Overview repeats both searches once. It also repeats work history and daily totals once if the times disagree. If a pair still disagrees, the affected figures show **Unknown** and the section offers **Try again**.

- **Tasks** shows up to five open tasks. Tasks in progress come first. Each group starts with the most recent change. Select **View all tasks** for the full list. Owners and Team Members can select **New task**. Check the selected project before you save.
- **GitHub activity** reads the first page of default branch commits, open pull requests and open issues once when you open an active project with a verified connection. After that, only **Refresh** updates the lists. If a read fails, select **Try again**. Overview shows up to five commits, three pull requests and two issues. If more pull requests are available, the figure gives a lower limit. It shows **Not connected** for a disconnected repository and **Unknown** if the count is unavailable. The header keeps the last confirmed connection state if a read fails.
- **AI agents** shows up to five linked sessions in a Personal project. Sessions that need attention come first. Select **Open AI agents** to see the live list.
- **Time** shows the monthly total and the two latest work history rows in that month. If a row crosses the month boundary, **In period** shows only the time in this month. The Owner sees all saved work and the billing split. Other Team members see only their own time. **Working now** lists only members who share their work status and this project. It updates after each confirmed Team timer change.
- **Finances** shows the current hourly rate and monthly figures by currency. Estimated earnings use the rates saved with the work. The page lists billable work without a rate separately. The budget covers all time.

Overview checks access and reads each section when you open the page. It repeats the checks and reads on return and each visible minute, except for GitHub activity. A return replaces an earlier automatic read. Select **Try again** to repeat a failed read for one section. An archived project has no timer, task creation or shared work status. Tasks then use the archived list. GitHub lists are unavailable for archived projects.

## Project timers (Implemented, v0.1 fourth slice)

- Open **Overview** or **All entries** in a Personal project. Select **Start timer** to start work on that project. Use **Pause timer** and **Resume timer** to record separate intervals. The timer shows its project and elapsed work.
- On **All entries**, a timer action or **Create time entry** can report that the project was archived. Each refusal gives focus to the same notice. You can edit the entry. To view the archived project, select **Open archived project**. The browser asks before you leave with unsaved changes.
- After the Owner restores the project, select **Create time entry** to save. A successful save clears the notice and opens the entry. A successful **Start timer** also clears the notice.
- If the first save had no confirmation, the retry uses the same key and values. An archive refusal on retry does not tell you if the first save succeeded. The form keeps the fields locked and warns that the entry can already exist. Select **Reload time entries** to check the list before you add more time.
- Select **Stop timer** to finish. **All entries** shows each completed interval. Open an interval to correct it.
- After the first archive notice, the page stops automatic updates to the lists, even after **Start timer** succeeds. **Reload timer**, a retry and **Stop timer** update the timer panel. The page keeps the form when you return to the tab.
- When the timer stops without a page refresh, the timer panel tells you where to check the list. This also applies after **Retry timer change**. For this project, reload the page. For another project, select **Open All entries in the other project**. The next timer action clears the message.
- If another project's timer is unfinished, open its entry list from the timer panel or stop it from the current panel. A paused timer also blocks a new timer.
- Closing the browser or signing out keeps a running timer active. Open **All entries** again to read the saved state. If the server does not confirm a change, select **Retry timer change** or **Reload timer**.

## Team project timers (Implemented, v0.4)

Open an active Team project. Select **Start timer**. Use **Pause timer** and **Resume timer** to record separate intervals. Select **Stop timer** to save the intervals. Team members can use their timers at the same time.

Each Team member can control their own timer. Only the Team Owner can open **All entries** to read Team entries and completed sessions. A Member's timer saves non-billable time. The Team Owner can correct the billing choice from the time entry.

Stop all unfinished timers in a project before you archive it. An archived project is read-only. When a member leaves or the Owner removes them, the app closes their timer and saves the worked intervals as non-billable time.

## Timer on Time tracking (Implemented)

**Sessions** and **Week** show your timer for this workspace. The Team project overview and the Personal project entry list use the same timer. The clock uses the time from the server. It excludes pauses.

- Select an active project. To add a task, select **Select task**. The search sends the project and text in the body of the request. You can keep or remove a task that was archived after you selected it.
- Enter the description on one line without tabs or other control characters. The form checks the limit of 200 characters before you start the timer or save an edit. The Team Owner can read the description after you stop the timer.
- Select **Start timer**. To change the task or description, select **Edit details**. You can pause or resume during an edit. Select **Save details** or **Cancel** before you stop. **Save details** sends a separate request. **Stop** uses the details on the server.
- An Owner can select **Billable** before **Stop**. The page reads the current view and totals again after the server confirms the stop. The period and filters still apply. The server saves no session for zero seconds of work.
- The browser can ask before you leave a timer form with unsaved entries. This applies when you switch between **Sessions** and **Week**, reload the page or close the tab. The page keeps the draft in memory only.
- When the tab becomes visible or the window gets focus, the page checks your account and workspace role again. It then reads the timer. The server checks the original account ID on each timer read and change on **Time**, **All entries** and **Overview**. **Reload timer** does the same checks. If access changes, the page removes the draft without a warning. If another window reports a session change, the shared account check also runs without focus.
- If the server does not confirm **Stop**, select **Retry timer change**. The page reads the timer again. If the revision is the same but the details changed, the timer stays active. Check the new details before you select **Stop** again. If the revision changed, the page sends the original request with the same key to check the result. The page never repeats a change automatically.

## Work history (Implemented)

Open **Time tracking** in the workspace menu. **Sessions** shows saved work in this workspace for the last 30 days. The running timer is excluded. The Team Owner sees all saved work in the Team. Other Team members see only their own work. The rows have no recorder names.

- Select **Today**, **This week**, **This month** or **Last 30 days**. For **Custom dates**, enter **From** and **To**. Select **Apply dates**. The limit is 366 days, including both dates.
- Each relative period uses the current date in your account time zone. Sessions checks the date when you select a period, start a search, use **Back** or **Forward**, or restore the page. If a change to the account time zone changes the dates, Sessions repeats the search once. The server uses UTC if the time zone is unavailable.
- Use **Previous period** and **Next period** to move by one period. A month moves by one calendar month. Dates that you enter or select with these buttons stay fixed. The buttons and **Custom dates** use the dates of the selected period until the server confirms the dates. They keep the last confirmed dates while a search is in progress, has too few characters or fails.
- Select a project or use a link with a task ID. The project list includes archived projects. For a text search, enter 2 to 100 characters from a task title or description. The address keeps the period and filters. Search text stays out of the address. **Clear filters** keeps the period.
- Each heading gives the local date when the work ended. **Manual** identifies a separate entry. The duration includes only work. Pauses appear separately. **In period** gives the part of the duration that counts toward the total.
- **Show more** reads the next page and then the first page with the same dates and filters. Sessions checks the row count, tracked time, amount for each currency and missing rate status. If the totals agree, Sessions adds the next page. A day can continue on the next page.
- If the totals, period or time zone change, Sessions reads the list again up to the requested page. Sessions also does this if the server rejects the cursor. Sessions checks the totals again after the last page it reads. If the problem occurs again, Sessions shows only the latest first page and its totals. Select **Show more** to continue.
- Only the Owner sees billing filters, prices and invoice links. Row amounts cover the full row. Estimated earnings cover only work in the period. Each currency has its own total. Select **Missing rate** to find rows with billable work that has no saved rate.
- Select the session title to open its details. Only the Owner can open a manual entry. A session row has an invoice link only when one invoice includes all intervals.

## Completed timer session (Implemented)

On **Time tracking**, select a session title in **Sessions**. You can also select **Stopped** in **All entries**. Both links load a new document. The header shows **Work session**. The menu marks **Time tracking**. **Back to Time** keeps the period and filters from **Sessions**. It excludes search text.

- The Owner can read all sessions in the workspace. Other Team members can read their own sessions. The page shows no recorder name.
- The start, end, work and pauses cover the full session. The page lists intervals and pauses in time order. Each time includes the UTC offset for your account time zone. Older sessions without intervals show the stop time and **No recorded intervals**.
- Only the Owner sees billing, amounts by currency, missing rates and invoice links for each interval. **Changed** means the entry revision differs from the invoice line. Select **Correct** to open the entry in an active project.
- Each link from the session page that opens in the same tab loads a new document. When you return to the session with **Back** or **Forward**, the server checks access again. If the browser restores a saved page, the page hides its contents and reloads.
- The GitHub section reads the saved pull request for this session directly. It uses the same permissions as the session page.
- Only the person who recorded the session can select **Edit details**. Select or remove a task, or change the description. Use one line of up to 200 characters. The Team Owner can read the description. Select **Save details** to send only the changes and the revision. Archived projects are read-only.
- Pressing Enter in **Search timer tasks** does not save the form. To select a task, move the focus to its button. Press Enter.
- If you change the task or description, the browser asks before you leave the page. This applies to both ways of opening a session. If you cancel **Back**, the form keeps your changes. The warning also applies after a conflict. It stops when you undo your changes, save, cancel or lose access. **Reload session** discards your entries without a second question.
- If the revision changed, compare your entries with the saved values above the form. If the result is unknown, the page does not repeat the request. Copy your text before you select **Reload session**. A reload discards the draft and reads the session again.

The session page renders the timeline on the server. Its JavaScript budget includes task search, editing and the existing GitHub controls.

## Time summaries and calendar (Implemented, v0.1 fifth slice)

- As Owner, open **Time tracking**. Select **Week**. The calendar shows the current week in your time zone and selects today. Links with a date still open **Week** for the Owner.
- Select a date in the week to see its saved entries. Use **Previous week**, **Next week**, **Today**, or **Go to date** to select a different week. **Today** opens the current week at `?view=week`. If you reload the page, **Week** stays open.
- Open a saved entry to see its details or correct it. Select **Back to time tracking** to return to the same date.

## Timesheet CSV export (Implemented, v0.6 first slice)

Open **Time tracking**. Select **Week**. In **Timesheet export**, enter **Start date (UTC)** and **End date (UTC)**. Select **Download CSV**. Only the current workspace owner can export its saved entries. The export includes both dates in UTC. Refer to the [CSV columns and limits](api.md#timesheet-csv-export-implemented-v06-first-slice).

## Finances (Implemented)

Open **Finances** in a Personal workspace or a Team workspace that you own. **Overview** shows the current month in your account time zone. If the time zone is unknown, the page uses UTC and shows a message. **Clients** and **Budgets** show figures for all time. **Reports** opens the development cost report.

Use the arrows to change the month. Select **This month** or **Today** to use the account date. Open **Choose dates** to select a month or a range of up to 366 days. The date fields stay open for a custom range. Both dates are included. Select a project, client or currency and select **Apply**. **Clear filters** keeps the period. Each link or form loads a document. The address contains the selection. **Refresh** reads the figures again.

- The charts follow the figures in the same currency order. Each chart shows the scale above the bars. Open the table below the chart to read each amount.
- Each currency has separate amounts. Estimates include billable time with a saved rate on each work date. The page shows time without a rate separately. The project rows show the longest priced time first for each project and currency pair.
- Ready work and work in drafts use work dates. The page shows amounts per project and currency. Work without a complete rate or with mixed currencies cannot go on an invoice. These exclusions cover all currencies.
- Work uses the current project client. Invoices and payments use the client saved on the invoice. Finalized totals use the finalization date. Receipts use the payment date. A reversal reduces receipts on the reversal date.
- Outstanding and overdue balances cover all dates. The latest invoices use the selected period and the creation date for drafts. The outstanding list shows up to five invoices in due date order.
- If the report covers more than 500 projects before filters, select a shorter period. For invoice preparation, you can also select a project. A missing amount means that the service supplied no value.

Select **Invoices** to see all workspace invoices, newest first. Only the Personal or Team Owner can open this page. The two **All invoices** links on **Overview** keep the project, client and currency. The link from outstanding invoices selects due date order. **All invoices of this client** selects the client saved on each invoice.

- Select a status, client, project, currency or order. Enter both dates or leave both blank. Select **Apply**. The address keeps these settings. Dates use the account time zone and include both days. The date is the finalization date or the creation date for a draft. Due dates stay as saved.
- Enter 2 to 100 characters in **Search invoices**. The server searches the saved names and invoice numbers. The request body contains the search text. A new document clears the search. **More invoices** gets the next group of up to 50. If the server refuses the next page, select **Start again**.
- Check the applied filters above **Search invoices**. The project and client labels distinguish records with the same name. The page shows a message if the controls differ from the applied filters. Search and download use the applied filters until you select **Apply**.
- All-time totals use the applied project, client and currency. Status, dates and search do not change these totals. Outstanding and overdue amounts use the open balances. Drafts use the invoice totals.
- Open **Prepare an invoice** to see work ready to invoice for all time. Select a project. If the project has no client, assign a client first. Restore an archived project before you assign a client. If the archived project already has a client, you can prepare an invoice directly. If more than 500 projects have work in the report, open the project from **Projects**.
- **Download CSV** uses the applied filters, order and confirmed search for all matching invoices. The page checks the time zone and date range before it saves the file. If you change the search during a download, the page cancels the download and shows a message. If the export exceeds a limit, select fewer invoices.

On **Clients** and **Budgets**, search applies to the loaded list. The address contains the currency filter. Search text stays in the browser. After a save, the page shows the confirmed name or budget immediately. If the next read fails, select **Refresh figures**. If the server does not confirm a change, copy the entry before you reload. Check the result before you try again.

If the server confirms that you lost access, the page clears the names and amounts. Select **Back to overview**. The report limits apply to the full list after each save, before the search and currency filters.

## Clients and project assignment (Implemented)

- Open **Finances**. Select **Clients**. The directory shows current project counts and estimates. Invoice totals use the client saved on each invoice. **No client** comes last.
- Open **New client**. Enter a display name in **New client name**. Select **Create client**. Focus moves to the new client link. If you type a search while the request is in progress, the page announces the new client. The search keeps your text and focus.
- Select a client name to see the amounts by currency, current projects and up to five recent invoices. To rename the client, change **Client name**. Select **Save client name**. Assigned projects use the new name. Old invoices keep the saved name.
- If two client names look the same, a short code identifies each client. The code also distinguishes a client from a choice such as **No client**. Project **Settings** uses the same codes, even for clients on different pages.
- If the workspace has more than 500 clients, the directory shows names without totals. After you add client 501, select **First client page** to open the paged directory. You can still create and rename clients.
- To assign a client, open **Settings** in an active project. Select a name in **Client**. Select **Save client**. To clear the assignment, select **No client** and save.
- Only the workspace owner can open the client directory or see the assignment controls. Team members can continue to open the project.

## Form input (Implemented)

Wait for disabled fields to become available. Sign-in fields accept browser autofill. Client names, searches and verification codes keep text that you type while the page loads. If a form needs JavaScript to send a request, its submit button stays disabled until the form is ready. Pressing Enter in a field before that time does not send the form.

If you change project details, a repository link, a task, a client name, a display name or an invoice, the app asks before you discard the change. To leave without a question, save the change or restore the original value. Saving one section of project **Settings** keeps changes in the other sections. The warning stays active for those changes. **Preferences** saves each choice immediately.

The discard question says “Anything that is not saved yet will be lost.” **Sign out** shows this sentence once, even if you changed more than one form. The warning for a new client name stays active when you collapse **New client**. On the Devices page, the warning for a changed device name stays active when you collapse **Revoked**. The browser uses its own question when you leave the document.

If the app cannot confirm a save and locks the submitted values, the form can say “The change may already be saved.” Check the payment history before you record a payment again. For a new Team with a temporary key, stay on the page to retry or check **My teams** before you create the Team again. For a new task, check the task list first. In session details, select **Reload session** to check the result. If another form has unsaved changes, the browser asks before it reloads the page.

If you stay after you select a workspace with the keyboard, focus returns to the workspace menu button. After you select **Sign out anyway** and the server confirms the sign-out, the browser does not ask again.

## Project budgets (Implemented)

- Open **Finances**. Select **Budgets**. Projects with the highest percentage of the budget used come first. The currency filter applies to the budget. **Other work** shows amounts in other currencies and time without a rate. Select **Project rates** to open the project.
- Select **Set budget** or **Change budget**. A new budget uses the account currency if available. Enter an amount with up to 15 digits before the decimal point. Select **Save budget**.
- To remove a budget, select **Remove budget**. Check the project name. Confirm the removal. The project keeps its work and invoices.
- The next budget request clears the previous confirmation. If the server does not confirm the change, the row shows **Not confirmed** when you close the dialog. The budget and figures in the table show **Unknown**. If the project changed or was archived, the row shows **Changed elsewhere**.
- Select **Reload budgets** to check the saved result before you edit that project again. Search keeps the warning. You can still edit other active projects.
- If more than 500 projects have budgets, open **Settings** in each project.

- Open an active project in a Personal or Team workspace that you own. Select **Settings**. Enter a positive **Budget amount**. Select a **Budget currency**. Select **Save budget**.
- Use up to two decimal places. For JPY and KRW, use a whole amount. When you change the currency, enter the amount in that currency.
- To remove a saved budget, select **Clear budget**. New and existing projects start with no budget.
- Only the current workspace owner can see the budget and its controls. An archived project shows the saved budget to the owner in a read-only view. Refer to the [project budget API](api.md#project-budgets-implemented-v06-third-slice).

## Personal workspace Overview (Implemented)

Open `/app` to see your Personal workspace. The date uses your saved time zone. If the server cannot use that zone, it uses UTC and shows a notice. Old workspace cursors have no effect. Use the workspace switch or **Team** in the sidebar to open a Team.

- Use **Log time** to open the time entry form. Use **New project** to open the Projects dialog. If you close the dialog after an unconfirmed save, follow **Projects** in the message. Check the first project before you try again. The default list shows the most recently updated active project first, even if it has no saved work.
- **Get started** shows the next required step. Select **Show details** to see all steps and the guide. The row closes after the last required step. Optional steps do not keep it open. To open it again, select **Get started** in **Help & feedback**. You can also turn on **Show checklist** in **Settings**, **Preferences**. The switch uses the same required steps as Overview. It shows the result even if you completed the last step on another page. The account stores the hide preference. This browser remembers a request to show the completed list for this account.
- The checklist uses the project that the page creates or reads. It marks the timer step **Done** when the page confirms a web start and stop with saved work. If it cannot confirm both actions and the saved time, reload the page to check the step. A hidden checklist stays hidden.
- The timer and **Daily activity** share one card. The timer appears first on small screens. On a phone, the card fits the lists. It keeps its previous height while a different day loads. To open the timer form, select **Start session**. Select a project. You can select a task and enter a description. Select **Start timer**.
- Overview uses one clock. The server supplies the time with the page. The heading and the date field show the date before the scripts run. The clock uses a timer or AI agent status response only if its time is later than the last accepted response time. Between answers, `serverClock` in `src/app/(app)/app/(overview)/clock.ts` adds elapsed milliseconds from `performance.now()`. The date, the elapsed time, the running interval and the current time marker use this clock. Only the timer digits update each second. The rest of Overview reads the clock every 10 seconds while the timer runs and every 30 seconds otherwise. It also updates at midnight and with each new server time. The connection checks in the top bar use the same time format as on other pages. When the browser restores the page from memory, the clock includes the time away. The running interval stays hidden until the timer read confirms it.
- The timer uses the same controls and access checks as **Time tracking**. **Running since** gives the start of the current interval. The clock excludes pauses. **Billable** applies when you select **Stop**. The rate is the latest saved project rate. The estimate uses the rates saved with the work.
- Select **Edit details** to change the task or description. The form can read tasks for the project of a running or paused timer, even if the project is on another page. Use **Load more timer projects** when you select a project. You can pause or resume during an edit. Select **Save details** to apply the changes. **Close** and Escape keep a draft only if a field differs from its saved value. A new session starts with empty fields. Select **Continue draft** to open the draft again. After an error or a conflict, you can select **Reload timer** in the dialog. Select **Cancel** to discard it. If a change has no confirmation, use **Retry timer change**.
- Select the date in **Daily activity** to open the calendar. You can also use the arrow buttons or type a date in the field.
- Select an **Activity day** from January 1, 1970 through today. Select an **Activity month** from January 1970 through the current month. For earlier work, use **Time tracking**. An incomplete date or a date outside these limits stays in the field during an update. It starts no read. Press Escape or leave the field to restore the selected date. The arrows and date picker select a date immediately.
- In **Daily activity**, **You** shows saved work in your time zone. Each saved block gives the time for one interval. Point to a block for the full text. Blocks at least 40 pixels wide show the project name or part of it. On the current day, the **Running** block starts at the last start or resume time, or at midnight if the interval started earlier. It ends at the current time. Pause or stop the timer to remove the block. The totals exclude this interval. A gap in a session shows a pause. Overlapping work uses separate rows. A line marks the current time today. On a phone, the list shows the running interval first. Saved work follows in time order. Select **Show all** if there are more than five rows. Each session link gives the total for that day. Open a link to see the session or entry.
- On a day when the clock changes, exact interval times include the UTC offset. If an hour occurs twice, short times also show the offset for each event and for both ends of each interval. This includes the phone list. The page checks each session against work history. This includes the first start and last end. If the details disagree, the page reads the day again once. If they still disagree, the row shows the saved total and reports that the intervals are unavailable. Select **Try again** to repeat the read. The page checks for a clock difference only when all rows have consistent intervals. If the intervals give a different total or the day is too short, the page explains the clock difference. It hides the chart and keeps the totals from the server.
- The **AI agents** timeline uses the same time scale as **You**. The scale includes at least eight hours. Stripes show **Waiting**. A dashed line shows **No observations** for gaps of at least 12 pixels. **Show details** lists every gap. A thin gray line shows idle or finished time. Gray work blocks identify sessions without a single linked project. The counts for today use current readings. The closed chart uses up to three rows. It gives priority to working and waiting sessions. Select **AI agents** to see the first five sessions. The **Show all** button below the chart gives the number of agents. Current running and waiting sessions come first. Within each group, the latest end time comes first. On a small screen, use the work list. Select **Show details** in the card to see all durations and the first six work links and five agents. Select **Show all** to see more. Select **Show fewer** to close the extra rows. Agent time does not increase your work or earnings. A gap means **No observations**. If the history has totals only, the page explains why. Agent history covers up to 13 months.
- **GitHub** shows commits and pull request events for the connected GitHub account. The selected day starts at local midnight and ends at the next local midnight. The page uses your saved time zone. If an hour occurs twice, the symbol hints and the event details include the UTC offset. The symbols show **Commit**, **PR opened** and **PR merged**. The project sets the color. A small number on a symbol gives the count of events at nearby times. A merge has priority over an opening. An opening has priority over a commit. The accessible name gives the count for each type. Select a symbol to go to its first link. **Incomplete** means that some data is missing. **Unknown** means that the read failed. Select **Try again** to repeat the read. Select **Show details** to see all links and the reasons for missing data. GitHub can omit commits if it cannot identify the author.
- **Open PRs** gives the open pull request count for all authors at the last read. The heading gives the author scope. A gray dash means that the project has no connection. **Unknown** means that the page could not get a complete result for that value. A partial event list can still have a known open count. If no project has a connection, select **Connect GitHub**. For one project, this opens its GitHub page. For other cases, select or create a project in **Projects**. Open its **GitHub** tab.
- In **Work activity**, select the month to open the month menu. Select a month or use the arrows and the month field. The menu closes if its button moves out of the window. Select **By project** or **Billable**. Only **Billable** shows the color key. The key includes **No decision** only if some work has no billing decision. The chart marks today. Use the Left and Right arrow keys to move between days. Select a day to show its **Daily activity**. The chart puts the day labels on two lines on a narrow screen. Open **Daily values** to read the exact times for each group and day.
- **Time by project** uses the same report. Both charts include archived work. They show up to five projects with the most time in the selected month from the individual results. **Other projects** includes all remaining time. Patterns identify projects with the same color. The charts give small segments enough space to stay visible. The table and totals use the reported seconds. The ring shows **<0.1%** or **>99.9%** if rounding would indicate zero or all of the work.
- **Worked today**, **Worked this week** and **Worked this month** include saved work on archived projects. The week starts on Monday. The daily average includes each day from Monday through today. The figures always use the current period. When you select today in **Daily activity**, Overview checks the timer and refreshes the figures and the list of saved work. The record count uses today's work history when its total agrees with the daily report. Daily work and financial history use the first midnight when local midnight occurs twice.
- The billable share uses all saved seconds this month. Both shares round to the nearest tenth of a percent. Exact halves round up. **Est. monthly earnings** shows a rounded amount for each currency. A whole amount received has no decimal places. Other amounts received use the currency precision. If the read fails, select **Try again** in the earnings column. If a timer is active, the page checks it before it shows the new amounts. Select **Show details** below the figures for exact times, amounts received, estimates and work without a billing decision. Open **Finances** to find work without a rate. Select **Project rates** there.
- The display functions in `src/lib/display.ts` show whole minutes in the figures. Exact durations include nonzero seconds. Exact amounts include the currency code. Forms, downloads and invoices keep their formats. The JavaScript budget for Overview includes the month menu, chart controls, checklist and compact tables.
- **Projects** shows up to five active projects. The project with a running timer comes first and shows **Tracking now**. A paused timer or an unavailable timer has no effect on the order. The other projects use the last day with saved work in the 62-day report. The most recent day comes first. For the same day, more time this month comes first. The next sort key is the name. If a project is unavailable, the next active project with saved work takes its place. Recently updated projects fill the remaining places. Each row keeps the time from the report. If the report groups other projects together, **Unknown** appears for projects outside the individual results. Select a row to open the project. If a minute update temporarily removes the project, focus returns to its link unless you moved focus.
- **Tasks done** counts completed tasks only. **Last activity** gives the last day with saved work. Move keyboard focus to a project row to see the exact duration. For the running project, focus also shows the last day with saved work. Only a connected repository shows its name.
- **AI agents** shows up to five current sessions. Sessions that need input come first. **Seen** gives the time of the last observation. Open a row to read the session identifier, the links and the observation time to the second. The time hint includes milliseconds and the UTC offset. Use **Add a device** if you have no device.

Use the sidebar to open **Projects** or **Time tracking**. Open the workspace switch for **Workspace settings**. For the development cost report, open **Finances** and select **Reports**. For device settings, open **AI agents** and select **Devices**.

The page waits half a second after you select a day before it requests [GitHub activity](api.md#github-activity-implemented). It uses the Overview clock to identify today and to calculate the wait after HTTP 429. It keeps complete results for earlier days until you leave the page or change the account, workspace or saved time zone. If the repository name or connection status changes for a known project, the page clears these results and reads the selected day again. If GitHub reports missing access, the page clears saved days that include that repository. If you select today or an incomplete day again, the page reads it again. **Try again** always starts a new read. A minute update or a return to the same tab does not repeat the read if the date, time zone and known connections stay the same. A change to the list of visible projects alone does not start a read. **Open PRs** keeps the latest successful result when you change days.

The server permits three activity reads per person per UTC minute. At the limit, **GitHub activity loads shortly** appears. Marks for the selected day stay visible. After the next UTC minute starts, the page tries once for the selected day if it still needs data. If that read fails, select **Try again**. Leaving the page cancels the wait.

The page reads other current data when you open it, when you return and every minute while it is visible. When you select an earlier day, the minute update uses one search for the total and record count for today. It reads the other pages and session intervals when you open today. The same minute update still reads the timer, projects, AI agents, tracked time and earnings. Each full read of a day includes the details of each session with pauses. You can move an interval without a change to the session start, end, interval count or total. Work history has no revision for these corrections. Earlier days and months stay selected. The page reads them when you select them, retry or change the time zone. A session correction can also cause one more read of the selected day. Placeholders show where the figures will appear. **Unknown** means that a value is unavailable. Use **Try again** in the affected section. A date or time zone change clears both time and earnings before the new reads. A timer change starts a new read of the timer, time and earnings. A stop in another tab can take until the next read to appear. A notice about an external change replaces the previous timer message.

## AI agents and Herdr devices

Only the Owner of a Personal workspace can open **AI agents**. Select **Live** to see observations from all devices in the selected scope. It cannot send commands to agents. An agent has its confirmed profile name and role or the label **Unassigned**. A suggested profile does not change this label.

Select **Working**, **Needs attention**, or **Idle** to set the state filter. Select the same count again to clear only the state filter. Counts use the full list before filters. The list includes up to 256 agents per device. The device count excludes revoked devices. Search accepts the names and codes of agent types and providers. For example, you can enter **Herdr Core** or `herdr-core`. Search and filters use the data in the browser. They do not change the address. Select **Clear filters** to see all loaded agents.

**Checked at** shows the time of the last successful read. Select **Refresh** to read the data again. The page reads the data each minute while it is visible and a device is online. When you return to the window, the page checks data that are at least a minute old. The browser requests observations with `GET …/herdr-monitoring?profiles=true`. An automatic refresh requests device names with `GET …/herdr-devices` only if a device in the list is new to the page. If the response omits a device, the next update requests names again. A device with no name has an explicit null value. Select **Refresh** to see a changed device name. If a read is in progress, the page queues one more read. **Refresh** and link changes always request both observations and names. The page applies the results together. If a required request fails, the page shows **Data are old** and keeps the previous data and check time.

The monitoring request keeps the device ID and alert cursor from the address. If the address has `deviceLimit`, the browser applies the limit in server order after the read. It keeps only the links and names for those devices. The page discards device names outside the selected scope and released profile names. It keeps suggestions on current readings. **Live** shows only the question **Same agent as before?** beside **Unassigned**.

**Refresh** and link changes immediately clear the available target options. The page requests the options again even if a request for observations or names fails. The page restores a target selection only if the new response contains the same ID and label. Automatic updates leave the target options unchanged.

**Live** and **Herdr devices** display times in UTC with the full ISO time in the `datetime` attribute. The target selector displays readable work session stop times. Durations use days, hours, minutes, and seconds. Positive intervals below one second show `< 1 s`. The monitor groups up to 50 history entries per device by stream in the saved order. When the server creates a link, it saves the agent type from the current reading or saves a null type if there is no current reading. Saved links show the current agent type when available. The page keeps the type from the initial load for use when the reading is absent. For new links, it uses the first available type from a matching reading or history entry. Without a known type, it shows **Agent**. Remove buttons use the last eight characters of target IDs and the first eight characters of agent, device, and stream IDs. The displayed project and task references keep the full IDs for search and selection.

### Devices (Implemented)

In a Personal workspace, the Owner can open **AI agents** > **Devices**. The address stays at `/herdr-devices`. The page reads the device list, the monitoring summary and the unread count when it opens, after a change and when you select **Refresh**. There is no automatic check. **Checked at** shows the server time in UTC. The page shows a confirmed rename or revocation immediately. If a read fails, the page keeps your text and the last confirmed device data. Select **Refresh** before you make a change.

The list shows active devices first, newest first. The monitoring summary covers the latest 20 devices, including revoked devices. **Not checked** means that the summary has no entry for the device. **Offline** does not mean that access was revoked. **Details** shows the full device ID. **History** opens the current week for that device.

Select **Rename** to set a name or **Remove name** to clear it. A name must have a visible character. The limit is 60 Unicode code points after the server removes outer spaces. The list keeps the stored spelling. It adds an ID suffix to distinguish similar labels. You can also rename devices in **Revoked**.

Select **Revoke device**. Check the name. Select **Confirm revoke device** to stop new uploads. Saved history stays. You cannot undo the change. To connect again, enroll the device again.

The page checks the device before it sends a rename or revocation request. If the list shows that the device is revoked, the page closes the revocation question. It opens **Revoked** and shows the result in the device row. For other changes to the name or revocation time, cancel the open edit or question. A concurrent change can still occur after the check. The last saved name applies.

To enroll a device, you can enter a name. Read the consent statement. Select **Enroll device** to agree. Select **Copy** or copy the credential by hand. Enter it only at the hidden prompt. See [Herdr Core setup](herdr-core.md#setup-implemented). After you hide the credential or leave the page, you cannot see it again.

If the list shows that the device is revoked, its credential no longer works. The field stays visible until you hide it or leave. The page removes **Copy** and the connection instructions.

The page does not repeat a change if the reply is lost. Check the list. Revoke a new device if you did not save its credential.

### Agent names (Implemented)

In a Personal workspace, the Owner can open **AI agents** and select **Names**. The API calls a name and its role a profile. The page reads all names, open runs and the unread count when it opens, after a change and when you select **Refresh**. There is no automatic check. **Checked at** shows the last complete read in UTC. If a read fails, select **Refresh** before you make a change.

Under **Same agent as before?**, compare the device and agent type with the previous run. Select up to ten runs with different names. Select **Confirm selected**. The server assigns all the names in one operation. If the server refuses the request, it saves no assignments. Only unchanged suggestions stay selected. If you get no reply, check the list before you try again. To dismiss one suggestion, open the agent with its short ID.

Use the search field and role filter on the **Active** or **Archived** list. The filters use the names on the page. Select **New name** to save a name without an assignment. A role gives no access rights. Select **Edit** to change one entry. Earlier alerts and history also show the new name.

**Archive** releases the name from its current run. Earlier history keeps the name. **Restore** makes a name available again. You can have up to 100 active names and 500 names in all. Only a name without history can be deleted. You cannot undo a deletion.

The result of a row action shows the name of the entry. If the entry leaves the list, the row that gets focus shows the result. If the list is empty, the result appears above **Names**.

### Agent history (Implemented)

In a Personal workspace, the Owner can open **AI agents** and select **History**. Select **History** beside an active or archived name to see that name in the current month.

Select **Day**, **Week** or **Month**. Select a date from the last 13 months through today. A week starts on Monday. Select a group and any combination of device, name, role, project and agent type. Select **Apply**. The address keeps these settings. **Clear filters** keeps the period, date and group. Select a date in the table to open that day. The first week or month can include dates before the limit. You cannot open those dates separately.

The line below the form shows each applied filter in full. The filter list, group table and timeline use the same label for each device, name and project. The label includes **Revoked** or **Archived** when applicable. An unnamed device uses the first eight characters of its ID. If the device appears after the list loads, the group and timeline use the same ID suffix and the device status from the timeline when available.

History keeps the stored spelling. It ignores case and extra spaces when it compares labels. It also treats equivalent Unicode forms of a letter as the same letter. If two labels match, or a label matches **All** or **Unassigned**, the page adds an ID suffix. It repeats the comparison and extends the suffix if necessary.

**Checked at** gives the server check time in the time zone of the response. The page reads history when it opens. **Refresh** keeps the displayed date. **Today** gets the current date from the server in your account time zone. Both keep the period, group and filters. There is no automatic check.

The server supplies the totals. Simultaneous runs add time separately. Use these figures only for agent activity. They do not measure your work time. Do not use them for billing. Each linked project includes the full session. The period total counts each session once. **Unspecified** is a role. **Unassigned** indicates a missing name or project.

**No observations** identifies a gap or a day without data. Blank space outside the intervals does not indicate idle time. **Finished** gives the duration of a state. **Finished turns** counts transitions into that state. It gives no information about task completion.

**Incomplete** identifies days with missing data, the period totals and the group table. For these figures, **Unknown** means that the server returned zero but missing data can change that value. Positive values show what the server counted.

The server renders the tables, bars and timeline. The page uses the shared access check when you return to it. The JavaScript budget includes this check, the workspace frame and small chart components. Each component renders a complete SVG. This prevents inline styles when the server sends the page in parts. The filters use a native form.

### Agent details

Select the name or **Unassigned** in **Live**. In **Alerts**, only an alert for an existing durable run has this link. The browser loads a new document for the device and agent session. Only the Personal workspace Owner can open it. The state is **Unknown** if the server no longer receives observations for this run. If the current reading is missing, **Last observed** shows the newest observation for the same run in the response.

Search the active profiles and select **Assign name**. Or enter a new name, select a role and select **Create and assign**. The browser sends separate requests to create the profile and assign it. If only creation succeeds, use **Assign name** to try the assignment again. If the server does not confirm creation, check the list before you try again. Older connectors without a durable session ID cannot keep names.

The page requests confirmation before you move a name, replace released history, remove a name or dismiss a suggestion. Before assignment, the server checks the revision of the profile you selected. Before dismissal, it checks the suggestion you saw. If the data changed, the page closes the question, shows a message and reads the details again. After each change, the page reads all the details again. **Refresh** also checks the target list.

Each minute, while the page is visible and the device is online, the browser sends one `GET …/herdr-monitoring?profiles=true&deviceId=…`. Only the header updates. It shows the connection, the state for the current observation coverage and the last observation time. **Checked at** gives the time of the last successful check. If the check fails, **Data are old** appears. Your text and open questions stay in place.

If the assignment, profile, release time or suggestion changes, the page shows **This agent changed**. Select **Show latest** to read all the details again. Until then, the form keeps the previous assignment revision. The server refuses a change with an old revision.

**Agent links** uses the target search from **Live** for this run. **Recent alerts** shows up to ten events for this durable run or this specific legacy stream. For a durable run, select **All alerts of this agent** to filter **Alerts** by device and agent session. The page excludes legacy alerts with the same session ID. The address must include `deviceId` with `agentSessionId`. **Remove agent filter** keeps the device filter.

### Agent alerts

Select **Alerts** to see up to 50 events per page in server order. The list includes requests for input, reported errors and finished turns. A finished turn gives no information about task completion. **Resolved** means that a later observation showed the agent at work again. Otherwise a past request shows **Outcome unknown**.

The address keeps the state, kind, device, profile and period filters. Back, Forward and reload restore the applied values. Empty state, kind, device and profile fields mean **All**. Wait for the filter button to become available. If the address specifies **Custom range** without the date fields, the page uses **Last 30 days**. For a custom range, enter both dates. A preset period ignores dates in the address. **Next page** and **First page** keep these filters. The server uses calendar days in your account time zone and the time of receipt. If the time zone is unavailable, the page shows a message and uses UTC. The default period is **Last 30 days**. The server keeps 30 days of alerts in view. Current requests appear in all periods.

The page identifies the notification kinds that were off when the page opened. All kinds stay in the list. Each unread count uses the latest settings in **Preferences**. **Live** reads this number when the page opens and when you select **Refresh**. If a link change interrupts the read, the update after the change requests the count again. **Alerts** checks the summary each minute while the page is visible. If the newest alert or the number of current requests changes, select **Show latest** to load the first page. The list stays in place until you request a page.

Opening the page leaves all read marks unchanged. **Mark all as read** includes other pages and hidden alerts through the newest alert known when the page opened. The page changes the marks only after confirmation. If the result is unknown, try again. The same limit applies. If the limit has expired, the page reloads.

## Data access (Implemented, v0.0.5)

- Server components call the module functions directly: `getMe` (`src/modules/identity/me.ts`) and `listWorkspacesForUser` (`src/modules/workspaces/queries.ts`). The `/api/v1` routes use the same functions. Thus the user interface does not duplicate business logic (`AGENTS.md`: "Do not duplicate business logic between clients").
- A server-side request to `/api/v1` is not used. It would need the cookie and an absolute URL, and it would refresh the session without a way to send the new cookie to the browser.
- In the browser, the user interface uses the REST API like other clients: `SessionKeepAlive` sends `GET /api/v1/me` and reads the response body to its end, so that the request finishes (refer to "Page sessions" in [docs/security.md](security.md)).
- The forms call the Better Auth endpoints under `/api/auth` with plain `fetch`.

## Settings (Implemented)

Open **Settings** from the sidebar. Each tab has a link. The server sends the selected tab as HTML. You can read the settings without JavaScript. Enable JavaScript to change settings or download an export.

- **Account** (`/app/settings`) shows your display name, sign-in email, verification status and membership date. You can change your display name. To verify your email, request a code and enter it on this tab. If you lose the reply, select **Verify email** again with the same code.
- **Preferences** (`?tab=preferences`) saves each change separately. The controls show the values that the server returns. You can select a theme, time zone and default currency. Existing amounts keep their original currency. You can show or hide the setup checklist. Agent notifications for requests, verified errors and finished turns appear only in DevAxis.
- **Security** (`?tab=security`) lets you change your password, request a reset link or end sessions. You can sign out here or end all other sessions.
- **Integrations** (`?tab=integrations`) links to projects and Herdr devices. Each project has its own read-only GitHub connection. You can create and revoke CLI tokens for your Personal projects.
- **Billing** (`?tab=billing`) shows your plan and billing controls. Platform administrators also see the administration link. Checkout return links with `?billing=` open this tab.
- **Data and privacy** (`?tab=data`) has your personal export and **My feedback**. Owners and Admins can download a workspace ZIP file directly. Each export has a limit of 4 MB or 20,000 records. The page shows up to 20 workspaces. Links with `?cursor=` still open the specified page. Each Team has links to **Team members** and **Team sharing**. Sharing is off until you enable it for that Team.

The **Integrations** tab shows up to 100 of your CLI tokens. Active tokens come first. The list includes archived projects. To see the tokens for one project, open **Settings** in the project. Go to **Terminal tokens**.

1. Select **Create token**.
2. Select a Personal project that is not archived.
3. Select **Timer start**, **Timer control** or **Task read**.
4. Select **Create token**.
5. Select **Copy token** before you close the dialog.

The token expires after 30 days. The dialog clears the token when you close it, leave the page or lose your session. To stop access, select **Revoke** and confirm with **Revoke token**. If the browser cannot confirm a change, it requests the list again. Check the list before you try again. Revoke a new token if you did not receive its value.

A password change ends all other sessions and cancels open reset links. Select the checkbox to disconnect CLI tokens and agent devices as well. The password row shows “Password changed. Use your new password the next time you sign in.” Then the page checks the session with `GET /api/v1/me`. This check stops after ten seconds. Only a `401` response affects the page.

Each Security row shows the result of the last attempt for that action. The password row keeps a length or confirmation error if the dialog closes when the session ends. A missing response or a `5xx` status leaves the result unknown. For a password change, the row shows “We could not confirm the change. When you sign in, try the new password first, then the previous one.”

When the session ends, the page clears the fields and closes the Security dialog immediately. The page stays open if any row has a pending, successful or unknown result. It shows “Your session ended. Sign in again to continue.” and a **Sign in** link. A pending row shows “Working…” until the response arrives. A refusal status is sufficient to decide whether to go to sign-in. If no other result keeps the page open, the browser goes to sign-in without waiting for the error details.

A reset link request keeps all sessions active. When you complete the reset, DevAxis ends all sessions and revokes CLI tokens and agent device enrollments.

## Account billing (Implemented in the repository, v1.0)

In **Settings**, open **Billing** to read the effective plan and its source. If the account has a Stripe subscription, the Billing section shows the saved status and current period end in UTC. When the test-mode billing configuration is complete, **Upgrade to Pro** is available for Free accounts. **Manage billing** is available for accounts that have a saved Stripe customer. The buttons open the corresponding Stripe session. A pending request disables both buttons.

After Checkout, the Settings page shows a success or cancel notice. The plan comes from the saved plan grants. The webhook updates the Stripe grant when Stripe confirms the subscription. With test billing, the page shows **Test mode**. When billing is disabled, the page shows **Production billing is off.** The buttons and return notices are hidden.

The platform admin user page shows the source of each grant and labels the reserved Stripe service actor as **Stripe**. An active admin grant has a revoke control regardless of which grant gives the effective plan.

## Forms (Implemented, v0.0.5)

- Each field has a label and an `autocomplete` value (`name`, `email`, `new-password`, `current-password`).
- The **Set password** form takes the account name and a password with 15 to 128 characters. The server checks the password length.
- The registration and activation forms accept names with a maximum of 200 characters. The server checks the name length.
- During a request, the submit button shows a pending text and is disabled. A second submit cannot occur.
- The browser checks the fields before submission. Each invalid field shows its message in an alert. The first invalid field gets focus.
- If the server refuses a request or the connection fails, one alert below the fields gets focus. Each affected field refers to this alert with `aria-describedby`. A local error can appear at the same time.
- A new response replaces the previous message. An edit clears a message only if the message applies to that field. For example, a change to **Email** clears a mail request confirmation. A change to **Name** keeps a registration refusal.
- The server can mark **Email** or the password field as invalid. The shared sign-in error marks both fields. A change to either field clears that error. A server refusal never marks **Name**.
- A message about a link, a rate limit, the connection or the server stays visible during edits and local checks. These messages do not mark any field as invalid.
- After registration, the browser opens **Check your email**. The verification link opens **Set password**. After sign-in, the browser goes to `/app`. After sign-out, it goes to `/sign-in`.
- (From v0.0.6) Each form has `method="post"` and the path of its page as `action`. Without JavaScript, the submit button stays disabled. A notice explains that the form needs JavaScript. The reset and verification links show a notice until the page can read the token. A direct form submission keeps credentials out of the URL. Refer to "Forms without JavaScript" in [docs/security.md](security.md).

## Application frame (Implemented, U1)

Select **DevAxis** or **Overview** to open the overview. On a narrow screen, select **Open menu** first. On a wide screen, select **Collapse sidebar** to show only the icons. Move the pointer to an icon or use Tab to see its label. The hint follows the icon when you scroll or resize the window. It stays inside the window. Select **Expand sidebar** to show all labels. The [sidebar cookie](security.md#sidebar-preference-implemented-u1) keeps this setting on page loads.

Long navigation labels wrap in the narrow menu. With JavaScript off, the wide sidebar shows the labels even if you saved the collapsed view. You can follow navigation links before JavaScript starts. On a narrow screen, select the area outside the menu to close it. If the browser does not support popovers, the navigation stays on the page. **Sign out** and **Collapse sidebar** stay disabled until JavaScript is ready. **Send feedback** appears when the form is ready.

Open the workspace switch below the logo. **Personal** opens the overview. Each Team link shows your role and opens the Team project list. Select **More Teams** to load the next page. After the last page, **All Teams shown** replaces the button. **Team invitations** opens the inbox. **Create Team** moves focus to the form heading on **My teams**.

When the workspace switch is open, a press outside its list closes only the switch. This applies to touch, mouse and pen input. On a narrow screen, the navigation menu stays open. Press again to use a link or control behind the switch.

A tap can activate only the control that you touched first. When you select a workspace link with a pointer, the list stays above the page until navigation. A double tap follows the link once. A press on **Loading…** does nothing. If you use the keyboard to load more Teams, focus moves to the first new Team or to **All Teams shown**. If you use the keyboard to retry the first page and there are no Teams, focus moves to **Personal**. You can cancel this focus change with a key, a pointer, the scroll wheel or a change of focus.

The server checks membership before it builds the workspace links. A Team Member sees **Projects**, **Time tracking** and **Team**. The project page shows the timer and links to tasks, personal time records and received reports. The owner also has links to **Finances** and workspace settings. A Team administrator has a link to workspace settings. Each page and API operation checks access separately.

The page renders `PageHead` in the first HTML response. It contains the page heading, workspace name and page actions. **Tasks** and **Settings** show **Across workspaces**. A detail page shows a link to its parent. The heading stays in the detail view. Page tabs start below the top bar. The main area uses the available width. Text and single-column forms have a shorter line length.

**Beta** opens the beta notice. **Team** opens the team list in Personal. In a Team, it opens the current Team. The workspace switch shows **Workspace settings** after the workspace list if you have access. Use **Settings** for your account. **Help & feedback** contains **Get started**, **Send feedback**, **My feedback** and **About the beta**. Open your profile to select **Settings** or **Sign out**.

After the page loads, the top bar reads `GET /api/v1/connection-status`. It reads again when you return to the tab and once a minute while the tab is visible. When you open **GitHub** or **Herdr**, the list shows **Checking** until the new status arrives. This also applies when you return to a tab with an open list. If the read fails, the bar and the list show **Unknown**. A hidden tab waits until you return. A GitHub problem takes priority over an unknown status. Herdr shows how many devices are online if only some are online.

If a list update removes the row with keyboard focus, the list gets focus. Press Escape to close the list. If Shift+Tab moves focus to a control under the list, the list closes.

The open project and the bar compare the repository name after each read. They use the name only while access is verified. A missing project means no connection only if the bar received the full list. If the values differ, the side that received its answer first reads again. If the same difference remains, the other side reads again. Each side tries only once until the values agree or the pair changes. This applies to the project heading, project **Overview** and **GitHub**. A new check time leaves text, filters and dialogs in place. **Projects**, the main **Overview** and **Devices** keep their own results.

The page also asks the bar to read again after a confirmed repository or device change, or if GitHub refuses access or permission for a list. If a check or Team sharing changes only the time or permissions and the reply is lost, the bar can show the previous result until its next read.

In the bar, only **Check now** starts GitHub checks. The button applies to the most recent 50 connections. It checks up to 20 **Unknown** connections that you can check. The oldest check comes first. At most two checks run at the same time. Leaving the page stops the queue. Open the project for connections outside this list.

## Components and accessibility (Implemented, U1)

- The Tailwind tokens in `src/app/globals.css` use the system color scheme. The root element can set `data-theme` to `light` or `dark`. The server saves the choice in the account preferences and sets the appearance cookie. Print uses light colors.
- The controls in `src/components/ui` use native HTML. Give each field a label. Use a link with `aria-current="page"` for the active page tab. Give a dialog an accessible name. Open it with `showModal()` so the browser restores focus when it closes.
- `@devws/contracts/project-mark` defines the eight colors, ten icons and the default for a project ID. Keep the order and calculation stable. `src/lib/project-mark.ts` maps each color to its light and dark styles.
- The project list, project page and project GitHub page show the project name with its icon. `ProjectMark` uses each saved value. For each null field, it uses the default for the project ID. The Owner can change these values through the [project API](api.md#project-colors-and-icons-implemented-p6a).
- The skip link moves focus to the main content. Escape closes the workspace switch first. Press Escape again to close the narrow menu. The sidebar shortens long names on one line. The overview shows the full names.

## Logs (Implemented, v0.0.5)

Server components run outside the `/api/v1` handler and outside a request context. Their log lines have no `requestId`.

An unexpected error in the page data loading is logged as `page.unhandled_error` with `error: { name, code }` only. The page then throws a generic error (`Page request failed`) and the error page shows. Refer to "Server component errors" in [docs/security.md](security.md).

If a frame read fails, the server logs only the error class and safe code as `page.unhandled_error`. The server returns HTTP 200 so that you can read the error and select **Try again** without JavaScript.

After a frame read error, the **Try again** link keeps focus when JavaScript starts. You can then use the link to reload the full address. Before startup, the link keeps the path and query parameters. The browser does not send the fragment (for example, `#main-content`) to the server. The link cannot restore it.

## Deviations from the plan

| Plan                                            | v0.0.5                                                                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proxy.ts` does an optimistic cookie check only | The proxy also sets the Content Security Policy with a nonce. `docs/security.md` planned the CSP for v0.0.5, and a nonce CSP needs the proxy.                                                                       |
| Pages can be static                             | The root layout calls `connection()`. All pages render on request, because Next.js adds the nonce only during dynamic rendering.                                                                                    |
| shadcn components with Base UI (`base-nova`)    | The components use native HTML elements. This prevents the dependency `@base-ui/react`.                                                                                                                             |
| README: E2E tests in v0.0.5                     | The E2E tests stay in v0.0.6, as the plan says. v0.0.5 used a browser check outside the repository.                                                                                                                 |
| No statement about a return URL                 | There is no return URL. After sign-in, the browser always goes to `/app`. Thus an open redirect is not possible.                                                                                                    |
| Sliding session on each session check           | Server components read the session without a refresh. `SessionKeepAlive` refreshes the session through `GET /api/v1/me`. The project does not use the Better Auth plugin `nextCookies` (refer to docs/security.md). |

## Team projects (Implemented, v0.4)

Open **Projects** on the Team card. Select a project to see its name and Team. The Team Owner can select **New project** on **Active**. After creation, the Owner selects **Open project** above the list. The Team Owner can rename, archive, or restore a project in project **Settings**. The Owner can also open **Time summary** on the Team card and manage project rates and time entries. Members who lose access to the Team also lose access to its project pages.

## Team task reads (Implemented, v0.4)

Open **Tasks** on a Team project page. Select a task to read its type, priority, status, description, and assignee. Only the Owner can edit task details, archive tasks or restore tasks. Members can create tasks from **Overview**, from **Tasks** across projects or through the API. Members who lose access to the Team also lose access to its task pages.

## Team task assignment (Implemented, v0.4)

On a task page in an active project, the Team Owner can select a current Team member in **Assign to**. Select **Unassigned** to clear the assignee. Select **Save assignment** to save the change. Team members can see the assignee on the task page and task list. On an active task, a Member can select **Take task** if the task has no assignee. The assigned Member can select **Give back** to remove the assignment. Tasks in archived projects are read-only.

## Team task status (Implemented, v0.4)

In an active Team project, a Member can open an active task assigned to them, select a status, and select **Save status**. The Owner can change the status in **Edit task**.

## Team project status overview (Implemented, v0.4)

Open **Projects** in a Personal or Team workspace. **Active** and **Archived** show the task counts for **To do**, **In progress**, and **Done**. The counts exclude archived tasks. The Team list shows **Working** or **Paused** only for people who share their status and project. Other people can also work on the project. The server sends tracked time and budgets only to the Owner.

## Invoice preparation (Implemented, v0.6 fourth slice)

1. As the workspace owner, open **Invoices** on a project. This opens **Finances** with the project filter. Old project invoice links open the first page of the same list.
2. Select **Prepare invoice**. If the project has no client, assign a client in project **Settings** first. Restore an archived project before you assign a client.
3. Select up to 100 entries in one currency on the same page. **Select all** applies to that currency on this page. Pages follow the order in which you recorded the work, newest first. Each page shows the latest start time first. Work times use your account time zone. Project and client names use the same labels as the invoice list. Only entries with the same text and work times show the last eight characters of the entry ID.
4. Check the line text, rates, duration and total. Each row shows the amount for that entry alone. The total uses the rates and seconds for all selected entries. Rounding can change individual line amounts on the draft.
5. If necessary, enter a due date. A draft can have a past due date. You cannot finalize it until you change or remove that date.
6. Select **Create draft**. If the client or entries changed, check the selection again. If the result is unknown, check the project drafts before you try again. A draft holds the work until you discard or finalize it. Finalization assigns the work to the invoice permanently.
7. Check the due date and the text that the client will read. Each line can have up to 200 Unicode code points. If you enter more, the field keeps the full text and shows the count. In Chromium, a group of pasted line breaks becomes one space. At each end of the pasted text, the field adds a space only if text would otherwise join. The field shows the caret at the end of the pasted text. Press Ctrl+Z to undo the paste. Press Ctrl+Shift+Z to redo it. The other lines keep their edits. If the field reports a line break, replace it with a space. If you clear a line that was blank, it stays blank. Select **Use the task title again** to copy the current title on save. If no task is available, the server uses the saved project name. It never copies private session descriptions.
8. Select **Save changes**. If the draft changed elsewhere, select **Check again**. Compare your input with **Saved values**. Select **Use saved version** to replace your input.
9. Open **Print view** on the invoice detail page. Select **Print invoice** to open the browser print dialog. Each printed draft page shows **Draft invoice**.
10. Select **Finalize invoice** and confirm to assign an invoice number. Select **Discard draft** and confirm to remove a draft and release its entries.

The picker includes eligible time in active and archived projects. It shows saved billable time only when all seconds have saved rates in one currency and the source has no invoice claim. The saved invoice shows its original client, project, work intervals in your account time zone, durations, hourly rates, amounts, and currency. If a line has more than one rate segment, it shows the duration and amount for each segment. See [Invoice records](database.md#invoice-records-implemented-v06-fourth-slice).

## Manual invoice payments (Implemented, v0.6 fifth slice)

Open a finalized invoice in **Finances** as the Personal or Team Owner. Check the amount paid and the open balance. **Overdue** means that the due date has passed in your account time zone and a balance remains.

1. Select **Record payment**.
2. Enter the amount in the invoice currency. The empty field shows the open balance as a hint.
3. Check **Date received**. The initial value is today in your account time zone.
4. Select **Confirm payment**.

If the server refuses the first request, you can change the amount or date. A change to either value starts a new request.

If the result is unknown, the payment may already be recorded. The page reads the history again and locks the amount and date. Select **Retry payment** to send the same request ID and values. The warning stays visible while the page sends the request and reads the history. Each retry error appears with the warning. Focus moves to the message. The values stay locked until the server confirms the payment or you confirm cancellation.

To end the operation, select **Cancel** and confirm. Focus returns to the payment button if it is still available. Otherwise, focus moves to **Payment history**. Check the history before you select **Record payment** again. Each new dialog starts a separate payment, even for the same amount and date.

After confirmation, the page checks the history for a reversal of that payment. If the page cannot read the history, it keeps the confirmation and shows **Unknown** for the status and balances.

To correct a payment, select **Reverse payment**. Check the amount, date and payment reference. Select **Confirm reversal**. The history keeps the payment and the full reversal in recording order. Enter a replacement payment if necessary. The print view excludes payments.

## Development cost report (Implemented)

1. Open **Finances**.
2. Select **Reports**.
3. Use the same period controls as **Overview**. For a date range, open **Choose dates**. Enter both dates. Select **Show report**.
4. Select **Download CSV** to get the same workspace and period as a file.

The **Download CSV** button becomes active when the page scripts can check the CSV time zone and both dates. If they differ from the report, the page stops the download. Select **Reload report** to keep the same dates in the current account time zone. Check the figures before you download again.

The initial period is the full current month in the Owner's account time zone. The page shows the time zone. If the time zone is unknown, the page uses UTC. Old links with `start` and `end` now use account dates. Both dates are included. Work that crosses a date boundary counts only for the time inside the period. **Timesheet export** opens the export form in **Week** on the Time page. The form uses UTC dates.

**Projects** includes archived projects. The longest tracked time comes first. Each project has one row per currency. Only the first row shows total tracked time and billable time without a rate. Select **Project rates** to check the rates. The billable amount excludes work without a rate. Budget usage compares the period amount with the current positive budget in the same currency. The page and CSV have no filters. Use **Overview filters** to limit the overview to a project, client or currency.

**Paid** and **Open** apply only to invoices finalized in the period. The last day includes payments and reversals. **Overview** uses the payment date for receipts and includes open balances from all dates. If more than 500 projects match, select a shorter period. Refer to the [report rules](v0.6-closeout.md#report-rules-implemented).

## Beta notice and feedback (Implemented, v0.9 slice 2)

- Select **Beta** next to the logo to open the public notice. The notice explains beta testing, feedback, and data handling.
- Open **Help & feedback**. Select **Send feedback** to open the form. Select a category and enter a message. **Include current page path** is selected by default. Clear it to omit the path. The form sends the pathname without the query string or fragment. The dialog supports keyboard focus and Escape.
- **Cancel** and Escape keep your feedback text in memory. Until you clear the message or the server confirms the submission, **Sign out** asks before you leave. The browser can also ask when you follow a link to another document, use Back or Forward, reload the page in the browser or close the tab.
- The app can open or reload a page after an action, when your session ends or when you lose access. This includes a **Reload** button in the app. You lose unsent feedback without a question when the app changes the page. Other forms keep their usual warnings.
- If the session ends after a password change, you can copy a refused message. Each time you open **Send feedback** again, the app checks the account before it shows the message. You can see the text if you are signed out or use the same account. The app discards the draft when you send it successfully, clear the field, leave the page or change accounts.
- Escape, **Cancel**, the request deadline and leaving the document stop a pending send. This also applies when the page reloads after an account change. The server can still save a message that it has received. Check **My feedback** before you send the message again.
- In **Settings**, open **Data**. Use the link under **My feedback** to see your submissions and their current status.
- In **Platform administration**, select **Feedback** to filter submissions by status and category. Select a submission to see its details and update its status or admin note. The page shows message text, notes, and paths as plain text.
