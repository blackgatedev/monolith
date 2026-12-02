import { startAiSweeper, stopAiSweeper } from './ai.ts';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { closeAll, startHeartbeat } from './hub.ts';
import { startMaintenance, stopMaintenance } from './ops.ts';

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Monolith server needs Node >= 22.13 (node:sqlite); found ${process.version}`);
  process.exit(1);
}

const app = await buildApp();
startHeartbeat(30_000);
startAiSweeper();
startMaintenance(app.log);

await app.listen({ port: config.port, host: config.host });
app.log.info({ dataDir: config.dataDir, publicUrl: config.publicUrl, version: config.version }, 'monolith server ready');

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    app.log.error('forced exit after timeout');
    process.exit(1);
  }, 10_000);
  force.unref();
  try {
    stopMaintenance();
    stopAiSweeper();
    closeAll();
    await app.close();
    db.exec('PRAGMA optimize');
    db.close();
  } catch (e) {
    app.log.error({ err: e }, 'error during shutdown');
  }
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => app.log.error({ err: e }, 'unhandled rejection'));
