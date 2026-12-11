import pg from "pg";

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  hasMore: boolean;
  nextOffset: number | null;
}

export interface RunOptions {
  clientId: string;
  limit: number;
  offset: number;
  timeoutMs: number;
  params?: unknown[];
}

/**
 * Query lifecycle (mirrors the course design):
 *   BEGIN READ ONLY -> SET LOCAL statement_timeout + app.client_id (RLS tenant)
 *   -> DECLARE cursor -> MOVE offset -> FETCH limit+1 -> COMMIT -> DISCARD ALL.
 * DECLARE uses the extended protocol, so Postgres itself rejects a second statement,
 * and DECLARE only accepts a query (no data-modifying WITH).
 */
export class Runner {
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    // Own small pool: the agent can never starve the app's connections.
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 10_000 });
  }

  async run(sql: string, o: RunOptions): Promise<QueryResult> {
    if (!/^(\d+|\*)$/.test(o.clientId)) throw new Error("invalid client id");
    const ints = [o.limit, o.offset, o.timeoutMs];
    if (!ints.every((n) => Number.isInteger(n) && n >= 0)) throw new Error("invalid limits");

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query(`SET LOCAL statement_timeout = ${o.timeoutMs}`);
      await client.query(`SET LOCAL app.client_id = '${o.clientId}'`);
      await client.query({ text: `DECLARE agent_cur NO SCROLL CURSOR FOR ${sql}`, values: o.params ?? [], queryMode: "extended" } as pg.QueryConfig);
      if (o.offset > 0) await client.query(`MOVE FORWARD ${o.offset} IN agent_cur`);
      const res = await client.query(`FETCH FORWARD ${o.limit + 1} FROM agent_cur`);
      await client.query("COMMIT");
      const hasMore = res.rows.length > o.limit;
      return {
        columns: res.fields.map((f) => f.name),
        rows: res.rows.slice(0, o.limit),
        hasMore,
        nextOffset: hasMore ? o.offset + o.limit : null,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      await client.query("DISCARD ALL").catch(() => {});
      client.release();
    }
  }

  end(): Promise<void> {
    return this.pool.end();
  }
}
