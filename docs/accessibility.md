# Accessibility

## Browser checks (Implemented, v0.8)

CI runs axe-core 4.14.1 in Playwright Chromium against the production build and synthetic data. The scan uses the WCAG A and AA rules through WCAG 2.2 that axe can test. The tests also check the page heading, main landmark, skip link, keyboard focus, and focus order on main forms.

The suite covers registration, sign-in, email verification, password recovery, and the getting-started guide. In an authenticated session it covers the overview and checklist, account and workspace settings, project and task pages, timers and time entries, clients, invoices and print view, reports, team invitations, and Herdr devices and monitoring. The project header links to the GitHub page. The GitHub tests check the four lists, the details panel, the link dialog, Team consent and the Member view. They use synthetic accounts and local responses.

By default, the pages use the browser color scheme. The tests scan both schemes and check the reduced-motion preference.

## Team (Implemented)

On **Members**, press Enter on a member name to open **Member details**. Press Escape or select **Close** to return to the name. A role or status change keeps the panel open. If the member leaves the list, the panel closes. A dash gives no reason for an empty field.

**Remove member** and **Transfer ownership** replace the panel with a confirmation dialog. **Leave Team** opens a confirmation in **Management**. The confirm button stays disabled while the app checks the current members. Press Escape or select **Cancel** to stop the check. On **Members**, focus returns to the name button if it is still available. Otherwise, focus returns to the **Members** heading.

If a change to your role cancels an action, the page moves focus to the message. Each result or refusal on the page receives focus once. A list update keeps the same message in place. Opening **Member details** clears the message.

Use the **Teams** link in the Personal sidebar to open **My teams**. The workspace menu can move focus to **Create Team**. Tab moves between the name field and the submit button. The app warns you before you leave with unsaved text. If the app cannot save the creation key, the sign-out dialog tells you to stay and retry.

In **Management**, use the keyboard to select a Member in **Transfer ownership**. The confirmation stays disabled until you select a Member. Similar names have an ID suffix. Escape closes the dialog and returns focus to the button. In **Rename Team** and **Invite member**, confirm before you discard text. The invitation lists show the time zone with the expiry time.

In **Invite member**, **Rename Team** and **Create Team**, an error receives focus once per attempt. The message stays visible while you correct the text. A new dialog clears the previous result. If the app detects a change to the selected membership before submission, it disables confirmation and tells you what to do next.

In **Account** and **Incoming invitations**, the verification form keeps your code if the reply is lost. The controls become available again. You can select **Verify email** again without a reload.

On **Sharing**, use Space to change a switch. Focus moves to the result. To turn off last active, confirm the deletion or press Escape to cancel. If a settings check cancels the request, focus returns to **Share last-active range**. If the switch is unavailable, focus moves to the **My sharing preferences** panel. Browser checks cover both themes at 360 and 1440 pixels.

## Finances (Implemented)

Use Tab to reach the period and filter controls. Press Enter on **Choose dates** to show or hide the month and date fields. Press Enter on **Show figures in a table** to read the values for each date range. Each group of bars shows estimated earnings, finalized invoices and receipts in that order. The scale above the bars gives the currency and the limits. Negative receipts extend below the zero line. The table includes signed amounts. Use the arrow keys to scroll a wide table when it has focus.

The top bar and navigation show **Finances** on all finance pages. The links below the heading identify the current page. Project labels include **Archived** where applicable. The filters keep the saved spelling. A short identifier distinguishes names that differ only by invisible characters. It also identifies a name with no visible text.

On **Invoices**, press Enter on **Prepare an invoice** to show the projects. Use Tab to move through the filters and search field. The page announces unapplied filter changes, a download canceled by a search change, the loading state and the number of invoices shown. Each invoice link includes the saved names, date and row number. Draft links also show a short reference. On narrow screens, each row becomes a card with field names. The table keeps its column and row headers. Press Enter on **More invoices** to get the next page.

On **Prepare invoice**, press Enter on **Select all** for one currency. To select a single entry, move to its checkbox. Press Space. The checkbox name includes the invoice text and work times. If these are the same for more than one entry, the name also includes the last eight characters of the entry ID and the row number. The page announces the count, duration and total. Use Tab to reach **Draft due date** and **Create draft**. If the selection needs a check, focus moves to the message. The page gives a warning before you leave with a selection or a due date.

