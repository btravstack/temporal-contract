# @temporal-contract/testing

## 8.0.1

### Patch Changes

- 3a988ec: Make lifecycle handling explicit, and fix the bugs the implicit versions hid.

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

- Updated dependencies [3a988ec]
  - @temporal-contract/contract@8.0.1
  - @temporal-contract/worker@8.0.1
  - @temporal-contract/client@8.0.1

## 8.0.0

### Major Changes

- 0aaa347: The activity leaf takes **helpers first, input second** — `({ errors, context }, args)`
  where it was `(args, { errors, context })`.

  oRPC is the reference shape for this family, because it is the most widely used
  of the three transports a `@btravstack/*` application composes: a developer
  arriving here has more likely seen `({ errors, context }, input)` than either of
  the others. The mint and compose calls already agreed across the three; the leaf
  a developer types by hand did not, and it is the one they relearn per transport.
  `@amqp-contract` moves with it.

  Every implementation that READS its input fails to compile until it is swapped,
  because the first parameter is now the helpers record. One that ignores its
  input keeps compiling with a parameter whose name lies — grep the
  implementations map for a leaf whose first parameter is not a helpers
  destructuring.

  `args` is on the helpers record as well as in the second parameter, which is
  oRPC's own shape — `ProcedureHandlerOptions` carries `input` and the handler
  still takes it positionally — so both spellings are the same call:

  ```ts
  place: ({ errors, input }) => …  // the spelling to reach for
  place: ({ errors }, args) => …   // or the positional shortcut, oRPC has both
  place: ({ input }) => …          // consumes neither errors nor context
  ```

  `ActivityImplementationFor` / `GlobalActivityImplementationFor` annotations and
  `@temporal-contract/testing`'s `runActivity` / `runActivityHandler`
  `implementation` option carry the same order.

  Closes #414.

- b5f8ea0: Workflows must now declare an `idempotency` mode. The client applies it to every `startWorkflow` / `executeWorkflow` / `signalWithStart`, and the worker applies it to every `context.startChildWorkflow` / `context.executeChildWorkflow` of that workflow. It is **not** applied to `schedule.create` — `ScheduleOptionsStartWorkflowAction` has no `workflowIdReusePolicy` field, so a schedule action pinning a fixed `workflowId` gets Temporal's own default (`ALLOW_DUPLICATE`) regardless of the contract's declared mode.

  Temporal's `workflowIdReusePolicy` defaults to `ALLOW_DUPLICATE`, which permits
  starting a new run when a previous run with the same workflow ID has **closed —
  including completing successfully**. For a workflow keyed `charge-${orderId}`, a
  retried start after a successful charge starts a second charge.

  Declare the intent once, on the contract:

  ```ts
  defineWorkflow({
    input,
    output,
    idempotency: "retry-if-failed", // re-runnable only if the previous run didn't succeed
  });
  ```

  | Mode                | Temporal policy               | Meaning                                                                                                                           |
  | ------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
  | `"once-per-id"`     | `REJECT_DUPLICATE`            | this workflow ID may run exactly once, ever                                                                                       |
  | `"retry-if-failed"` | `ALLOW_DUPLICATE_FAILED_ONLY` | re-runnable only if the previous run reached a Closed state **other than Completed** — Failed, Cancelled, Terminated, or TimedOut |
  | `"allow-duplicate"` | `ALLOW_DUPLICATE`             | Temporal's own default — unconditionally re-runnable after any Closed run                                                         |

  **Breaking:** the field is required. Existing workflows keep their exact current
  behavior with `"allow-duplicate"` — but the field is required precisely so the
  question gets asked once per workflow rather than inherited silently. (Temporal's
  own default is still `ALLOW_DUPLICATE`, and still governs `schedule.create`
  starts unconditionally — what changed is temporal-contract's effective
  behavior on the paths it does control.)

  `workflowIdConflictPolicy` is unchanged and remains a per-call option: whether
  re-running is safe is a property of the operation, while what to do about a run
  already in flight is a property of the call. An explicit per-call
  `workflowIdReusePolicy` still overrides the contract's mode.

- 2ddfac3: Family-consistency audit: `TypedWorker.create` replaces `createWorker`, and `OkAsync`/`ErrAsync` become the canonical pre-lifted constructors.

  **Breaking (worker).** The free `createWorker` function is removed in favour of a static factory on a new `TypedWorker` class — the worker-side sibling of `TypedClient.create` and the org's shared `Typed*.create()` shape (matching amqp-contract's `TypedAmqpClient.create` / `TypedAmqpWorker.create`):

  - `TypedWorker.create(options)` takes the same `CreateWorkerOptions` and returns `AsyncResult<TypedWorker, never>` — bundling/connection failures stay technical defects with a `TechnicalError` cause; unwrap with `.get()`.
  - `worker.run()` returns `AsyncResult<void, never>`: a worker that fails while running surfaces as a `TechnicalError`-caused defect and the underlying promise never rejects (safe to hold across a test without unhandled-rejection guards). `await worker.run().get()` rethrows at the edge.
  - `worker.shutdown()` delegates to the raw worker; everything else Temporal's runtime owns (`runUntil`, `getState`, …) lives on the `worker.raw` escape hatch.

  Migration: `createWorker(opts).get()` → `TypedWorker.create(opts).get()`, `await worker.run()` → `await worker.run().get()`, `worker.runUntil(...)`/`worker.getState()` → `worker.raw.runUntil(...)`/`worker.raw.getState()`.

  **Breaking (testing).** `createContractTest`'s `worker` fixture now exposes the `TypedWorker` (the raw Temporal `Worker` is at `worker.raw`).

  **Docs/idiom sweep (all packages).** Pre-lifted async results are now built with `OkAsync(value)` / `ErrAsync(error)` (canonical since unthrown 4.1) instead of `Ok(value).toAsync()` / `Err(error).toAsync()` throughout the docs, examples, and TSDoc; `.toAsync()` remains for lifting an existing sync `Result`.

- 533c796: Remove over-engineered surface found by a repo-wide complexity audit.

  **Breaking — `@temporal-contract/client`**

  - **Client interceptors are gone.** `CreateClientOptions.interceptors`,
    `ClientInterceptor`, `ClientInterceptorArgs`, `ClientInterceptorNext`, and
    `ClientCallError` are no longer exported, and `TypedClient.create` no longer
    accepts an `interceptors` array. Every client method already returns an
    `AsyncResult`, so wrap the call site with the combinators (`tapErrCases`,
    `recoverDefect`, `map`) or your own function instead.
  - **Tag bundles are gone.** `WORKFLOW_START_ERROR_TAGS`,
    `WORKFLOW_OUTCOME_ERROR_TAGS`, `WORKFLOW_RESULT_ERROR_TAGS`, the
    `tagPatterns(tags)` helper, and the `TagPatterns` type are no longer
    exported. List the tags a handler covers directly in one `.with(...)` arm —
    the per-error `*_ERROR_TAG` constants are unchanged, and the matcher's
    exhaustiveness check still forces the arm to widen when a union grows.
  - **Search-attribute values are no longer type-checked at runtime.** Passing a
    value whose JavaScript type disagrees with the declared `kind` is a
    compile-time error and is rejected server-side; the redundant runtime check
    (and its `RuntimeClientError`) has been removed. The check for an
    **undeclared** attribute name is unchanged — that one catches a silent
    failure to index.

  **Internal — no public API change**

  - `@temporal-contract/contract` drops `ValidateContract`, the compile-time
    mirror of `defineContract`'s runtime validation (a type-level `ms`-duration
    parser and name-collision detector). It was never exported; the runtime
    checks in `defineContract` were always authoritative and are unchanged, so
    every invalid contract is still rejected — at `defineContract` call time
    rather than at `tsc` time.
  - `@temporal-contract/worker`'s eight payload-validation error classes now
    share one message formatter. Class names, failure `type` strings, `direction`
    literals, scope-named fields (`activityName` / `workflowName` / `queryName` /
    `updateName`), and message text are all unchanged.
  - `@temporal-contract/testing` drops two lint-rules-as-vitest-specs that walked
    the source tree against hand-maintained allowlists.

- 69dc97d: Testing audit hardening — fixtures that isolate parallel files, tear down from any worker state, and fail where production fails.

  - **`createContractTest` runs each test file in its own Temporal namespace**, registered on the testcontainers server and used by both the worker and the clients, so parallel files polling the contract's real task queue no longer steal each other's tasks. The new `namespace` fixture names it. A `workerOptions.namespace` replaces it (and must already exist). The workflows are bundled once per file (`workflowBundle`) instead of per test; `workerOptions` no longer accepts `workflowBundle`.
  - **`testRig` / `createTimeSkippingContractTest` support workflows whose contract derives the workflow ID** (resolved with `workflowIdFor` for replay) and record `executeUpdateWithStart` starts.
  - **Teardown waits for a stopped worker from any state** (`STOPPING` / `DRAINING` / `DRAINED` included) with an explicit timeout, and checks `TypedWorker.shutdown()`'s result.
  - **`runActivityHandler` round-trips the input, the output and the failure details through the payload converter** (`defaultPayloadConverter`, or the new `payloadConverter` option), so a value that does not survive serialization — a `Date` under the JSON converter — fails as in production with `ActivityOutputValidationError`. An undeclared error name now surfaces `ContractMisuseError`.
  - **`RunActivityImplementation`'s helpers are the worker's `ActivityImplementationHelpers`**, so `idempotencyKey` can be destructured.
  - **Global setup:** a container that fails to start stops the ones already started; health-check retries default to 60 and are configurable (`healthCheckRetries`); the default images are pinned by digest; Postgres gets a random password per run and no host port; the Temporal health check uses the `temporal` CLI instead of the end-of-life `tctl`.
  - **Internal helpers left the public entries:** `resolveTemporalAddress` (`/extension`) and `isTerminalStatus`, `START_METHODS`, `skipReasonFor`, `extractStartedWorkflowId` (`/test-rig`) are no longer exported.
  - **Peers:** `@temporalio/*` floors rise to `^1.24.0` and `unthrown` to `^5.11.0`; `vitest` and `@temporalio/testing` are optional (`/activity` and `/workflow-bundle` need no `vitest`; only `/activity`, `/time-skipping` and `/test-rig` need `@temporalio/testing`). Migration: bump the floors.

