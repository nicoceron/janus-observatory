import { z } from 'zod';

const positiveIntegerFromString = z.coerce.number().int().positive();
const enabledFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const LlmProviderSchema = z.enum(['deepseek', 'groq', 'openrouter', 'gemini']);
export const LlmProtocolSchema = z.enum(['responses', 'chat_completions']);

export type LlmProviderName = z.infer<typeof LlmProviderSchema>;
export type LlmProtocol = z.infer<typeof LlmProtocolSchema>;

const LlmRouteSchema = z.object({
  provider: LlmProviderSchema,
  apiKey: z.string().min(1),
  baseUrl: z.string().url(),
  model: z.string().min(1),
  protocol: LlmProtocolSchema,
});

const DeepSeekConfigSchema = z.object({
  provider: LlmProviderSchema.optional(),
  apiKey: z.string().min(1),
  baseUrl: z.string().url(),
  model: z.string().min(1),
  protocol: LlmProtocolSchema,
  timeoutMs: positiveIntegerFromString,
  fallbackRoutes: z.array(LlmRouteSchema).optional(),
});

const VoyageConfigSchema = z.object({
  apiKey: z.string().min(1),
  baseUrl: z.string().url(),
  model: z.string().min(1),
  dimensions: positiveIntegerFromString,
  timeoutMs: positiveIntegerFromString,
});

const ResearchRuntimeConfigSchema = z.object({
  previewEnabled: enabledFromString,
  liveCallsEnabled: enabledFromString,
  hybridRetrievalEnabled: enabledFromString,
  embeddingProvider: z.string().trim().min(1).max(50),
  vectorCandidates: positiveIntegerFromString.max(100),
  maxQuestionChars: positiveIntegerFromString.max(600),
  maxPassages: positiveIntegerFromString.max(12),
  maxToolRounds: positiveIntegerFromString.max(6),
  maxOutputTokens: positiveIntegerFromString.max(2_000),
  timeoutMs: positiveIntegerFromString.max(60_000),
  rateLimit: positiveIntegerFromString.max(60),
  rateWindowMs: positiveIntegerFromString.max(3_600_000),
  maxConcurrency: positiveIntegerFromString.max(32),
});

export type LlmRouteConfig = z.infer<typeof LlmRouteSchema>;
export type DeepSeekConfig = z.infer<typeof DeepSeekConfigSchema>;
export type VoyageConfig = z.infer<typeof VoyageConfigSchema>;
export type ResearchRuntimeConfig = z.infer<typeof ResearchRuntimeConfigSchema>;

type Environment = Record<string, string | undefined>;

const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'] as const;
const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_OPENROUTER_FREE_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const DEFAULT_GEMINI_FREE_MODEL = 'gemini-3.5-flash-lite';

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isOpenRouterFreeModel(model: string): boolean {
  return model === 'openrouter/free' || model.endsWith(':free');
}

function resolveOpenRouterFreeModel(value: string | undefined): string {
  const candidate = nonEmpty(value);
  if (!candidate) return DEFAULT_OPENROUTER_FREE_MODEL;
  if (isOpenRouterFreeModel(candidate)) return candidate;
  console.warn(
    `Ignoring non-free OPENROUTER_FREE_MODEL override (must be "openrouter/free" or end with ":free"); falling back to ${DEFAULT_OPENROUTER_FREE_MODEL}.`,
  );
  return DEFAULT_OPENROUTER_FREE_MODEL;
}

interface RawLlmCandidate {
  provider: LlmProviderName;
  apiKey: string | undefined;
  baseUrl: string;
  model: string;
  protocol: string;
  timeoutMs: string;
  fallbackRoutes?: Array<{
    provider: LlmProviderName;
    apiKey: string;
    baseUrl: string;
    model: string;
    protocol: string;
  }>;
}

