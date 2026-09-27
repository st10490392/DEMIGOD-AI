# DEMIGOD AI — AI Architecture

## Layers

```
UI (ChartScanner.tsx, Demi.tsx)
   ▼  REST
Routes (/api/scanner/chart, /api/demi/*)       auth · licence entitlement · rate limit
   ▼
ChartAnalysisService / DemiService              prompts, validation, persistence
   ▼
AIProvider interface  (backend/ai/provider.ts)  chat() · analyzeImage()
   ├── AnthropicProvider   (official @anthropic-ai/sdk)
   └── NotConfiguredAIProvider → AI_PROVIDER_UNAVAILABLE
```

Keys live only in server environment variables (`ANTHROPIC_API_KEY`). The client never sees provider keys or talks to a provider directly.

## Provider configuration

| Variable | Default | Notes |
|---|---|---|
| `AI_PROVIDER` | `none` | `anthropic` to enable |
| `ANTHROPIC_API_KEY` | — | required when `AI_PROVIDER=anthropic` |
| `AI_MODEL` | `claude-opus-5` | any vision-capable Claude model |
| `AI_EFFORT` | `medium` | `output_config.effort` |
| `AI_REFUSAL_FALLBACK` | `true` | sends `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) so a declined request is retried on a fallback model server-side |
| `AI_TIMEOUT_MS` | `120000` | |

Provider errors map to typed codes: credentials/rate-limit/unreachable → `AI_PROVIDER_UNAVAILABLE`; bad request/5xx/truncation → `AI_PROVIDER_ERROR`; `stop_reason: refusal` → `AI_REFUSED`. None of these are ever turned into an answer or a NO TRADE.

To add another provider, implement `AIProvider` and select it in `backend/context.ts`.

## AI chart scanner

1. Client uploads PNG/JPEG/WEBP (≤ 5 MB) as a data URL; server checks declared type **and** magic bytes.
2. Prompt (`CHART_ANALYSIS_PROMPT_VERSION = chart-analysis-v1`) requires a single JSON object and forbids inventing prices, instruments or timeframes; unreadable price scale ⇒ null levels.
3. `extractJsonObject` → `aiChartAnalysisSchema` (strict zod). Any deviation ⇒ `AI_OUTPUT_INVALID` (UI: ANALYSIS FAILED).
4. Schema-valid BUY/SELL is additionally checked: chart readable, price scale readable, trade geometry coherent. Failures ⇒ `tradeable: false` with explicit issues (UI: "FAILED VALIDATION — do not treat as a trade").
5. Every run is stored in `scans` (kind `AI_CHART`, provider, model, image SHA-256 — **not** the image). Only tradeable results may be saved as `AI_CHART` signals, which are labelled as such, carry the AI model, and are never live-eligible.

## DEMI assistant

- **Chat UI**: `src/pages/Demi.tsx` (conversation list, messages, failure states).
- **Conversation state & persistence**: `conversations`, `conversation_messages` (provider + model per assistant message). Last 20 turns are sent as history.
- **Trading/market context**: `DemiContextBuilder` builds a `<DEMIGOD_CONTEXT>` block from the database only: active strategy + placeholder status, market-data configuration, the user's last 10 signals, and optionally a focused signal. It states explicitly when there is **no live market data**.
- **System prompt** forbids profit guarantees, invented prices, describing unsupplied strategy rules, and claiming to execute trades.
- **No canned responses**: if the provider is unavailable, the API returns `AI_PROVIDER_UNAVAILABLE` and nothing is persisted.

## Hybrid analysis (prepared, not active)

```
Market data → Deterministic strategy → Candidate → (optional) AI review → Validated signal
```

Guarantees to keep when implementing:
- AI runs **after** `validateStrategyResult` and the risk engine, and cannot change entry/SL/TP or direction.
- AI output is stored as commentary on the signal (`source: 'HYBRID'`), with provider/model recorded.
- Execution checks (`ExecutionService`) are independent of any AI output.

## What works without credentials

Everything except the provider call: validation, persistence, failure states, UI. With `ANTHROPIC_API_KEY` set, chart analysis and DEMI work end-to-end. No live test against the Anthropic API was run in this environment (no key available); the provider is covered by type-checking and the fake-provider test suite.
