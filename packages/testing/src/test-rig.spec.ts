import { ContractClient } from "@temporal-contract/client";
import { describe, expect, it } from "vitest";

import {
  extractStartedWorkflowId,
  isTerminalStatus,
  skipReasonFor,
  START_METHODS,
} from "./internal.js";

describe("isTerminalStatus", () => {
  it("treats every finished status as terminal", () => {
    for (const name of ["COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"] as const) {
      expect(isTerminalStatus(name)).toBe(true);
    }
  });

  it("treats CONTINUED_AS_NEW as terminal — that run's history is complete and replayable", () => {
    expect(isTerminalStatus("CONTINUED_AS_NEW")).toBe(true);
  });

  it("treats unfinished statuses as non-terminal", () => {
    for (const name of ["RUNNING", "PAUSED", "UNSPECIFIED", "UNKNOWN"] as const) {
      expect(isTerminalStatus(name)).toBe(false);
    }
  });
});

describe("skipReasonFor", () => {
  it("matches an allowlist entry by workflow-ID prefix", () => {
    expect(skipReasonFor("probe-edge-cases-1", { "probe-edge-cases": "blocks forever" })).toBe(
      "blocks forever",
    );
  });

  it("returns undefined for an unlisted id, so the caller can fail", () => {
    expect(
      skipReasonFor("some-other-id", { "probe-edge-cases": "blocks forever" }),
    ).toBeUndefined();
  });

  it("returns undefined against an empty allowlist — testRig's own default", () => {
    expect(skipReasonFor("anything", {})).toBeUndefined();
  });
});

describe("START_METHODS", () => {
  it("names exactly ContractClient's start-capable public methods", () => {
    // ContractClient's public methods that do NOT start a workflow
    // execution — everything else public is in START_METHODS. The standalone
    // activity methods start an activity, which has no workflow history to
    // replay.
    const NON_START_METHODS = [
      "getHandle",
      "workflowIdFor",
      "startActivity",
      "executeActivity",
      "getActivityHandle",
    ];

    const publicMethods = Object.getOwnPropertyNames(ContractClient.prototype).filter((name) => {
      if (name === "constructor") return false;
      // `getOwnPropertyDescriptor` (rather than direct property access)
      // avoids invoking `taskQueue`'s getter on the bare prototype, which
      // has no bound instance state and would throw.
      const descriptor = Object.getOwnPropertyDescriptor(ContractClient.prototype, name);
      return typeof descriptor?.value === "function";
    });

    expect(new Set(publicMethods)).toEqual(new Set([...START_METHODS, ...NON_START_METHODS]));
  });
});

describe("extractStartedWorkflowId", () => {
  it("extracts the workflowId from the options bag at args[1]", () => {
    expect(
      extractStartedWorkflowId("startWorkflow", ["myWorkflow", { workflowId: "order-123" }]),
    ).toBe("order-123");
  });

  it("returns undefined for a missing workflowId when the contract derives it", () => {
    expect(
      extractStartedWorkflowId("executeWorkflow", ["myWorkflow", { args: {} }], true),
    ).toBeUndefined();
  });

  it("throws naming the method and the received bag when workflowId is missing", () => {
    expect(() => extractStartedWorkflowId("startWorkflow", ["myWorkflow", {}])).toThrow(
      /startWorkflow.*workflowId/s,
    );
  });

  it("throws when the second argument isn't an object at all", () => {
    expect(() => extractStartedWorkflowId("executeWorkflow", ["myWorkflow", undefined])).toThrow(
      /executeWorkflow.*workflowId/s,
    );
  });

  it("throws when workflowId is present but not a string", () => {
    expect(() =>
      extractStartedWorkflowId("signalWithStart", ["myWorkflow", { workflowId: 123 }]),
    ).toThrow(/signalWithStart.*workflowId/s);
  });
});

describe("skipReasonFor — overlapping prefixes", () => {
  it("returns the longest match, not the first declared", () => {
    // Declaration order puts the broader prefix first; a first-match
    // implementation would return "broad" and shadow the narrower entry.
    const allowlist = { order: "broad", "order-cancel": "narrow" };
    expect(skipReasonFor("order-cancel-1", allowlist)).toBe("narrow");
  });

  it("is order-independent", () => {
    const a = { order: "broad", "order-cancel": "narrow" };
    const b = { "order-cancel": "narrow", order: "broad" };
    expect(skipReasonFor("order-cancel-1", a)).toBe(skipReasonFor("order-cancel-1", b));
  });
});

describe("extractStartedWorkflowId — unserializable options bag", () => {
  it("still reports the guard error when the bag cannot be JSON-stringified", () => {
    // A BigInt makes JSON.stringify throw. The guard's own error must survive
    // that, or an unrelated TypeError replaces the actionable diagnostic.
    const bag = { workflowId: 1n as unknown as string, nested: 2n };
    expect(() => extractStartedWorkflowId("startWorkflow", ["wf", bag])).toThrowError(
      /testRig expected "startWorkflow"/,
    );
  });

  it("does not let a circular bag mask the guard error", () => {
    const bag: Record<string, unknown> = {};
    bag["self"] = bag;
    expect(() => extractStartedWorkflowId("executeWorkflow", ["wf", bag])).toThrowError(
      /testRig expected "executeWorkflow"/,
    );
  });
});