function resolveLlmCandidate(environment: Environment): RawLlmCandidate {
  const timeoutMs = environment.JANUS_LLM_TIMEOUT_MS ?? '30000';
  const deepSeekKey = nonEmpty(environment.DEEPSEEK_API_KEY);

  // Preserve exact DeepSeek behavior whenever DEEPSEEK_API_KEY is set.
  // Legacy generic JANUS_LLM_{BASE_URL,MODEL,PROTOCOL} overrides apply ONLY to DeepSeek.
  if (deepSeekKey) {
    return {
      provider: 'deepseek',
      apiKey: deepSeekKey,
      baseUrl: nonEmpty(environment.JANUS_LLM_BASE_URL) ?? 'https://api.deepseek.com',
      model: nonEmpty(environment.JANUS_LLM_MODEL) ?? 'deepseek-v4-flash',
      protocol: nonEmpty(environment.JANUS_LLM_PROTOCOL) ?? 'responses',
      timeoutMs,
    };
  }

  // Automatic $0-first fallback when DEEPSEEK_API_KEY is unset:
  // Groq Free -> OpenRouter :free -> Google AI Studio Gemini Free.
  // Each free provider uses its own hardcoded official OpenAI-compatible base URL,
  // chat_completions protocol, and provider-specific model env var.
  const routes: Array<{
    provider: LlmProviderName;
    apiKey: string;
    baseUrl: string;
    model: string;
    protocol: string;
  }> = [];

  const groqKey = nonEmpty(environment.GROQ_API_KEY);
  if (groqKey) {
    const pinnedModel = nonEmpty(environment.GROQ_FREE_MODEL);
    const models = pinnedModel ? [pinnedModel] : [...DEFAULT_GROQ_MODELS];
    for (const model of models) {
      routes.push({
        provider: 'groq',
        apiKey: groqKey,
        baseUrl: DEFAULT_GROQ_BASE_URL,
        model,
        protocol: 'chat_completions',
      });
    }
  }

  const openRouterKey = nonEmpty(environment.OPENROUTER_API_KEY);
  if (openRouterKey) {
    const model = resolveOpenRouterFreeModel(environment.OPENROUTER_FREE_MODEL);
    routes.push({
      provider: 'openrouter',
      apiKey: openRouterKey,
      baseUrl: DEFAULT_OPENROUTER_BASE_URL,
      model,
      protocol: 'chat_completions',
    });
  }

  const geminiKey = nonEmpty(environment.GEMINI_API_KEY);
  if (geminiKey) {
    const model = nonEmpty(environment.GEMINI_FREE_MODEL) ?? DEFAULT_GEMINI_FREE_MODEL;
    routes.push({
      provider: 'gemini',
      apiKey: geminiKey,
      baseUrl: DEFAULT_GEMINI_BASE_URL,
      model,
      protocol: 'chat_completions',
    });
  }

  if (routes.length > 0) {
    const [primary, ...fallbackRoutes] = routes;
    return {
      ...primary,
      timeoutMs,
      ...(fallbackRoutes.length > 0 ? { fallbackRoutes } : {}),
    };
  }

  return {
    provider: 'deepseek',
    apiKey: environment.DEEPSEEK_API_KEY,
    baseUrl: nonEmpty(environment.JANUS_LLM_BASE_URL) ?? 'https://api.deepseek.com',
    model: nonEmpty(environment.JANUS_LLM_MODEL) ?? 'deepseek-v4-flash',
    protocol: nonEmpty(environment.JANUS_LLM_PROTOCOL) ?? 'responses',
    timeoutMs,
  };
}

export function readDeepSeekConfig(environment: Environment): DeepSeekConfig {
  return DeepSeekConfigSchema.parse(resolveLlmCandidate(environment));
}

export function readVoyageConfig(environment: Environment): VoyageConfig {
  return VoyageConfigSchema.parse({
    apiKey: environment.VOYAGE_API_KEY,
    baseUrl: environment.VOYAGE_BASE_URL ?? 'https://api.voyageai.com',
    model: environment.VOYAGE_EMBEDDING_MODEL ?? 'voyage-4-lite',
    dimensions: environment.VOYAGE_EMBEDDING_DIMENSIONS ?? '1024',
    timeoutMs: environment.VOYAGE_TIMEOUT_MS ?? '30000',
  });
}

