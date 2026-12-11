import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface AuditEntry {
  client_id: string;
  tool: string;
  args: unknown;
  outcome: "ok" | "rejected" | "error";
  error?: string;
  rows?: number;
  duration_ms: number;
}

/** Append-only JSONL audit trail. Never write to stdout: it carries the MCP protocol. */
export class AuditLog {
  constructor(private path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  write(entry: AuditEntry): void {
    try {
      appendFileSync(this.path, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
    } catch (err) {
      console.error("audit log write failed:", err);
    }
  }
}
