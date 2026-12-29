# @anyjohn/pi-deepseek-search

A [Pi](https://pi.dev) extension that adds DeepSeek web search and page fetch tools to Pi, plus a local-only `/deepseek-search` configuration command.

> [!IMPORTANT]
> API keys are never accepted as slash-command arguments or sent to the model. Configure a key with the masked local prompt, edit `~/.pi/agent/deepseek-search.json` (mode `0600`), or set `DEEPSEEK_API_KEY`.

## Features

- `deepseek_search`: calls DeepSeek Search API (`POST /v1/tools/search`) with `query`, `numResults` (1–20), `domainFilter` (include/exclude), `recencyFilter`, and optional `includeContent`.
- `deepseek_fetch`: calls DeepSeek Fetch API (`POST /v1/tools/fetch`) to read a public http(s) page as Markdown.
- `/deepseek-search` slash command: status, masked API key input, clear key, set/reset base URL.
- Configuration file at `~/.pi/agent/deepseek-search.json` (or `$PI_CODING_AGENT_DIR/deepseek-search.json`), written atomically with `0600` permissions.
- `DEEPSEEK_API_KEY` environment variable fallback.
- Secret redaction in errors, tool content, and config status output.
- Fetch URL validation blocks localhost, private/link-local/CGNAT/documentation addresses and URLs containing credentials.
- API requests use manual redirects, reject cross-origin redirects, and keep the `Authorization` header on the configured API origin only.
- Query filtering enforces DeepSeek's 128-character query limit.

## Install

Load locally for a one-off test:

```bash
pi -e ~/项目/pi-deepseek-search
```

Install as a user package:

```bash
pi install ~/项目/pi-deepseek-search
```

Or install from npm:

```bash
pi install npm:@anyjohn/pi-deepseek-search
```

Or install from GitHub:

```bash
pi install git:github.com/anyJohn/pi-deepseek-search
```

## Configuration

Run inside a Pi TUI session:

```text
/deepseek-search status
/deepseek-search set-key
/deepseek-search clear-key
/deepseek-search set-base-url https://api.deepseek.com
/deepseek-search reset-base-url
```

- `set-key` opens a local masked prompt. The key is saved to the config file and is not echoed to the chat, model context, or logs.
- Passing the key as a command argument is rejected; do not type secrets into the chat input.
- The config file is `~/.pi/agent/deepseek-search.json` (override the agent directory with `PI_CODING_AGENT_DIR`) and is written with mode `0600`:

```json
{
  "apiKey": "<your-api-key>",
  "baseUrl": "https://api.deepseek.com"
}
```

- Alternatively, set `DEEPSEEK_API_KEY` in the environment. When both are present, the config file key takes precedence.
- `baseUrl` defaults to `https://api.deepseek.com`. It must use `https://` (plain `http://` is accepted only for localhost/127.0.0.1/[::1]).

Get a DeepSeek API key at <https://platform.deepseek.com/api_keys>.

## Tools

### `deepseek_search`

Parameters:

| Name | Type | Description |
|---|---|---|
| `query` | string | Search query. With generated filters, at most 128 characters. |
| `numResults` | integer? | 1–20, default `5`. |
| `domainFilter` | string[]? | Domains to include, or `-domain` to exclude. |
| `recencyFilter` | `day` \| `week` \| `month` \| `year`? | Adds `after:YYYY-MM-DD` for the range. |
| `includeContent` | boolean? | Sets `need_content: true` and includes page content (capped at 12,000 characters per result). |

### `deepseek_fetch`

Parameters:

| Name | Type | Description |
|---|---|---|
| `url` | string | Public `http(s)` URL. Local/private targets and credentials in URLs are rejected before the API call. |
| `maxChars` | integer? | 100–100,000; default `20_000` characters of returned content. |

## Development

```bash
npm install
npm run typecheck
npm test
```

- `tests/config.test.ts`: config permissions, validation, key resolution, status masking.
- `tests/deepseek-client.test.ts`: query/filter building, 128-character limit, API request/response parsing, error redaction, redirect safety, private URL blocking, fetch parsing.
- `tests/masked-input.test.ts`: masked input state and secret sanitization.
- `tests/extension.test.ts`: Pi tool/command registration.

## Security

See [SECURITY.md](SECURITY.md) for the security audit checklist and findings.

## License

MIT
