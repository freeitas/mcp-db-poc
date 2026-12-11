#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { Runner } from "./db.js";
import { AuditLog } from "./audit.js";
import { RateLimiter } from "./rate-limit.js";
import { createServer } from "./server.js";

const config = loadConfig();
const runner = new Runner(config.databaseUrl);
const server = createServer({
  config,
  runner,
  audit: new AuditLog(config.auditLog),
  limiter: new RateLimiter(config.rateLimitPerMin),
});

await server.connect(new StdioServerTransport());
console.error(`agent-db-poc ready (client ${config.clientId}, ${config.rowLimit} rows/page)`);

const shutdown = () => runner.end().finally(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
