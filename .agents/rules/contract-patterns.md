# Contract Patterns

## Verb policy (btravstack-wide naming convention)

API names follow a three-tier verb convention, shared with amqp-contract:

| Verb                         | Meaning                                      | Examples                                                                   |
| ---------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| `define*`                    | Contract/schema authoring (pure, no runtime) | `defineContract`, `defineWorkflow`, `defineActivity`, `defineSignal`, …    |
| `declare*`                   | Binding an implementation to a contract      | `declareWorkflow`, `declareActivitiesHandler`, `declareActivityMiddleware` |
| `create*` / `Typed*` classes | Runtime object factories                     | `TypedWorker.create`, `TypedClient.create`, `createContractTest`           |

Additionally, **in-workflow** handler binding uses `handle*` on the workflow context: `context.handleSignal`, `context.handleQuery`, `context.handleUpdate`. When naming a new export, pick the tier by what it does — never a `define*` that touches runtime, never a `declare*` that authors schema.

**Signature shape (Deno rule, btravstack-wide): exported functions take at most 2 positional arguments; everything else goes into a trailing options object.** Prefer a single options bag for factories (`defineContract({...})`, `declareWorkflow({...})`), and `fn(subject, options)` where one positional subject is natural (e.g. `startUpdate(updateName, options)`). Never add a third positional parameter to a public function.

## Defining a Contract

**Composition-first (org rule, shared with amqp-contract): define resources
individually with the `define*` helpers, then reference them in
`defineContract` — never inline definitions in the contract literal.** Named
resources are reusable across workflows and contracts, get precise
hover/jump-to-definition, and keep the contract a readable table of contents.

```typescript
import {
  defineContract,
  defineWorkflow,
  defineActivity,
  defineSignal,
  defineQuery,
  defineUpdate,
  defineSearchAttribute,
} from "@temporal-contract/contract";
import { z } from "zod";

// Define resources first...
const validateInventory = defineActivity({
  input: z.object({ orderId: z.string() }),
  output: z.object({ available: z.boolean() }),
  // Optional typed domain errors — name becomes ApplicationFailure.type,
  // `data` is schema-validated, `nonRetryable` drives Temporal retries.
  errors: {
    InventoryUnavailable: {
      data: z.object({ missing: z.array(z.string()) }),
      nonRetryable: true,
    },
  },
  // Optional contract-level activity options. Merge order (shallow — a later
  // layer replaces the whole `retry` block):
  // declareWorkflow activityOptions < this < activityOptionsByName.
  // Both bounds are required in the MERGED result: a per-attempt bound and a
  // total bound. `startToCloseTimeout` alone is NOT enough — it caps one
  // attempt, not the retry sequence, which defaults to unlimited.
  activityOptions: { startToCloseTimeout: "30 seconds", retry: { maximumAttempts: 3 } },
});

const sendEmail = defineActivity({
  input: z.object({ to: z.string(), subject: z.string() }),
  output: z.object({ sent: z.boolean() }),
});

const processOrder = defineWorkflow({
  input: z.object({ orderId: z.string() }),
  output: z.object({ status: z.string() }),
  // Required on every workflow — picks the workflowIdReusePolicy for a
  // retried start under the same workflow ID. `once-per-id` is the strict
  // default when a workflow's side effects aren't already known to be safe
  // to repeat; see define-a-contract.md for the other two policies
  // (`retry-if-failed`, `allow-duplicate`) and how to choose.
  startPolicy: "once-per-id",
  activities: { validateInventory },
  signals: {
    cancel: defineSignal({ input: z.object({ reason: z.string() }) }),
  },
  queries: {
    // `input` is optional on signals/queries/updates — omit it for an
    // argument-less definition (handler gets `undefined`).
    getStatus: defineQuery({
      output: z.object({ status: z.string() }),
    }),
  },
  updates: {
    addItem: defineUpdate({
      input: z.object({ productId: z.string(), quantity: z.number() }),
      output: z.object({ totalItems: z.number() }),
    }),
  },
  searchAttributes: {
    customerId: defineSearchAttribute({ kind: "KEYWORD" }),
    priority: defineSearchAttribute({ kind: "INT" }),
  },
});

// ...then compose the contract from references.
const contract = defineContract({
  taskQueue: "my-task-queue",
  workflows: { processOrder },
  activities: { sendEmail }, // global activities shared across workflows
});
```

The `define*` helpers are near-identity functions whose main job is better inference at the call site. The exception: `defineSignal` / `defineQuery` / `defineUpdate` fill in a "no input" schema when `input` is omitted.

## Schema Libraries

Any Standard Schema compatible library works:

- **Zod** (most common)
- **Valibot**
- **ArkType**

## Contract Structure

- `taskQueue` — Temporal task queue name
- `workflows` — named workflow definitions with input/output schemas and a
  required `startPolicy` (`WorkflowStartPolicy`: `once-per-id` | `retry-if-failed` |
  `allow-duplicate`) that sets the `workflowIdReusePolicy` used by the client
  (and, for child workflows, the worker) when starting under that workflow's ID
- `activities` — global activities shared across all workflows
- Each workflow can have:
  - `activities` — workflow-local activity definitions (merged flat with global activities at the worker level)
  - `signals` — async, fire-and-forget messages to a running workflow
  - `queries` — synchronous reads of workflow state (no side effects)
  - `updates` — synchronous request/response with optional validation, can mutate state
  - `searchAttributes` — typed indexed attributes for workflow visibility (kinds: `KEYWORD`, `KEYWORD_LIST`, `TEXT`, `INT`, `DOUBLE`, `BOOL`, `DATETIME`)
  - `errors` — typed domain errors (`{ data?: schema, message?, nonRetryable? }` per name); thrown via `context.errors.X(data)` in the implementation and rehydrated as `ContractError` on the client
- Each activity (global or workflow-local) can additionally declare:
  - `errors` — same shape as workflow errors; produced via the `errors` constructors in the implementation's helpers argument, and rehydrated as a typed `AsyncResult` error union on the workflow side
  - `activityOptions` — contract-level `ContractActivityOptions` defaults (timeouts, retry); renamed from `defaultOptions` in 8.0. Merge precedence at the worker, shallow so a later layer replaces the whole nested `retry` block: `declareWorkflow` `activityOptions` < this < `activityOptionsByName`. The **merged** result must carry both a per-attempt bound (`startToCloseTimeout` or `scheduleToCloseTimeout`) and a total bound (`scheduleToCloseTimeout`, or a finite positive `retry.maximumAttempts`), or `declareWorkflow` throws `ContractMisuseError` naming the activity

`defineContract` validates the contract's structure at runtime with a hand-rolled structural validator (no zod runtime dependency) and throws a `ContractDefinitionError` (plain `Error` subclass with a dotted `path`; first failure wins): strict keys on the root and on every definition, a required `startPolicy`, identifier-safe names (no `Object.prototype` members, Temporal-reserved names, worker failure types as error names, or Temporal system search attributes), Standard Schema slots, durations and retry policies Temporal accepts, and collision checks. Activities share a single flat namespace at the worker level, so two _different_ definitions can't share a name even across workflows — but reusing the **same definition object** across workflows is allowed (it's one activity), and the collision message recommends hoisting shared activities to the global `activities` block. A workflow name colliding with a global activity name is also rejected (they share the root of the worker implementations map). See `packages/contract/src/builder.ts` (`validateContractDefinition`).
