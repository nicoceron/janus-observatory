import { z } from 'zod';

import type { DeepSeekConfig, LlmProviderName, LlmRouteConfig } from './config';
import { ProviderError, providerHttpError } from './errors';

const UsageSchema = z
  .object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
    input_tokens_details: z
      .object({ cached_tokens: z.number().int().nonnegative().optional() })
      .passthrough()
      .optional(),
    output_tokens_details: z
      .object({ reasoning_tokens: z.number().int().nonnegative().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const ContentPartSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
  })
  .passthrough();

const OutputItemSchema = z
  .object({
    type: z.string(),
    content: z.array(ContentPartSchema).optional(),
  })
  .passthrough();

const DeepSeekResponseSchema = z
  .object({
    id: z.string(),
    model: z.string().optional(),
    status: z.string(),
    output_text: z.string().optional(),
    output: z.array(OutputItemSchema).default([]),
    usage: UsageSchema.optional(),
  })
  .passthrough();

const ChatCompletionsResponseSchema = z
  .object({
    id: z.string().default('chatcmpl'),
    model: z.string().optional(),
    choices: z
      .array(
        z
          .object({
            finish_reason: z.string().nullable().optional(),
            message: z
              .object({
                content: z
                  .union([
                    z.string(),
                    z.array(z.object({ text: z.string().optional() }).passthrough()),
                    z.null(),
                  ])
                  .optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough(),
      )
      .default([]),
    usage: z
      .object({
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const ModelListSchema = z.object({
  data: z.array(z.object({ id: z.string(), owned_by: z.string().optional() }).passthrough()),
});

const FAILOVER_HTTP_STATUSES = new Set([401, 402, 403, 404, 408, 429]);

type Fetch = typeof fetch;

export type TextGenerationRequest = {
  instructions: string;
  input: string;
  maxOutputTokens?: number;
  reasoningEffort?: 'high' | 'max';
  signal?: AbortSignal;
};

export type GenerationTelemetry = {
  provider: LlmProviderName;
  responseId: string;
  model: string;
  status: string;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
};

export type TextGenerationResult = {
  text: string;
  telemetry: GenerationTelemetry;
};

export class DeepSeekResponsesClient {
  readonly #config: DeepSeekConfig;
  readonly #fetch: Fetch;

  constructor(config: DeepSeekConfig, fetchImplementation: Fetch = fetch) {
    this.#config = config;
    this.#fetch = fetchImplementation;
  }

  async listModels(routeOverride?: LlmRouteConfig): Promise<string[]> {
    const route = routeOverride ?? this.#primaryRoute();
    const response = await this.#fetch(`${trimTrailingSlash(route.baseUrl)}/models`, {
      headers: this.#headers(route),
      signal: AbortSignal.timeout(this.#config.timeoutMs),
    });

    if (!response.ok) {
      throw await this.#httpError(route.provider, response);
    }

    const parsed = ModelListSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned an invalid model-list response.`,
        code: `${route.provider.toUpperCase()}_INVALID_RESPONSE`,
        retryable: false,
      });
    }
    return parsed.data.data.map(({ id }) => id);
  }

  async createText(request: TextGenerationRequest): Promise<TextGenerationResult> {
    const routes = [this.#primaryRoute(), ...(this.#config.fallbackRoutes ?? [])];
    const startedAt = Date.now();
    const totalBudgetMs = this.#config.timeoutMs;
    let lastError: unknown;

    for (let index = 0; index < routes.length; index += 1) {
      const route = routes[index]!;
      const routesLeft = routes.length - index;
      const attemptTimeoutMs = computeAttemptTimeoutMs(
        totalBudgetMs,
        Date.now() - startedAt,
        routes.length,
        routesLeft,
      );
      if (attemptTimeoutMs <= 0) {
        break;
      }
      try {
        return route.protocol === 'chat_completions'
          ? await this.#createChatCompletion(route, request, attemptTimeoutMs)
          : await this.#createResponsesText(route, request, attemptTimeoutMs);
      } catch (error) {
        lastError = error;
        const hasNext = index < routes.length - 1;
        if (!hasNext || !isFailoverError(error, request.signal)) {
          throw error;
        }
      }
    }

    throw (
      lastError ??
      new ProviderError({
        message: 'LLM request exceeded total timeout budget across configured routes.',
        code: 'LLM_TIMEOUT_EXHAUSTED',
        retryable: true,
      })
    );
  }

  #primaryRoute(): LlmRouteConfig {
    return {
      provider: this.#config.provider ?? 'deepseek',
      apiKey: this.#config.apiKey,
      baseUrl: this.#config.baseUrl,
      model: this.#config.model,
      protocol: this.#config.protocol,
    };
  }

  async #createResponsesText(
    route: LlmRouteConfig,
    request: TextGenerationRequest,
    timeoutMs: number,
  ): Promise<TextGenerationResult> {
    const body: Record<string, unknown> = {
      model: route.model,
      instructions: request.instructions,
      input: request.input,
      max_output_tokens: request.maxOutputTokens ?? 800,
    };
    if (request.reasoningEffort) {
      body.reasoning = { effort: request.reasoningEffort };
    }

    const response = await this.#fetch(`${trimTrailingSlash(route.baseUrl)}/responses`, {
      method: 'POST',
      headers: this.#headers(route),
      body: JSON.stringify(body),
      signal: request.signal
        ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw await this.#httpError(route.provider, response);
    }

    const parsed = DeepSeekResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned a response that failed schema validation.`,
        code: `${route.provider.toUpperCase()}_INVALID_RESPONSE`,
        retryable: false,
      });
    }

    const text = extractOutputText(parsed.data);
    if (!text) {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned no public output text.`,
        code: `${route.provider.toUpperCase()}_EMPTY_OUTPUT`,
        retryable: true,
      });
    }

    return {
      text,
      telemetry: {
        provider: route.provider,
        responseId: parsed.data.id,
        model: parsed.data.model ?? route.model,
        status: parsed.data.status,
        inputTokens: parsed.data.usage?.input_tokens,
        outputTokens: parsed.data.usage?.output_tokens,
        reasoningTokens: parsed.data.usage?.output_tokens_details?.reasoning_tokens,
        cachedInputTokens: parsed.data.usage?.input_tokens_details?.cached_tokens,
      },
    };
  }

  async #createChatCompletion(
    route: LlmRouteConfig,
    request: TextGenerationRequest,
    timeoutMs: number,
  ): Promise<TextGenerationResult> {
    const body: Record<string, unknown> = {
      model: route.model,
      messages: [
        { role: 'system', content: request.instructions },
        { role: 'user', content: request.input },
      ],
      max_tokens: request.maxOutputTokens ?? 800,
    };

    const response = await this.#fetch(`${trimTrailingSlash(route.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: this.#headers(route),
      body: JSON.stringify(body),
      signal: request.signal
        ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw await this.#httpError(route.provider, response);
    }

    const parsed = ChatCompletionsResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned a response that failed schema validation.`,
        code: `${route.provider.toUpperCase()}_INVALID_RESPONSE`,
        retryable: false,
      });
    }

    const finishReason = parsed.data.choices[0]?.finish_reason ?? null;
    const { text, hadUnclosedThink } = extractChatOutputText(parsed.data);

    if (hadUnclosedThink || finishReason === 'length') {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned truncated output (${hadUnclosedThink ? 'unclosed reasoning block' : 'finish_reason=length'}).`,
        code: `${route.provider.toUpperCase()}_TRUNCATED_OUTPUT`,
        retryable: true,
      });
    }

    if (!text) {
      throw new ProviderError({
        message: `${providerDisplayName(route.provider)} returned no public output text.`,
        code: `${route.provider.toUpperCase()}_EMPTY_OUTPUT`,
        retryable: true,
      });
    }

    return {
      text,
      telemetry: {
        provider: route.provider,
        responseId: parsed.data.id,
        model: parsed.data.model ?? route.model,
        status: finishReason ?? 'completed',
        inputTokens: parsed.data.usage?.prompt_tokens,
        outputTokens: parsed.data.usage?.completion_tokens,
      },
    };
  }

  #headers(route: LlmRouteConfig): HeadersInit {
    return {
      Accept: 'application/json',
      Authorization: `Bearer ${route.apiKey}`,
      'Content-Type': 'application/json',
      ...(route.provider === 'openrouter' ? { 'X-Title': 'janus-observatory' } : {}),
    };
  }

  async #httpError(provider: LlmProviderName, response: Response): Promise<ProviderError> {
    let detail: string | undefined;
    try {
      const errorBody = (await response.json()) as unknown;
      if (errorBody && typeof errorBody === 'object' && !Array.isArray(errorBody)) {
        const message = (errorBody as { error?: { message?: unknown } }).error?.message;
        if (typeof message === 'string') {
          detail = message;
        }
      }
    } catch {
      // A generic status-only error is safer than logging an untrusted response body.
    }
    return providerHttpError(provider, response.status, detail);
  }
}

const MAX_FALLBACK_ATTEMPT_MS = 12_000;
const MIN_FALLBACK_ATTEMPT_MS = 8_000;

function computeAttemptTimeoutMs(
  totalBudgetMs: number,
  elapsedMs: number,
  routeCount: number,
  routesLeft: number,
): number {
  const remainingMs = totalBudgetMs - elapsedMs;
  if (remainingMs <= 0) return 0;
  if (routeCount <= 1 || routesLeft <= 1) {
    return remainingMs;
  }
  const perRouteShare = Math.floor(remainingMs / routesLeft);
  const maxAttemptMs = Math.min(
    MAX_FALLBACK_ATTEMPT_MS,
    Math.max(1, Math.floor(totalBudgetMs / 2)),
  );
  const minAttemptMs = Math.min(MIN_FALLBACK_ATTEMPT_MS, perRouteShare);
  return Math.min(remainingMs, maxAttemptMs, Math.max(minAttemptMs, perRouteShare));
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function providerDisplayName(provider: LlmProviderName): string {
  if (provider === 'deepseek') return 'DeepSeek';
  if (provider === 'groq') return 'Groq';
  if (provider === 'openrouter') return 'OpenRouter';
  return 'Gemini';
}

function isFailoverError(error: unknown, callerSignal?: AbortSignal): boolean {
  if (callerSignal?.aborted) return false;
  if (error instanceof ProviderError) {
    if (error.status !== undefined) {
      return error.status >= 500 || FAILOVER_HTTP_STATUSES.has(error.status);
    }
    if (error.code.endsWith('_INVALID_RESPONSE')) {
      return true;
    }
    return error.retryable;
  }
  return true;
}

function extractOutputText(response: z.infer<typeof DeepSeekResponseSchema>): string {
  if (response.output_text?.trim()) {
    return response.output_text.trim();
  }
  return response.output
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === 'output_text' && part.text)
    .map((part) => part.text?.trim())
    .filter((part): part is string => Boolean(part))
    .join('\n');
}

function extractChatOutputText(response: z.infer<typeof ChatCompletionsResponseSchema>): {
  text: string;
  hadUnclosedThink: boolean;
} {
  const rawContent = response.choices[0]?.message?.content;
  const rawText =
    typeof rawContent === 'string'
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) => part.text?.trim())
            .filter((part): part is string => Boolean(part))
            .join('\n')
        : '';
  // Strip private chain-of-thought blocks emitted by reasoning models (both completed and unclosed).
  const withoutClosedThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const hadUnclosedThink = /<think>/i.test(withoutClosedThink);
  const text = withoutClosedThink.replace(/<think>[\s\S]*$/i, '').trim();
  return { text, hadUnclosedThink };
}