- 6d77137: v8 audit remediation — a second full-surface pass hardening robustness, the unthrown integration, developer experience, and btravstack-family consistency before 8.0 stabilises.

  **All packages.**

  - ESM-only everywhere: `@temporal-contract/client` and `@temporal-contract/worker` drop their CJS output and legacy `main`/`module`/`types` fields; all four packages verify with `attw --profile esm-only`.
  - `@temporalio/*` peer ranges tightened from `^1` to `^1.16.0` — the real floor for the Schedule API and the top-level `@temporalio/common` search-attribute imports.
  - Error tags are exported as literal-typed constants (`CONTRACT_ERROR_TAG`, `ACTIVITY_ERROR_TAG`, `WORKFLOW_FAILED_ERROR_TAG`, …) so consumers match with `P.tag(CONST)` instead of hand-written strings; the classes consume the constants so tag and constant cannot drift.

  **`@temporal-contract/contract`:**

  - Type-helper renames to the family-standard `Infer*` prefix: `SignalNamesOf`/`QueryNamesOf`/`UpdateNamesOf`/`DeclaredErrorsOf` → `InferSignalNames`/`InferQueryNames`/`InferUpdateNames`/`InferDeclaredErrors`.
  - `defineActivity`'s `defaultOptions` key is renamed `activityOptions` (merge precedence unchanged), and its type `ActivityDefaultOptions` → `ContractActivityOptions` — the new name keeps the contract-level, portable subset distinct from Temporal's own `ActivityOptions`, which is what the worker-side `activityOptionsByName` overrides take.
  - Duration strings are validated against the `ms` grammar at `defineContract` time — `"5 minutos"`, `""`, and negative durations now fail at definition, naming the offending path, instead of at the worker.
  - Temporal-reserved names are rejected at `defineContract`: the `__temporal_` prefix and the exact `__stack_trace` / `__enhanced_stack_trace` query names.
  - Activity-only contracts are allowed — `workflows` may be `{}` when at least one global activity is declared (dedicated activity-pool task queues).
  - The typed-error wire encoding carries a provenance marker (`details[1] = { $tc: 1 }`). Data-less declared errors now require the marker to rehydrate, closing a false positive where any `ApplicationFailure` sharing a declared error's `type` string was surfaced as the typed domain error. A degrade-to-generic rehydration miss fires the new `onRehydrationMiss` diagnostic hook instead of failing silently.
  - The `/result-async` subpath is removed; the `_internal_*` helpers move behind a dedicated `@temporal-contract/contract/internal` subpath (not a public API).

  **`@temporal-contract/worker`:**

  - A shared activity referenced from several contract scopes must be implemented once at the global level or with the same function reference; two different implementations for one flattened name now throw at declaration time (previously the last one silently clobbered the rest).
  - The in-workflow handler binders are renamed to the `handle*` convention: `context.defineSignal`/`defineQuery`/`defineUpdate` → `context.handleSignal`/`handleQuery`/`handleUpdate` (no collision with the contract-authoring `define*` helpers or Temporal's own functions).
  - Previously-internal types are now exported so implementations can be factored out of the `declareWorkflow`/`declareActivitiesHandler` calls: `WorkflowContext`, `DeclareWorkflowOptions`, `WorkflowImplementation`, the child-workflow handle types, the signal/query/update handler-implementation types, `WorkflowInferActivity`, `DeclareActivitiesHandlerOptions`, `TypedContinueAsNewOptions`, plus the new `ActivityImplementationFor` / `GlobalActivityImplementationFor` helpers.
  - `qualifyFailure(errorType, options)` requires an `expected` discriminator (an error class, an array of classes, a predicate, or the explicit literal `"any"`). Causes matching `expected` are wrapped into the modeled `ApplicationFailure`; everything else — a `TypeError` from a bug, say — rides the **defect** channel instead of being mislabelled a business error. A matched inner `ApplicationFailure` with `nonRetryable: true` is inherited by default.
  - New `rethrowCancellation(error)` helper. Cancelling an activity call surfaces as `Err(ActivityCancelledError)`; generic error handling that folds every `Err` to a fallback would complete the workflow instead of cancelling it. The cancellation error classes' JSDoc documents the hazard and the helper. (See the separate uniform-activity-result changeset in this same release: this hazard now applies to every activity call, not only ones declaring an `errors` map.)
  - Async query/update schemas are rejected at bind time (`ContractMisuseError`) rather than on the first live request.
  - `context.continueAsNew` can no longer have its validated `workflowType`/`taskQueue` overridden through the options bag.
  - `ChildWorkflowError` carries a structured `workflowName`; the input/output `ValidationError` subclasses carry a `readonly direction: "input" | "output"`.
  - `TypedWorker.create` verifies workflow registration by default — a contract workflow missing from the `workflowsPath` bundle, or an export whose name differs from its `workflowName`, fails creation with a contract-aware message. Opt out with `verifyWorkflowRegistration: false`.

  **`@temporal-contract/client`:**

  - Workflow outcomes are first-class typed errors on `executeWorkflow`/`handle.result()`: `WorkflowCancelledError`, `WorkflowTerminatedError`, `WorkflowTimeoutError` (each retaining the original `TemporalFailure` as `cause`) — no more `err.cause instanceof CancelledFailure` digging the matcher can't see.
  - Update and query operational failures are modeled instead of leaking as defects: `UpdateFailedError`, `UpdateRejectedError`, `QueryFailedError` (the last covering Temporal's `QueryNotRegisteredError`).
  - `P`-composable tag bundles (`WORKFLOW_START_ERROR_TAGS`, `WORKFLOW_OUTCOME_ERROR_TAGS`, `WORKFLOW_RESULT_ERROR_TAGS`) and a `tagPatterns(tags)` helper collapse the recurring multi-tag `match` arms.
  - `handle.raw` exposes the underlying `@temporalio/client` `WorkflowHandle`.
  - `ContractClient` and `TypedScheduleClient` are no longer constructible directly (use `typedClient.for(...)` / the schedule accessor); `ContractClient` exposes readonly `contract` and `taskQueue` getters.
  - Client interceptors may patch only `input`/`signalInput`, never identity fields such as `workflowName`.
  - `TypedScheduleHandle.update()` validates the updated action's `args` against the contract when its `workflowType` is a declared workflow. Invalid `DATETIME` search-attribute values (`new Date(NaN)`) are rejected.
  - Internals: the imperative `assertNoDefect` thunks are replaced with `AsyncResult` combinator chains, so defects flow through channels without manual re-wrapping.

  **`@temporal-contract/testing`:**

  - The factories move to the family option-bag convention: `createContractTest({ contract, workflowsPath, ... })` and `runActivity(definition, { implementation, input, env? })`.
  - New `runActivityHandler(definition, { ... })` routes through the real `declareActivitiesHandler` wrapping — input parse, output validation, contract-error wire conversion, and rehydration — so a test exercises what production does, not just the raw implementation.
  - `@unthrown/vitest` is wired in; the package's assertions use `toBeOk`/`toBeErrTagged`/`toBeDefect`.
  - `testcontainers` is now an optional peer dependency, required only for `createContractTest`; the Docker-free `/time-skipping` and `/activity` entries no longer pull it in.

- e7a9ef4: v8 review remediation — the full-surface overhaul from the six-track 8.0 review. Headline breaks, per package:

  **All boundaries (client + worker):** payloads are now parsed exactly once, on the receiving side. The sender still validates (surfacing a typed `Err`/`ValidationError` early) but transmits the caller's original value, so transforming schemas (`z.coerce.*`, `.transform(...)`) apply once end-to-end instead of twice.

  **`@temporal-contract/contract`:**

  - `defineContract`'s structural validation is hand-rolled and strict (unknown keys rejected); the zod runtime dependency is gone.
  - `input` is optional on signal/query/update definitions — `defineSignal()` / `defineQuery({ output })` with no input means the handler receives `undefined`, no `z.void()` ceremony.
  - ESM-only build (the CJS artifacts and `main`/`module`/`require` conditions are removed).
  - `InferContractWorkflows` is deleted (trivial alias).

  **`@temporal-contract/client`:**

  - `TypedClient` is split from the contract: `TypedClient.create({ client })` is connection-scoped, and `typedClient.for(contract)` returns the contract-bound `ContractClient` with the workflow/schedule methods. A `readonly raw` escape hatch exposes the underlying `Client`.
  - `getHandle` is synchronous, returns `Result<TypedWorkflowHandle, WorkflowNotInContractError>`, and accepts `runId`/`firstExecutionRunId` options; handles carry `runId`/`firstExecutionRunId`; typed `startUpdate` joins `executeUpdate`.
  - `WorkflowNotFoundError` is renamed `WorkflowNotInContractError`.
  - `CreateTypedClientOptions` is renamed `CreateClientOptions` — the family-shared name for the `Typed*.create()` options shape (matching amqp-contract).
  - Schedule surface parity: typed `ScheduleAlreadyExistsError`/`ScheduleNotFoundError` on the error channel (instead of defects), plus `update`, `backfill`, and `list`.
  - The six unused `ClientInfer*` type exports are deleted.

  **`@temporal-contract/worker`:**

  - Invalid signal payloads are dropped and logged (`log.warn`), never thrown — `SignalInputValidationError` is deleted; a stale client can no longer terminally kill a workflow execution.
  - Contract misuse inside workflow code now raises a typed, non-retryable `ContractMisuseError` `ApplicationFailure` instead of a bare `Error`. The runtime consequence differs by where the misuse is caught: binding a handler for an unknown signal/query/update, or an async schema where Temporal requires synchronous validation, is caught from inside the running implementation and **fails the execution terminally**. An unknown workflow name or an activity whose options are unbounded is caught inside `declareWorkflow` at module top level, before Temporal invokes the workflow function — a throw there is a Workflow Task failure regardless of error class (`nonRetryable` never reaches a `FailWorkflowExecution` command), so it **stalls** the execution via workflow-task retry. That is deliberate: it lets a fix-and-redeploy recover in-flight executions.
  - Exported `qualify` is renamed `qualifyFailure` (no alias), and the deprecated `createWorkerOrThrow` is removed — use `createWorker(...).get()`.
  - `defineActivityMiddleware` is renamed `declareActivityMiddleware` — the family convention is `define*` for contract authoring and `declare*` for implementation-side APIs, and middleware was the one implementation-side holdout.
  - `activities` is optional on `createWorker`, and activity-less workflows no longer need `{}` entries in the implementations map.
  - `TypedChildWorkflowHandle` gains a typed `signals` map and `firstExecutionRunId`.

  **`@temporal-contract/testing`:**

  - New contract-aware fixtures: `createContractTest(contract, { workflowsPath, activities?, workerOptions? })` yields `{ client, typedClient, worker }` against the testcontainers server, and `runActivity(definition, implementation, input, { env? })` runs one implementation inside `MockActivityEnvironment` (vitest-free).
  - Configurable environments: `createTimeSkippingTest(options?)` / `createTimeSkippingEnvironment(options?)` forward `TimeSkippingTestWorkflowEnvironmentOptions`; `createGlobalSetup({ postgresImage?, temporalImage?, temporalEnv?, quiet? })` pins container images and env.
  - The package now peer-depends on `@temporal-contract/contract`, `@temporal-contract/client`, `@temporal-contract/worker`, and `unthrown`.
  - The time-skipping `testEnv` fixture is correctly typed (the fixture record previously declared a phantom `$worker` key, leaving `testEnv` untyped in consuming suites).

### Minor Changes

- 4e47875: Activities can declare an **idempotency key**, derived from their input:

  ```ts
  const chargeCard = defineActivity({
    input: z.object({ orderId: z.string(), customerId: z.string(), amount: z.number() }),
    output: PaymentSchema,
    // Key on what IDENTIFIES the charge, not on what describes it: one customer
    // placing two orders of the same value must not collide on one key.
    idempotencyKey: ({ orderId }) => `charge:${orderId}`,
  });

  chargeCard: ({ input, idempotencyKey }) =>
    fromPromise(
      gateway.charge(input, { idempotencyKey }),
      qualifyFailure("CHARGE_FAILED", { expected: GatewayError }),
    ),
  ```

  Temporal runs activities **at least once**, and nothing in the library helped
  with that until now — `idempotency` on a workflow is start deduplication and
  says nothing about an activity running twice. Being payload-derived, the key is
  stable across activity retries, worker crashes, and a fresh workflow execution
  with the same input.

  `helpers.idempotencyKey` is typed `string` for an activity that declares one and
  `undefined` for one that does not, so reaching for a key that was never declared
  is a compile error. `runActivity` hands over the same value.

  Good key sources: a business identifier already in the input, a dedicated
  `idempotencyKey` field the caller mints, or the workflow ID — which is
  per-execution and, when the contract derives it, a function of the payload.

- f31ce86: New `@temporal-contract/testing/test-rig` subpath: `testRig` builds the `TypedWorker` + `TypedClient` pair an in-process test needs against a `TestWorkflowEnvironment`, and registers an `onTestFinished` hook that replays every execution the client started — real replay-determinism coverage per test, with no separate replay pass to remember. Options include `replaySkipAllowlist`, a caller-supplied map of workflow-ID prefixes (with reasons) to skip when their execution is deliberately left non-terminal; it defaults to `{}` so a published rig never bakes in this repo's own fixture IDs. Also exports `isTerminalStatus`, `skipReasonFor`, and `extractStartedWorkflowId` for unit-testing the rig's own assumptions.
- 06df2a1: Accept Vitest 5 alongside Vitest 4: the `vitest` peer range widens from `^4`
  to `^4 || ^5`. The fixtures and `globalSetup` hook run unchanged on both; this
  repo's own suites now run on Vitest 5.
- 5ce03c7: New `@temporal-contract/testing/workflow-bundle` subpath: `bundleFor` (memoizes a `bundleWorkflowCode` call per `workflowsPath` within a test file), `withTaskQueue` (scopes a contract to a per-test task queue), `nextTaskQueueId` (a reproducible, non-random monotonic id generator), and `fixturePath` (resolves a sibling fixture file relative to the caller's `import.meta.url`, working from both `.ts` source and built output). Backs the mock-free `*.inprocess.spec.ts` test tier and is now the shared home for a path-resolution helper that was previously copy-pasted into every one of those spec files.
- 2cc0053: `createTimeSkippingContractTest({ contract, workflowsPath, activities })` — the
  one-call fixture for the **time-skipping** tier, the Docker-free counterpart to
  `createContractTest`. It owns the `TestWorkflowEnvironment`, the workflow bundle
  (built once per Vitest worker process), the worker, the `TypedClient` binding,
  and the replay-on-finish check, and hands the test `{ worker, client }`.

  Previously the tier with the better ergonomics was also the one that needed
  Docker: the time-skipping tier only offered `testRig`, which makes the caller
  build a bundle and manage the environment. `testRig` stays as the lower-level
  seam.

### Patch Changes

- 196fc12: Bump `unthrown` to `5.1.0` in the workspace catalog.

  No consumer-visible change: the peer range stays `^5.0.0`, which already
  admitted `5.1.0`, so nothing about the installed graph changes for anyone
  depending on these packages. Only the repo's own dev dependency moves.

  `5.1.0`'s public export surface is identical to `5.0.0`'s — 32 top-level
  exports, none added, none removed (compared by extracting the declarations from
  both packages' `dist/index.d.mts`). Verified against the full suite: typecheck
  12/12, unit 9/9, the in-process tier on a real time-skipping server (14 files /
  71 tests), and the testing package's own 52.

- 7150d3a: `createGlobalSetup` takes a `startupTimeoutMs` budget, three minutes by default, for each container to become healthy. Failed health checks inside the budget no longer count, so `temporalio/auto-setup` can create its schemas on a loaded Docker host, and the budget reaches testcontainers' own startup timeout, which used to stop the wait after 60 seconds. `healthCheckRetries` is deprecated; when `startupTimeoutMs` is unset it is read as the budget in seconds.
- Updated dependencies [4e47875]
- Updated dependencies [0aaa347]
- Updated dependencies [5fc2359]
- Updated dependencies [890d49a]
- Updated dependencies [8d1359a]
- Updated dependencies [d67b5b3]
- Updated dependencies [7bce4b2]
- Updated dependencies [196fc12]
- Updated dependencies [75ec554]
- Updated dependencies [fff11ff]
- Updated dependencies [a54a2f3]
- Updated dependencies [fe7bda3]
- Updated dependencies [b8b698e]
- Updated dependencies [3ed260c]
- Updated dependencies [29c8bc3]
- Updated dependencies [e4f5b0b]
- Updated dependencies [47a4bfe]
- Updated dependencies [b91f784]
- Updated dependencies [b5f8ea0]
- Updated dependencies [74433ea]
- Updated dependencies [5545236]
- Updated dependencies [5638ae4]
- Updated dependencies [2ddfac3]
- Updated dependencies [533c796]
- Updated dependencies [4ba6cf3]
- Updated dependencies [8f34de7]
- Updated dependencies [efec2b2]
- Updated dependencies [8e739fe]
- Updated dependencies [6d77137]
- Updated dependencies [e7a9ef4]
- Updated dependencies [be4b9c9]
- Updated dependencies [29c8bc3]
- Updated dependencies [274e340]
  - @temporal-contract/contract@8.0.0
  - @temporal-contract/worker@8.0.0
  - @temporal-contract/client@8.0.0

## 8.0.0-beta.15

### Patch Changes

- Updated dependencies [4ba6cf3]
  - @temporal-contract/contract@8.0.0-beta.15
  - @temporal-contract/client@8.0.0-beta.15
  - @temporal-contract/worker@8.0.0-beta.15

## 8.0.0-beta.14

### Patch Changes

- Updated dependencies [29c8bc3]
- Updated dependencies [29c8bc3]
  - @temporal-contract/client@8.0.0-beta.14
  - @temporal-contract/contract@8.0.0-beta.14
  - @temporal-contract/worker@8.0.0-beta.14

## 8.0.0-beta.13

### Patch Changes

- 7150d3a: `createGlobalSetup` takes a `startupTimeoutMs` budget, three minutes by default, for each container to become healthy. Failed health checks inside the budget no longer count, so `temporalio/auto-setup` can create its schemas on a loaded Docker host, and the budget reaches testcontainers' own startup timeout, which used to stop the wait after 60 seconds. `healthCheckRetries` is deprecated; when `startupTimeoutMs` is unset it is read as the budget in seconds.
- @temporal-contract/client@8.0.0-beta.13
  - @temporal-contract/worker@8.0.0-beta.13
  - @temporal-contract/contract@8.0.0-beta.13

## 8.0.0-beta.12

### Major Changes

- 69dc97d: Testing audit hardening — fixtures that isolate parallel files, tear down from any worker state, and fail where production fails.

  - **`createContractTest` runs each test file in its own Temporal namespace**, registered on the testcontainers server and used by both the worker and the clients, so parallel files polling the contract's real task queue no longer steal each other's tasks. The new `namespace` fixture names it. A `workerOptions.namespace` replaces it (and must already exist). The workflows are bundled once per file (`workflowBundle`) instead of per test; `workerOptions` no longer accepts `workflowBundle`.
  - **`testRig` / `createTimeSkippingContractTest` support workflows whose contract derives the workflow ID** (resolved with `workflowIdFor` for replay) and record `executeUpdateWithStart` starts.
  - **Teardown waits for a stopped worker from any state** (`STOPPING` / `DRAINING` / `DRAINED` included) with an explicit timeout, and checks `TypedWorker.shutdown()`'s result.
  - **`runActivityHandler` round-trips the input, the output and the failure details through the payload converter** (`defaultPayloadConverter`, or the new `payloadConverter` option), so a value that does not survive serialization — a `Date` under the JSON converter — fails as in production with `ActivityOutputValidationError`. An undeclared error name now surfaces `ContractMisuseError`.
  - **`RunActivityImplementation`'s helpers are the worker's `ActivityImplementationHelpers`**, so `idempotencyKey` can be destructured.
  - **Global setup:** a container that fails to start stops the ones already started; health-check retries default to 60 and are configurable (`healthCheckRetries`); the default images are pinned by digest; Postgres gets a random password per run and no host port; the Temporal health check uses the `temporal` CLI instead of the end-of-life `tctl`.
  - **Internal helpers left the public entries:** `resolveTemporalAddress` (`/extension`) and `isTerminalStatus`, `START_METHODS`, `skipReasonFor`, `extractStartedWorkflowId` (`/test-rig`) are no longer exported.
  - **Peers:** `@temporalio/*` floors rise to `^1.24.0` and `unthrown` to `^5.11.0`; `vitest` and `@temporalio/testing` are optional (`/activity` and `/workflow-bundle` need no `vitest`; only `/activity`, `/time-skipping` and `/test-rig` need `@temporalio/testing`). Migration: bump the floors.

### Patch Changes

- Updated dependencies [b8b698e]
- Updated dependencies [b91f784]
- Updated dependencies [be4b9c9]
  - @temporal-contract/client@8.0.0-beta.12
  - @temporal-contract/contract@8.0.0-beta.12
  - @temporal-contract/worker@8.0.0-beta.12

## 8.0.0-beta.11

### Patch Changes

- Updated dependencies [47a4bfe]
  - @temporal-contract/contract@8.0.0-beta.11
  - @temporal-contract/client@8.0.0-beta.11
  - @temporal-contract/worker@8.0.0-beta.11

## 8.0.0-beta.10

### Minor Changes

- 06df2a1: Accept Vitest 5 alongside Vitest 4: the `vitest` peer range widens from `^4`
  to `^4 || ^5`. The fixtures and `globalSetup` hook run unchanged on both; this
  repo's own suites now run on Vitest 5.

### Patch Changes

- Updated dependencies [7bce4b2]
  - @temporal-contract/worker@8.0.0-beta.10
  - @temporal-contract/client@8.0.0-beta.10
  - @temporal-contract/contract@8.0.0-beta.10

## 8.0.0-beta.9

### Minor Changes

- 4e47875: Activities can declare an **idempotency key**, derived from their input:

  ```ts
  const chargeCard = defineActivity({
    input: z.object({ orderId: z.string(), customerId: z.string(), amount: z.number() }),
    output: PaymentSchema,
    // Key on what IDENTIFIES the charge, not on what describes it: one customer
    // placing two orders of the same value must not collide on one key.
    idempotencyKey: ({ orderId }) => `charge:${orderId}`,
  });

  chargeCard: ({ input, idempotencyKey }) =>
    fromPromise(
      gateway.charge(input, { idempotencyKey }),
      qualifyFailure("CHARGE_FAILED", { expected: GatewayError }),
    ),
  ```

  Temporal runs activities **at least once**, and nothing in the library helped
  with that until now — `idempotency` on a workflow is start deduplication and
  says nothing about an activity running twice. Being payload-derived, the key is
  stable across activity retries, worker crashes, and a fresh workflow execution
  with the same input.

  `helpers.idempotencyKey` is typed `string` for an activity that declares one and
  `undefined` for one that does not, so reaching for a key that was never declared
  is a compile error. `runActivity` hands over the same value.

  Good key sources: a business identifier already in the input, a dedicated
  `idempotencyKey` field the caller mints, or the workflow ID — which is
  per-execution and, when the contract derives it, a function of the payload.

- 2cc0053: `createTimeSkippingContractTest({ contract, workflowsPath, activities })` — the
  one-call fixture for the **time-skipping** tier, the Docker-free counterpart to
  `createContractTest`. It owns the `TestWorkflowEnvironment`, the workflow bundle
  (built once per Vitest worker process), the worker, the `TypedClient` binding,
  and the replay-on-finish check, and hands the test `{ worker, client }`.

  Previously the tier with the better ergonomics was also the one that needed
  Docker: the time-skipping tier only offered `testRig`, which makes the caller
  build a bundle and manage the environment. `testRig` stays as the lower-level
  seam.

### Patch Changes

- Updated dependencies [4e47875]
- Updated dependencies [8d1359a]
- Updated dependencies [3ed260c]
- Updated dependencies [5545236]
  - @temporal-contract/contract@8.0.0-beta.9
  - @temporal-contract/worker@8.0.0-beta.9
  - @temporal-contract/client@8.0.0-beta.9

## 8.0.0-beta.8

### Patch Changes

- Updated dependencies [274e340]
  - @temporal-contract/worker@8.0.0-beta.8
  - @temporal-contract/client@8.0.0-beta.8
  - @temporal-contract/contract@8.0.0-beta.8

## 8.0.0-beta.7

### Major Changes

- 0aaa347: The activity leaf takes **helpers first, input second** — `({ errors, context }, args)`
  where it was `(args, { errors, context })`.

  oRPC is the reference shape for this family, because it is the most widely used
  of the three transports a `@btravstack/*` application composes: a developer
  arriving here has more likely seen `({ errors, context }, input)` than either of
  the others. The mint and compose calls already agreed across the three; the leaf
  a developer types by hand did not, and it is the one they relearn per transport.
  `@amqp-contract` moves with it.

  Every implementation that READS its input fails to compile until it is swapped,
  because the first parameter is now the helpers record. One that ignores its
  input keeps compiling with a parameter whose name lies — grep the
  implementations map for a leaf whose first parameter is not a helpers
  destructuring.

  `args` is on the helpers record as well as in the second parameter, which is
  oRPC's own shape — `ProcedureHandlerOptions` carries `input` and the handler
  still takes it positionally — so both spellings are the same call:

  ```ts
  place: ({ errors, input }) => …  // the spelling to reach for
  place: ({ errors }, args) => …   // or the positional shortcut, oRPC has both
  place: ({ input }) => …          // consumes neither errors nor context
  ```

  `ActivityImplementationFor` / `GlobalActivityImplementationFor` annotations and
  `@temporal-contract/testing`'s `runActivity` / `runActivityHandler`
  `implementation` option carry the same order.

  Closes #414.

### Patch Changes

- Updated dependencies [0aaa347]
- Updated dependencies [d67b5b3]
  - @temporal-contract/worker@8.0.0-beta.7
  - @temporal-contract/client@8.0.0-beta.7
  - @temporal-contract/contract@8.0.0-beta.7

## 8.0.0-beta.6

### Major Changes

- 533c796: Remove over-engineered surface found by a repo-wide complexity audit.

  **Breaking — `@temporal-contract/client`**

  - **Client interceptors are gone.** `CreateClientOptions.interceptors`,
    `ClientInterceptor`, `ClientInterceptorArgs`, `ClientInterceptorNext`, and
    `ClientCallError` are no longer exported, and `TypedClient.create` no longer
    accepts an `interceptors` array. Every client method already returns an
    `AsyncResult`, so wrap the call site with the combinators (`tapErrCases`,
    `recoverDefect`, `map`) or your own function instead.
  - **Tag bundles are gone.** `WORKFLOW_START_ERROR_TAGS`,
    `WORKFLOW_OUTCOME_ERROR_TAGS`, `WORKFLOW_RESULT_ERROR_TAGS`, the
    `tagPatterns(tags)` helper, and the `TagPatterns` type are no longer
    exported. List the tags a handler covers directly in one `.with(...)` arm —
    the per-error `*_ERROR_TAG` constants are unchanged, and the matcher's
    exhaustiveness check still forces the arm to widen when a union grows.
  - **Search-attribute values are no longer type-checked at runtime.** Passing a
    value whose JavaScript type disagrees with the declared `kind` is a
    compile-time error and is rejected server-side; the redundant runtime check
    (and its `RuntimeClientError`) has been removed. The check for an
    **undeclared** attribute name is unchanged — that one catches a silent
    failure to index.

  **Internal — no public API change**

  - `@temporal-contract/contract` drops `ValidateContract`, the compile-time
    mirror of `defineContract`'s runtime validation (a type-level `ms`-duration
    parser and name-collision detector). It was never exported; the runtime
    checks in `defineContract` were always authoritative and are unchanged, so
    every invalid contract is still rejected — at `defineContract` call time
    rather than at `tsc` time.
  - `@temporal-contract/worker`'s eight payload-validation error classes now
    share one message formatter. Class names, failure `type` strings, `direction`
    literals, scope-named fields (`activityName` / `workflowName` / `queryName` /
    `updateName`), and message text are all unchanged.
  - `@temporal-contract/testing` drops two lint-rules-as-vitest-specs that walked
    the source tree against hand-maintained allowlists.

### Patch Changes

- Updated dependencies [533c796]
  - @temporal-contract/client@8.0.0-beta.6
  - @temporal-contract/contract@8.0.0-beta.6
  - @temporal-contract/worker@8.0.0-beta.6

## 8.0.0-beta.5

### Major Changes

- b5f8ea0: Workflows must now declare an `idempotency` mode. The client applies it to every `startWorkflow` / `executeWorkflow` / `signalWithStart`, and the worker applies it to every `context.startChildWorkflow` / `context.executeChildWorkflow` of that workflow. It is **not** applied to `schedule.create` — `ScheduleOptionsStartWorkflowAction` has no `workflowIdReusePolicy` field, so a schedule action pinning a fixed `workflowId` gets Temporal's own default (`ALLOW_DUPLICATE`) regardless of the contract's declared mode.

  Temporal's `workflowIdReusePolicy` defaults to `ALLOW_DUPLICATE`, which permits
  starting a new run when a previous run with the same workflow ID has **closed —
  including completing successfully**. For a workflow keyed `charge-${orderId}`, a
  retried start after a successful charge starts a second charge.

  Declare the intent once, on the contract:

  ```ts
  defineWorkflow({
    input,
    output,
    idempotency: "retry-if-failed", // re-runnable only if the previous run didn't succeed
  });
  ```

  | Mode                | Temporal policy               | Meaning                                                                                                                           |
  | ------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
  | `"once-per-id"`     | `REJECT_DUPLICATE`            | this workflow ID may run exactly once, ever                                                                                       |
  | `"retry-if-failed"` | `ALLOW_DUPLICATE_FAILED_ONLY` | re-runnable only if the previous run reached a Closed state **other than Completed** — Failed, Cancelled, Terminated, or TimedOut |
  | `"allow-duplicate"` | `ALLOW_DUPLICATE`             | Temporal's own default — unconditionally re-runnable after any Closed run                                                         |

  **Breaking:** the field is required. Existing workflows keep their exact current
  behavior with `"allow-duplicate"` — but the field is required precisely so the
  question gets asked once per workflow rather than inherited silently. (Temporal's
  own default is still `ALLOW_DUPLICATE`, and still governs `schedule.create`
  starts unconditionally — what changed is temporal-contract's effective
  behavior on the paths it does control.)

  `workflowIdConflictPolicy` is unchanged and remains a per-call option: whether
  re-running is safe is a property of the operation, while what to do about a run
  already in flight is a property of the call. An explicit per-call
  `workflowIdReusePolicy` still overrides the contract's mode.

- 2ddfac3: Family-consistency audit: `TypedWorker.create` replaces `createWorker`, and `OkAsync`/`ErrAsync` become the canonical pre-lifted constructors.

  **Breaking (worker).** The free `createWorker` function is removed in favour of a static factory on a new `TypedWorker` class — the worker-side sibling of `TypedClient.create` and the org's shared `Typed*.create()` shape (matching amqp-contract's `TypedAmqpClient.create` / `TypedAmqpWorker.create`):

  - `TypedWorker.create(options)` takes the same `CreateWorkerOptions` and returns `AsyncResult<TypedWorker, never>` — bundling/connection failures stay technical defects with a `TechnicalError` cause; unwrap with `.get()`.
  - `worker.run()` returns `AsyncResult<void, never>`: a worker that fails while running surfaces as a `TechnicalError`-caused defect and the underlying promise never rejects (safe to hold across a test without unhandled-rejection guards). `await worker.run().get()` rethrows at the edge.
  - `worker.shutdown()` delegates to the raw worker; everything else Temporal's runtime owns (`runUntil`, `getState`, …) lives on the `worker.raw` escape hatch.

  Migration: `createWorker(opts).get()` → `TypedWorker.create(opts).get()`, `await worker.run()` → `await worker.run().get()`, `worker.runUntil(...)`/`worker.getState()` → `worker.raw.runUntil(...)`/`worker.raw.getState()`.

  **Breaking (testing).** `createContractTest`'s `worker` fixture now exposes the `TypedWorker` (the raw Temporal `Worker` is at `worker.raw`).

  **Docs/idiom sweep (all packages).** Pre-lifted async results are now built with `OkAsync(value)` / `ErrAsync(error)` (canonical since unthrown 4.1) instead of `Ok(value).toAsync()` / `Err(error).toAsync()` throughout the docs, examples, and TSDoc; `.toAsync()` remains for lifting an existing sync `Result`.

- 6d77137: v8 audit remediation — a second full-surface pass hardening robustness, the unthrown integration, developer experience, and btravstack-family consistency before 8.0 stabilises.

  **All packages.**

  - ESM-only everywhere: `@temporal-contract/client` and `@temporal-contract/worker` drop their CJS output and legacy `main`/`module`/`types` fields; all four packages verify with `attw --profile esm-only`.
  - `@temporalio/*` peer ranges tightened from `^1` to `^1.16.0` — the real floor for the Schedule API and the top-level `@temporalio/common` search-attribute imports.
  - Error tags are exported as literal-typed constants (`CONTRACT_ERROR_TAG`, `ACTIVITY_ERROR_TAG`, `WORKFLOW_FAILED_ERROR_TAG`, …) so consumers match with `P.tag(CONST)` instead of hand-written strings; the classes consume the constants so tag and constant cannot drift.

  **`@temporal-contract/contract`:**

  - Type-helper renames to the family-standard `Infer*` prefix: `SignalNamesOf`/`QueryNamesOf`/`UpdateNamesOf`/`DeclaredErrorsOf` → `InferSignalNames`/`InferQueryNames`/`InferUpdateNames`/`InferDeclaredErrors`.
  - `defineActivity`'s `defaultOptions` key is renamed `activityOptions` (merge precedence unchanged), and its type `ActivityDefaultOptions` → `ContractActivityOptions` — the new name keeps the contract-level, portable subset distinct from Temporal's own `ActivityOptions`, which is what the worker-side `activityOptionsByName` overrides take.
  - Duration strings are validated against the `ms` grammar at `defineContract` time — `"5 minutos"`, `""`, and negative durations now fail at definition, naming the offending path, instead of at the worker.
  - Temporal-reserved names are rejected at `defineContract`: the `__temporal_` prefix and the exact `__stack_trace` / `__enhanced_stack_trace` query names.
  - Activity-only contracts are allowed — `workflows` may be `{}` when at least one global activity is declared (dedicated activity-pool task queues).
  - The typed-error wire encoding carries a provenance marker (`details[1] = { $tc: 1 }`). Data-less declared errors now require the marker to rehydrate, closing a false positive where any `ApplicationFailure` sharing a declared error's `type` string was surfaced as the typed domain error. A degrade-to-generic rehydration miss fires the new `onRehydrationMiss` diagnostic hook instead of failing silently.
  - The `/result-async` subpath is removed; the `_internal_*` helpers move behind a dedicated `@temporal-contract/contract/internal` subpath (not a public API).

  **`@temporal-contract/worker`:**

  - A shared activity referenced from several contract scopes must be implemented once at the global level or with the same function reference; two different implementations for one flattened name now throw at declaration time (previously the last one silently clobbered the rest).
  - The in-workflow handler binders are renamed to the `handle*` convention: `context.defineSignal`/`defineQuery`/`defineUpdate` → `context.handleSignal`/`handleQuery`/`handleUpdate` (no collision with the contract-authoring `define*` helpers or Temporal's own functions).
  - Previously-internal types are now exported so implementations can be factored out of the `declareWorkflow`/`declareActivitiesHandler` calls: `WorkflowContext`, `DeclareWorkflowOptions`, `WorkflowImplementation`, the child-workflow handle types, the signal/query/update handler-implementation types, `WorkflowInferActivity`, `DeclareActivitiesHandlerOptions`, `TypedContinueAsNewOptions`, plus the new `ActivityImplementationFor` / `GlobalActivityImplementationFor` helpers.
  - `qualifyFailure(errorType, options)` requires an `expected` discriminator (an error class, an array of classes, a predicate, or the explicit literal `"any"`). Causes matching `expected` are wrapped into the modeled `ApplicationFailure`; everything else — a `TypeError` from a bug, say — rides the **defect** channel instead of being mislabelled a business error. A matched inner `ApplicationFailure` with `nonRetryable: true` is inherited by default.
  - New `rethrowCancellation(error)` helper. Cancelling an activity call surfaces as `Err(ActivityCancelledError)`; generic error handling that folds every `Err` to a fallback would complete the workflow instead of cancelling it. The cancellation error classes' JSDoc documents the hazard and the helper. (See the separate uniform-activity-result changeset in this same release: this hazard now applies to every activity call, not only ones declaring an `errors` map.)
  - Async query/update schemas are rejected at bind time (`ContractMisuseError`) rather than on the first live request.
  - `context.continueAsNew` can no longer have its validated `workflowType`/`taskQueue` overridden through the options bag.
  - `ChildWorkflowError` carries a structured `workflowName`; the input/output `ValidationError` subclasses carry a `readonly direction: "input" | "output"`.
  - `TypedWorker.create` verifies workflow registration by default — a contract workflow missing from the `workflowsPath` bundle, or an export whose name differs from its `workflowName`, fails creation with a contract-aware message. Opt out with `verifyWorkflowRegistration: false`.

  **`@temporal-contract/client`:**

  - Workflow outcomes are first-class typed errors on `executeWorkflow`/`handle.result()`: `WorkflowCancelledError`, `WorkflowTerminatedError`, `WorkflowTimeoutError` (each retaining the original `TemporalFailure` as `cause`) — no more `err.cause instanceof CancelledFailure` digging the matcher can't see.
  - Update and query operational failures are modeled instead of leaking as defects: `UpdateFailedError`, `UpdateRejectedError`, `QueryFailedError` (the last covering Temporal's `QueryNotRegisteredError`).
  - `P`-composable tag bundles (`WORKFLOW_START_ERROR_TAGS`, `WORKFLOW_OUTCOME_ERROR_TAGS`, `WORKFLOW_RESULT_ERROR_TAGS`) and a `tagPatterns(tags)` helper collapse the recurring multi-tag `match` arms.
  - `handle.raw` exposes the underlying `@temporalio/client` `WorkflowHandle`.
  - `ContractClient` and `TypedScheduleClient` are no longer constructible directly (use `typedClient.for(...)` / the schedule accessor); `ContractClient` exposes readonly `contract` and `taskQueue` getters.
  - Client interceptors may patch only `input`/`signalInput`, never identity fields such as `workflowName`.
  - `TypedScheduleHandle.update()` validates the updated action's `args` against the contract when its `workflowType` is a declared workflow. Invalid `DATETIME` search-attribute values (`new Date(NaN)`) are rejected.
  - Internals: the imperative `assertNoDefect` thunks are replaced with `AsyncResult` combinator chains, so defects flow through channels without manual re-wrapping.

  **`@temporal-contract/testing`:**

  - The factories move to the family option-bag convention: `createContractTest({ contract, workflowsPath, ... })` and `runActivity(definition, { implementation, input, env? })`.
  - New `runActivityHandler(definition, { ... })` routes through the real `declareActivitiesHandler` wrapping — input parse, output validation, contract-error wire conversion, and rehydration — so a test exercises what production does, not just the raw implementation.
  - `@unthrown/vitest` is wired in; the package's assertions use `toBeOk`/`toBeErrTagged`/`toBeDefect`.
  - `testcontainers` is now an optional peer dependency, required only for `createContractTest`; the Docker-free `/time-skipping` and `/activity` entries no longer pull it in.

### Minor Changes

- f31ce86: New `@temporal-contract/testing/test-rig` subpath: `testRig` builds the `TypedWorker` + `TypedClient` pair an in-process test needs against a `TestWorkflowEnvironment`, and registers an `onTestFinished` hook that replays every execution the client started — real replay-determinism coverage per test, with no separate replay pass to remember. Options include `replaySkipAllowlist`, a caller-supplied map of workflow-ID prefixes (with reasons) to skip when their execution is deliberately left non-terminal; it defaults to `{}` so a published rig never bakes in this repo's own fixture IDs. Also exports `isTerminalStatus`, `skipReasonFor`, and `extractStartedWorkflowId` for unit-testing the rig's own assumptions.
- 5ce03c7: New `@temporal-contract/testing/workflow-bundle` subpath: `bundleFor` (memoizes a `bundleWorkflowCode` call per `workflowsPath` within a test file), `withTaskQueue` (scopes a contract to a per-test task queue), `nextTaskQueueId` (a reproducible, non-random monotonic id generator), and `fixturePath` (resolves a sibling fixture file relative to the caller's `import.meta.url`, working from both `.ts` source and built output). Backs the mock-free `*.inprocess.spec.ts` test tier and is now the shared home for a path-resolution helper that was previously copy-pasted into every one of those spec files.

### Patch Changes

- 196fc12: Bump `unthrown` to `5.1.0` in the workspace catalog.

  No consumer-visible change: the peer range stays `^5.0.0`, which already
  admitted `5.1.0`, so nothing about the installed graph changes for anyone
  depending on these packages. Only the repo's own dev dependency moves.

  `5.1.0`'s public export surface is identical to `5.0.0`'s — 32 top-level
  exports, none added, none removed (compared by extracting the declarations from
  both packages' `dist/index.d.mts`). Verified against the full suite: typecheck
  12/12, unit 9/9, the in-process tier on a real time-skipping server (14 files /
  71 tests), and the testing package's own 52.

- Updated dependencies [196fc12]
- Updated dependencies [e4f5b0b]
- Updated dependencies [b5f8ea0]
- Updated dependencies [2ddfac3]
- Updated dependencies [8f34de7]
- Updated dependencies [8e739fe]
- Updated dependencies [6d77137]
  - @temporal-contract/contract@8.0.0-beta.5
  - @temporal-contract/client@8.0.0-beta.5
  - @temporal-contract/worker@8.0.0-beta.5

## 8.0.0-beta.4

### Major Changes

- e7a9ef4: v8 review remediation — the full-surface overhaul from the six-track 8.0 review. Headline breaks, per package:

  **All boundaries (client + worker):** payloads are now parsed exactly once, on the receiving side. The sender still validates (surfacing a typed `Err`/`ValidationError` early) but transmits the caller's original value, so transforming schemas (`z.coerce.*`, `.transform(...)`) apply once end-to-end instead of twice.

  **`@temporal-contract/contract`:**

  - `defineContract`'s structural validation is hand-rolled and strict (unknown keys rejected); the zod runtime dependency is gone.
  - `input` is optional on signal/query/update definitions — `defineSignal()` / `defineQuery({ output })` with no input means the handler receives `undefined`, no `z.void()` ceremony.
  - ESM-only build (the CJS artifacts and `main`/`module`/`require` conditions are removed).
  - `InferContractWorkflows` is deleted (trivial alias).

  **`@temporal-contract/client`:**

  - `TypedClient` is split from the contract: `TypedClient.create({ client })` is connection-scoped, and `typedClient.for(contract)` returns the contract-bound `ContractClient` with the workflow/schedule methods. A `readonly raw` escape hatch exposes the underlying `Client`.
  - `getHandle` is synchronous, returns `Result<TypedWorkflowHandle, WorkflowNotInContractError>`, and accepts `runId`/`firstExecutionRunId` options; handles carry `runId`/`firstExecutionRunId`; typed `startUpdate` joins `executeUpdate`.
  - `WorkflowNotFoundError` is renamed `WorkflowNotInContractError`.
  - `CreateTypedClientOptions` is renamed `CreateClientOptions` — the family-shared name for the `Typed*.create()` options shape (matching amqp-contract).
  - Schedule surface parity: typed `ScheduleAlreadyExistsError`/`ScheduleNotFoundError` on the error channel (instead of defects), plus `update`, `backfill`, and `list`.
  - The six unused `ClientInfer*` type exports are deleted.

  **`@temporal-contract/worker`:**

  - Invalid signal payloads are dropped and logged (`log.warn`), never thrown — `SignalInputValidationError` is deleted; a stale client can no longer terminally kill a workflow execution.
  - Contract misuse inside workflow code (unknown signal/query/update or workflow name, async schema, uncovered activity options) now fails fast as a non-retryable `ContractMisuseError` `ApplicationFailure` instead of hanging executions in Workflow Task retries.
  - Exported `qualify` is renamed `qualifyFailure` (no alias), and the deprecated `createWorkerOrThrow` is removed — use `createWorker(...).get()`.
  - `defineActivityMiddleware` is renamed `declareActivityMiddleware` — the family convention is `define*` for contract authoring and `declare*` for implementation-side APIs, and middleware was the one implementation-side holdout.
  - `activities` is optional on `createWorker`, and activity-less workflows no longer need `{}` entries in the implementations map.
  - `TypedChildWorkflowHandle` gains a typed `signals` map and `firstExecutionRunId`.

  **`@temporal-contract/testing`:**

  - New contract-aware fixtures: `createContractTest(contract, { workflowsPath, activities?, workerOptions? })` yields `{ client, typedClient, worker }` against the testcontainers server, and `runActivity(definition, implementation, input, { env? })` runs one implementation inside `MockActivityEnvironment` (vitest-free).
  - Configurable environments: `createTimeSkippingTest(options?)` / `createTimeSkippingEnvironment(options?)` forward `TimeSkippingTestWorkflowEnvironmentOptions`; `createGlobalSetup({ postgresImage?, temporalImage?, temporalEnv?, quiet? })` pins container images and env.
  - The package now peer-depends on `@temporal-contract/contract`, `@temporal-contract/client`, `@temporal-contract/worker`, and `unthrown`.
  - The time-skipping `testEnv` fixture is correctly typed (the fixture record previously declared a phantom `$worker` key, leaving `testEnv` untyped in consuming suites).

### Patch Changes

- Updated dependencies [5638ae4]
- Updated dependencies [e7a9ef4]
  - @temporal-contract/client@8.0.0-beta.4
  - @temporal-contract/contract@8.0.0-beta.4
  - @temporal-contract/worker@8.0.0-beta.4

## 8.0.0-beta.3

## 8.0.0-beta.2

## 8.0.0-beta.1

## 8.0.0-beta.0

## 7.0.0

### Minor Changes

- dc4a0cd: Cross-project DNA alignment with amqp-contract (#301, #302, #303, #304).

  **Breaking — AsyncResult-returning creation (#301).** The runtime factories now model creation failures on the `Err` channel instead of throwing, matching the org-wide `Typed*.create()` shape:

  - `TypedClient.create({ contract, client, interceptors? })` → `AsyncResult<TypedClient, TechnicalError>` (single options object; surfaces a missing Schedule API and eager-connection failures via `connection.ensureConnected`).
  - `createWorker(options)` → `AsyncResult<Worker, TechnicalError>` (bundling/connection failures modeled).
  - `TechnicalError` (tag `@temporal-contract/TechnicalError`) is exported from `@temporal-contract/contract/errors` and re-exported by client and worker.
  - Migration: deprecated throwing aliases `TypedClient.createOrThrow(contract, client)` and `createWorkerOrThrow(options)` preserve the old behavior and will be removed in a future major.

  **Breaking — unified context model (#302).** `declareActivitiesHandler`'s middleware option now takes a **single** middleware (compose chains with `composeActivityMiddleware(...)`, outermost-first) instead of an array, and `next` takes an object patch:

  - `next({ context })` extends the typed context flowing downstream (shallow-merged; bounded generics `TContextOut extends TContextIn` accumulate across `composeActivityMiddleware`'s overloads — amqp-contract's model). `defineActivityMiddleware` pins a middleware's context types; `EmptyContext` is the empty seed.
  - `next({ input })` replaces the positional `next(input)` substitution (still re-validated against the contract schema).
  - `createContext` now seeds the accumulated context; `helpers.context` is the seed plus every middleware injection (an empty object when unconfigured, no longer `undefined`).
  - **Client interceptors**: `TypedClient.create({ interceptors })` wraps `startWorkflow` / `executeWorkflow` / `signalWithStart` and handle-level `signal` / `query` / `update`, outermost-first, outside validation — patch args via `next({ input })`, retry by calling `next` again, short-circuit by returning without calling `next`.
  - The demesne `Layer.forkScope` recipe is documented as the recommended `createContext` engine for scoped, resource-releasing contexts.

  **Testing — in-process story (#303).** New `@temporal-contract/testing/time-skipping` entry point: a Vitest fixture (`it` with a worker-scoped `testEnv`) plus `createTimeSkippingEnvironment()` wrapping Temporal's time-skipping `TestWorkflowEnvironment` — full contract-pipeline tests (validation, middleware, typed errors, rehydration) without Docker. `@temporalio/testing ^1` is a new peer dependency of the testing package.

  **Consistency cleanup (#304).** `activityOptions` on `declareWorkflow` is now optional when every reachable activity carries contract-level `defaultOptions` (or an `activityOptionsByName` entry) — a descriptive declaration-time error lists uncovered activities otherwise. The direction-aware inference primitives (`ClientInferInput` / `ClientInferOutput` / `WorkerInferInput` / `WorkerInferOutput`) are centralized in `@temporal-contract/contract` (worker/client re-export them unchanged). The obsolete `migrating-to-neverthrow` guide is removed, stale JSDoc fixed, and docs/examples adopt the composition-first rule (define resources first, then reference them in `defineContract`).

## 6.1.0

### Minor Changes

- 3b88b3f: Audit fixes across the published packages.

  **`@temporal-contract/testing`:** `@temporalio/client` and `@temporalio/worker`
  moved from `dependencies` to `peerDependencies` (`^1`). Both packages' types are
  exposed through the public `it` fixture (`Connection` / `NativeConnection`), so
  consumers must resolve them to a single instance to avoid disjoint nominal
  types. Package managers that auto-install peers (npm 7+, pnpm with
  `autoInstallPeers`) are unaffected; other setups must add the two packages
  explicitly — any project using this testing helper already depends on them in
  practice. Because that install-shape change can require consumer action, this is
  released as a **minor** for `@temporal-contract/testing`. The stale `config`
  entry was also dropped from `files`.

  **All packages:** `sideEffects: false` is now declared, enabling bundler
  tree-shaking. The worker package's `createTypedChildHandle` no longer uses
  `any` internally, and JSDoc examples were fixed to use ESM-correct imports
  (`.js` extensions, `workflowsPathFromURL` instead of `require.resolve`).

## 6.0.0

### Major Changes

- 6c79004: Upgrade to [`unthrown`](https://github.com/btravstack/unthrown) 3.0.0.

  The published packages' `unthrown` peer-dependency range moves to `^3`. unthrown 3.0.0's breaking change — removing the standalone `Defect` constructor in favour of a `defect` argument passed into `fromPromise` / `fromThrowable`'s `qualify` callback — does not affect temporal-contract, which never constructs defects (every boundary maps rejections to a modeled error). Everything else we use (`Ok` / `Err`, `TaggedError`, `matchTags`, `fromPromise` / `fromSafePromise`, `result.match({ ok, err, defect })`, `.toAsync()`, and the `result.isOk()` / `isErr()` / `isDefect()` narrowing) is unchanged, so no source changes were required.

  **Breaking for consumers**: bump your own `unthrown` install to `^3`.

## 5.0.0

### Major Changes

- 224e1ae: Upgrade to [`unthrown`](https://github.com/btravstack/unthrown) 2.0.0.

  The published packages' `unthrown` peer-dependency range moves to `^2`. unthrown 2.0.0 is API-compatible for everything temporal-contract uses — the `Ok` / `Err` / `Defect` constructors, `TaggedError`, `matchTags`, `fromPromise` / `fromSafePromise`, `result.match({ ok, err, defect })`, `.toAsync()`, and `result.isOk()` / `isErr()` / `isDefect()` narrowing are all unchanged — so no source changes were required.

  **Breaking for consumers**: bump your own `unthrown` install to `^2`. There are no other code changes.

## 4.0.0

### Major Changes

- ebf7683: Upgrade to [`unthrown`](https://github.com/btravstack/unthrown) 1.0.0.

  unthrown 1.0.0 renames the result constructors to PascalCase: `ok` → `Ok`, `err` → `Err`, `defect` → `Defect`. All packages are updated, and the `unthrown` peer-dependency range moves to `^1`.

  **Breaking for consumers** who construct results directly (e.g. in activity implementations): replace `ok(value)` / `err(failure)` with `Ok(value)` / `Err(failure)` (and `ok(value).toAsync()` / `err(failure).toAsync()` at promise boundaries), and bump `unthrown` to `^1`. The `result.match({ ok, err, defect })` handler keys are unchanged (they are object keys, not constructors), and `matchTags` / `TaggedError` / `fromPromise` / `fromSafePromise` / `.toAsync()` and the `result.isOk()` / `isErr()` / `isDefect()` narrowing are all unchanged.

  See the [Migrating from neverthrow](https://btravstack.github.io/temporal-contract/guide/migrating-to-unthrown) guide.

## 3.0.0

### Major Changes

- 8d0750f: Replace `neverthrow` with [`unthrown`](https://github.com/btravstack/unthrown) for the Result/error-handling spine across all packages. This is a breaking change to the public API.

  **What changed**

  - **`ResultAsync<T, E>` → `AsyncResult<T, E>`.** Every activity, workflow-context, child-workflow, schedule, and typed-client method that returned a `ResultAsync` now returns an `AsyncResult`. The `unthrown` peer dependency replaces `neverthrow`.
  - **No `okAsync` / `errAsync`.** Lift a synchronous `Result` with `.toAsync()` instead: `ok(value).toAsync()`, `err(failure).toAsync()`. Promise boundaries use `fromPromise(promise, qualify)` / `fromSafePromise(promise)`.
  - **Narrow before accessing the payload.** Both the `result.isOk()` / `isErr()` / `isDefect()` methods and the matching free functions `isOk(result)` / `isErr(result)` / `isDefect(result)` (imported from `unthrown`) are type guards; the codebase uses the methods. Narrow before touching `.value` / `.error` / `.cause`.
  - **New `defect` channel.** Unanticipated throws (a thrown exception the code did not model) now surface on `unthrown`'s third `defect` channel — inspected via `result.isDefect()` / `result.cause` and re-thrown at the edge — rather than as a typed `err`. Deliberate boundary classification (e.g. mapping a Temporal SDK rejection to `WorkflowExecutionNotFoundError`) still produces a modeled `err`. `result.match({ ok, err, defect })` folds all three.
  - **`WorkflowScopeError` removed.** Non-cancellation errors thrown inside `cancellableScope` / `nonCancellableScope` are unmodeled failures and now ride the `defect` channel. The scopes' error union narrows to `WorkflowCancelledError`.
  - **The client's "unexpected" `RuntimeClientError` wrap is gone.** An unanticipated rejection in a client operation now surfaces as a defect, not a manufactured `RuntimeClientError`. `RuntimeClientError` is still produced by deliberate boundary classification.
  - **Error classes use `TaggedError`.** The worker `WorkerError` hierarchy and the entire client `TypedClientError` hierarchy are now built with `unthrown`'s `TaggedError`, each carrying a `_tag` discriminant (foldable with `matchTags`). The `_tag` is **package-namespaced** — e.g. `"@temporal-contract/WorkflowExecutionNotFoundError"` — so it never collides with a consumer's own tags; each error's `.name` stays the bare class name for readable logs. `ChildWorkflowCancelledError` is now a sibling of `ChildWorkflowError` (distinct `_tag`) rather than a subclass — discriminate on `_tag` / `instanceof ChildWorkflowCancelledError` instead of relying on `instanceof ChildWorkflowError` matching cancellation. The worker's `ValidationError` subclasses are unchanged — they still extend Temporal's `ApplicationFailure` for terminal-failure semantics.

  See the [Migrating from neverthrow](https://btravstack.github.io/temporal-contract/guide/migrating-to-unthrown) guide.

## 2.4.0

### Minor Changes

- eae7aae: Declare `engines.node: ">=22.19.0"` on every published package. The floor is set by `undici@8` (pulled in transitively by `testcontainers` via `@temporal-contract/testing`), which already fails at runtime on Node ≤22.18 — the engines field just surfaces that reality at install time so consumers get a clear signal instead of a stack trace. Also bumps `@temporalio/*` 1.18.0 → 1.18.1 and `testcontainers` 12.0.1 → 12.0.2 in the catalog.

## 2.3.1

## 2.3.0

### Minor Changes

- 12b860e: Bump runtime dependencies: `testcontainers` 11 → 12 and `@temporalio/*` 1.17 → 1.18 in `@temporal-contract/testing`. Peer ranges (`@temporalio/*` `^1`, `neverthrow` `^8`) are unchanged.

## 2.2.0

### Patch Changes

- 45bd7ee: Closes the remaining audit items: documents the activity input/output shape asymmetry, replaces the example `log` Temporal activity with `@temporalio/workflow`'s `log` namespace, and converts test assertions from `expect.objectContaining({ name: "...Error" })` to `toBeInstanceOf(...)` across worker / client / example specs.

  **Audit #15 — example `log` Temporal activity is a footgun.** Calling an activity per log line balloons workflow history, costs money on Temporal Cloud, and replays on every recovery. The example contract no longer declares a `log` activity; the example workflow imports `log` from `@temporalio/workflow` (replay-safe, routed through the worker's configured logger sink) and calls `log.info(...)` / `log.error(...)` / `log.warn(...)` directly. Domain effects still go through activities. Removed the unused `inventoryReservationId` variable while in there.

  **Audit #16 — test assertions on internal shape rather than error class.** Eight sites across `worker/__tests__/worker.spec.ts`, `worker/activity.spec.ts`, `worker/continue-as-new.spec.ts`, `client/__tests__/client.spec.ts`, and the order-processing example's `integration.spec.ts` were asserting on `name: "...Error"` strings instead of the actual error classes. Switched to `toBeInstanceOf(...)`, which catches subclass renames at compile time and matches the contract-not-implementation rule the codebase aspires to.

  **Audit #10 — activity input/output shape asymmetry.** Documented in the JSDoc on `ContractResultActivitiesImplementations` and `ActivitiesHandler`. The asymmetry is intentional and worth keeping: the input you write mirrors the contract's structure (global at root + workflow-local nested under their owning workflow), giving IDE autocomplete that matches `defineContract`; the output is flat because Temporal's worker sees a single namespace at runtime. `defineContract` already enforces no-collisions across global+workflow scopes, so the flat output has no ambiguity.

- a24a2e4: Round-trip typed search attributes; reject undeclared keys; surface a typed reader.

  **Three improvements to the search-attribute story:**

  1. **Schedules now accept typed `searchAttributes`** on `client.schedule.create(...)`. They translate through the same helper as `client.startWorkflow` / `executeWorkflow` and attach to the schedule's `startWorkflow` action so spawned runs are indexed identically to direct starts. Closes a real production gotcha where schedule-spawned workflows silently lost typed indexing.

  2. **Undeclared attribute keys are now rejected with `RuntimeClientError`** instead of being silently dropped. The TypeScript surface already gates the happy path; the runtime check catches typed-escape-hatch cases (`as never`, `as any`, raw-call interop) where a typo would otherwise leave the workflow unindexed without any signal to the caller. The error's `operation` is `"searchAttributes"` so callers can branch on it.

  3. **New public helper `readTypedSearchAttributes(workflowDef, instance)`** exposed from `@temporal-contract/client` — the read-side counterpart to the write-side `searchAttributes` option. Pass it the result of `handle.describe()` (or a schedule's describe) and recover the typed shape:

     ```ts
     const description = await handle.describe();
     if (description.isOk()) {
       const attrs = readTypedSearchAttributes(
         myContract.workflows.processOrder,
         description.value.typedSearchAttributes,
       );
       // attrs.customerId: string | undefined
       // attrs.priority:   number | undefined
     }
     ```

     The Temporal SDK only exposes `.get(key)` requiring callers to reconstruct each `SearchAttributeKey`; this helper does that lookup once for every declared attribute and returns a `Partial<TypedSearchAttributeMap<TWorkflow>>`.

  Internal: `toTypedSearchAttributes` moved from `client.ts` to `internal.ts` so `schedule.ts` can share the implementation. The previous "filters out attribute keys that aren't declared on the workflow at runtime" test was renamed and now asserts the new throw behavior.

## 2.1.0

### Patch Changes

- cc6add7: Expose `formatIssue` and `summarizeIssues` from `@temporal-contract/contract`. Both helpers were previously duplicated between the `client` and `worker` packages (and explicitly hand-synced) — they now live in the contract package as the single source of truth.

  Internal: split `packages/worker/src/workflow.ts` (1019 lines) into focused modules — `child-workflow.ts` (child-workflow types + start/execute helpers) and `activities-proxy.ts` (validated-activities proxy + activity inference types). Public API of the worker package is unchanged. Also extract a `resolveDefinitionAndValidateInput` helper in the client package, used by `startWorkflow` / `signalWithStart` / `executeWorkflow` to share the contract-lookup → input-validation → search-attribute-translation ritual.

- 4401951: Fix two TypeScript soundness bugs and add public name-helper types to `@temporal-contract/contract`.

  **Soundness fixes** (previously made `args: unknown` and accepted any string as a signal name):

  - `WorkflowDefinition` is now parameterized over `<TInput, TOutput, ...>`. Schema literal types flow through `defineWorkflow` so `client.startWorkflow("processOrder", { args: ??? })` infers `args` as the schema's inferred input type instead of `unknown`.
  - Empty-collection generics default to `Record<string, never>` instead of `Record<string, ...Definition>`, so `keyof` of the default is genuinely empty. Typos in `signalName` / `queryName` / `updateName` on workflows that declare no signals/queries/updates are now compile-time errors.
  - `& string` added to every `TWorkflowName extends keyof TContract["workflows"]` constraint; the compensating `as string` casts at the Temporal-API call sites are gone.

  **New public exports from `@temporal-contract/contract`:**

  - `AnyWorkflowDefinition` — widened-constraint alias used in `Record<string, …>` constraint positions and `T extends WorkflowDefinition` constraints. Lets the narrow `WorkflowDefinition` defaults stay narrow without breaking constraint-position usage.
  - `SignalNamesOf<W>` / `QueryNamesOf<W>` / `UpdateNamesOf<W>` — distributive name-helper types that return `never` when the corresponding field is absent or `undefined` (handles `exactOptionalPropertyTypes`) and distribute correctly over union workflow types.

  **Worker error rename**: `ChildWorkflowCancelledError`'s public field renamed from `childWorkflowName` to `workflowName`, matching the rest of the workflow-error surface (`WorkflowInputValidationError`, `ChildWorkflowNotFoundError`, etc.).

## 2.0.0

### Major Changes

- f95b57c: Replace `@swan-io/boxed` with `neverthrow` across the entire surface.

  The `Future<Result<T, E>>` shape returned by every typed-client method,
  activity implementation, and workflow context helper is now
  `ResultAsync<T, E>` from [`neverthrow`](https://github.com/supermacro/neverthrow).
  The `@temporal-contract/boxed` package has been removed.

  This is a **breaking change** for every downstream consumer. See
  [Migrating to neverthrow](https://btravstack.github.io/temporal-contract/guide/migrating-to-neverthrow)
  for the full mapping. Highlights:

  - Add `neverthrow` to your dependencies; remove `@swan-io/boxed` and
    `@temporal-contract/boxed`.
  - `Result.Ok(v)` → `ok(v)`, `Result.Error(e)` → `err(e)`.
    `Future.value(Result.Ok(v))` → `okAsync(v)`,
    `Future.value(Result.Error(e))` → `errAsync(e)`.
    `Future.fromPromise(p, mapErr)` → `ResultAsync.fromPromise(p, mapErr)`.
  - `.isError()` → `.isErr()`. `.flatMap` / `.flatMapOk` → `.andThen`,
    `.mapError` → `.mapErr`, `.getOr` → `.unwrapOr`,
    `.match({ Ok, Error })` → `.match(okFn, errFn)` (positional).
  - `.tap` / `.tapOk` / `.tapError` have no direct replacement; inline as
    `.map(v => { sideEffect(v); return v })`.

## 1.0.0

### Minor Changes

- 58fb9cd: Close part of the API gap with `@swan-io/boxed`, document the rest.

  Closes #186.

  ## New `Result` methods
  - `result.tap(fn)` — run a side effect with the Ok value, return the Result unchanged. No-op on Err.
  - `result.tapError(fn)` — run a side effect with the Err value, return the Result unchanged. No-op on Ok.
  - `result.flatMapError(fn)` — Err-path equivalent of `flatMap`. Useful for recovery and error-type transformations.
  - `Result.allFromDict({...})` — combine a record of Results into a Result of a record. First Err wins.

  All four match the corresponding `@swan-io/boxed` semantics.

  ## New docs page

  `docs/guide/boxed-vs-swan.md` enumerates the full `Result` and `Future` surface for both libraries side-by-side, calls out each gap with its reason (determinism, soundness regression, not-yet-ported), establishes `match` / `isOk` / `isError` as the canonical discriminants (with `tag` documented as the power-user escape hatch), and includes a migration cheat sheet. The package README links it; the existing `result-pattern.md` "Both packages provide the same API" claim has been corrected.

  ## Still intentionally absent
  - `Result#getWithDefault` — duplicate of `getOr`; removed in 0.x.
  - `Result#toOption`, `okToOption`, `errorToOption`, `Option` type — `Option` was removed when nothing in the codebase consumed it. Use `result.match({ Ok: (v) => v, Error: () => undefined })`.
  - `Result.fromExecution<T, E>(fn)` typed-error overload — was unsound (`error as E` cast without runtime guard). The un-narrowed `Result<T, unknown>` form is preserved; narrow at the call site via `.mapError`.
  - `Future.concurrent` and `Future.mapOkToResult` — useful but not blocking; ports welcome.

- d70f25e: `declareWorkflow` accepts a new optional `activityOptionsByName` field for
  per-activity `ActivityOptions` overrides.

  Closes #122.

  Today, `activityOptions` applies to every activity reachable from the
  workflow. `activityOptionsByName` lets you override timeouts, retry policy,
  or any other Temporal `ActivityOptions` field for individual activities:

  ```ts
  declareWorkflow({
    workflowName: "processOrder",
    contract,
    activityOptions: {
      startToCloseTimeout: "1 minute", // default for all activities
    },
    activityOptionsByName: {
      // Payment gateway is slow — give it room and retry aggressively.
      chargePayment: {
        startToCloseTimeout: "5 minutes",
        retry: { maximumAttempts: 5 },
      },
      // Cheap CPU-bound check — fail fast if it stalls.
      validateOrder: { startToCloseTimeout: "5 seconds" },
    },
    implementation: ...,
  });
  ```

  Each entry shallow-merges over the workflow default. The override wins on
  every property it specifies, including the entire nested `retry` block —
  this matches Temporal's "one `ActivityOptions` per `proxyActivities` call"
  semantics, where each scheduled activity carries one full options bag.

  Activity names are typed against the contract (workflow-local + global), so
  typos surface at compile time rather than running silently with the default
  options.

  Non-breaking: existing workflows that only use `activityOptions` are
  unchanged.

- ad1e1da: Round-2 review-driven cleanup. Several small breaking removals, a typed-error overload on `Future.fromPromise`, and a deduplication of the client's typed-handle proxies.

  **Breaking changes (`@temporal-contract/boxed`)**

  - Removed `getWithDefault` from `Result`. It was a literal duplicate of `getOr`. Migrate by using `getOr(...)` everywhere.
  - Removed the half-implemented `Option` type and the `Result#toOption()` method. They had no constructors, no methods, and no consumer in the codebase. If you need optionality, use `T | undefined`.
  - `Result.fromExecution` and `Result.fromAsyncExecution` now return `Result<T, unknown>` (the second `E` generic is gone). The previous signature accepted an `E` generic but cast `error as E` without any runtime guard, which was unsound. Narrow at the call site: `Result.fromExecution(...).mapError((e) => mapToYourError(e))`.

  **Breaking changes (`@temporal-contract/worker`)**

  - Removed the `getWorkflowActivities`, `getWorkflowActivityNames`, `isWorkflowActivity`, and `getWorkflowNames` helpers from `@temporal-contract/worker/activity`. They had no internal usage, no example usage, and `isWorkflowActivity` was misnamed (returned true for global activities). If you depended on them, derive equivalents directly from the contract — but **remember the merge with global activities**:

    ```ts
    // Before:
    const activities = getWorkflowActivities(contract, "processOrder");
    const names = getWorkflowActivityNames(contract, "processOrder");
    const isAvailable = isWorkflowActivity(contract, "processOrder", "send");
    const workflows = getWorkflowNames(contract);

    // After:
    const activities = {
      ...(contract.activities ?? {}),
      ...(contract.workflows.processOrder.activities ?? {}),
    };
    const names = Object.keys(activities);
    const isAvailable = "send" in activities;
    const workflows = Object.keys(contract.workflows);
    ```

    `contract.workflows[name].activities` alone only contains workflow-local activities; you must merge `contract.activities` to match the old helper's behavior.

  **Breaking changes (`@temporal-contract/client`)**

  - The internal proxy generation was deduplicated. The shape and types of `TypedWorkflowHandle.queries`/`signals`/`updates` are unchanged.
  - `RuntimeClientError` is now exported. Match against it with `instanceof RuntimeClientError` or ts-pattern's `P.instanceOf(RuntimeClientError)`.

  **Additions**

  - `Future.fromPromise` (`@temporal-contract/boxed`) accepts an optional `mapError` argument that lifts the error type at the boundary instead of stripping to `unknown`. Existing call sites without the second argument are unchanged.
  - `defineQuery`'s JSDoc now calls out the synchronous-validator constraint (Temporal queries must complete synchronously, so async refinements aren't supported).
  - New tests: typed-error `Future.fromPromise` overload coverage, swan-boxed round-trip preservation, deterministic-replay assertions for `Future` chains, negative type-level assertion for the worker/client `InferInput`/`InferOutput` duality.

  **Internal**

  - Hoisted the `args.length === 1 ? args[0] : args` heuristic into a single `extractHandlerInput` helper used across activity, workflow, signal, query, and update handlers.
  - Dropped runtime defensive checks in `defineSignal`/`defineQuery`/`defineUpdate` that the type system already prevents.
  - Activity and workflow entry points now carry a top-of-file comment explaining the swan-vs-local Result/Future split.
  - `Future.then` / `catch` / `finally` JSDoc clarifies they return raw `Promise`s and break Future chainability.

- 5948e4e: Add `TypedClient#signalWithStart` for the actor-style "send a signal, start the workflow if it doesn't exist" pattern.

  Closes #178.

  Both halves of the call are typed against the contract: workflow input validates against `contract.workflows[name].input`, signal input validates against `contract.workflows[name].signals[signalName].input`. Returns a `TypedWorkflowHandleWithSignaledRunId` — the standard typed handle plus a `signaledRunId` field for correlating the signal with the (possibly pre-existing) workflow execution chain.

  ```ts
  const result = await client.signalWithStart("processOrder", {
    workflowId: "order-123",
    args: { orderId: "ORD-123", customerId: "CUST-1" },     // typed against workflow input
    signalName: "cancel",                                     // restricted to declared signals
    signalArgs: { reason: "duplicate" },                      // typed against signal input
  });

  result.match({
    Ok: (handle) => console.log("signaled run", handle.signaledRunId),
    Error: (error) => /* WorkflowNotFoundError | WorkflowValidationError | SignalValidationError | RuntimeClientError */,
  });
  ```

- 80c822b: Add typed `context.continueAsNew(...)` to the workflow context.

  Closes #179.

  Two overloads:

  ```ts
  // Same workflow — args validated against this workflow's input schema
  return context.continueAsNew({ ...args, retryCount: args.retryCount + 1 });

  // Cross-contract — workflowType and taskQueue come from the destination
  // contract automatically; args validated against the destination's input
  return context.continueAsNew(otherContract, "otherWorkflow", { ...newArgs });
  ```

  Both validate args via the same Standard Schema check `declareWorkflow` runs on incoming inputs. On validation failure, throws `WorkflowInputValidationError`, which surfaces back to Temporal as a controlled workflow failure rather than silently proceeding with an invalid run.

  Both forms also accept a third optional argument matching Temporal's `ContinueAsNewOptions` minus `workflowType` / `taskQueue` (those come from the contract). The user options are spread last so power users can override fields like `workflowRunTimeout`, `memo`, or `retry`.

  Returns `Promise<never>` — Temporal's `continueAsNew` throws an internal exception that the runtime intercepts to terminate the current execution and start a new one.

- 26ab350: Add typed Schedules to `TypedClient` (Temporal 1.16+).

  Closes #181.

  ```ts
  const result = await client.schedule.create("processOrder", {
    scheduleId: "daily-sweep",
    spec: { cronExpressions: ["0 2 * * *"] },
    args: { orderId: "sweep" },        // typed against the workflow's input
    policies: { overlap: "SKIP" },
    workflowExecutionTimeout: "1 hour",
  });

  result.match({
    Ok: async (handle) => {
      await handle.pause("maintenance");
      await handle.unpause();
      await handle.trigger();
      await handle.delete();
    },
    Error: (error) => /* WorkflowNotFoundError | WorkflowValidationError | RuntimeClientError */,
  });

  // Existing schedule:
  const handle = client.schedule.getHandle("daily-sweep");
  const desc = await handle.describe();
  ```

  ## What ships
  - `client.schedule.create(workflowName, options)` — validates `args` against the workflow's input schema, then calls Temporal's `client.schedule.create` with `workflowType` and `taskQueue` derived from the contract. Returns `Future<Result<TypedScheduleHandle, ...>>`.
  - `client.schedule.getHandle(scheduleId)` — lifts an existing schedule handle into the typed wrapper.
  - `TypedScheduleHandle` exposes `pause`, `unpause`, `trigger`, `delete`, `describe`, all wrapped in the Future/Result pattern (`Future<Result<void | ScheduleDescription, RuntimeClientError>>`).

  ## Scope (v1)
  - Action type is **`startWorkflow` only**, matching the issue's stated v1 scope. Other Temporal action kinds aren't part of this PR.
  - Schedule-level Temporal options forwarded: `policies`, `state`, `memo`, plus workflow-action–level overrides (`workflowId`, retry, timeouts, memo, etc.). `workflowType` and `taskQueue` are owned by the contract.
  - The client's `schedule` field exposes a `TypedScheduleClient` instance that wraps Temporal's `Client.schedule` (mirroring how Temporal's API is organized).

  ## Out of scope
  - Schedule lifecycle methods that don't have an obvious typed boundary (`update`, `backfill`, `readme`) — Temporal's raw types still apply; consumers can drop down to the underlying handle if needed.
  - Search-attribute integration on the schedule itself — that follows after #180 ships and the worker-side typed reader lands.

- 5614348: Add typed search attributes to the contract surface.

  Closes #180.

  ## What ships

  **Contract** — declare attribute kinds alongside signals/queries/updates:

  ```ts
  import {
    defineContract,
    defineSearchAttribute,
    defineWorkflow,
  } from "@temporal-contract/contract";

  defineContract({
    taskQueue: "orders",
    workflows: {
      processOrder: defineWorkflow({
        input: z.object({ orderId: z.string() }),
        output: z.object({ status: z.string() }),
        searchAttributes: {
          customerId: defineSearchAttribute({ kind: "KEYWORD" }),
          priority: defineSearchAttribute({ kind: "INT" }),
          placedAt: defineSearchAttribute({ kind: "DATETIME" }),
          tags: defineSearchAttribute({ kind: "KEYWORD_LIST" }),
          urgent: defineSearchAttribute({ kind: "BOOL" }),
        },
      }),
    },
  });
  ```

  The seven Temporal kinds (`TEXT`, `KEYWORD`, `INT`, `DOUBLE`, `BOOL`, `DATETIME`, `KEYWORD_LIST`) map to TypeScript types via the new `SearchAttributeKindToType<K>` utility.

  **Client** — `searchAttributes` becomes a typed parameter on `startWorkflow` and `executeWorkflow`. Keys are constrained to declared attributes, value types follow each attribute's `kind`:

  ```ts
  await client.startWorkflow("processOrder", {
    workflowId: "order-1",
    args: { orderId: "ORD-1" },
    searchAttributes: {
      customerId: "CUST-1", // string (KEYWORD)
      priority: 3, // number (INT)
      placedAt: new Date(), // Date (DATETIME)
      tags: ["vip", "urgent"], // string[] (KEYWORD_LIST)
      urgent: true, // boolean (BOOL)
    },
  });
  ```

  The client translates the typed map into a Temporal `TypedSearchAttributes` instance before dispatching the start request.

  **Validation** — `defineContract` validates that each search-attribute name is a JS identifier and that each `kind` is one of the seven supported values.

  ## New peer dep

  `@temporal-contract/client` adds `@temporalio/common` as a peer dependency (alongside the existing `@temporalio/client` peer) for the `TypedSearchAttributes` import.

  ## Deferred

  The worker-side typed reader (`context.searchAttributes.get("customerId")`) is not in this PR. Workers can still read via Temporal's `workflowInfo().typedSearchAttributes`, and the contract-declared attribute kinds make it straightforward to wrap that in a typed accessor in a follow-up.

### Patch Changes

- db7ea8b: Review-driven cleanup across packages.

  - **`@temporal-contract/worker`**: remove `main`/`module`/`types` fields from `package.json` that pointed to non-existent `dist/index.*` files; the package is consumed via the `./activity`, `./worker`, `./workflow` subpath exports only.
  - **`@temporal-contract/contract`**: `defineContract` now also rejects two workflows declaring activities with the same name. Activities live in a single flat namespace at runtime, so duplicates were silently clobbering each other before.
  - **`@temporal-contract/client`**: validation error messages (`WorkflowValidationError`, `QueryValidationError`, `SignalValidationError`, `UpdateValidationError`) now join issue messages with `; ` instead of `JSON.stringify`-ing the entire issue array. The `issues` array remains accessible as a typed property.
  - **`@temporal-contract/testing`**: import `NativeConnection` from the public `@temporalio/worker` entry point instead of the deep `@temporalio/worker/lib/connection.js` path.
  - **`@temporal-contract/worker`**: hoisted the child-workflow helpers out of `declareWorkflow`'s closure to module scope. No behavior change.

- fd60d73: Validation error messages now include the failing field's path.

  Closes #141.

  Standard Schema's `Issue` type carries a `path` (e.g. `["items", 0, "quantity"]`) but our error formatting was joining only `issue.message`, dropping the path. With nested input shapes you'd get unhelpful messages like:

  ```
  Activity "matchItemsChunk" input validation failed:
    Invalid input: expected array, received undefined;
    Invalid input: expected number, received undefined
  ```

  You now get:

  ```
  Activity "matchItemsChunk" input validation failed:
    at items: Invalid input: expected array, received undefined;
    at items[0].quantity: Invalid input: expected number, received undefined
  ```

  The format is dot+bracket notation (familiar to JS devs): top-level string keys appear bare, nested string keys with leading `.`, numeric keys as `[N]`. `PathSegment`-form path entries (the spec's alternative shape) and symbol keys are handled too.

  Affects every validation error class in `@temporal-contract/worker` (activity input/output, workflow input/output, signal input, query input/output, update input/output) and `@temporal-contract/client` (workflow / query / signal / update validation errors). Child-workflow input/output validation messages in workflow.ts are also path-aware now.

  The `issues` property on each error class is unchanged — programmatic consumers who walk `error.issues` and format their own output are unaffected.

## 0.2.0

### Minor Changes

- Align project structure with amqp-contract and address code quality issues across packages.

## 0.1.0

### Minor Changes

- ## Breaking Changes
  - Removed unimplemented Nexus types from public API (`defineNexusOperation`, `defineNexusService`, and related types). These were proof-of-concept exports that were not yet functional. The planned Nexus API design is documented at https://btravstack.github.io/temporal-contract/guide/nexus-integration

  ## Improvements

  ### Documentation
  - Enhanced documentation site with comprehensive SEO (meta tags, JSON-LD structured data, sitemap, canonical URLs)
  - Added "Why temporal-contract?" guide explaining the value proposition
  - Added "Troubleshooting" guide with common issues and solutions
  - Simplified homepage with cleaner feature presentation and quick example
  - Reorganized sidebar navigation to match industry patterns

  ### Package Fixes
  - **@temporal-contract/worker-nestjs**: Updated peer dependencies from NestJS ^10 to ^11 for consistency with client-nestjs
  - **@temporal-contract/worker-nestjs**: Changed hardcoded dependency versions to use pnpm catalog references

## 0.0.7

## 0.0.6

### Patch Changes

- Release version 0.0.6

## 0.0.5

### Patch Changes

- Release version 0.0.5 - Add @temporal-contract/boxed to releases

## 0.0.4

### Patch Changes

- Merge client and worker boxed implementations

## 0.0.3

### Patch Changes

- Release version 0.0.3

## 0.0.2

### Patch Changes

- Release version 0.0.2
