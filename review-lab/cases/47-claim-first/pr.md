# Never send the same reminder twice

BullMQ can hand the same job to two workers (one stalls, another takes over). Both read "queued" and both send, so Papa's phone buzzes twice.

A worker now claims the notification first, in one update that only one of them can win. If a worker dies halfway, the claim runs out after two minutes.
