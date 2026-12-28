import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import deepseekSearchExtension from "../src/index.ts";
import { loadConfig, saveConfig } from "../src/config.ts";

function makeFakePi() {
	const tools: string[] = [];
	const commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }> = new Map();
	const fakePi = {
		registerTool(definition: { name: string }) {
			tools.push(definition.name);
		},
		registerCommand(name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) {
			commands.set(name, options);
		},
	};
	deepseekSearchExtension(fakePi as never);
	return { tools, commands };
}

test("extension registers deepseek_search, deepseek_fetch and /deepseek-search", () => {
	const { tools, commands } = makeFakePi();
	assert.deepEqual(tools, ["deepseek_search", "deepseek_fetch"]);
	assert.deepEqual([...commands.keys()], ["deepseek-search"]);
});

test("config command shows masked status, rejects key arguments and saves masked input", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-deepseek-search-ext-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const { commands } = makeFakePi();
		const command = commands.get("deepseek-search");
		assert.ok(command);
		const secret = "test-secret-key-1234567890";
		await saveConfig({ apiKey: secret, baseUrl: "https://api.deepseek.com" }, join(dir, "deepseek-search.json"));
		const notices: Array<{ message: string; type?: string }> = [];
		const ctx = {
			mode: "tui",
			ui: {
				notify(message: string, type?: string) {
					notices.push({ message, type });
				},
				async custom<T>(factory: (tui: unknown, theme: unknown, kb: unknown, done: (result: T) => void) => { handleInput(data: string): void }) {
					return new Promise<T>((resolve) => {
						const component = factory(
							{ requestRender() {} },
							{ fg(_color: string, text: string) { return text; } },
							{},
							resolve,
						);
						component.handleInput("n");
						component.handleInput("e");
						component.handleInput("w");
						component.handleInput("-");
						component.handleInput("key");
						component.handleInput("\r");
					});
				},
			},
		};
		await command.handler("status", ctx);
		const statusMessage = notices.at(-1)?.message ?? "";
		assert.match(statusMessage, /DeepSeek Search config/);
		assert.equal(statusMessage.includes(secret), false);
		assert.match(statusMessage, /tes…7890/);

		await command.handler("set-key fake-key-in-argument", ctx);
		assert.match(notices.at(-1)?.message ?? "", /Do not pass API keys as command arguments/);
		assert.equal((notices.at(-1)?.message ?? "").includes("fake-key-in-argument"), false);
		assert.equal((await loadConfig(join(dir, "deepseek-search.json"))).apiKey, secret);

		await command.handler("set-key", ctx);
		const savedMessage = notices.at(-1)?.message ?? "";
		assert.match(savedMessage, /DeepSeek API key saved/);
		assert.equal(savedMessage.includes("new-key"), false);
		const saved = await loadConfig(join(dir, "deepseek-search.json"));
		assert.equal(saved.apiKey, "new-key");
		if (process.platform !== "win32") {
			assert.equal((await stat(join(dir, "deepseek-search.json"))).mode & 0o777, 0o600);
		}
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});
