# Make "recent foods" quick again

Opening the food log reads every entry the person ever made to find the last twelve foods. For me that's 9,000 rows and 40 ms, and it grows every day.

This index holds exactly what that query needs: the newest entry of each food, per person.

The migration runner puts each file in a transaction, so `concurrently` isn't possible. Building it on 60,000 rows took 0.1 s here; writes to the food log wait that long.
