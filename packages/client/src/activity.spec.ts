/**
 * Standalone-activity branches the integration suite cannot reach cheaply: a
 * real cancellation or timeout needs a worker held mid-attempt. Here the
 * Temporal handle is a stand-in that settles the way the SDK documents.
 */
import { defineActivity, defineContract } from "@temporal-contract/contract";
import { type ActivityHandle, ActivityExecutionFailedError, type Client } from "@temporalio/client";
import {
  ApplicationFailure,
  CancelledFailure,
  TerminatedFailure,
  TimeoutFailure,
} from "@temporalio/common";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createTypedActivityHandle, startActivity } from "./activity.js";
import {
  ActivityCancelledError,
  ActivityFailedError,
  ActivityTerminatedError,
  ActivityTimeoutError,
} from "./errors.js";

const charge = defineActivity({
  input: z.object({ amount: z.number() }),
  output: z.object({ ok: z.boolean() }),
  activityOptions: { startToCloseTimeout: "10 seconds", retry: { maximumAttempts: 3 } },
});
const contract = defineContract({ taskQueue: "payments", workflows: {}, activities: { charge } });

function handleFailingWith(cause: Error): ActivityHandle {
  return {
    activityId: "act-1",
    runId: "run-1",
    result: () => Promise.reject(new ActivityExecutionFailedError("failed", cause, "act-1")),
  } as unknown as ActivityHandle;
}

describe("standalone activity result classification", () => {
  it.each([
    ["a cancellation", new CancelledFailure("stop"), ActivityCancelledError],
    ["a termination", new TerminatedFailure("killed"), ActivityTerminatedError],
    [
      "a timeout",
      new TimeoutFailure("too slow", undefined, "START_TO_CLOSE"),
      ActivityTimeoutError,
    ],
    ["any other failure", ApplicationFailure.create({ message: "boom" }), ActivityFailedError],
  ])("maps %s to its own error, keeping the cause", async (_label, cause, expected) => {
    const handle = createTypedActivityHandle(handleFailingWith(cause), "charge", charge, undefined);

    const result = await handle.result();

    expect(result).toBeErr();
    if (result.isErr()) {
      expect(result.error).toBeInstanceOf(expected);
      expect((result.error as { cause?: unknown }).cause).toBe(cause);
    }
  });
});

describe("standalone activity option merge", () => {
  it("lets the call override the contract's options, but never the ID, queue or args", async () => {
    const start = vi.fn().mockResolvedValue({ activityId: "act-1", runId: "run-1" });
    const client = { activity: { start } } as unknown as Client;

    const result = await startActivity(
      client,
      contract,
      "charge",
      {
        activityId: "act-1",
        args: { amount: 5 },
        startToCloseTimeout: "1 minute",
        // Smuggled past the types: contract-owned fields must still win.
        ...({ taskQueue: "elsewhere", id: "other" } as object),
      } as never,
      undefined,
    );

    expect(result).toBeOk();
    expect(start).toHaveBeenCalledWith("charge", {
      startToCloseTimeout: "1 minute",
      retry: { maximumAttempts: 3 },
      id: "act-1",
      taskQueue: "payments",
      args: [{ amount: 5 }],
    });
  });
});