On one invoice, use Tab to reach the due date and the numbered line fields. If a line has more than 200 characters, the field gives the count. **Save changes** moves focus to the first line above the limit. In Chromium, the line field replaces pasted line breaks with spaces where needed to keep words separate. The field scrolls to the caret after the paste. Ctrl+Z and Ctrl+Shift+Z undo and redo the paste in that field only. Each work session has a card on narrow screens. The page gives a warning before you leave with unsaved changes. Tab and Shift+Tab stay in the draft and payment dialogs. Press Escape to cancel. If you decline to discard payment values, the dialog stays open. After a payment or reversal error, focus moves to the message in the dialog. If the payment result is unknown, the amount and date are read-only. The warning stays visible during retries and history checks. The dialog shows each retry error with the warning. After cancellation, focus returns to the action button. If the payment history no longer has that action, focus moves to **Payment history**. After a conflict, **Check again** shows the saved values without replacing your input. The history identifies reversed payments with **Reversed**. Each page of a printed draft has a **Draft invoice** heading.

On **Clients**, press Enter on **New client** to show the form. Select a client name to open the rename form. On narrow screens, client and budget rows become cards with field names. The table keeps its column headings.

After **Create client**, focus moves to the client link. The link keeps focus when the figures appear. After **Save client name**, focus moves to the updated heading. After you save a budget, focus moves to the confirmation. Press Tab to go to the next control. The next edit or save attempt clears the client confirmation. If the server refuses a change or does not confirm it, the page asks before it discards your entry. After a lost reply, you can still read and copy the entry.

On **Budgets**, each action includes the project name in its accessible name. The bar stops at 100%. The percentage shows the full value. **Over budget by** gives the excess amount. Press Escape to close the dialog. If you have unsaved changes, each press of Escape asks once. If you keep the changes, you can continue to edit the budget. If you discard them, focus returns to the button that opened the dialog.

On **Reports**, use Tab to go to the **Download CSV** button. Press Enter to download the file. The button keeps focus during the request. Select **Timesheet export** to go to the form heading in **Week**. A new visit moves focus to the heading. If the heading is in view, the page keeps its scroll position. Back and reload keep browser control of focus. Press Tab from the heading to go to **Start date (UTC)**. On a narrow screen, each row of **Projects** becomes a card. The table keeps its column headings. Each card also shows the field names. The bars show billable time with a rate, billable time without a rate and time that is not billable, from left to right. Read the durations in the project rows.

## Manual time (Implemented)

As Owner, press Enter on **Add time** in **Sessions**. Use Tab to move to the project or task button. Press Enter to open the search. Enter in a search field leaves the form open. Use Tab to go to a result. Press Enter to select it. Focus returns to the button.

After a save on **Add time**, focus moves to **Time entry saved.** Use Tab to go to the entry link. The first change to the next entry removes the message and link. Focus stays on the control you use. For a time that occurs twice, select the UTC offset below the time field.

If a description is invalid, the entry, timer and session forms mark **Description · Optional** as invalid and move focus to it. The field keeps the full text. If the text is too long, the alert gives the limit and the current character count. Other entry errors move focus to the error message.

The browser asks before you leave an unsaved entry. Cancel to continue the edit. The browser checks cover the filled form, a correction and a session interval in both color schemes at 360 and 1440 pixels.

## Timer on Time overview (Implemented)

Use Tab to go to **Your timer**. Select a project with the arrow keys. Press Enter on **Select task** to open the task search. Tab to a result and press Enter. Focus returns to the task button.

**Edit details** moves focus to the description. **Cancel** returns focus to the edit button if the timer is still active. A message explains why **Stop** is unavailable during an edit. You can still use **Pause** or **Resume**. After a timer action, focus goes to the result message. The clock has the accessible name **Elapsed work**. Screen readers do not announce each second.

## Work history (Implemented)

**Time overview** has a **Sessions** link. Owners also have a **Week** link. The current link has `aria-current="page"`. In **Sessions**, use Tab to go to the period controls, search field and filters. Use the arrow keys to select a period. After you apply valid custom dates, focus returns to **Period**. An invalid range moves focus to the error message.

Search leaves focus in the field. A status message gives the length limits or the read status. Use **Try again** after a failed read. Day headings separate the results. Press Enter on **Show more** to read the next page. Focus moves to the status message below the rows. A late response does not move focus back.

