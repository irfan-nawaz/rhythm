# Subscribe to Rhythm from Google Calendar

Google Calendar and Apple Calendar can follow a link. This gives each person one, with what's due in the next 60 days, worked out from the same schedules as the calendar page.

- `POST /api/calendar-feed` makes the link (a new one replaces the old), `DELETE` turns it off
- calendar apps can't sign in, so the secret in the link stands for the person; only its SHA-256 is stored, like invite links
- read-only: titles and times, nothing else
