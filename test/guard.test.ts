import { describe, expect, it } from "vitest";
import { validateSelect } from "../src/guard.js";
import { RateLimiter } from "../src/rate-limit.js";
import { maskValue } from "../src/policy.js";

describe("validateSelect", () => {
  it.each([
    "SELECT 1",
    "select * from rum_metrics where date = '2026-11-20';",
    "WITH d AS (SELECT 1 AS x) SELECT x FROM d",
    "SELECT 'delete; drop table x' AS s",
    "SELECT 1 -- delete everything",
    "SELECT * FROM sites ORDER BY id FETCH FIRST 5 ROWS ONLY",
    "SELECT $$ insert $$ AS s",
    "(SELECT 1) UNION (SELECT 2)",
  ])("allows %s", (sql) => {
    expect(() => validateSelect(sql)).not.toThrow();
  });

  it.each([
    ["DELETE FROM rum_metrics", /Only SELECT/],
    ["SELECT 1; DELETE FROM rum_metrics", /single statement/],
    ["SELECT 1; -- sneaky\nDROP TABLE sites", /single statement/],
    ["WITH x AS (DELETE FROM sites RETURNING *) SELECT * FROM x", /DELETE/],
    ["SELECT * INTO new_table FROM sites", /INTO/],
    ["SELECT * FROM sites FOR UPDATE", /UPDATE/],
    ["SELECT set_config('app.client_id', '2', true)", /set_config/],
    ["SELECT pg_sleep(60)", /pg_sleep/],
    ["SELECT 'unterminated", /Unterminated/],
    ["", /empty/],
  ])("rejects %s", (sql, reason) => {
    expect(() => validateSelect(sql)).toThrow(reason);
  });
});

describe("RateLimiter", () => {
  it("allows N calls per minute, then asks to wait", () => {
    let t = 0;
    const rl = new RateLimiter(2, () => t);
    expect(rl.take()).toBe(0);
    expect(rl.take()).toBe(0);
    expect(rl.take()).toBeGreaterThan(0);
    t = 60_001;
    expect(rl.take()).toBe(0);
  });
});

describe("maskValue", () => {
  it("masks emails inside any string", () => {
    expect(maskValue("contact: ana@acme-shoes.test")).toBe("contact: a***@acme-shoes.test");
    expect(maskValue(42)).toBe(42);
  });
});
