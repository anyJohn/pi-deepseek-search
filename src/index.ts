import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	defaultLookup,
	deepseekFetch,
	deepseekSearch,
	formatFetchResult,
	formatSearchResults,
	type DeepSeekSearchResultSet,
} from "./deepseek-client.ts";
import {
	formatConfigStatus,
	getConfigPath,
	loadConfig,
	resolveApiKey,
	resolveBaseUrl,
	saveConfig,
	validateBaseUrl,
} from "./config.ts";
import { MaskedInputState, sanitizeSecretInput } from "./masked-input.ts";
import { maskSecret, redactSecret } from "./redact.ts";

const SUBCOMMANDS = ["status", "set-key", "clear-key", "set-base-url", "reset-base-url", "help"] as const;
const DEFAULT_FETCH_MAX_CHARS = 20_000;
const MIN_FETCH_MAX_CHARS = 100;
const MAX_FETCH_MAX_CHARS = 100_000;

const searchParameters = Type.Object({
	query: Type.String({ description: "Search query. DeepSeek accepts at most 128 characters including generated site/after filters." }),
	numResults: Type.Optional(
		Type.Integer({ minimum: 1, maximum: 20, description: "Number of results to return (default 5, max 20)." }),
	),
	domainFilter: Type.Optional(
		Type.Array(Type.String(), {
			description: "Domains to include, or prefix a domain with - to exclude (for example [\"example.com\", \"-spam.com\"]).",
		}),
	),
	recencyFilter: Type.Optional(
		Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month"), Type.Literal("year")], {
			description: "Only return results published within this recent time range.",
		}),
	),
	includeContent: Type.Optional(
		Type.Boolean({ description: "Ask DeepSeek to include page content for each result (can be much larger)." }),
	),
});

const fetchParameters = Type.Object({
	url: Type.String({ description: "Public http(s) URL to read with DeepSeek Fetch." }),
	maxChars: Type.Optional(
		Type.Integer({
			minimum: MIN_FETCH_MAX_CHARS,
			maximum: MAX_FETCH_MAX_CHARS,
			description: `Maximum characters of page content returned (default ${DEFAULT_FETCH_MAX_CHARS}).`,
		}),
	),
});

function missingKeyError(): Error {
	return new Error(
		"DeepSeek API key is not configured. Run /deepseek-search set-key (masked local prompt) or set DEEPSEEK_API_KEY.",
	);
}

async function resolveClientConfig(): Promise<{ apiKey: string; baseUrl: string }> {
	const config = await loadConfig();
	const resolved = resolveApiKey(config);
	if (!resolved.apiKey) throw missingKeyError();
	return { apiKey: resolved.apiKey, baseUrl: resolveBaseUrl(config) };
}

const searchTool = defineTool({
	name: "deepseek_search",
	label: "DeepSeek Search",
	description:
		"Search the web with DeepSeek Search API (https://api.deepseek.com/v1/tools/search). Supports result count, domain filters and recency filters.",
	promptSnippet: "Search the web with DeepSeek Search API",
	promptGuidelines: [
		"Use deepseek_search when the user explicitly asks for DeepSeek web search or DeepSeek-powered search results.",
	],
	parameters: searchParameters,
	async execute(_toolCallId, params, signal) {
		const client = await resolveClientConfig();
		const result = await deepseekSearch(
			{
				query: params.query,
				numResults: params.numResults,
				domainFilter: params.domainFilter,
				recencyFilter: params.recencyFilter,
				includeContent: params.includeContent,
			},
			{ apiKey: client.apiKey, baseUrl: client.baseUrl },
			{ signal },
		);
		return {
			content: [{ type: "text", text: formatSearchResults(result) }],
			details: {
				provider: "deepseek",
				query: result.query,
				resultCount: result.results.length,
				results: result.results,
			} as DeepSeekSearchResultSet & { provider: string; resultCount: number },
		};
	},
});

const fetchTool = defineTool({
	name: "deepseek_fetch",
	label: "DeepSeek Fetch",
	description:
		"Fetch a public web page as Markdown using DeepSeek Fetch API (https://api.deepseek.com/v1/tools/fetch). Rejects private/localhost URLs.",
	promptSnippet: "Read a public web page with DeepSeek Fetch API",
	promptGuidelines: [
		"Use deepseek_fetch when the user explicitly asks to read a web page with DeepSeek Fetch or DeepSeek page extraction.",
	],
	parameters: fetchParameters,
	async execute(_toolCallId, params, signal) {
		const client = await resolveClientConfig();
		const maxChars = params.maxChars ?? DEFAULT_FETCH_MAX_CHARS;
		if (!Number.isInteger(maxChars) || maxChars < MIN_FETCH_MAX_CHARS || maxChars > MAX_FETCH_MAX_CHARS) {
			throw new Error(`maxChars must be an integer between ${MIN_FETCH_MAX_CHARS} and ${MAX_FETCH_MAX_CHARS}`);
		}
		const result = await deepseekFetch(
			params.url,
			{ apiKey: client.apiKey, baseUrl: client.baseUrl, lookup: defaultLookup },
			{ signal },
		);
		return {
			content: [{ type: "text", text: formatFetchResult(result, maxChars) }],
			details: {
				provider: "deepseek",
				url: result.url,
				title: result.title,
				contentChars: result.content.length,
				maxChars,
			},
		};
	},
});

