# Delete old notifications

The notifications table only grows: 41,000 rows on my own server, and the page shows 30. The scheduler already deletes expired sessions once an hour; now it deletes old notifications too. Ones that are still waiting to go out stay.
