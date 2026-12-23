# Open the invite after signing in, from WhatsApp too

Someone who taps an invite and isn't signed in goes to `/login?next=/join/…`, and back to the invite after signing in. Links that go through WhatsApp's own browser arrive with `next` encoded twice (`%2Fjoin%2F…`), and those people ended up on Home.

`safeNext` now decodes it.