function registerConfigCommand(pi: ExtensionAPI): void {
	pi.registerCommand("deepseek-search", {
		description: "Configure the DeepSeek Search Pi extension",
		getArgumentCompletions: (prefix: string) => {
			const items = SUBCOMMANDS.filter((name) => name.startsWith(prefix.trim())).map((name) => ({
				value: name,
				label: name,
			}));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx) => {
			const trimmed = args.trim();
			const tokens = trimmed ? trimmed.split(/\s+/) : [];
			const subcommand = tokens[0] ?? "status";
			try {
				if (subcommand === "help") {
					ctx.ui.notify(
						[
							"/deepseek-search status — show config path, base URL and masked key status",
							"/deepseek-search set-key — enter API key in a local masked prompt (not sent to the model)",
							"/deepseek-search clear-key — remove the stored API key",
							"/deepseek-search set-base-url <url> — set a custom https API base URL",
							"/deepseek-search reset-base-url — restore https://api.deepseek.com",
						].join("\n"),
						"info",
					);
					return;
				}
				if (subcommand === "status") {
					const config = await loadConfig();
					ctx.ui.notify(formatConfigStatus(config, getConfigPath()), "info");
					return;
				}
				if (subcommand === "set-key") {
					if (tokens.length > 1) {
						ctx.ui.notify(
							"Do not pass API keys as command arguments. Run /deepseek-search set-key and enter it in the masked local prompt.",
							"warning",
						);
						return;
					}
					if (ctx.mode !== "tui") {
						ctx.ui.notify(
							"Masked key input requires interactive TUI mode. Edit ~/.pi/agent/deepseek-search.json (chmod 600) or set DEEPSEEK_API_KEY.",
							"warning",
						);
						return;
					}
					const key = await ctx.ui.custom<string | null>((tui, theme, _keybindings, done) => {
						const state = new MaskedInputState();
						let cachedLines: string[] | undefined;
						const refresh = () => {
							cachedLines = undefined;
							tui.requestRender();
						};
						return {
							render(width: number) {
								if (cachedLines) return cachedLines;
								const line = theme.fg("accent", "─".repeat(Math.max(1, width)));
								const masked = state.length > 0 ? `${state.display}▌` : theme.fg("dim", "(empty)");
								cachedLines = [
									line,
									theme.fg("text", " DeepSeek API Key (input hidden, not sent to the model)"),
									"",
									` ${theme.fg("muted", "Key:")} ${masked}`,
									"",
									theme.fg("dim", " Enter to save • Esc to cancel"),
									line,
								];
								return cachedLines;
							},
							invalidate() {
								cachedLines = undefined;
							},
							handleInput(data: string) {
								if (data === "\u001b" || data === "\u0003" || data === "\u0004") {
									done(null);
									return;
								}
								if (data === "\r" || data === "\n") {
									if (state.length > 0) done(state.value);
									return;
								}
								if (data === "\u007f" || data === "\b") {
									state.backspace();
									refresh();
									return;
								}
								const hasNewline = /[\r\n]/.test(data);
								const cleaned = sanitizeSecretInput(data);
								if (!cleaned) return;
								state.insert(cleaned);
								if (hasNewline) {
									done(state.value);
									return;
								}
								refresh();
							},
						};
					});
					if (!key) {
						ctx.ui.notify("Cancelled; API key unchanged.", "info");
						return;
					}
					const normalized = key.trim();
					if (!normalized) {
						ctx.ui.notify("API key must not be empty; unchanged.", "warning");
						return;
					}
					const config = await loadConfig();
					config.apiKey = normalized;
					await saveConfig(config);
					ctx.ui.notify(`DeepSeek API key saved to ${getConfigPath()} (${maskSecret(normalized)}).`, "info");
					return;
				}
				if (subcommand === "clear-key") {
					const config = await loadConfig();
					delete config.apiKey;
					await saveConfig(config);
					ctx.ui.notify("DeepSeek API key cleared.", "info");
					return;
				}
				if (subcommand === "set-base-url") {
					const value = tokens.slice(1).join(" ");
					if (!value) {
						ctx.ui.notify("Usage: /deepseek-search set-base-url <url>", "warning");
						return;
					}
					const config = await loadConfig();
					config.baseUrl = validateBaseUrl(value);
					await saveConfig(config);
					ctx.ui.notify(`DeepSeek base URL set to ${config.baseUrl}.`, "info");
					return;
				}
				if (subcommand === "reset-base-url") {
					const config = await loadConfig();
					delete config.baseUrl;
					await saveConfig(config);
					ctx.ui.notify("DeepSeek base URL reset to https://api.deepseek.com.", "info");
					return;
				}
				ctx.ui.notify("Unknown subcommand. Run /deepseek-search help.", "warning");
			} catch (error) {
				ctx.ui.notify(redactSecret(error instanceof Error ? error.message : String(error)), "error");
			}
		},
	});
}

export default function deepseekSearchExtension(pi: ExtensionAPI): void {
	pi.registerTool(searchTool);
	pi.registerTool(fetchTool);
	registerConfigCommand(pi);
}
