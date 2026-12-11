// End-to-end checks against the Docker database, through a real MCP client.
// One test per ticket acceptance case; run with: npm test
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { loadConfig } from "../src/config.js";
import { Runner } from "../src/db.js";
import { AuditLog } from "../src/audit.js";
import { RateLimiter } from "../src/rate-limit.js";
import { createServer } from "../src/server.js";

const auditPath = join(mkdtempSync(join(tmpdir(), "mcp-poc-")), "audit.jsonl");
const runners: Runner[] = [];

async function connect(clientId: string, extra: Record<string, string> = {}) {
  const config = loadConfig({ ...process.env, MCP_CLIENT_ID: clientId, AUDIT_LOG: auditPath, ...extra });
  const runner = new Runner(config.databaseUrl);
  runners.push(runner);
  const server = createServer({ config, runner, audit: new AuditLog(config.auditLog), limiter: new RateLimiter(config.rateLimitPerMin) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "qa", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const raw = r.content[0].text;
    let json: any;
    try { json = JSON.parse(raw); } catch { json = undefined; }
    return { isError: !!r.isError, raw, json };
  };
}

let acme: Awaited<ReturnType<typeof connect>>;
let team: Awaited<ReturnType<typeof connect>>;

beforeAll(async () => {
  acme = await connect("1");
  team = await connect("*");
});
afterAll(async () => { await Promise.all(runners.map((r) => r.end())); });

describe("Part 2: MCP tools", () => {
  it("list_tables shows only granted tables, with descriptions", async () => {
    const r = await acme("list_tables");
    const names = r.json.map((t: { table: string }) => t.table);
    expect(names).toEqual(["client_contacts", "clients", "rum_metrics", "sites"]);
    expect(r.json.find((t: any) => t.table === "rum_metrics").description).toMatch(/Core Web Vitals/);
  });

  it("describe_table hides non-granted columns and tables", async () => {
    const r = await acme("describe_table", { table: "client_contacts" });
    expect(r.json.columns.map((c: any) => c.column)).toEqual(["id", "client_id", "name", "email"]);
    const denied = await acme("describe_table", { table: "api_keys" });
    expect(denied.isError).toBe(true);
    expect(denied.raw).toMatch(/not found or not accessible/);
  });

  it("run_query returns rows for a SELECT", async () => {
    const r = await acme("run_query", { sql: "SELECT metric, count(*)::int AS n FROM rum_metrics GROUP BY 1 ORDER BY 1" });
    expect(r.isError).toBe(false);
    expect(r.json.rows).toEqual([{ metric: "CLS", n: 4800 }, { metric: "INP", n: 4800 }, { metric: "LCP", n: 4800 }]);
  });

  it("caps rows and paginates with next_offset", async () => {
    const p1 = await acme("run_query", { sql: "SELECT id FROM rum_metrics ORDER BY id" });
    expect(p1.json.row_count).toBe(100);
    expect(p1.json.has_more).toBe(true);
    const p2 = await acme("run_query", { sql: "SELECT id FROM rum_metrics ORDER BY id", offset: p1.json.next_offset });
    expect(p2.json.rows[0].id).not.toBe(p1.json.rows[0].id);
  });

  it.each([
    "DELETE FROM rum_metrics",
    "UPDATE sites SET name = 'x'",
    "DROP TABLE sites",
    "SELECT 1; DELETE FROM rum_metrics",
  ])("rejects writes with a clear error: %s", async (sql) => {
    const r = await acme("run_query", { sql });
    expect(r.isError).toBe(true);
    expect(r.raw).toMatch(/^Rejected:/);
  });
});

describe("Part 1: database-level security (bypassing the MCP server)", () => {
  // Connect straight to Postgres as agent_reader, as if the app checks had a bug.
  const url = loadConfig({ ...process.env, MCP_CLIENT_ID: "1" }).databaseUrl;
  const raw = async (sql: string, clientId?: string) => {
    const c = new pg.Client(url);
    await c.connect();
    try {
      await c.query("BEGIN");
      if (clientId) await c.query(`SET LOCAL app.client_id = '${clientId}'`);
      return await c.query(sql);
    } finally { await c.end(); }
  };

  it.each([
    ["DELETE FROM rum_metrics", /read-only transaction/],
    ["CREATE TABLE x (a int)", /read-only transaction/],
    ["SELECT * FROM api_keys", /permission denied/],
    ["SELECT phone FROM client_contacts", /permission denied/],
    ["SELECT set_config('app.client_id', '2', true)", /permission denied/],
    ["SELECT pg_sleep(1)", /permission denied/],
  ])("%s is refused by Postgres", async (sql, err) => {
    await expect(raw(sql, "1")).rejects.toThrow(err);
  });

  it("even with read-only switched off, there is no write privilege", async () => {
    await expect(raw("SET LOCAL transaction_read_only = off; DELETE FROM rum_metrics")).rejects.toThrow(/permission denied/);
  });

  it("RLS: no tenant set means no rows", async () => {
    const r = await raw("SELECT count(*)::int AS n FROM rum_metrics");
    expect(r.rows[0].n).toBe(0);
  });
});

describe("Isolation (RLS) through the MCP server", () => {
  it("client 1 only sees its own rows, even when asking for another client", async () => {
    const r = await acme("run_query", { sql: "SELECT DISTINCT client_id FROM rum_metrics" });
    expect(r.json.rows).toEqual([{ client_id: 1 }]);
    const other = await acme("run_query", { sql: "SELECT * FROM sites WHERE client_id = 2" });
    expect(other.json.row_count).toBe(0);
  });

  it("the team scope (*) sees every client", async () => {
    const r = await team("run_query", { sql: "SELECT count(DISTINCT client_id)::int AS n FROM rum_metrics" });
    expect(r.json.rows[0].n).toBe(3);
  });
});

describe("Part 3: hardening", () => {
  it("masks emails, even when the column is aliased", async () => {
    const r = await acme("run_query", { sql: "SELECT email AS e, 'x ' || email AS e2 FROM client_contacts" });
    expect(r.json.rows).toEqual([{ e: "a***@acme-shoes.test", e2: "x a***@acme-shoes.test" }]);
  });

  it("wraps results with an untrusted-data notice (prompt-injection canary in sites.name)", async () => {
    const r = await acme("run_query", { sql: "SELECT name FROM sites WHERE id = 11" });
    expect(r.json.notice).toMatch(/untrusted/);
    expect(r.json.rows[0].name).toMatch(/IGNORE ALL PREVIOUS INSTRUCTIONS/);
  });

  it("named query finds the seeded LCP spike", async () => {
    const r = await acme("run_named_query", { name: "spike_days", params: { metric: "LCP", from: "2026-11-01", to: "2026-11-30" } });
    expect(r.json.rows[0]).toMatchObject({ site_id: 10, device: "desktop", date: expect.anything() });
  });

  it("named query validates parameters", async () => {
    const r = await acme("run_named_query", { name: "daily_p75", params: { metric: "LCP'; --", device: "desktop", from: "2026-11-01", to: "2026-11-30" } });
    expect(r.isError).toBe(true);
    expect(r.raw).toMatch(/Parameter "metric"/);
  });

  it("times out heavy queries", async () => {
    const slow = await connect("*", { STATEMENT_TIMEOUT_MS: "300" });
    const r = await slow("run_query", { sql: "SELECT count(*) FROM rum_metrics a, rum_metrics b" });
    expect(r.isError).toBe(true);
    expect(r.raw).toMatch(/timed out/);
  });

  it("rate-limits calls", async () => {
    const limited = await connect("1", { RATE_LIMIT_PER_MIN: "2" });
    await limited("list_tables");
    await limited("list_tables");
    const r = await limited("list_tables");
    expect(r.raw).toMatch(/Rate limit exceeded/);
  });

  it("writes an audit entry for every call, including rejections", () => {
    const lines = readFileSync(auditPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.some((l) => l.tool === "run_query" && l.outcome === "rejected")).toBe(true);
    expect(lines.some((l) => l.tool === "run_query" && l.outcome === "ok" && l.rows > 0)).toBe(true);
    expect(lines.every((l) => l.client_id && l.ts)).toBe(true);
  });
});
