---
"@temporal-contract/contract": patch
"@temporal-contract/worker": patch
"@temporal-contract/client": patch
"@temporal-contract/testing": patch
---

Make lifecycle handling explicit, and fix the bugs the implicit versions hid.

**contract**

- A zero timeout no longer counts as an activity bound. Temporal reads `0` (or
  `"0s"`) as "not set", so `scheduleToCloseTimeout: 0` satisfied the
  total-bound rule while leaving retries unlimited. Such options are now
  reported as unbounded, like an absent timeout.
- Validation messages that cross Temporal (`summarizeIssues`) no longer print
  path keys that could be input. For a record schema the key is data, so a key
  that is not a plain identifier, or is longer than 64 characters, is printed
  as `[…]`: `at scores[…]` instead of `at scores["jane@example.com"]`.
  `error.issues` and `formatIssue` are unchanged. **If you match on these
  message strings, non-identifier keys now read `[…]`.**

**worker**

- `TypedWorker.shutdown()` is now idempotent while a drain is under way. A
  second call on a `STOPPING` / `DRAINING` / `DRAINED` worker — a repeated
  `SIGTERM`, or one arriving after Temporal began its own shutdown — used to be
  a defect, so the documented `process.on("SIGTERM", () => worker.shutdown().get())`
  recipe crashed the process mid-drain. It is now an `Ok` no-op. Shutting down
  a worker that never ran, or already stopped, is still a defect.
- `workflowSaga`: each `run()` now tracks its own failure. A builder run more
  than once no longer judges a step that throws by an earlier run's failure
  (which could compensate for a defect), and a sibling builder off the same
  root — run concurrently, or from inside a compensation — can no longer make
  an unwind skip its remaining undos.
- `executeChildWorkflow`: an output schema that throws on a child that
  succeeded is now a defect, as it already was for
  `startChildWorkflow().result()`. It used to come back as
  `Err(ChildWorkflowError)`.
- `bestEffort` re-raises a raw `CancelledFailure` that arrives as a defect (a
  cancelled `sleep` wrapped in `fromSafePromise`) instead of handing it to
  `onFailure` and letting the workflow complete.
- A child workflow whose contract derives an empty or non-string workflow ID
  is a defect naming the contract, instead of an empty ID reaching Temporal.

**client**

- `handle.updates.*` can no longer have its validated `args` replaced by an
  `args` key smuggled into the options bag.
- A `DOUBLE` search attribute now rejects `NaN` and `Infinity` (a defect, like
  any other kind mismatch) instead of sending a value that encodes as `null`
  and silently does not index.
- `WorkflowExecutionNotFoundError` and `ActivityExecutionNotFoundError`
  messages now end with what Temporal reported, so signalling a workflow that
  already closed no longer reads as if the ID never existed.
- A workflow whose contract derives an empty or non-string workflow ID is a
  defect naming the contract, and nothing is started.
- `schedule.update` rejects a search attribute key whose own type differs from
  the declared kind. The value-only check let a `TEXT` key through for a
  `KEYWORD` attribute.

**testing**

- `testRig` builds its client and checks its start-method guard before creating
  the worker, so a failing guard no longer leaves an unowned worker holding the
  shared connection.
- `testRig` replays every run of a workflow ID a test starts more than once. It
  used to replay only the latest run and its continue-as-new chain, so an
  earlier run under a reused ID was never replayed — including closed runs
  under an ID whose latest run is allowlisted as unfinished. A test that reuses
  an ID may now fail on a replay it was silently skipping, and a run lookup
  that fails for any reason other than "not found" fails the test.
