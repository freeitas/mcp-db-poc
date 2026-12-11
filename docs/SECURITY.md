# Security write-up and threat model

Principle: **the database enforces, the server helps.** Every rule that matters holds even if the
MCP server is bypassed or buggy. The server adds clear errors, limits, masking and an audit trail.

## Layers

| # | Layer | Where | Stops |
|---|-------|-------|-------|
| 1 | Dedicated `agent_reader` role, `CONNECTION LIMIT 5`, own pool (max 2) | DB + `src/db.ts` | Agent starving the app's connections |
| 2 | Grants: `SELECT` only, allowlisted tables, column grants | `db/init/03-agent-reader.sql` | Writes, DDL, sensitive tables (`api_keys`, `app_users`), `client_contacts.phone` |
| 3 | Row-level security on `app.client_id` | same | Reading another client's rows |
| 4 | `set_config`, `pg_sleep`, backend-kill revoked from `PUBLIC` | same | Switching tenant inside a query, sleeping, killing sessions |
| 5 | `BEGIN READ ONLY` + role default read-only | `src/db.ts` + role | Writes, even if a grant is added by mistake |
| 6 | `DECLARE CURSOR` over the extended protocol | `src/db.ts` | Stacked statements, data-modifying `WITH` |
| 7 | `statement_timeout` (5s), row cap (100 + `next_offset`), max offset | `src/db.ts`, config | Heavy queries, huge result sets |
| 8 | SQL guard: single `SELECT`/`WITH`, keyword and function denylist | `src/guard.ts` | Fast, readable rejections before hitting the DB |
| 9 | Email masking on every string value | `src/policy.ts` | Casual PII exposure (best effort, see below) |
| 10 | Named queries with validated params | `src/policy.ts` | Free-form SQL for common questions |
| 11 | Rate limit (30/min) and JSONL audit of every call | `src/rate-limit.ts`, `src/audit.ts` | Runaway agent loops; gives a trail for review |
| 12 | Results tagged as untrusted data | `src/server.ts` | Prompt injection stored in rows (canary: `sites.id = 11`) |

## Allowlist vs denylist

Allowlist (GRANTs). A new table is invisible to the agent until someone grants it. More upkeep,
but safe by default. That fits client data, where a missed denylist entry is a data leak.

## Threats and residual risk

| Threat | Mitigation | Residual risk |
|--------|-----------|---------------|
| Agent writes or drops data | Layers 2, 5, 6, 8 | None found. Tested at the DB with the server bypassed |
| Agent reads another client's data | Layers 3, 4 | The tenant comes from `MCP_CLIENT_ID`, which whoever runs the server sets. Production needs it from an authenticated token (see crux-api) |
| Agent reads secrets or PII | Layers 2, 9 | Masking is app-level and can be beaten with string tricks (e.g. `replace(email,'@','#')`). Anything truly sensitive must be withheld by grant, like `phone` |
| Expensive query hurts prod | Layers 1, 7 | Still the same instance. Production should use a read replica |
| Prompt injection in data | Layer 12, read-only tools | The model can still be misled in its answer. It cannot act on it, since no tool writes |
| Metadata discovery | `pg_catalog` is readable by `PUBLIC` | Table and column names in the catalog are visible; data is not |
| Views bypass RLS | No views granted | Any future view needs `security_invoker = true` |
| Agent changes its own settings | `SET` blocked by the guard and by DECLARE | Grants (layer 2) still hold if read-only is turned off; tested |
