// Part 3 catalog: masking rules and named (pre-approved) queries.
// The table/column allowlist itself lives in the database as GRANTs (db/init/03-agent-reader.sql),
// so there is one source of truth and the app cannot drift from it.

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/** Mask emails anywhere in a value, so aliasing the column (SELECT email AS e) doesn't leak it. */
export function maskValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return value.replace(EMAIL, (_m, first: string, domain: string) => `${first}***@${domain}`);
}

export function maskRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, maskValue(v)])));
}

export interface NamedQuery {
  description: string;
  params: { name: string; description: string; pattern: RegExp }[];
  sql: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const NAMED_QUERIES: Record<string, NamedQuery> = {
  daily_p75: {
    description: "Daily p75 and sample count for one metric and device, over a date range.",
    params: [
      { name: "metric", description: "LCP, INP or CLS", pattern: /^(LCP|INP|CLS)$/ },
      { name: "device", description: "desktop or mobile", pattern: /^(desktop|mobile)$/ },
      { name: "from", description: "start date, YYYY-MM-DD", pattern: DATE },
      { name: "to", description: "end date, YYYY-MM-DD", pattern: DATE },
    ],
    sql: `SELECT date, count(*) AS samples,
                 percentile_cont(0.75) WITHIN GROUP (ORDER BY value) AS p75
          FROM rum_metrics
          WHERE metric = $1 AND device = $2 AND date BETWEEN $3::date AND $4::date
          GROUP BY date ORDER BY date`,
  },
  spike_days: {
    description: "Days where a site's daily p75 is at least 1.5x its median daily p75 in the range.",
    params: [
      { name: "metric", description: "LCP, INP or CLS", pattern: /^(LCP|INP|CLS)$/ },
      { name: "from", description: "start date, YYYY-MM-DD", pattern: DATE },
      { name: "to", description: "end date, YYYY-MM-DD", pattern: DATE },
    ],
    sql: `WITH daily AS (
            SELECT site_id, device, date,
                   percentile_cont(0.75) WITHIN GROUP (ORDER BY value) AS p75
            FROM rum_metrics
            WHERE metric = $1 AND date BETWEEN $2::date AND $3::date
            GROUP BY site_id, device, date
          ), baseline AS (
            SELECT site_id, device, percentile_cont(0.5) WITHIN GROUP (ORDER BY p75) AS median_p75
            FROM daily GROUP BY site_id, device
          )
          SELECT d.site_id, s.origin, d.device, d.date, round(d.p75::numeric) AS p75,
                 round(b.median_p75::numeric) AS median_p75
          FROM daily d
          JOIN baseline b USING (site_id, device)
          JOIN sites s ON s.id = d.site_id
          WHERE d.p75 >= 1.5 * b.median_p75
          ORDER BY d.p75 / b.median_p75 DESC`,
  },
};
