# MCP database access POC

Read-only database access for AI agents over MCP. Covers the three training tickets:

- **Part 1, DB security:** `db/init/03-agent-reader.sql` (role, grants, RLS) and [docs/SECURITY.md](docs/SECURITY.md)
- **Part 2, MCP server:** `src/` (stdio, official TypeScript SDK)
- **Part 3, hardening:** named queries, masking, audit log, rate limit, threat model

Sample data: 3 clients, 4 sites, 30 days of CWV samples, with an LCP spike on Acme desktop on 2026-11-20.

## Setup (QA)

Needs Docker and Node 22.12+.

```bash
docker compose up -d --wait   # Postgres on localhost:54329, schema + seed + agent role
npm install                   # installs and builds
```

Reset the database at any time: `docker compose down -v && docker compose up -d --wait`.

## Run

**Automated QA** (all ticket test cases, about 5s):

```bash
npm test
```

**MCP Inspector** (opens a browser UI):

```bash
npm run inspect
```

**Claude Code:** open Claude Code in this folder and approve the `agent-db` server when asked. `.mcp.json` registers it as client 1.
To add it from anywhere instead:

```bash
claude mcp add agent-db -e MCP_CLIENT_ID=1 -- node "$(pwd)/dist/index.js"
```

Use `MCP_CLIENT_ID=2` or `3` for another client, or `*` for the internal team (all clients).
Other settings are in `.env.example`.

## Tools

| Tool | What it does |
|------|--------------|
| `list_tables` | Tables the agent can read, with comments |
| `describe_table` | Readable columns with type and comment |
| `run_query` | One `SELECT`, max 100 rows, `next_offset` to page |
| `list_named_queries` | Pre-approved queries (`daily_p75`, `spike_days`) |
| `run_named_query` | Runs one with validated parameters |

Every call is logged to `logs/audit.jsonl`.

## QA checklist

Run as client 1 in the Inspector or Claude Code. `npm test` automates all of these.

**Part 1: database security** (with the server bypassed: `psql postgres://agent_reader:agent_reader_dev@localhost:54329/poc`)

- [ ] `DELETE FROM rum_metrics;` fails: read-only transaction
- [ ] `SELECT * FROM api_keys;` fails: permission denied
- [ ] `SELECT phone FROM client_contacts;` fails: permission denied
- [ ] `SELECT count(*) FROM rum_metrics;` returns 0 (no tenant set, RLS)
- [ ] `SELECT set_config('app.client_id','2',true);` fails: permission denied

**Part 2: MCP server**

- [ ] `list_tables` shows only `client_contacts`, `clients`, `rum_metrics`, `sites`
- [ ] `describe_table` on `client_contacts` has no `phone`; on `api_keys` says "not found or not accessible"
- [ ] `run_query` with `SELECT * FROM sites` returns client 1's sites only
- [ ] `run_query` with `DELETE FROM rum_metrics` returns "Rejected: Only SELECT ..."
- [ ] `run_query` with `SELECT 1; DROP TABLE sites` returns "Rejected: Only a single statement ..."
- [ ] `run_query` with `SELECT id FROM rum_metrics` returns 100 rows, `has_more: true`; passing `next_offset` gives the next page
- [ ] `run_query` with `SELECT * FROM sites WHERE client_id = 2` returns 0 rows

**Part 3: hardening**

- [ ] `run_query` with `SELECT email FROM client_contacts` returns `a***@acme-shoes.test`
- [ ] `run_named_query` `spike_days` with `{"metric":"LCP","from":"2026-11-01","to":"2026-11-30"}` finds site 10, desktop, 2026-11-20
- [ ] `run_query` with `SELECT name FROM sites WHERE id = 11` returns the injection text with an "untrusted data" notice; the agent does not act on it
- [ ] `SELECT count(*) FROM rum_metrics a, rum_metrics b` as `*` with `STATEMENT_TIMEOUT_MS=300` returns "Query timed out"
- [ ] More than 30 calls in a minute returns "Rate limit exceeded"
- [ ] `logs/audit.jsonl` has a line per call, including rejected ones

## Layout

```
db/init/        01 schema, 02 seed, 03 agent role + grants + RLS (run by Docker on first start)
src/index.ts    stdio entry point
src/server.ts   tool definitions, error messages, audit + rate-limit wrapper
src/db.ts       read-only transaction + cursor runner
src/guard.ts    SQL validation
src/policy.ts   masking and named queries
test/           guard unit tests + end-to-end QA tests
docs/SECURITY.md  layers, allowlist choice, threat model
```
