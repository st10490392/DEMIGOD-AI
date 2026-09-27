import { createApp } from './app';
import { loadConfig } from './config';
import { createContext } from './context';

async function main() {
  const config = loadConfig();
  const ctx = await createContext(config);
  const app = createApp(ctx);

  const server = app.listen(config.PORT, config.HOST, () => {
    ctx.logger.info('server.started', {
      port: config.PORT,
      env: config.NODE_ENV,
      marketData: ctx.marketData.configured ? ctx.marketData.provider.id : 'NOT CONFIGURED',
      ai: ctx.ai.configured ? `${ctx.ai.id}:${ctx.ai.model}` : 'NOT CONFIGURED',
      strategy: `${ctx.strategies.active.id}@${ctx.strategies.active.version}`,
      liveExecution: config.LIVE_EXECUTION_ENABLED,
      autoMode: config.AUTO_MODE_ENABLED,
    });
  });

  if (config.SCANNER_SCHEDULER_ENABLED) ctx.scheduler.start();

  const shutdown = (signal: string) => {
    ctx.logger.info('server.stopping', { signal });
    server.close(async () => {
      await ctx.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  process.stderr.write(`DEMIGOD failed to start: ${(e as Error).message}\n`);
  process.exit(1);
});