The browser checks cover both color schemes at 360 and 1440 pixels. They include an Owner view with saved work, an empty view and a Team Member view.

## Completed timer session (Implemented)

Press Enter on a session title or its stop time to open the page. The ordered list identifies each work interval and pause in text. Each time includes the UTC offset. The Owner can use **Correct** in the applicable interval.

**Edit details** moves focus to the description. Use Shift+Tab to reach the task controls. **Cancel** returns focus to **Edit details**. A new save message receives focus once. A conflict keeps your entries in the form. Compare them with the saved values before you use **Reload session**.

## Project pages (Implemented)

Use Tab to move through **Project sections**. Press Enter to open a page. The current section has `aria-current="page"`. The links wrap on small screens.

On Personal **Overview**, use **Log time** or **New project** from the keyboard. After an unconfirmed save, closing the dialog moves focus to a message with a **Projects** link. The message stays until you open **New project** again or leave the page. Otherwise, focus returns to **New project**. A checklist update keeps your draft and focus. The figures share one loading message for screen readers. Project names use up to two lines. The full name remains in the link and its title. Use **Help / Get started** to show the checklist and move focus to its heading. Each failed section has a **Try again** button. Project rows have text labels on narrow screens. The timer shows its state in text.

Use **Previous day** and **Next day** or the **Activity day** field to change the timelines. Use the links below the work chart in time order. Each link gives the project, work description or task, and time. **Show all** and **Show fewer** keep keyboard focus. An update for the same day or month keeps the lists, agent details and **Daily values** open. Focus stays on the same row. If an update moves that row past the first six work links or five agents, the list opens. If the row disappears, focus moves to the section heading. A new date starts with the lists closed. If the clock rules differ, the list gives the server totals without the chart. The legends keep the full project name for screen readers and in the title. In narrow areas, the value moves below the name and the total moves below the ring. Open an agent row for the times of each state. **Activity month** controls both monthly charts. Select **Group work by** to change the bars. Open **Daily values** for a table. The project list gives the time and share of each segment in the ring.

On project **Overview**, use the section headings to find the task list, GitHub activity and work information. Each bar has text with the values. An automatic check keeps focus on the active control. If a section removes that control, focus moves to the section heading. If the section disappears, focus moves to the project heading. A failed section has its own **Try again** button. To close **New task**, press Escape or select **Cancel**. Confirm before you discard changes. Focus returns to **New task**.

In project **Settings**, open **Edit project**. Tab and Shift+Tab stay in the dialog while the app checks access. Automatic checks keep keyboard focus on the current control. Each edited field has a live region. It announces **Saved now** and the new saved value if that value changes. If a save detects a conflict, focus moves to the first affected value. If all edits match the saved values, focus moves to the **No changes to save.** result. An automatic check lets you continue to type. Press Escape to cancel. If you changed the fields, confirm before you discard the changes. The **Remove repository link?** dialog also keeps focus inside it. A save moves focus to the result for that section. If the next read fails, **Try again** appears beside the result. Archive and restore move focus to the result after a successful reload. An error page can remove the result. If you lose access during a save, focus moves to the access message. A new CLI token receives focus so you can copy it once. **Hide token** returns focus to the button that created the token. The browser asks before you leave with unsaved changes.

## Tasks across projects (Implemented)

The task tabs, views and sort options are links. They work without JavaScript. Press Enter on the sort control to show the options. Use Tab to move to an option. Press Enter to select it.

**List** has one table with column headers. On narrow screens each row shows the field labels. **Board** has three regions with status headings and counts. Below 1024 pixels the regions appear one below the other. Each card has a task link. Pull request links open separately.

The filters have accessible names. Each filter chip is a button that removes one filter. A status message gives the search length limits. A failed column shows an alert and its own **Try again** button.

Press Enter on **Actions for** the task. Use Tab to select an action. Press Enter to apply it or Escape to close the menu. Use the same menu to move a card with the keyboard or on a touch screen. After the results load, focus moves to the task link. If the task left the view, focus moves to the message.

During a save, a link that must load a page in the same tab shows **Waiting…**. You can select a different link. A different link in the same tab, **Back** or **Forward** cancels the waiting link. A refusal or an unknown result also cancels it.

On first use, **New task** shows **Loading…** and keeps focus until the dialog opens. Escape and **Cancel** return focus to **New task**. On first use of **Assign task**, a status message outside the menu shows **Loading…**. If the download fails, focus moves to an alert with **Try again**. The dialog keeps focus during a save. A validation error gets focus next to the field. After creation, focus moves to the message with the **Open task** link.

