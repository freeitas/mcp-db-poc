// Application-level SQL check. This is a fast, friendly first line of defense with clear
// errors for the agent. The real guarantees are in the database (see db/init/03-agent-reader.sql)
// and in how the runner executes the query (read-only transaction, cursor, extended protocol).

export class GuardError extends Error {}

const MAX_SQL_LENGTH = 10_000;

const FORBIDDEN_KEYWORDS = [
  "insert", "update", "delete", "merge", "upsert", "drop", "alter", "create", "grant", "revoke",
  "truncate", "copy", "call", "set", "reset", "lock", "vacuum", "analyze", "cluster", "reindex",
  "refresh", "prepare", "execute", "declare", "begin", "commit", "rollback", "savepoint",
  "discard", "into", "share",
];

const FORBIDDEN_FUNCTIONS = [
  "set_config", "pg_sleep", "pg_sleep_for", "pg_sleep_until", "pg_read_file", "pg_read_binary_file",
  "pg_ls_dir", "pg_stat_file", "lo_import", "lo_export", "dblink", "dblink_exec",
  "pg_terminate_backend", "pg_cancel_backend", "pg_advisory_lock", "pg_advisory_xact_lock",
  "nextval", "setval", "query_to_xml", "query_to_json",
];

/** Replace comments, string literals and quoted identifiers with blanks so keyword checks only see code. */
export function stripLiterals(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      out += " ";
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") { depth++; i += 2; }
        else if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
      if (depth > 0) throw new GuardError("Unterminated /* comment.");
      out += " ";
    } else if (c === "'" || c === '"') {
      const escapes = c === "'" && /[eE]/.test(sql[i - 1] ?? "") && !/\w/.test(sql[i - 2] ?? "");
      i++;
      let closed = false;
      while (i < sql.length) {
        if (escapes && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === c) {
          if (sql[i + 1] === c) { i += 2; continue; }
          i++; closed = true; break;
        }
        i++;
      }
      if (!closed) throw new GuardError("Unterminated quoted string or identifier.");
      out += c === "'" ? " '' " : ' "x" ';
    } else if (c === "$") {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end === -1) throw new GuardError("Unterminated dollar-quoted string.");
        i = end + tag[0].length;
        out += " '' ";
      } else { out += c; i++; }
    } else { out += c; i++; }
  }
  return out;
}

/** Returns the SQL to run (trailing semicolons removed) or throws GuardError with a clear reason. */
export function validateSelect(sql: string): string {
  if (typeof sql !== "string" || sql.trim() === "") throw new GuardError("Query is empty.");
  if (sql.length > MAX_SQL_LENGTH) throw new GuardError(`Query is longer than ${MAX_SQL_LENGTH} characters.`);

  const trimmed = sql.trim().replace(/;+$/, "").trimEnd();
  const code = stripLiterals(trimmed);
  if (code.includes(";")) throw new GuardError("Only a single statement is allowed (found ';').");

  const first = /^\s*\(*\s*([A-Za-z]+)/.exec(code)?.[1]?.toLowerCase();
  if (first !== "select" && first !== "with") {
    throw new GuardError(`Only SELECT (or WITH ... SELECT) is allowed, got ${first ? first.toUpperCase() : "nothing"}.`);
  }

  const lower = code.toLowerCase();
  for (const kw of FORBIDDEN_KEYWORDS) {
    if (new RegExp(`\\b${kw}\\b`).test(lower)) throw new GuardError(`Keyword ${kw.toUpperCase()} is not allowed in a read-only query.`);
  }
  for (const fn of FORBIDDEN_FUNCTIONS) {
    if (new RegExp(`\\b${fn}\\s*\\(`).test(lower)) throw new GuardError(`Function ${fn}() is not allowed.`);
  }

  return trimmed;
}
