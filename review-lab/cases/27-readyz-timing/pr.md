# Show in /readyz how long the checks take

When the app is slow, the first question is whether the database or the cache is. `/readyz` now says how many milliseconds each check took, so a quick look tells you.

```
{ "status": "ready", "checks": { "database": { "ok": true, "ms": 2 }, "cache": { "ok": true, "ms": 1 } } }
```
