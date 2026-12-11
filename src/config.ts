import { fileURLToPath } from "node:url";

export interface Config {
  databaseUrl: string;
  /** Tenant this server instance acts for: a client id, or "*" for the internal team. */
  clientId: string;
  rowLimit: number;
  maxOffset: number;
  statementTimeoutMs: number;
  rateLimitPerMin: number;
  auditLog: string;
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env = process.env): Config {
  const clientId = env.MCP_CLIENT_ID ?? "";
  if (!/^(\d+|\*)$/.test(clientId)) {
    throw new Error('MCP_CLIENT_ID is required: a numeric client id, or "*" for the internal team');
  }
  return {
    databaseUrl: env.DATABASE_URL ?? "postgres://agent_reader:agent_reader_dev@localhost:54329/poc",
    clientId,
    rowLimit: int(env, "ROW_LIMIT", 100),
    maxOffset: int(env, "MAX_OFFSET", 10_000),
    statementTimeoutMs: int(env, "STATEMENT_TIMEOUT_MS", 5_000),
    rateLimitPerMin: int(env, "RATE_LIMIT_PER_MIN", 30),
    auditLog: env.AUDIT_LOG ?? fileURLToPath(new URL("../logs/audit.jsonl", import.meta.url)),
  };
}
