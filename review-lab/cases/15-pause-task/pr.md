# Pause a task

Going away for two weeks meant deleting the daily tasks or editing each one. `POST /api/tasks/:id/pause` stops a task: it's off Today and sends no reminders. `DELETE` on the same address starts it again, from now on, without catching up on what was missed.
