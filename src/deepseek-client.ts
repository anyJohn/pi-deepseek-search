import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { DEFAULT_BASE_URL, validateBaseUrl } from "./config.ts";
import { redactSecret } from "./redact.ts";

export const MAX_QUERY_CHARS = 128;
export const DEFAULT_SEARCH_TIMEOUT_MS = 30_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 60_000;
export const DEFAULT_SEARCH_RESULTS = 5;
export const MAX_SEARCH_RESULTS = 20;
export const MAX_SNIPPET_CHARS = 800;
export const MAX_CONTENT_CHARS = 12_000;

export type RecencyFilter = "day" | "week" | "month" | "year";

export interface DeepSeekSearchParams {
	query: string;
	numResults?: number;
	domainFilter?: string[];
	recencyFilter?: RecencyFilter;
	includeContent?: boolean;
}

export interface DeepSeekSearchResult {
	title: string;
	url: string;
	snippet: string;
	content?: string;
}

export interface DeepSeekSearchResultSet {
	query: string;
	results: DeepSeekSearchResult[];
}

export interface DeepSeekFetchResult {
	url: string;
	title: string;
	content: string;
}

export type LookupFn = (hostname: string) => Promise<string[]>;

export interface DeepSeekClientOptions {
	apiKey: string;
	baseUrl?: string;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	lookup?: LookupFn;
}

export interface DeepSeekRequestOptions {
	signal?: AbortSignal;
}

const RECENCY_DAYS: Record<RecencyFilter, number> = {
	day: 1,
	week: 7,
	month: 30,
	year: 365,
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function text(value: unknown): string {
	return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function normalizeDomain(raw: string): string | null {
	const value = raw.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
	if (!value || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(value)) {
		return null;
	}
	return value;
}

function normalizeDomainFilters(filters: string[] | undefined): { include: string[]; exclude: string[] } {
	const include: string[] = [];
	const exclude: string[] = [];
	for (const raw of filters ?? []) {
		if (typeof raw !== "string") continue;
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const isExclude = trimmed.startsWith("-");
		const domain = normalizeDomain(isExclude ? trimmed.slice(1) : trimmed);
		if (!domain) throw new Error(`Invalid domain filter: ${redactSecret(trimmed)}`);
		const bucket = isExclude ? exclude : include;
		if (!bucket.includes(domain)) bucket.push(domain);
	}
	return { include, exclude };
}

/** Build the DeepSeek query, including site/after operators, and enforce its 128-character limit. */
export function buildDeepSeekQuery(
	query: string,
	options: Pick<DeepSeekSearchParams, "domainFilter" | "recencyFilter"> = {},
	now: Date = new Date(),
): string {
	const trimmed = typeof query === "string" ? query.trim() : "";
	if (!trimmed) throw new Error("DeepSeek search query must not be empty");
	const { include, exclude } = normalizeDomainFilters(options.domainFilter);
	const parts = [trimmed];
	if (include.length > 0) parts.push(include.map((domain) => `site:${domain}`).join(" OR "));
	for (const domain of exclude) parts.push(`-site:${domain}`);
	if (options.recencyFilter !== undefined) {
		const days = RECENCY_DAYS[options.recencyFilter];
		if (!days) throw new Error(`Invalid recency filter: ${String(options.recencyFilter)}`);
		const after = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
		parts.push(`after:${after}`);
	}
	const built = parts.join(" ");
	const length = [...built].length;
	if (length > MAX_QUERY_CHARS) {
		throw new Error(
			`DeepSeek accepts at most ${MAX_QUERY_CHARS} characters per query including domain and date filters; this query is ${length} characters`,
		);
	}
	return built;
}

export function normalizeSearchResultCount(value: number | undefined): number {
	if (value === undefined) return DEFAULT_SEARCH_RESULTS;
	if (!Number.isInteger(value) || value < 1 || value > MAX_SEARCH_RESULTS) {
		throw new Error(`numResults must be an integer between 1 and ${MAX_SEARCH_RESULTS}`);
	}
	return value;
}

export function buildApiEndpoint(baseUrl: string | undefined, path: string): string {
	const base = validateBaseUrl(baseUrl || DEFAULT_BASE_URL);
	const withoutV1 = base.replace(/\/+$/g, "").replace(/\/v1$/i, "");
	return `${withoutV1}${path.startsWith("/") ? path : `/${path}`}`;
}

function isPrivateIpv4(parts: number[]): boolean {
	const [a, b, c] = parts;
	if (a === undefined || b === undefined || c === undefined) return true;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0 && (c === 0 || c === 2)) ||
		(a === 198 && (b === 18 || b === 19)) ||
		(a === 198 && b === 51 && c === 100) ||
		(a === 203 && b === 0 && c === 113)
	);
}

