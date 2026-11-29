import { setTimeout } from "node:timers/promises";

/**
 * Integration coverage for `createTimeSkippingContractTest` (and the
 * `testRig` under it) against a real time-skipping server.
 */
import { declareActivitiesHandler } from "@temporal-contract/worker/activity";
import { Worker } from "@temporalio/worker";
import { fromSafePromise, OkAsync } from "unthrown";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  type MockInstance,
  onTestFinished,
  vi,
} from "vitest";

import { createTimeSkippingContractTest } from "../time-skipping.js";
import { fixturePath } from "../workflow-bundle.js";
import { testContract } from "./test.contract.js";

// `"slow"` keeps the activity in flight past a shutdown, holding the worker
// in a draining state.
const decorate = ({ input: { name } }: { input: { name: string } }) =>
  name === "slow"
    ? fromSafePromise(setTimeout(1_000, { decorated: name }))
    : OkAsync({ decorated: name.toUpperCase() });

const it = createTimeSkippingContractTest({
  contract: testContract,
  workflowsPath: fixturePath(import.meta.url, "test.workflows"),
  activities: declareActivitiesHandler({
    contract: testContract,
    activities: { greet: { decorate }, greetDerived: { decorate } },
  }),
  replaySkipAllowlist: {
    "draining-": "stopped mid-activity to hold the worker in a draining state",
  },
});

describe("createTimeSkippingContractTest", () => {
  it("records and replays a workflow whose contract derives its ID", async ({ worker, client }) => {
    const result = await worker.raw.runUntil(async () =>
      client.executeWorkflow("greetDerived", { args: { name: "derived" } }),
    );

    expect(result).toBeOkWith({ message: "Hello, DERIVED!" });
  });

  it("waits for a worker the test left draining before tearing down", async ({
    worker,
    client,
  }) => {
    void worker.run();
    await vi.waitUntil(() => worker.raw.getState() === "RUNNING");
    await client.startWorkflow("greet", { workflowId: "draining-1", args: { name: "slow" } });
    await vi.waitUntil(() => worker.raw.getStatus().numInFlightActivities > 0);
    worker.shutdown().get();
    expect(worker.raw.getState()).not.toBe("STOPPED");

    // Runs after the fixture teardown, which must have waited the drain out:
    // a worker still holding the environment's connection makes its
    // teardown fail.
    onTestFinished(() => {
      expect(worker.raw.getState()).toBe("STOPPED");
    });
  });
});

describe("testRig replay coverage", () => {
  // Observation only — the spy calls through. The replay runs in the rig's
  // `onTestFinished` hook, after the test body, so the count is read once the
  // whole suite is done.
  let replay: MockInstance<typeof Worker.runReplayHistory>;
  beforeAll(() => {
    replay = vi.spyOn(Worker, "runReplayHistory");
  });
  afterAll(() => {
    const replayedRuns = replay.mock.calls.filter(([, , workflowId]) => workflowId === "reused-1");
    replay.mockRestore();
    expect(replayedRuns).toHaveLength(2);
  });

  it("replays every run of a workflow ID a test starts more than once", async ({
    worker,
    client,
  }) => {
    // `greet` is `allow-duplicate`: the second start is a NEW run under the
    // same ID, with no pointer back to the first.
    await worker.raw.runUntil(async () => {
      const first = await client.executeWorkflow("greet", {
        workflowId: "reused-1",
        args: { name: "one" },
      });
      expect(first).toBeOkWith({ message: "Hello, ONE!" });
      const second = await client.executeWorkflow("greet", {
        workflowId: "reused-1",
        args: { name: "two" },
      });
      expect(second).toBeOkWith({ message: "Hello, TWO!" });
    });
  });
});
