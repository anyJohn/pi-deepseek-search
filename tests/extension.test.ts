import assert from "node:assert/strict";
import test from "node:test";
import deepseekSearchExtension from "../src/index.ts";

test("extension registers deepseek_search, deepseek_fetch and /deepseek-search", () => {
	const tools: string[] = [];
	const commands: string[] = [];
	const fakePi = {
		registerTool(definition: { name: string }) {
			tools.push(definition.name);
		},
		registerCommand(name: string) {
			commands.push(name);
		},
	};
	deepseekSearchExtension(fakePi as never);
	assert.deepEqual(tools, ["deepseek_search", "deepseek_fetch"]);
	assert.deepEqual(commands, ["deepseek-search"]);
});