/** True for loopback, private, link-local, CGNAT, multicast, documentation and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
	const raw = address.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.+$/, "");
	const version = isIP(raw);
	if (version === 4) {
		const parts = raw.split(".").map(Number);
		return parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255) || isPrivateIpv4(parts);
	}
	if (version === 6) {
		if (raw === "::" || raw === "::1") return true;
		const mapped = raw.match(/^::ffff:(.+)$/);
		if (mapped && isIP(mapped[1]!) === 4) return isPrivateAddress(mapped[1]!);
		if (/^f[cd]/.test(raw)) return true; // fc00::/7 unique local
		if (/^fe[89ab]/.test(raw)) return true; // fe80::/10 link-local
		if (/^ff/.test(raw)) return true; // multicast
		if (raw.startsWith("2001:db8:")) return true; // documentation
		return false;
	}
	return true; // not a valid address
}

export async function defaultLookup(hostname: string): Promise<string[]> {
	const records = await dnsLookup(hostname, { all: true, verbatim: true });
	return records.map((record) => record.address);
}

export async function validateFetchUrl(rawUrl: string, lookup: LookupFn = defaultLookup): Promise<URL> {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error("Invalid URL: expected an absolute http(s) URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("DeepSeek Fetch only accepts http:// and https:// URLs");
	}
	if (!url.hostname) throw new Error("URL has no hostname");
	if (url.username || url.password) throw new Error("DeepSeek Fetch URL must not contain credentials");
	const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
		throw new Error("DeepSeek Fetch refuses localhost and private hostnames");
	}
	let addresses: string[];
	if (isIP(hostname)) {
		addresses = [hostname];
	} else {
		try {
			addresses = await lookup(hostname);
		} catch {
			throw new Error(`Could not resolve hostname: ${hostname}`);
		}
	}
	if (addresses.length === 0) throw new Error(`Could not resolve hostname: ${hostname}`);
	for (const address of addresses) {
		if (isPrivateAddress(address)) {
			throw new Error("DeepSeek Fetch refuses URLs that resolve to private or special addresses");
		}
	}
	return url;
}

function describeErrorBody(body: string, apiKey: string): string {
	let message = body;
	try {
		const parsed = JSON.parse(body) as { error?: { message?: unknown } };
		const error = text(parsed.error?.message);
		if (error) message = error;
	} catch {
		// Non-JSON upstream body; use it as-is.
	}
	return redactSecret(message, apiKey).slice(0, 300);
}

async function fetchWithSafeRedirects(
	url: string,
	init: RequestInit,
	fetchImpl: typeof fetch,
): Promise<Response> {
	const source = new URL(url);
	let current = source;
	let requestInit: RequestInit = { ...init };
	for (let redirects = 0; ; redirects++) {
		const response = await fetchImpl(current, { ...requestInit, redirect: "manual" });
		if (!REDIRECT_STATUSES.has(response.status)) return response;
		const location = response.headers.get("location");
		if (!location) return response;
		if (redirects >= MAX_REDIRECTS) throw new Error("Too many redirects from DeepSeek API");
		const next = new URL(location, current);
		if (next.protocol !== "http:" && next.protocol !== "https:") {
			throw new Error("DeepSeek API redirect must use http(s)");
		}
		if (next.origin !== source.origin) {
			throw new Error(`Refusing cross-origin redirect from ${source.origin} to ${next.origin}`);
		}
		const method = (requestInit.method ?? "GET").toUpperCase();
		if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
			const headers = new Headers(requestInit.headers);
			headers.delete("content-type");
			headers.delete("content-length");
			const { body: _body, ...rest } = requestInit;
			requestInit = { ...rest, method: "GET", headers };
		}
		current = next;
	}
}

async function apiPost(
	path: string,
	payload: Record<string, unknown>,
	options: DeepSeekClientOptions,
	signal?: AbortSignal,
): Promise<unknown> {
	if (!options.apiKey || !options.apiKey.trim()) {
		throw new Error("DeepSeek API key is not configured");
	}
	const apiKey = options.apiKey.trim();
	const endpoint = buildApiEndpoint(options.baseUrl, path);
	const timeoutMs = options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
	const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
	try {
		const response = await fetchWithSafeRedirects(
			endpoint,
			{
				method: "POST",
				headers: {
					Accept: "application/json",
					"Content-Type": "application/json",
					Authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify(payload),
				signal: combinedSignal,
			},
			fetchImpl,
		);
		if (!response.ok) {
			let body = "";
			try {
				body = await response.text();
			} catch {
				// ignore body read failure; status still explains the failure
			}
			throw new Error(`DeepSeek API error ${response.status}: ${describeErrorBody(body, apiKey)}`);
		}
		try {
			return await response.json();
		} catch (error) {
			if (timeoutSignal.aborted) throw new Error(`DeepSeek request timed out after ${Math.round(timeoutMs / 1000)}s`);
			throw new Error(`DeepSeek returned invalid JSON: ${redactSecret(errorMessage(error), apiKey)}`);
		}
	} catch (error) {
		if (signal?.aborted) throw new Error("Aborted");
		if (timeoutSignal.aborted) throw new Error(`DeepSeek request timed out after ${Math.round(timeoutMs / 1000)}s`);
		const message = redactSecret(errorMessage(error), apiKey);
		throw new Error(message);
	}
}

function truncateContent(content: string, limit: number): string {
	if (content.length <= limit) return content;
	return `${content.slice(0, limit)}\n\n[truncated ${content.length - limit} characters]`;
}

export async function deepseekSearch(
	params: DeepSeekSearchParams,
	options: DeepSeekClientOptions,
	requestOptions: DeepSeekRequestOptions = {},
): Promise<DeepSeekSearchResultSet> {
	const query = buildDeepSeekQuery(params.query, {
		domainFilter: params.domainFilter,
		recencyFilter: params.recencyFilter,
	});
	const count = normalizeSearchResultCount(params.numResults);
	const payload: Record<string, unknown> = { query, count };
	if (params.includeContent === true) payload.need_content = true;
	const raw = await apiPost("/v1/tools/search", payload, options, requestOptions.signal);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("DeepSeek returned invalid response: expected a JSON object");
	}
	const entries = (raw as Record<string, unknown>).results;
	if (!Array.isArray(entries)) {
		throw new Error("DeepSeek returned invalid response: expected a results array");
	}
	const apiKey = options.apiKey.trim();
	const results: DeepSeekSearchResult[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		const item = entry as Record<string, unknown>;
		if (typeof item.url !== "string" || !item.url) continue;
		let resultUrl: URL;
		try {
			resultUrl = new URL(item.url);
		} catch {
			continue;
		}
		if (resultUrl.protocol !== "http:" && resultUrl.protocol !== "https:") continue;
		if (seen.has(resultUrl.href)) continue;
		seen.add(resultUrl.href);
		const title = text(item.title) || `Source ${results.length + 1}`;
		const snippet = (text(item.summary) || text(item.snippet)).slice(0, MAX_SNIPPET_CHARS);
		const result: DeepSeekSearchResult = { title, url: resultUrl.href, snippet };
		if (params.includeContent === true && typeof item.content === "string") {
			const content = redactSecret(item.content.trim(), apiKey);
			if (content) result.content = truncateContent(content, MAX_CONTENT_CHARS);
		}
		results.push(result);
		if (results.length >= count) break;
	}
	if (entries.length > 0 && results.length === 0) {
		throw new Error("DeepSeek returned invalid response: no result had an http(s) URL");
	}
	return { query, results };
}

export async function deepseekFetch(
	rawUrl: string,
	options: DeepSeekClientOptions,
	requestOptions: DeepSeekRequestOptions = {},
): Promise<DeepSeekFetchResult> {
	const url = await validateFetchUrl(rawUrl, options.lookup);
	const raw = await apiPost("/v1/tools/fetch", { url: url.href }, options, requestOptions.signal);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("DeepSeek Fetch returned an unexpected response shape");
	}
	const page = raw as Record<string, unknown>;
	const title = typeof page.title === "string" ? page.title.trim() : "";
	const content = typeof page.content === "string" ? page.content.trim() : "";
	if (!content) throw new Error("DeepSeek Fetch returned empty content");
	return { url: url.href, title, content };
}

export function formatSearchResults(result: DeepSeekSearchResultSet): string {
	if (result.results.length === 0) return `DeepSeek found no search results for: ${result.query}`;
	const lines = [`DeepSeek search results for "${result.query}" (${result.results.length}):`];
	result.results.forEach((item, index) => {
		lines.push("", `${index + 1}. ${item.title}`, item.url);
		if (item.snippet) lines.push(item.snippet);
		if (item.content) lines.push("Content:", item.content);
	});
	return lines.join("\n");
}

export function formatFetchResult(result: DeepSeekFetchResult, maxChars: number): string {
	const content = truncateContent(result.content, maxChars);
	const lines = [`Title: ${result.title || "(untitled)"}`, `URL: ${result.url}`, "", content];
	return lines.join("\n");
}
