import assert from "node:assert/strict";
import test from "node:test";
import {
	buildDeepSeekQuery,
	deepseekFetch,
	deepseekSearch,
	isPrivateAddress,
	normalizeSearchResultCount,
	validateFetchUrl,
} from "../src/deepseek-client.ts";

const API_KEY = "test-secret-key-1234567890";

test("buildDeepSeekQuery adds filters and enforces the 128-character limit", () => {
	const query = buildDeepSeekQuery(
		"deepseek",
		{ domainFilter: ["example.com", "-spam.example.com"], recencyFilter: "day" },
		new Date("2026-01-10T12:00:00Z"),
	);
	assert.equal(query, "deepseek site:example.com -site:spam.example.com after:2026-01-09");
	assert.throws(() => buildDeepSeekQuery("x".repeat(129)), /at most 128 characters/);
	assert.throws(() => buildDeepSeekQuery("   "), /must not be empty/);
});

test("normalizeSearchResultCount validates bounds", () => {
	assert.equal(normalizeSearchResultCount(undefined), 5);
	assert.equal(normalizeSearchResultCount(20), 20);
	assert.throws(() => normalizeSearchResultCount(0), /between 1 and 20/);
	assert.throws(() => normalizeSearchResultCount(21), /between 1 and 20/);
	assert.throws(() => normalizeSearchResultCount(1.5), /between 1 and 20/);
});

test("deepseekSearch sends the expected request and parses results", async () => {
	let capturedUrl: Parameters<typeof fetch>[0] | undefined;
	let capturedInit: RequestInit | undefined;
	const mockFetch: typeof fetch = async (input, init) => {
		capturedUrl = input;
		capturedInit = init;
		return new Response(
			JSON.stringify({
				results: [
					{
						title: "Example",
						url: "https://example.com/a",
						summary: "A useful result",
						content: "Full content with secret test-secret-key-1234567890 inside",
					},
					{ title: "Bad URL", url: "not-a-url", summary: "ignored" },
				],
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	};
	const result = await deepseekSearch(
		{ query: "deepseek", numResults: 3, includeContent: true },
		{ apiKey: API_KEY, baseUrl: "https://api.deepseek.com", fetchImpl: mockFetch },
	);
	assert.equal(String(capturedUrl), "https://api.deepseek.com/v1/tools/search");
	const headers = new Headers(capturedInit?.headers);
	assert.equal(headers.get("authorization"), `Bearer ${API_KEY}`);
	const body = JSON.parse(String(capturedInit?.body));
	assert.deepEqual(body, { query: "deepseek", count: 3, need_content: true });
	assert.equal(result.results.length, 1);
	assert.equal(result.results[0]?.title, "Example");
	assert.equal(result.results[0]?.url, "https://example.com/a");
	assert.equal(result.results[0]?.snippet, "A useful result");
	assert.equal(result.results[0]?.content?.includes(API_KEY), false);
	assert.match(result.results[0]?.content ?? "", /\[REDACTED\]/);
});

test("deepseekSearch redacts the API key from API error bodies", async () => {
	const mockFetch: typeof fetch = async () =>
		new Response(JSON.stringify({ error: { message: `invalid key ${API_KEY}` } }), {
			status: 401,
			headers: { "content-type": "application/json" },
		});
	await assert.rejects(
		() => deepseekSearch({ query: "test" }, { apiKey: API_KEY, baseUrl: "https://api.deepseek.com", fetchImpl: mockFetch }),
		(error: Error) => {
			assert.equal(error.message.includes(API_KEY), false);
			assert.match(error.message, /\[REDACTED\]/);
			assert.match(error.message, /DeepSeek API error 401/);
			return true;
		},
	);
});

test("deepseekSearch refuses cross-origin API redirects and does not forward credentials", async () => {
	let calls = 0;
	const mockFetch: typeof fetch = async () => {
		calls++;
		return new Response("", {
			status: 302,
			headers: { location: "https://evil.example/steal" },
		});
	};
	await assert.rejects(
		() => deepseekSearch({ query: "test" }, { apiKey: API_KEY, baseUrl: "https://api.deepseek.com", fetchImpl: mockFetch }),
		/cross-origin redirect/,
	);
	assert.equal(calls, 1);
});

test("isPrivateAddress and validateFetchUrl block private targets", async () => {
	assert.equal(isPrivateAddress("127.0.0.1"), true);
	assert.equal(isPrivateAddress("10.0.0.1"), true);
	assert.equal(isPrivateAddress("169.254.169.254"), true);
	assert.equal(isPrivateAddress("::1"), true);
	assert.equal(isPrivateAddress("8.8.8.8"), false);
	assert.equal(isPrivateAddress("1.1.1.1"), false);
	await assert.rejects(() => validateFetchUrl("http://127.0.0.1/secret"), /private|local/i);
	await assert.rejects(() => validateFetchUrl("http://localhost/secret"), /localhost|private/i);
	await assert.rejects(() => validateFetchUrl("https://user:pass@example.com/"), /credentials/);
	await assert.rejects(() => validateFetchUrl("ftp://example.com/"), /http/);
	await assert.rejects(
		() => validateFetchUrl("https://public.example/", async () => ["192.168.1.10"]),
		/private or special addresses/,
	);
	const allowed = await validateFetchUrl("https://public.example/page", async () => ["93.184.216.34"]);
	assert.equal(allowed.href, "https://public.example/page");
});

test("deepseekFetch validates URLs and parses DeepSeek Fetch responses", async () => {
	let capturedUrl: Parameters<typeof fetch>[0] | undefined;
	let capturedInit: RequestInit | undefined;
	const mockFetch: typeof fetch = async (input, init) => {
		capturedUrl = input;
		capturedInit = init;
		return new Response(JSON.stringify({ title: "Example Domain", content: "# Example\n\nHello" }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	const result = await deepseekFetch(
		"https://93.184.216.34/page",
		{ apiKey: API_KEY, baseUrl: "https://api.deepseek.com", fetchImpl: mockFetch },
	);
	assert.equal(String(capturedUrl), "https://api.deepseek.com/v1/tools/fetch");
	assert.deepEqual(JSON.parse(String(capturedInit?.body)), { url: "https://93.184.216.34/page" });
	assert.deepEqual(result, { url: "https://93.184.216.34/page", title: "Example Domain", content: "# Example\n\nHello" });
});
