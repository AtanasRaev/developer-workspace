# Time summaries and calendar

## Scope (Implemented, v0.1 fifth slice)

Open **Time overview** from the Personal workspace card. The calendar shows one week, from Monday to Sunday. The first view selects today in the owner's time zone. Use **Previous week**, **Next week**, **Today**, or the date field to change the selection.

The overview shows the week total, the total for each date, and project totals for the week and selected date. The selected date shows the saved entries and how much time each entry contributes to that date. Open an entry to view its details or make a correction. Archived projects appear with an **Archived** label.

The overview uses saved time entries. A timer contributes time after it stops and saves its intervals. A pause between intervals contributes zero seconds. A correction changes the totals for all dates that its old or new interval touches.

Monthly views, a timer dashboard, configurable weeks, earnings, billing, currency conversion, exports, and task attribution are outside this slice.

## Calculation and access (Implemented, v0.1 fifth slice)

Calculate the duration from elapsed whole seconds. Intersect each stored interval with the UTC intervals of each local date. Treat each interval start as inclusive and its end as exclusive. A skipped local date has no UTC interval. A local date can have more than one UTC interval. Keep the saved entry unchanged.

Use the time zone in the owner's preferences. Show a UTC fallback message if that time zone is unavailable. Use the same authorized reader for the page and the REST API. Check the Personal workspace owner before reading entries. Calculate the totals and page results from one database snapshot. Page the project and entry lists independently. The totals cover all entries in the selected week and date.

For a named time zone, the reader checks the local date of each whole UTC second in a nine-day search range. It yields between batches. Thus the reader can find disjoint dates and historical offset changes without an assumption about the interval between changes. UTC and fixed offsets use direct calculation.

Use the existing workspace and end-time index to find saved intervals. For each date range, read the entries that end inside that range and check the first entry that ends after it. The saved intervals in a Personal workspace do not overlap. Thus at most one entry extends past the end of a date range.

## Acceptance checks (Implemented, v0.1 fifth slice)

- Check the complete accepted range of time-entry dates. Include historical offset changes, skipped dates, and dates that begin more than once.
- Check that the bounded query uses the available index with dense synthetic history.
- Check that the seven daily totals add up to the week total. Check that project and entry pagination leaves the totals unchanged.
- Check access by the owner and rejection of unauthorized requests.
- Check archived projects, corrections, and stopped timer intervals.
- Check calendar navigation and return from a correction with the keyboard at a width of 320 px.
