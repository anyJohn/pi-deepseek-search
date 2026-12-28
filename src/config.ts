import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { maskSecret } from "./redact.ts";

export interface DeepSeekSearchConfig {
	apiKey?: string;
	baseUrl?: string;
}

export const DEFAULT_BASE_URL = "https://api.deepseek.com";
export const CONFIG_FILENAME = "deepseek-search.json";

export function getConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
	return join(agentDir, CONFIG_FILENAME);
}

function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Normalize and validate a configured API base URL. */
export function validateBaseUrl(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) throw new Error("Base URL must not be empty");
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("Base URL is not a valid URL");
	}
	if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
		throw new Error("Base URL must use https:// (http:// is only allowed for localhost)");
	}
	if (url.username || url.password) {
		throw new Error("Base URL must not contain credentials");
	}
	if (url.search || url.hash) {
		throw new Error("Base URL must not contain a query string or fragment");
	}
	const path = url.pathname.replace(/\/+$/g, "");
	return `${url.origin}${path}`;
}

/** Read the config file. Missing files mean defaults; malformed files fail without echoing contents. */
export async function loadConfig(filePath: string = getConfigPath()): Promise<DeepSeekSearchConfig> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw new Error(`Could not read ${filePath}: ${(error as Error).message}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(`Invalid JSON in ${filePath}`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`Invalid config in ${filePath}: expected a JSON object`);
	}
	const input = parsed as Record<string, unknown>;
	const config: DeepSeekSearchConfig = {};
	if (input.apiKey !== undefined) {
		if (typeof input.apiKey !== "string") throw new Error(`Invalid apiKey in ${filePath}`);
		const apiKey = input.apiKey.trim();
		if (apiKey) config.apiKey = apiKey;
	}
	if (input.baseUrl !== undefined) {
		if (typeof input.baseUrl !== "string") throw new Error(`Invalid baseUrl in ${filePath}`);
		config.baseUrl = validateBaseUrl(input.baseUrl);
	}
	return config;
}

/** Save config atomically with 0600 permissions so the API key is never world-readable. */
export async function saveConfig(config: DeepSeekSearchConfig, filePath: string = getConfigPath()): Promise<void> {
	const clean: DeepSeekSearchConfig = {};
	if (config.apiKey?.trim()) clean.apiKey = config.apiKey.trim();
	if (config.baseUrl?.trim()) clean.baseUrl = validateBaseUrl(config.baseUrl);
	const dir = dirname(filePath);
	await mkdir(dir, { recursive: true });
	const temp = join(dir, `.${basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
	try {
		await writeFile(temp, `${JSON.stringify(clean, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
		if (process.platform !== "win32") await chmod(temp, 0o600);
		await rename(temp, filePath);
		if (process.platform !== "win32") await chmod(filePath, 0o600);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
}

export interface ResolvedApiKey {
	apiKey?: string;
	source: "config" | "env" | "none";
}

export function resolveApiKey(config: DeepSeekSearchConfig, env: NodeJS.ProcessEnv = process.env): ResolvedApiKey {
	const configured = config.apiKey?.trim();
	if (configured) return { apiKey: configured, source: "config" };
	const fromEnv = env.DEEPSEEK_API_KEY?.trim();
	if (fromEnv) return { apiKey: fromEnv, source: "env" };
	return { source: "none" };
}

export function resolveBaseUrl(config: DeepSeekSearchConfig): string {
	return config.baseUrl ? validateBaseUrl(config.baseUrl) : DEFAULT_BASE_URL;
}

export function formatConfigStatus(
	config: DeepSeekSearchConfig,
	filePath: string = getConfigPath(),
	env: NodeJS.ProcessEnv = process.env,
): string {
	const resolved = resolveApiKey(config, env);
	let keyStatus: string;
	if (resolved.source === "config") keyStatus = `configured via config (${maskSecret(resolved.apiKey)})`;
	else if (resolved.source === "env") keyStatus = `configured via DEEPSEEK_API_KEY (${maskSecret(resolved.apiKey)})`;
	else keyStatus = "not configured";
	return [
		"DeepSeek Search config",
		`file: ${filePath}`,
		`baseUrl: ${resolveBaseUrl(config)}`,
		`apiKey: ${keyStatus}`,
	].join("\n");
}
