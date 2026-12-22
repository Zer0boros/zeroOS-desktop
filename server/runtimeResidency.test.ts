import assert from "node:assert/strict";
import test from "node:test";

import { residentModelCount, residencyFromRuntime } from "../src/lib/zeroos/runtimeResidency.ts";

test("fresh runtime keeps optional capabilities off and counts only the resident main model", () => {
  const runtime = { loaded: true, visionAvailable: true, visionLoaded: false, imageAvailable: true, imageLoaded: false };
  const residency = residencyFromRuntime(runtime);

  assert.equal(residency.main, "hot");
  assert.equal(residency.reasoning, "warm");
  assert.equal(residency.coding, "off");
  assert.equal(residency.vision, "off");
  assert.equal(residency.image, "off");
  assert.equal(residency.video, "off");
  assert.equal(residentModelCount(runtime), 1);
});

test("loaded optional models are counted only when Supervisor reports them resident", () => {
  const runtime = { loaded: true, visionLoaded: true, imageLoaded: true };
  const residency = residencyFromRuntime(runtime);

  assert.equal(residency.vision, "hot");
  assert.equal(residency.image, "hot");
  assert.equal(residentModelCount(runtime), 3);
});

test("stopped runtime has no resident models", () => {
  const runtime = { loaded: false, visionLoaded: false, imageLoaded: false };
  assert.deepEqual(residencyFromRuntime(runtime), {
    main: "off",
    reasoning: "off",
    coding: "off",
    vision: "off",
    image: "off",
    video: "off",
  });
  assert.equal(residentModelCount(runtime), 0);
});

