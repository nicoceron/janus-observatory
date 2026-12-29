import { existsSync } from 'node:fs';
import process from 'node:process';

import {
  DeepSeekResponsesClient,
  ProviderError,
  VoyageEmbeddingClient,
  inspectAiRuntime,
  readDeepSeekConfig,
  readVoyageConfig,
  type LlmRouteConfig,
} from '@janus/agent';

const localEnvironmentPath = 'apps/web/.env.local';
if (existsSync(localEnvironmentPath)) {
  process.loadEnvFile(localEnvironmentPath);
}

async function probe() {
  const runtime = inspectAiRuntime(process.env);
  if (!runtime.deepSeek.configured || !runtime.voyage.configured) {
    throw new ProviderError({
      message:
        'Missing provider credentials. Add DEEPSEEK_API_KEY (or free fallback GROQ_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY) and VOYAGE_API_KEY to apps/web/.env.local before running the live probe.',
      code: 'AI_PROVIDER_NOT_CONFIGURED',
      retryable: false,
    });
  }

  const llmConfig = readDeepSeekConfig(process.env);
  const deepSeek = new DeepSeekResponsesClient(llmConfig);
  const voyage = new VoyageEmbeddingClient(readVoyageConfig(process.env));

  const configuredRoutes: LlmRouteConfig[] = [
    {
      provider: llmConfig.provider ?? 'deepseek',
      apiKey: llmConfig.apiKey,
      baseUrl: llmConfig.baseUrl,
      model: llmConfig.model,
      protocol: llmConfig.protocol,
    },
    ...(llmConfig.fallbackRoutes ?? []),
  ];

  const routeProbes: Array<{
    provider: LlmRouteConfig['provider'];
    model: string;
    available: boolean;
    error?: string;
  }> = [];

  for (const route of configuredRoutes) {
    try {
      const models = await deepSeek.listModels(route);
      const available = models.includes(route.model) || models.includes(`models/${route.model}`);
      routeProbes.push({
        provider: route.provider,
        model: route.model,
        available,
        ...(available
          ? {}
          : {
              error: `Configured ${route.provider} model ${route.model} is not available to this account.`,
            }),
      });
    } catch (error) {
      routeProbes.push({
        provider: route.provider,
        model: route.model,
        available: false,
        error: error instanceof Error ? error.message : 'Model list probe failed.',
      });
    }
  }

  if (!routeProbes.some((entry) => entry.available)) {
    const summary = routeProbes
      .map((entry) => `${entry.provider}/${entry.model}: ${entry.error ?? 'unavailable'}`)
      .join('; ');
    throw new ProviderError({
      message: `No configured LLM route passed /models availability check (${summary}).`,
      code: 'DEEPSEEK_MODEL_UNAVAILABLE',
      retryable: false,
    });
  }

  const generation = await deepSeek.createText({
    instructions: 'Return only the exact text JANUS_OK. Do not add punctuation.',
    input: 'Run the Janus Observatory provider canary.',
    // V4 defaults to thinking mode. Leave enough budget for reasoning plus the public token.
    maxOutputTokens: 256,
  });
  if (!/\bJANUS_OK\b/.test(generation.text)) {
    throw new ProviderError({
      message: 'LLM canary returned an unexpected public output.',
      code: 'DEEPSEEK_CANARY_MISMATCH',
      retryable: true,
    });
  }

  const embedding = await voyage.embed(['Project Janus provider canary'], 'query');

  process.stdout.write(
    `${JSON.stringify(
      {
        deepSeek: {
          available: true,
          provider: generation.telemetry.provider,
          model: generation.telemetry.model,
          status: generation.telemetry.status,
          inputTokens: generation.telemetry.inputTokens,
          outputTokens: generation.telemetry.outputTokens,
          routes: routeProbes,
        },
        voyage: {
          available: true,
          model: embedding.model,
          dimensions: embedding.dimensions,
          vectors: embedding.embeddings.length,
        },
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await probe();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unknown provider probe error.';
  process.stderr.write(`AI provider probe failed safely: ${message}\n`);
  process.exitCode = 1;
}
