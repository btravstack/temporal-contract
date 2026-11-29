# Workflow determinism

This is the most error-prone area in any Temporal codebase, and the one thing
temporal-contract's type system cannot check for you. It is worth understanding
properly.

## Why replay exists

A Temporal workflow is a durable function. It survives process crashes, worker
restarts, and deployments — not by snapshotting memory, but by **re-running the
function from the beginning** against its recorded history.

When a worker picks up a workflow it has never seen, it executes your
implementation from line one. Every activity call that already completed is
answered instantly from history rather than dispatched again. Once execution
reaches the point where history runs out, the workflow proceeds for real.

That is what makes local variables durable: they are not persisted, they are
_recomputed_.

```typescript
implementation: async (context, order) => {
  let total = 0;                                     // recomputed on replay
  const charge = await context.activities.chargeCard({ ... });  // from history
  if (charge.isOk()) {
    total += charge.value.amount;                    // recomputed identically
  }
  // ...
}
```

## The requirement

For replay to reconstruct the same state, your code must produce **the same
sequence of commands given the same history**. Every time.

If replay takes a different branch — because the wall clock moved, a random
number differed, an environment variable changed — the commands it issues no
longer line up with what was recorded. Temporal detects the divergence and fails
the workflow with a non-determinism error.

The rule of thumb: **if it can return a different value on a second call with
the same inputs, it does not belong in workflow code.**

## What the sandbox does for you — and what it does not

Temporal's TypeScript sandbox handles most of this itself. Three groups:

**Patched — replay-safe, but not what the name says.** Prefer the honest
primitive.

| API                        | What it really does in a workflow         | Prefer                                               |
| -------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| `Date.now()`, `new Date()` | returns **workflow time**, not wall clock | `workflowInfo().startTime` for "when did this start" |
| `Math.random()`            | a seeded, deterministic stream            | `uuid4()` from `@temporalio/workflow`                |
| `setTimeout`               | a **durable Temporal timer**              | `sleep(duration)` from `@temporalio/workflow`        |

**Absent — fails loudly.** `crypto.*`, `fetch`, `http`, database drivers and
the file system are not in the sandbox at all; using one is an error the first
time the code runs. Wrap them in an activity. Two that surprise people:

- `setInterval` does not exist (only `setTimeout` is patched). Loop over
  `sleep` instead.
- `process` does not exist, so `process.env.REGION` throws a `ReferenceError`.
  Pass the value in through `args`, or read it in an activity. Do not have the
  bundler substitute it either: the value would be frozen into each build, and
  two deployments would replay the same history differently.

**Unprotected — this is where to be careful.** Nothing stops these, and they
fail later, on replay, in production:

| Don't                        | Use instead                     |
| ---------------------------- | ------------------------------- |
| Module-level mutable state   | Workflow-local variables        |
| `import.meta.*`, `__dirname` | Constant inputs, or an activity |

## Why activities can do anything

Activities run **outside** the sandbox, in the ordinary Node runtime. They can
call APIs, query databases, generate UUIDs, and read the clock freely.

An activity's result is recorded in history exactly once. On replay, Temporal
looks up the recorded value instead of re-executing. The non-determinism is
captured at a single point and frozen.

That is also why activity inputs and outputs must be serializable — and why
temporal-contract validates them through the contract's schemas. **Workflow →
activity → workflow is the only sanctioned non-deterministic boundary**, so it
is the boundary worth guarding.

## Things that look risky but are fine

**Mutable local state.** Recomputed identically on every replay.

```typescript
let approved = false;
context.handleSignal("approve", () => {
  approved = true;
});
```

**`Promise.all` and concurrency.** Temporal's scheduler is deterministic.

```typescript
const results = await Promise.all(handles.map((h) => h.result()));
```

**Loops and conditionals** over workflow inputs or activity results — all
derived from recorded data.

**`console.log`.** The sandbox silences it during replay, so it will not
duplicate lines — but it writes straight to stdout. Prefer `log` from
`@temporalio/workflow`, which is replay-aware _and_ routed through the
worker's logger.

## Cancellation stays deterministic

Use `context.cancellableScope` and `context.nonCancellableScope`. They wrap
Temporal's `CancellationScope` and surface cancellation as
`Err(WorkflowCancelledError)`:

```typescript
const result = await context.cancellableScope(async () => {
  // Narrow the activity's own AsyncResult here — it's independent of the
  // scope's cancellation channel.
  const step = await context.activities.processStep(args);
  return step.isOk();
});

if (result.isDefect()) {
  throw result.cause; // a genuine bug thrown inside the scope, not a cancel
}
if (result.isErr()) {
  // Capture nonCancellableScope's OWN AsyncResult too — a bare `await` here
  // would silently discard a defect thrown inside the cleanup callback. See
  // "await is not an extractor" in /explanation/the-result-model.
  const released = await context.nonCancellableScope(async () => {
    // Narrow inside here too — `releaseResources(...)`'s own AsyncResult,
    // left un-awaited, would otherwise be silently discarded a second time.
    const step = await context.activities.releaseResources(args);
    if (step.isErr()) {
      // best-effort cleanup — log and continue regardless
    }
  });
  if (released.isDefect()) {
    throw released.cause; // a genuine bug in cleanup, not a cancel
  }
  return { status: "cancelled" };
}
```

Catching `CancelledFailure` directly works but bypasses the result discipline
the rest of the codebase uses. See [Handle
cancellation](/how-to/handle-cancellation).

## The escape hatch

For non-determinism inside workflow code that genuinely does not warrant a
network round-trip, use `proxyLocalActivities` from `@temporalio/workflow`. Same
sandboxing rules, lower overhead — the result is still recorded in history.

## Deploying changed workflow code

The subtler failure mode: your code is perfectly deterministic, but you changed
it while executions were still in flight. Old runs replay against the _new_
code and diverge.

Temporal's versioning API handles this:

```typescript
import { patched } from "@temporalio/workflow";
import { propagateFailure } from "@temporal-contract/worker/workflow";

if (patched("add-fraud-check")) {
  await propagateFailure(context.activities.scoreRisk({ orderId }));  // new path
}
await propagateFailure(context.activities.chargeCard({ ... }));       // both paths
```

`patched()` returns `true` for new executions and for old ones that already
recorded the patch, and `false` for old executions that did not — so both replay
correctly. Once no pre-patch executions remain, `deprecatePatch()` marks it for
removal.

## What temporal-contract does and does not do

**Does:** validate everything crossing the activity boundary, so the one
sanctioned non-deterministic seam is type-safe and schema-checked; wrap
cancellation in the result model; keep workflow entry points in their own
bundle, so a workflow file that imports a database driver fails to build rather
than failing at runtime.

**Does not:** stop you mutating module-level state or reading `import.meta`
in a workflow. That is a review concern: this project keeps a dedicated
contributor rule for it; adopt something similar in your own codebase.

## Next

- [Architecture](/explanation/architecture) — why workflow code is bundled
  separately
- [Handle cancellation](/how-to/handle-cancellation)
- [Troubleshoot](/how-to/troubleshoot#determinism)
