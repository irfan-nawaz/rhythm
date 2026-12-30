# Which version is running

After a deploy I want to see from my phone whether the new version is live. `GET /api/version` says which build the API is, from the new `APP_VERSION` setting. The image build can fill it in; without it, it says "dev".

It's public on purpose: the status page asks for it without signing in, and it tells nobody anything they couldn't guess.
