# Show the next dates while making a task

"Every month on the 31st" leaves people guessing. The task editor can now show the next five dates before the task is saved: `POST /api/tasks/preview` takes the same fields and gives back the dates.

Monthly and yearly tasks step from one date to the next instead of testing every single day, because five birthdays are 1,826 days apart.
