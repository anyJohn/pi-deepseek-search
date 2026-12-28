# Security Audit — pi-deepseek-search

Date: 2026-12-28
Auditor: automated review during project implementation (Pi agent)
Scope: source code, configuration handling, network client, tests, package metadata, dependency tree, repository contents.

## Summary

No unresolved high or medium severity security findings were found. The extension has no runtime dependencies outside Pi host-provided peer packages, stores API keys in a `0600` config file, keeps secrets out of command arguments and model-visible chat output, redacts secrets from errors and tool content, rejects cross-origin API redirects, and blocks private/local fetch targets before calling DeepSeek Fetch.

## Checks and Findings

### 1. Secret and credential handling — PASS

- `/deepseek-search set-key` does not accept API keys as command arguments; if extra arguments are given, the command refuses them without echoing the input.
- Interactive key entry uses a local masked TUI component; typed/pasted characters are rendered as `•` and never shown as plain text.
- The key is stored in `~/.pi/agent/deepseek-search.json` (or `$PI_CODING_AGENT_DIR/deepseek-search.json`) using atomic write + rename with mode `0600`. Tests verify the file mode on POSIX.
- `DEEPSEEK_API_KEY` environment variable fallback is supported; config key takes precedence when both exist.
- Key status output uses `maskSecret` (first 3 / last 4 characters, e.g. `tes…7890`); full keys are never printed.
- API errors, timeout errors and search result content are passed through `redactSecret`, which removes the exact configured key plus generic `Bearer ...` and `sk-...` patterns. Tests cover API error redaction and content redaction.
- Repository secret scan (source, tests, docs, excluding `node_modules`/lockfile) found no secret patterns. Tests use explicit non-real fixture keys only.
- `.gitignore` excludes `node_modules/`, `.env`, `.env.*`, logs, coverage and tarballs.

### 2. Network, redirects and SSRF — PASS

- API endpoints are derived from a validated `baseUrl`. `https://` is required; `http://` is allowed only for localhost/127.0.0.1/[::1]. Credentials, query strings and fragments in the base URL are rejected.
- API calls use `redirect: "manual"` with a maximum of 3 redirects; any cross-origin redirect is refused before a second request is made, so the `Authorization` header is never forwarded to another origin. Covered by a test.
- Requests have a timeout (search 30s default, fetch 60s default) and support external cancellation via `AbortSignal`.
- DeepSeek Fetch validates the target URL before the API call:
  - only `http:`/`https:`;
  - rejects usernames/passwords in URL;
  - rejects `localhost`, `.localhost` and `.local` hostnames;
  - resolves hostnames and rejects loopback, RFC1918, CGNAT, link-local, multicast, documentation and other non-public IP ranges (IPv4 and IPv6, including IPv4-mapped IPv6);
  - tests cover private IPs, localhost, URL credentials, invalid protocol and a public hostname resolving to a private address.
- Residual risk: DeepSeek performs the actual page fetch server-side after receiving the URL, so DNS could differ between local validation and DeepSeek's resolver. Only validated public URLs are sent, and users should not send sensitive internal URLs. This is documented in the README.

### 3. Input validation — PASS

- Search query is trimmed, must be non-empty, and after `site:` / `-site:` / `after:` filters must be at most 128 Unicode characters (DeepSeek limit). Covered by tests.
- Domain filters are normalized and validated; invalid values fail with redacted errors.
- `numResults` must be an integer 1–20; `maxChars` for fetch must be an integer 100–100,000.
- Config JSON is parsed and validated; malformed JSON or non-object config fails without echoing file contents.
- No `eval`, dynamic code execution, shell invocation or file path controlled by remote input.

### 4. Dependencies and build — PASS

- Runtime `dependencies`: none. Host packages are declared in `peerDependencies` only, as required by Pi package conventions.
- `npm audit --omit=dev`: 0 vulnerabilities.
- `npm audit` (including dev dependencies): 0 vulnerabilities after updating devDependency `@earendil-works/pi-coding-agent` to `^1.12.0` (fixes transitive `minimatch` and `semver` advisories).
- `npm pack --dry-run`: only `src/`, `README.md`, `SECURITY.md`, `LICENSE` and `package.json` are published; tests and dev artifacts are not included.
- `npm install` note: `protobufjs` postinstall script was blocked by the local npm `allowScripts` policy; it is a transitive dev dependency of the Pi dev package and is not required at runtime.

### 5. Verification evidence

- `npm run typecheck` — passed.
- `npm test` — 17 tests passed, 0 failed.
- `pi -p --no-session -e ~/项目/pi-deepseek-search --mode json "Reply with OK only."` — extension loaded; `deepseek_search` and `deepseek_fetch` registered; model returned `OK`.
- `pi --mode rpc --no-session -e ~/项目/pi-deepseek-search` `get_commands` — `/deepseek-search` command registered as an extension command.
- Secret pattern scan across repository (excluding `node_modules`/lockfile) — no matches.
- `npm audit` — 0 vulnerabilities.

### 6. Known limitations / residual risks

- No live DeepSeek API integration test was run during this audit (no real API key was provided to the test suite); request/response behavior was verified with local mock `fetch` implementations.
- A local API key file is stored in plaintext with `0600` permissions; users who prefer not to keep a file can use `DEEPSEEK_API_KEY` instead.
- Terminal memory/paste buffers and the third-party DeepSeek service are outside this extension's security boundary.
- The plugin treats DeepSeek API responses as untrusted text and caps/redacts tool output, but model prompt injection from fetched web content remains a general risk for any web-reading tool.
