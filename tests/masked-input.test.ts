import assert from "node:assert/strict";
import test from "node:test";
import { MaskedInputState, sanitizeSecretInput, stripAnsi } from "../src/masked-input.ts";

test("MaskedInputState masks the value and supports editing", () => {
	const state = new MaskedInputState();
	state.insert("test-secret-123");
	assert.equal(state.value, "test-secret-123");
	assert.equal(state.display, "•".repeat("test-secret-123".length));
	assert.equal(state.display.includes("secret"), false);
	state.backspace();
	assert.equal(state.value, "test-secret-12");
	state.clear();
	assert.equal(state.value, "");
	assert.equal(state.length, 0);
});

test("sanitizeSecretInput removes ANSI escapes, whitespace and control characters", () => {
	assert.equal(stripAnsi("\u001b[Aabc"), "abc");
	assert.equal(sanitizeSecretInput(" test-key\n 1234567890 \u001b[A"), "test-key1234567890");
	assert.equal(sanitizeSecretInput("\u0000\u0007"), "");
});
