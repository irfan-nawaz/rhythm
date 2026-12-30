# Stop slow food searches after two seconds

Searching for a single letter scans the whole food catalogue. On a busy evening I've seen one of those take eleven seconds, with everything else waiting for a connection.

A search now gets two seconds. After that the database stops it and the person sees "Something went wrong" and can type another letter.
