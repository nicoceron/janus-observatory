# Janus Observatory

An interactive, evidence-backed atlas of possible technological civilizations.

## Modes

- **Story** — Guided visual essay exploring the Janus possibility space.
- **Observatory** — Deterministic alien-observer simulator driven by published scenario values.
- **Atlas** — Explorer for scenarios, timelines, comparisons, sources, and methods.
- **Research Companion** — Optional citation-backed Q&A over the Janus corpus (never generates canonical facts or scientific outputs).

## Architecture

- **Web (`apps/web`, `packages/*`)**: Next.js 16 App Router, React 19, TypeScript, React Three Fiber / Three.js (faceted Blender-finished worlds), D3, GSAP, deployed on Cloudflare Workers via OpenNext.
- **Data Pipeline (`pipeline/`)**: Python (`uv`), Pydantic, and Polars for deterministic, source-locked corpus and dataset generation.
- **Experiments (`experiments/resilience-lab/`)**: Standalone Python resilience validation suite.
- **Docs (`docs/`)**: Master architecture plan ([`docs/MASTER_PLAN.md`](docs/MASTER_PLAN.md)), numbered ADRs, and QA verification reports.

## Local Development

Requirements: Node.js `>=24 <27`, `pnpm@10.10.0`, Python + `uv` (for pipeline/resilience checks).

```bash
pnpm install
pnpm dev
```

### LLM Provider Configuration (Research Companion)

When live generation is enabled (`JANUS_AGENT_LIVE_ENABLED=true`), `@janus/agent` uses `DEEPSEEK_API_KEY` (`https://api.deepseek.com`, `deepseek-v4-flash`, `responses` protocol; configurable via `JANUS_LLM_BASE_URL`, `JANUS_LLM_MODEL`, `JANUS_LLM_PROTOCOL`) when set. If `DEEPSEEK_API_KEY` is unset, it ignores legacy `JANUS_LLM_*` overrides and automatically falls back to `$0` free OpenAI-compatible tiers in order:

1. **Groq Free** (`GROQ_API_KEY`, `https://api.groq.com/openai/v1`, `GROQ_FREE_MODEL` defaulting to `openai/gpt-oss-120b` → `qwen/qwen3.8-27b`)
2. **OpenRouter `:free`** (`OPENROUTER_API_KEY`, `https://openrouter.ai/api/v1`, `OPENROUTER_FREE_MODEL` defaulting to `meta-llama/llama-3.3-70b-instruct:free`, strictly enforced to `openrouter/free` or `*:free`)
3. **Google AI Studio Gemini Free** (`GEMINI_API_KEY`, `https://generativelanguage.googleapis.com/v1beta/openai`, `GEMINI_FREE_MODEL` defaulting to `gemini-3.5-flash-lite`)

See `.env.example` for all optional overrides.

## Verification & Deployment

```bash
# Full workspace check (format, lint, typecheck, tests, Python checks, data validation, build, bundle budgets)
pnpm check

# Build & deploy to Cloudflare Workers
pnpm build:cloudflare
pnpm deploy:cloudflare
```
