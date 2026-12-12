# ACP quota fixtures

These error envelopes were recorded from the source of the pinned adapter packages, with synthetic reset dates. They are not live subscription-limit captures.

- `claude.json`: `@agentclientprotocol/claude-agent-acp@0.117.1`, `dist/quota-status.js` `exceededError()` and `dist/v1/acp-agent.js` `turnFailureErrorForClient()`. The adapter sends ACP `-32003` with `data.resetsAt`, `errorKind: rate_limit`, and a rejected `rateLimit` event.
- `codex.json`: `@agentclientprotocol/codex-acp@2.14.0`, `dist/index.js` `QuotaExceededError`, `requestFailure()`, and `exceededData()`. The adapter sends ACP `-32003` and, when known, `data.resetsAt`.
- `codex-unknown-reset.json`: the same Codex `exceededData()` can return no reset when its quota snapshot has no binding meter. This stays failed.
- `unknown.json`: a non-quota ACP internal error carrying a reset-looking field. This stays failed.
