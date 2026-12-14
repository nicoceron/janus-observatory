declare module 'cloudflare:workers' {
  export interface WorkerExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    exports?: Record<string, unknown>;
  }

  export abstract class WorkerEntrypoint<Env = unknown> {
    protected env: Env;
    protected ctx: WorkerExecutionContext;
    constructor(ctx: WorkerExecutionContext, env: Env);
    fetch?(request: Request): Response | Promise<Response>;
  }
}
