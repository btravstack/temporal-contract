---
"@temporal-contract/worker": patch
"@temporal-contract/client": patch
"@temporal-contract/testing": patch
---

Make lifecycle handling explicit, and fix the bugs the implicit versions hid.

**worker**

- `TypedWorker.shutdown()` is now idempotent while a drain is under way. A
  second call on a `STOPPING` / `DRAINING` / `DRAINED` worker — a repeated
  `SIGTERM`, or one arriving after Temporal began its own shutdown — used to be
  a defect, so the documented `process.on("SIGTERM", () => worker.shutdown().get())`
  recipe crashed the process mid-drain. It is now an `Ok` no-op. Shutting down
  a worker that never ran, or already stopped, is still a defect.
- `workflowSaga`: a builder that is run more than once no longer judges a step
  that throws by the failure of an earlier run, which could run compensations
  for a defect.

**client**

- `handle.updates.*` can no longer have its validated `args` replaced by an
  `args` key smuggled into the options bag.
- A `DOUBLE` search attribute now rejects `NaN` and `Infinity` (a defect, like
  any other kind mismatch) instead of sending a value that encodes as `null`
  and silently does not index.

**testing**

- `testRig` builds its client and checks its start-method guard before creating
  the worker, so a failing guard no longer leaves an unowned worker holding the
  shared connection.
