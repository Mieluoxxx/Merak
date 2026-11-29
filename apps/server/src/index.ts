import { serve } from "@hono/node-server";
import { createServerApp } from "./app.js";
import { ensureDatabaseReady, sqlite } from "./db/client.js";
import { env } from "./env.js";

ensureDatabaseReady();
const { app, nodeWs, services } = createServerApp();
services.backups.startScheduler();

const server = serve(
  {
    fetch: app.fetch,
    hostname: env.HOST,
    port: env.PORT,
  },
  (info) => {
    console.log(
      `[merak:server] listening on http://${env.HOST}:${info.port} (${env.NODE_ENV})`,
    );
    if (env.SERVE_STATIC && env.STATIC_DIR) {
      console.log(`[merak:server] serving static web UI from ${env.STATIC_DIR}`);
    }
    if (env.BACKUP_ENABLED) {
      console.log(
        `[merak:backup] automatic backups enabled (every ${env.BACKUP_INTERVAL_HOURS}h, keep ${env.BACKUP_RETENTION_COUNT}) -> ${env.BACKUP_DIR}`,
      );
    }
  },
);

nodeWs?.injectWebSocket(server);

type ConnectionClosable = {
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
};

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[merak:server] received ${signal}, shutting down...`);
  services.backups.stopScheduler();

  const closable = server as unknown as ConnectionClosable;

  const forceExitTimer = setTimeout(() => {
    closable.closeAllConnections?.();
    console.error("[merak:server] forced exit after shutdown timeout");
    process.exit(1);
  }, 5000);
  forceExitTimer.unref();

  server.close(() => {
    try {
      sqlite.pragma("wal_checkpoint(TRUNCATE)");
      sqlite.close();
    } catch (err) {
      console.error("[merak:server] error closing sqlite:", err);
    }
    clearTimeout(forceExitTimer);
    process.exit(0);
  });
  closable.closeIdleConnections?.();
  // Terminate lingering WebSocket / keep-alive connections promptly after drain grace window.
  const drainTimer = setTimeout(() => {
    closable.closeAllConnections?.();
  }, 500);
  drainTimer.unref();
}

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
