# Add many tasks at once

Setting up a new home meant adding thirty tasks one by one. `POST /api/groups/:id/tasks/import` takes a list, up to 100, with the same fields as a single task.

It's all or nothing: if one of them isn't right, none are added, so you can fix it and send the whole list again. Everyone starts unassigned.
