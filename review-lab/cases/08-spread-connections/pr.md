# Let live connections move to new pods

Each open screen holds one connection to one API pod for as long as it's open. After scaling up, the new pods sit there with none, because nobody reconnects.

A connection now ends after about an hour (between 55 and 65 minutes, so they don't all end together). The browser opens a new one within seconds and lands on whichever pod has room.
