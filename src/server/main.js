import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from './createAppServer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

export const RELOAD_EXIT_CODE = 75;

const MAX_BIND_RETRIES = 10;
const BIND_RETRY_DELAY_MS = 150;
const MIN_RELOAD_INTERVAL_MS = 1000;
const MAX_RELOADS_PER_MINUTE = 6;

export function computeBuildId(rootDir = ROOT_DIR) {
  let sha = 'local';
  try {
    sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || 'local';
  } catch {
    sha = 'local';
  }
  return `${sha}-${Date.now().toString(36)}`;
}

function getLanIpv4Addresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const entries of Object.values(nets)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && entry.family === 'IPv4' && !entry.internal && entry.address) {
        addrs.push(entry.address);
      }
    }
  }
  return addrs;
}

function startWorker() {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '0.0.0.0';
  const buildId = computeBuildId(ROOT_DIR);

  let server;
  let app;
  let reloading = false;
  let shuttingDown = false;
  let bindAttempts = 0;

  const triggerReload = async () => {
    if (reloading || shuttingDown) return;
    reloading = true;
    console.log(`[worker] Publish reload requested (build ${buildId}); draining and restarting...`);
    try {
      await app?.feedbackDispatcher?.waitForIdle?.(2000);
    } catch {
      // ignore drain errors
    }
    const forceTimer = setTimeout(() => {
      server?.closeAllConnections?.();
      process.exit(RELOAD_EXIT_CODE);
    }, 1500);
    forceTimer.unref?.();
    if (server) {
      server.close(() => {
        clearTimeout(forceTimer);
        process.exit(RELOAD_EXIT_CODE);
      });
      server.closeIdleConnections?.();
    } else {
      clearTimeout(forceTimer);
      process.exit(RELOAD_EXIT_CODE);
    }
  };

  app = createAppServer({
    buildId,
    onPublishReload: () => {
      void triggerReload();
    },
  });
  server = app.server;

  server.on('error', (err) => {
    if (err?.code === 'EADDRINUSE' && bindAttempts < MAX_BIND_RETRIES && !shuttingDown) {
      bindAttempts += 1;
      setTimeout(() => {
        if (!shuttingDown) {
          server.listen(PORT, HOST);
        }
      }, BIND_RETRY_DELAY_MS).unref?.();
      return;
    }
    console.error('[worker] Server listen error:', err?.message || err);
    process.exit(1);
  });

  server.on('listening', () => {
    const localHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
    console.log(`Kanji Learner running at http://${localHost}:${PORT} (build ${buildId})`);
    if (HOST === '0.0.0.0' || HOST === '::') {
      for (const ip of getLanIpv4Addresses()) {
        console.log(`iPad / LAN access at http://${ip}:${PORT}`);
      }
      const hostName = os.hostname();
      if (hostName) {
        const bonjour = hostName.endsWith('.local') ? hostName : `${hostName}.local`;
        console.log(`Bonjour / LAN access at http://${bonjour}:${PORT}`);
      }
    }
    console.log(`10->3 Design Prototype Studio at http://${localHost}:${PORT}/prototypes`);
    // Recover any interrupted 'dispatching' items and kick next queued item cleanly
    const recovered = app.feedbackStore.recoverInterruptedDispatching();
    if (recovered > 0) {
      console.log(`[worker] Recovered ${recovered} interrupted feedback dispatch(es).`);
    }
    void app.feedbackDispatcher.kick();
  });

  server.listen(PORT, HOST);

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => {
      server?.closeAllConnections?.();
      process.exit(0);
    }, 1000);
    forceTimer.unref?.();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function startSupervisor() {
  let child = null;
  let shuttingDown = false;
  let lastReloadAt = 0;
  let recentReloadTimestamps = [];
  let killEscalationTimer = null;

  const isChildAlive = (proc) =>
    Boolean(proc && proc.exitCode === null && proc.signalCode === null);

  const launch = () => {
    child = spawn(process.execPath, [__filename], {
      cwd: ROOT_DIR,
      env: { ...process.env, KANJI_WORKER_MODE: '1' },
      stdio: 'inherit',
    });

    child.on('error', (err) => {
      console.error('[supervisor] Failed to spawn worker:', err?.message || err);
      process.exit(1);
    });

    child.on('exit', (code, signal) => {
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = null;
      }
      child = null;
      if (shuttingDown) {
        process.exit(0);
        return;
      }
      if (code === RELOAD_EXIT_CODE) {
        const now = Date.now();
        recentReloadTimestamps = recentReloadTimestamps.filter((ts) => now - ts < 60_000);
        if (recentReloadTimestamps.length >= MAX_RELOADS_PER_MINUTE) {
          console.error('[supervisor] Reload circuit-breaker tripped (>6 reloads/min); stopping.');
          process.exit(1);
          return;
        }
        recentReloadTimestamps.push(now);
        const waitMs = Math.max(0, MIN_RELOAD_INTERVAL_MS - (now - lastReloadAt));
        lastReloadAt = now + waitMs;
        console.log('[supervisor] Published update detected — reloading Kanji Learner server...');
        if (waitMs > 0) {
          setTimeout(() => {
            if (!shuttingDown) launch();
          }, waitMs);
        } else {
          launch();
        }
        return;
      }
      if (signal) {
        process.exit(0);
        return;
      }
      process.exit(code ?? 0);
    });
  };

  const handleStop = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (isChildAlive(child)) {
      try {
        child.kill(signal);
      } catch {
        process.exit(0);
        return;
      }
      killEscalationTimer = setTimeout(() => {
        if (isChildAlive(child)) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        process.exit(0);
      }, 2000);
      killEscalationTimer.unref?.();
    } else {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => handleStop('SIGINT'));
  process.on('SIGTERM', () => handleStop('SIGTERM'));

  launch();
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  if (process.env.KANJI_WORKER_MODE === '1' || process.env.KANJI_NO_SUPERVISOR === '1') {
    startWorker();
  } else {
    startSupervisor();
  }
}