If the app cannot confirm creation, the fields stay disabled. A conflict after **Try again** keeps the fields disabled. Select **Try again** to send the same request. Select **Start a new task** to edit the entries. Focus moves to a warning about a possible duplicate. Press Escape or select **Cancel** to discard the entries and the key. If the result is unknown, the page tells you to check the list. The workspace, project and member controls give different labels to choices with the same name.

If access changes or the session ends, the app removes the workspace data. If the open dialog contains text or a result is pending, focus moves to the panel heading. The panel announces the result without private names or links. A late result does not move focus again. Select and copy the title and description before you select **Reload page**.

## Task details (Implemented)

The task title is the main heading. On narrow screens the properties follow the description. The page shows the task status and priority as text. The **Assign to** list gives different labels to people with the same name.

Press Tab to move through the fields. Press Enter on **Save task** to save changes. Focus moves to the result message. A validation error marks the field as invalid. After a refusal, you can still select **Cancel**.

While you edit the task, **Archive task** is disabled. Its description tells you to save or cancel first.

After a conflict or an unknown result, **Cancel** is disabled. Press Tab from the alert to reach **Reload task**. Copy any text you need before you press Enter. The browser reloads the page and discards unsaved entries. When the task page opens, all fields show the saved values. These include the status and assignee.

For an archived task or a task in an archived project, **Back to tasks** opens **Archived**. The project and Team stay selected. If the selected Team has no archived tasks, the message refers only to that Team. The **Project** list identifies archived projects with **(archived)**.

You can also archive or restore a task from the task menu in **List** or **Board**. When the task leaves the view, focus moves to the message.

## Projects

Use Tab to move through the project controls. Press Enter to open a menu. Press Escape to close it. The selected tab, view and sort order have `aria-current="page"`. The task counts and saved repository status have text labels.

**New project** puts focus in **Project name**. The setup checklist opens the same dialog for the Owner on **Active**. Use Tab to move between **Icon** and **Color**. Use the arrow keys to select a named option in each group. Select **Default** to use the project default. The edit, archive and restore dialogs show the repository or **No repository** and the full project ID. The narrow Team list shows **Shared status** in each row.

During a project, security or CLI token action, focus moves to **Working…** while the controls are disabled. Tab and Shift+Tab keep focus on this status until the action returns a result or the request times out. Each write request has a 30-second limit. After you create a project, focus moves to the result above the list. Press Tab to go to **Open project**. The link includes the project name for screen readers. If you cancel a dialog after its control disappears, focus moves to the Projects heading.

## Account settings (Implemented)

The **Settings** navigation contains links to six tabs. The selected link has `aria-current="page"`. Each tab retains the **Account settings** heading and one skip target. Use Tab to move between links. Press Enter to open a tab.

The theme buttons use `aria-pressed`. The checklist and notification switches use `aria-checked`. Press Space to change a switch. Status messages announce saves. Alerts identify errors near the controls.

Security actions open a dialog. Escape cancels the action before submission. Focus returns to the button that opened the dialog. Each row uses `role="status"` to announce the latest result for its action. If the session ends and the page has a pending, successful or unknown result, the dialog closes. Focus moves to the session notice. Press Tab to go to the **Sign in** link. Results that arrive later stay in their rows.

On **Integrations**, use Tab to move between **Project** and **Permission**. Use the arrow keys to select a value. The dialog selects the new CLI token. Use **Copy token** or the keyboard shortcut for Copy. Escape closes the dialog and clears the token. Focus returns to the button that opened the dialog. If **Create token** or **Revoke** is disabled while the list updates, the result receives focus first. When the button is available again, focus returns to it only if you kept focus on the result. After a successful revocation, focus stays on the result. On **Data and privacy**, each download link has a status message.

Browser tests check keyboard operation, narrow screens at 360 CSS pixels, both color schemes and the password and token dialogs. They also check that the server sends readable content for each tab with JavaScript off.

## Herdr pages (Implemented, v0.9 slice 3)

The device list has labels for the device ID, enrollment time, and state. Each row control includes the device label in its accessible name. **Rename** moves focus to the name field. The result appears in the device row. Select **Revoke device** to open the confirmation controls. Focus moves to **Cancel**. Cancel returns focus to the revoke button. A successful revocation opens **Revoked** and moves focus to the device heading.

