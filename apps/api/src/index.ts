import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate, pool } from "./db/pool.js";
import { requeueUnfinished } from "./documents/ingest.js";

async function main() {
  await migrate();
  await requeueUnfinished();
  const server = createApp().listen(config.port, () => {
    console.log(`[api] listening on :${config.port} (AI provider: ${config.aiProvider}, model: ${config.chatModel})`);
  });
  const shutdown = () => {
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error("[api] failed to start:", err.message);
  process.exit(1);
});
