---
title: API Configuration
parent: Guides
nav_order: 2
---

# API Configuration Guide

The LLM Proxy uses a configuration-driven approach to define which API providers and endpoints are allowed. This document explains how to configure the API providers and customize the proxy for different AI providers.

## Configuration File

The API configuration is defined in a YAML file, typically located at `./config/api_providers.yaml`. You can specify a different location using the `API_CONFIG_PATH` environment variable.

### Basic Structure

The configuration file has the following structure:

```yaml
# Default API provider to use if not specified
default_api: openai

# Configuration for each API provider
apis:
  provider1:
    base_url: https://api.provider1.com
    allowed_endpoints:
      - /v1/endpoint1
      - /v1/endpoint2
    allowed_methods:
      - GET
      - POST
    timeouts:
      request: 600s
      idle_connection: 90s
      flush_interval: 100ms
    connection:
      max_idle_conns: 100
      max_idle_conns_per_host: 20
  
  provider2:
    # ... similar configuration
```

### Configuration Fields

#### Top-Level Fields

- `default_api`: The default API provider to use if not specified in requests
- `apis`: A map of API provider configurations

#### API Provider Configuration

Each API provider has the following configuration options:

- `base_url`: The base URL of the API provider (required)
- `allowed_endpoints`: A list of endpoint paths that are allowed to be accessed. An empty or missing list denies every path. See [Endpoint Matching](#endpoint-matching).
- `allowed_methods`: A list of HTTP methods that are allowed. An empty or missing list denies every method. See [Method Validation](#method-validation).
- `timeouts`: Timeout settings for various operations
  - `request`: Idle limit of a call (default `600s`). A call ends when the client gets no response data for this time, counted from the request start and again from each piece of response data. A stream that still sends data has no time limit. If no response header was sent, the client gets 504 with the code `timeout`. Otherwise the connection closes and the body stays incomplete. See [504 Gateway Timeout](troubleshooting.md#504-gateway-timeout).
  - `response_header`: (optional) Shorter limit for the response header of the upstream. Without it, only `request` applies. A non-streamed answer sends its header when the generation is complete, so a low value ends long generations.
  - `idle_connection`: How long to keep idle connections alive
  - `flush_interval`: How often to flush streaming responses
- `connection`: Connection pool settings
  - `max_idle_conns`: Maximum number of idle connections
  - `max_idle_conns_per_host`: Maximum number of idle connections per host
- `param_whitelist`: (optional) Restrict allowed values for specific request parameters (e.g., model). Supports glob patterns (e.g., `gpt-4.1-*`).
- `allowed_origins`: (optional) Restrict allowed CORS origins for API requests. Only requests from these origins will be accepted.
- `required_headers`: (optional) Require specific headers (e.g., `Origin`) for requests to be accepted.

##### Example with Advanced Options

```yaml
apis:
  openai:
    base_url: https://api.openai.com
    allowed_endpoints:
      - /v1/chat/completions
      - /v1/completions
    allowed_methods:
      - POST
    param_whitelist:
      model:
        - gpt-6-luna
        - gpt-6.2-sol
    allowed_origins:
      - https://www.sofatutor.com
      - http://localhost:4000
    required_headers:
      - origin
    timeouts:
      request: 600s
      idle_connection: 90s
      flush_interval: 100ms
    connection:
      max_idle_conns: 100
      max_idle_conns_per_host: 20
```

**param_whitelist**: Use this to restrict which models or other parameters can be used in requests. If a request specifies a value not in the whitelist, it will be rejected with a 400 error.

The check applies to the whole provider:

- The proxy parses every POST request with a non-empty body as a JSON object. The `Content-Type` header has no effect on the check.
- A body that is not a JSON object is rejected with a 400 error and the code `invalid_request_body`. The proxy also rejects a compressed body.
- Multipart endpoints (audio transcription and translation, file upload, image edits and variations) need a configuration without `param_whitelist`.
- A request that does not name a listed parameter passes the check. The provider then uses its default. Do not list an endpoint whose default model you do not want to allow.

**allowed_origins**: Use this to enforce CORS policies. Only requests from these origins will be accepted. If not set, all origins are allowed by default.

**required_headers**: Use this to require headers like `Origin` for all requests. If a required header is missing, the request will be rejected with a 400 error.
- **If `origin` is listed in `required_headers`, the proxy will also check `allowed_origins` and block requests with an Origin header not in the allowed list.**

#### Parameter Names

A provider can read another value than the proxy when a listed parameter is present twice or in another letter case. The proxy therefore rejects both with a 400 error and the code `param_not_allowed`. With `model` in the list, the error is `Send the parameter 'model' only once and with exactly this name`. Remove a second key, and write `Model` as `model`.

The check applies only to `POST` requests and reads only the top level of the body. If your provider has two parameters that differ only in letter case, list both.

## Security Considerations

The allowlist-based configuration provides several security benefits:

1. **Restricted Access**: Only explicitly allowed endpoints and methods can be accessed, reducing the attack surface.
2. **API Isolation**: Each API provider has its own separate configuration.
3. **Transparent Validation**: All requests are validated against the allowlist before being proxied.

## Adding a New API Provider

To add a new API provider, follow these steps:

1. Add a new entry to the `apis` map in the configuration file
2. Define the `base_url` for the provider
3. List all `allowed_endpoints` that should be accessible
4. Define the `allowed_methods` for those endpoints
5. Configure appropriate timeouts and connection settings

## Environment Variables

The proxy uses the following environment variables related to API configuration:

- `API_CONFIG_PATH`: Path to the API providers configuration file (default: `./config/api_providers.yaml`)
- `DEFAULT_API_PROVIDER`: Default API provider to use (overrides the `default_api` in the config file)
- `OPENAI_API_URL`: Base URL for OpenAI API (legacy support, default: `https://api.openai.com`)

### HTTP Caching Configuration

The proxy supports HTTP response caching with the following environment variables:

- `HTTP_CACHE_ENABLED`: Enable or disable HTTP response caching (default: `true`)
- `HTTP_CACHE_BACKEND`: Cache backend to use, either `redis` or `in-memory` (default: `in-memory`)
- `REDIS_ADDR`: Redis server address, shared with event bus (default: `localhost:6379`)
- `REDIS_DB`: Redis database number (default: `0`)
- `REDIS_PASSWORD`, `REDIS_USERNAME`, `REDIS_TLS`: [Login and TLS for Redis](../getting-started/configuration.md#event-bus-and-instrumentation), shared with event bus
- `REDIS_CACHE_URL`: Optional Redis URL for the cache (default: built from the `REDIS_*` settings above). If it is set, the cache ignores them, and TLS needs the scheme `rediss://`
- `REDIS_CACHE_KEY_PREFIX`: Prefix for Redis cache keys (default: `llmproxy:cache:`)
- `HTTP_CACHE_MAX_OBJECT_BYTES`: Maximum size in bytes for cached responses, streams included, and for the body of a POST request that can use the cache (default: `1048576` - 1MB)

#### Cache Behavior

The caching system follows HTTP standards:

- **GET/HEAD requests**: Cached by default when upstream permits
- **POST requests**: Only cached when client explicitly opts in via request `Cache-Control` header
- **Authentication**: Cached responses for authenticated requests are only served if marked as publicly cacheable (`Cache-Control: public` or `s-maxage` present)
- **Streaming responses**: Captured during streaming and stored after completion
- **TTL precedence**: `s-maxage` (shared cache) takes precedence over `max-age`
- **Project separation**: The cache key contains the project ID, so a project receives only its own entries
- **Provider separation**: The cache key contains the base URL of the provider, so a changed base URL gets no answers of the old provider
- **Client lifetime**: A request with `Cache-Control: public, max-age=N` receives only entries that were stored for the same lifetime
- **Memory limit**: The in-memory cache holds at most 64 MiB and evicts the least recently used entries first. It stores no response larger than this total, whatever `HTTP_CACHE_MAX_OBJECT_BYTES` allows
- **Headers**: Responses include `X-PROXY-CACHE`, `X-PROXY-CACHE-KEY`, and `Cache-Status` for observability

### Cache Stats Aggregation

The proxy supports per-token cache hit tracking for visibility in the Admin UI. This is implemented as an asynchronous, lossy-tolerant aggregation system that doesn't impact request latency.

- `CACHE_STATS_BUFFER_SIZE`: Size of the buffered channel for cache hit events (default: `1000`). If the buffer is full, events are dropped without blocking the request.

The aggregator:
- Flushes stats to the database every 5 seconds or when 100 events accumulate (whichever first)
- Uses non-blocking enqueue to avoid impacting hot path latency
- Gracefully flushes pending stats on server shutdown

In the Admin UI tokens list, you'll see:
- **Upstream**: Number of requests to the provider (`request_count`), followed by their limit (`max_requests`, or ∞ for unlimited tokens)
- **Cached**: Number of answers from the cache (`cache_hit_count`). They do not count toward the limit
- **Total**: Sum of both

### Usage Stats Aggregation

For unlimited tokens, the proxy can batch `request_count`/`last_used_at` updates asynchronously to keep DB writes off the hot path.

- `USAGE_STATS_BUFFER_SIZE`: Size of the buffered channel for usage tracking events (default: `1000`). If not set, it falls back to `CACHE_STATS_BUFFER_SIZE`.

## Example Configuration

See [api_providers_example.yaml](../../config/api_providers_example.yaml) for a comprehensive example configuration with multiple API providers.

## Fallback Behavior

If the configuration file is missing or invalid, the proxy logs a warning and uses a built-in OpenAI configuration. The built-in configuration has the same `allowed_endpoints`, `allowed_methods` and `param_whitelist` as the `openai` entry in the shipped `config/api_providers.yaml`. The Docker image contains no configuration file, so a container without a mounted file uses the built-in configuration.

OpenAI limits function calling on `/v1/chat/completions` ([migration guide](https://developers.openai.com/api/docs/guides/migrate-to-responses), [GPT-6.2 guide](https://developers.openai.com/api/docs/guides/latest-model/gpt-6.2-astra) and [model pages](https://developers.openai.com/api/docs/models), as of January 2027):

| Models | Function calling on `/v1/chat/completions` |
|--------|--------------------------------------------|
| `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-6-sol`, `gpt-6-luna` | Only with `reasoning_effort` set to `none` |
| `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-sol` | Not available |

A coding agent that needs more must use `/v1/responses`, which you [add in your own configuration file](#breaking-change-narrower-defaults). On this path, a client can also use hosted tools of OpenAI, such as web search, which the proxy does not check.

The built-in model list also keeps older models, some of which OpenAI has shut down or shuts down on January 14, 2027 ([deprecations](https://developers.openai.com/api/docs/deprecations)).

An empty `allowed_endpoints` or `allowed_methods` list does not make the file invalid. The proxy loads the file, logs one warning for each provider with an empty list, and denies the requests of that provider. The other providers work. To recover, complete the list that the warning names and restart the proxy.

## Endpoint Matching

- A path matches an entry only when both are equal. `/v1/models` admits `/v1/models`. It denies `/v1/models/gpt-4o` and `/v1/modelsX`. The query string is not part of the match.
- An entry that ends in `/*` admits one or more further path segments. `/v1/images/*` admits `/v1/images/edits` and denies `/v1/images`. To admit both, list both entries.
- An empty or missing list denies every path.
- A path with encoded dot segments (`%2e%2e`), an encoded slash (`%2F`) or a trailing slash is denied, also when its cleaned form is in the list.
- The server redirects a path with plain dot segments or a double slash to its cleaned path with a 307 status. The allowlist applies to the redirected request.

A denied path gets a 404 error with the code `endpoint_not_found`.

## Order of the Checks

The proxy checks each request to `/v1/` in this order and answers with the first refusal:

| Step | Check | Answer of a refusal |
|------|-------|---------------------|
| 1 | Declared length of the body | 413 `request_too_large` |
| 2 | `OPTIONS` request | No check: 204 without a token |
| 3 | Token | 401 `invalid_token`, `token_not_found`, `token_inactive` or `token_expired`, or 429 `rate_limit_exceeded` |
| 4 | Project, if `LLM_PROXY_ENFORCE_PROJECT_ACTIVE` is on (default) | 403 `project_inactive` |
| 5 | Method | 405 `method_not_allowed` |
| 6 | Path | 404 `endpoint_not_found` |
| 7 | Parameters of a `POST` request | 400 `invalid_request_body` or `param_not_allowed`, or 413 `request_too_large` for a body without a declared length |
| 8 | Origin | 400 `origin_required` or 403 `origin_not_allowed` |
| 9 | Cached answer | No check: the proxy sends the cached answer |
| 10 | Provider key | 503 `upstream_auth_error` |
| 11 | Request limit of the token | 429 `rate_limit_exceeded` |

- The proxy reads the body only after step 4.
- Only a request that passes step 11 counts as usage of the token and publishes an event. A refused request and a cached answer do not count.
- One refusal comes later: without `param_whitelist`, the proxy sees that a body without a declared length is above `MAX_REQUEST_SIZE` only while it sends the body. This request gets 413, counts as usage and publishes an event.
- Step 3 can use token data that is up to 30 seconds old. A token that has just reached its limit can therefore still get a cached answer or the refusal of a later step.
- If step 11 finds that the token was revoked, expired or deleted since step 3, the answer is the matching 401 of step 3.
- If the database fails during step 3, 4 or 11, the answer is 503 `service_unavailable`.
- A project that is deactivated during the upload of a request can still serve this request.
- Each refusal of an inactive project writes an audit event and counts no usage, so the request limit of the token does not end these events. To end them, deactivate the project with `revoke_tokens: true`, or revoke the token.

## Method Validation

HTTP methods (GET, POST, DELETE, etc.) are validated against the `allowed_methods` list. If a request uses a method that is not in the list, it will be rejected with a 405 Method Not Allowed error. An empty or missing list denies every method. The proxy answers `OPTIONS` requests itself, and they never reach the provider.

## Breaking Change: Narrower Defaults

Earlier versions matched endpoints by prefix, rejected a configuration file with an empty `allowed_endpoints` or `allowed_methods` list and used the built-in configuration instead, and had wider defaults. Check these points before you upgrade:

- The shipped `openai` entry and the built-in configuration admit only `/v1/chat/completions`, `/v1/embeddings`, `/v1/models` and `/v1/moderations`. To use another endpoint, add it to `allowed_endpoints` in your own configuration file.
- The built-in configuration no longer admits `DELETE`.
- A deployment without a configuration file now also gets the model list of the `openai` entry. A request for a model outside the list gets a 400 error.
- The shipped `anthropic` entry admits only the models `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5`.
- An entry no longer admits the paths below it. Add a `/*` entry for each endpoint with subpaths, for example `/v1/files/*`.
- A configuration file with an empty `allowed_endpoints` or `allowed_methods` list now loads. Only the provider with the empty list denies its requests.
- With a `param_whitelist`, a POST body that is not a JSON object is rejected, whatever its `Content-Type` is.

## Testing Your Configuration

You can test your configuration by sending requests to the proxy endpoints and verifying that only allowed endpoints and methods are accepted. Send each test request with a valid token of an active project. A request without a valid token gets a 401 error for every endpoint and method except `OPTIONS` (see [Order of the Checks](#order-of-the-checks)). Disallowed endpoints will return a 404 Not Found error, and disallowed methods will return a 405 Method Not Allowed error.