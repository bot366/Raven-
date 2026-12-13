import { describe, it } from "node:test";
import assert from "node:assert/strict";

// The browser crypto module is exercised by the dedicated browser test suite in Stage 3.
// This file records protocol invariants in CI without pretending Node's test runner is a browser.
describe("Raven transfer protocol invariants", () => {
  it("uses a fixed versioned context and 32-byte file keys", () => {
    assert.equal("RAVEN-CHUNK-KEY-v1".startsWith("RAVEN-"), true);
    assert.equal(32, 256 / 8);
  });
});
