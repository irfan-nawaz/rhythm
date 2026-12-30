# Move several expenses to another account at once

After importing a month of card payments by hand, all of them sit on the wrong account, and changing them one by one takes a while. This adds "Move to…" for a selection.

`POST /api/money/entries/move` takes the ids and the account, or null for "no account". Entries that aren't yours are left alone.
