# Download what got done as a spreadsheet

For the physiotherapist, who wants to see which exercises happened when. `GET /api/groups/:id/export?from=2026-12-01&to=2026-12-31` gives a CSV with the day, the task and who ticked it.

Cells are quoted, and a task called "=1+1" can't turn into a formula in Excel.
