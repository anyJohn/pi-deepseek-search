import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	formatConfigStatus,
	getConfigPath,
	loadConfig,
	resolveApiKey,
	resolveBaseUrl,
	saveConfig,
	validateBaseUrl,
} from "../src/config.ts";

test("saveConfig writes 0600 and loads the same config", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-deepseek-search-test-"));
	const file = join(dir, "deepseek-search.json");
	await saveConfig({ apiKey: "test-secret-key-1234567890", baseUrl: "https://api.deepseek.com/v1/" }, file);
	const loaded = await loadConfig(file);
	assert.deepEqual(loaded, {
		apiKey: "test-secret-key-1234567890",
		baseUrl: "https://api.deepseek.com/v1",
	});
	if (process.platform !== "win32") {
		const mode = (await stat(file)).mode & 0o777;
		assert.equal(mode, 0o600);
	}
});

test("loadConfig returns empty defaults when the file is missing", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-deepseek-search-test-"));
	const loaded = await loadConfig(join(dir, "missing.json"));
	assert.deepEqual(loaded, {});
});

test("validateBaseUrl accepts https and localhost http, rejects credentials and non-local http", () => {
	assert.equal(validateBaseUrl("https://api.deepseek.com/"), "https://api.deepseek.com");
	assert.equal(validateBaseUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
	assert.throws(() => validateBaseUrl("http://api.deepseek.com"), /https/);
	assert.throws(() => validateBaseUrl("https://user:pass@api.deepseek.com"), /credentials/);
	assert.throws(() => validateBaseUrl("https://api.deepseek.com/?x=1"), /query/);
});

test("resolveApiKey prefers config and falls back to DEEPSEEK_API_KEY", () => {
	assert.deepEqual(resolveApiKey({ apiKey: "config-key" }, { DEEPSEEK_API_KEY: "env-key" }), {
		apiKey: "config-key",
		source: "config",
	});
	assert.deepEqual(resolveApiKey({}, { DEEPSEEK_API_KEY: "env-key" }), {
		apiKey: "env-key",
		source: "env",
	});
	assert.deepEqual(resolveApiKey({}, {}), { source: "none" });
});

test("getConfigPath honors PI_CODING_AGENT_DIR", () => {
	assert.equal(getConfigPath({ PI_CODING_AGENT_DIR: "/tmp/agent-dir" }), "/tmp/agent-dir/deepseek-search.json");
});

test("formatConfigStatus masks the API key", () => {
	const secret = "test-secret-key-1234567890";
	const status = formatConfigStatus({ apiKey: secret, baseUrl: "https://api.deepseek.com" }, "/tmp/config.json", {});
	assert.match(status, /configured via config/);
	assert.match(status, /tes…7890/);
	assert.equal(status.includes(secret), false);
	assert.equal(resolveBaseUrl({}), "https://api.deepseek.com");
});