After enrollment, focus moves to **New device credential**. The page announces the result of **Copy**. If the browser refuses, copy the credential by hand. The browser asks before you leave with a visible, active credential or unsaved text. **Sign out** asks once, even if both conditions apply. The question stays open until you answer it or clear both conditions. The instructions for saving the credential appear next to it.

Select the agent name or **Unassigned** to open agent details. In **Alerts**, the name is plain text unless the alert belongs to an existing durable run. A suggestion has a separate question link. State labels include text. The name controls keep focus when an action becomes unavailable. After you confirm removal or answer a suggestion, focus returns to **Name and role**. Automatic checks keep focus on the current control. They do not announce changes. If **This agent changed** appears, select **Show latest** to read the new details. Focus moves to **Refresh**. The browser asks before you leave with text in a name or search field.

The **Live**, **Alerts**, **Names**, **History** and **Devices** links on **AI agents** identify the current page with `aria-current`. The **Alerts** link includes the unread count in its accessible name. Each unread event has a text label. On narrow screens each alert has a separate card with field labels.

On **History**, each bar has the same values in text. The table shows field labels on narrow screens. Press Enter on a date to open the day. Press Enter on **Show times** to read the intervals and marks for a run. The control name includes the agent and device. The **History** link in each name row includes the name.

The full labels of the applied filters can wrap below the form. On narrow screens the timeline shows only the start and end labels. The chart draws a thin line over the filled intervals for each very short interval. The marks for finished turns and input requests stay on top. **Show times** gives the exact times.

On **Names**, press Space to select a suggestion. The row tells you if you already selected the same name or reached the limit. Press Enter on **Confirm selected** to assign the names. The button gives the number of selected runs. Focus moves to **Names** if the last suggestion disappears. Use **Active** and **Archived** to change the list. The browser asks before you leave with an unsaved edit.

Each action button in a name row has the entry name in its accessible name. **Cancel** returns focus to the button that opened the question. The result includes the entry name. If the row disappears, focus moves to the next row or to the previous row if there is no next row. That row shows the result. If no rows remain, the result appears above the **Names** heading. Focus moves to the heading. The result scrolls with the page.

After the list changes, wait half a second before you press a row button or **Confirm selected** with the pointer. The page ignores a press that started before the change or during the delay, even if you release the button later. You can use the keyboard immediately.

On forms that warn you before you leave, **Sign out** also asks about unsaved entries. Focus moves to **Stay**. Select **Stay** to keep your entries. Select **Sign out anyway** to discard them and sign out.

Use the arrow keys to select a state on **Alerts**. Press Enter on **Apply filters** to load the results. Back and Forward restore the applied values and the date fields for the selected period. A status message gives the result of **Mark all as read**. Automatic summary checks are silent. If **Show latest** becomes unavailable while it has focus, it stays in place until focus moves away. The browser tests scan the list and the empty results with axe in both color schemes.

On **Live**, use Tab to move to a state count. Press Enter to select that state. Press Enter again to clear the state filter. The other filters and search text stay the same. Each state has a text label. On narrow screens the table shows one card for each agent. Select **Clear filters** to reset the search and all filters. Automatic updates do not announce changes. Focus stays on **Link agent session** if the agent becomes unavailable. If an update removes a **Remove link** button that has focus, focus moves to the **Agent links** heading. Otherwise, focus stays on the current control.

Open **Recent observed activity** or **Recent history** with Enter. The page uses headings for each group of history and activity. The tests open the groups and scan the monitor and device pages with axe. They also scan the open revoke confirmation and check the keyboard flow.

## Coverage limits (Implemented, v0.8)

Axe tests the rules it can evaluate in the loaded document. An automated pass does not establish WCAG conformance. The app uses inline confirmation controls. The tests check focus when an inline confirmation opens and closes. Manual checks with a screen reader, magnification, touch, and other browsers remain open.

List views can have empty and populated states. Detail pages need a saved record. Authentication forms use blank and filled input states. The HTML getting-started page links to the full plain-text guide.

## Report a problem (Implemented, v0.8)

Use the project issue tracker to report a problem. Include the page name, browser, operating system, and assistive technology. Give the steps to reproduce the problem and say what you expected to happen. Use synthetic data in any screenshot or recording. Remove account data and credentials before you attach a file.