export function readResearchRuntimeConfig(environment: Environment): ResearchRuntimeConfig {
  return ResearchRuntimeConfigSchema.parse({
    previewEnabled: environment.JANUS_RESEARCH_PREVIEW_ENABLED ?? 'false',
    liveCallsEnabled: environment.JANUS_AGENT_LIVE_ENABLED ?? 'false',
    hybridRetrievalEnabled: environment.JANUS_RESEARCH_HYBRID_ENABLED ?? 'false',
    embeddingProvider: environment.EMBEDDING_PROVIDER || 'voyage',
    vectorCandidates: environment.JANUS_RESEARCH_VECTOR_CANDIDATES ?? '30',
    maxQuestionChars: environment.JANUS_RESEARCH_MAX_QUESTION_CHARS ?? '600',
    maxPassages: environment.JANUS_RESEARCH_MAX_PASSAGES ?? '8',
    maxToolRounds: environment.JANUS_LLM_MAX_TOOL_ROUNDS ?? '6',
    maxOutputTokens: environment.JANUS_LLM_MAX_OUTPUT_TOKENS ?? '800',
    timeoutMs: environment.JANUS_RESEARCH_TIMEOUT_MS ?? '30000',
    rateLimit: environment.JANUS_RESEARCH_RATE_LIMIT ?? '6',
    rateWindowMs: environment.JANUS_RESEARCH_RATE_WINDOW_MS ?? '60000',
    maxConcurrency: environment.JANUS_RESEARCH_MAX_CONCURRENCY ?? '4',
  });
}

export function inspectAiRuntime(environment: Environment) {
  const research = readResearchRuntimeConfig(environment);
  const llmCandidate = resolveLlmCandidate(environment);
  const deepSeek = DeepSeekConfigSchema.safeParse(llmCandidate);
  const voyage = VoyageConfigSchema.safeParse({
    apiKey: environment.VOYAGE_API_KEY,
    baseUrl: environment.VOYAGE_BASE_URL ?? 'https://api.voyageai.com',
    model: environment.VOYAGE_EMBEDDING_MODEL ?? 'voyage-4-lite',
    dimensions: environment.VOYAGE_EMBEDDING_DIMENSIONS ?? '1024',
    timeoutMs: environment.VOYAGE_TIMEOUT_MS ?? '30000',
  });

  return {
    liveCallsEnabled: research.liveCallsEnabled,
    research: {
      previewEnabled: research.previewEnabled,
      lexicalFallbackAvailable: true,
      hybridRetrievalEnabled: research.hybridRetrievalEnabled,
      embeddingProvider: research.embeddingProvider,
      vectorCandidates: research.vectorCandidates,
      maxQuestionChars: research.maxQuestionChars,
      maxPassages: research.maxPassages,
      maxToolRounds: research.maxToolRounds,
      maxOutputTokens: research.maxOutputTokens,
      timeoutMs: research.timeoutMs,
      rateLimit: research.rateLimit,
      rateWindowMs: research.rateWindowMs,
      maxConcurrency: research.maxConcurrency,
    },
    deepSeek: {
      configured: deepSeek.success,
      provider: deepSeek.success ? (deepSeek.data.provider ?? 'deepseek') : llmCandidate.provider,
      model: deepSeek.success ? deepSeek.data.model : llmCandidate.model,
      protocol: deepSeek.success ? deepSeek.data.protocol : llmCandidate.protocol,
    },
    voyage: {
      configured: voyage.success,
      model: environment.VOYAGE_EMBEDDING_MODEL ?? 'voyage-4-lite',
      dimensions: Number(environment.VOYAGE_EMBEDDING_DIMENSIONS ?? 1024),
    },
    providerCanary: {
      status: 'partial_external_gate',
      implementedProbeCoverage: ['model_list', 'plain_text_generation', 'embedding'],
      unverifiedReleaseCoverage: [
        'json_mode',
        'tool_call_and_result',
        'thinking_multi_tool_replay',
        'live_usage_and_cache',
        'live_timeout',
        'live_rate_limit_429',
      ],
    },
  } as const;
}
