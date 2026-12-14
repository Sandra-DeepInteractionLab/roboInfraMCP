import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";

// RUA's request ID is also the durable run ID. Reserve it before the first
// network write, including across concurrent processes sharing this directory.
export function openJournal(config: Config) {
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(config.directory, "runs.sqlite"));
  db.exec(`
    PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS runs (
      target TEXT NOT NULL, run_id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
      instance TEXT NOT NULL, pending INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON runs(target) WHERE pending = 1;
  `);
  const key = JSON.stringify([config.origin, config.controller, config.arm]);
  const find = db.prepare("SELECT run_id FROM runs WHERE target=? AND pending=1");
  const latest = db.prepare("SELECT run_id FROM runs WHERE target=? ORDER BY rowid DESC LIMIT 1");
  const insert = db.prepare("INSERT OR IGNORE INTO runs VALUES (?,?,?,?,1)");
  const owner = db.prepare("SELECT instance FROM runs WHERE target=? AND run_id=?");
  const finish = db.prepare("UPDATE runs SET pending=0 WHERE target=? AND run_id=?");
  return {
    pending: () => find.get(key)?.run_id as string | undefined,
    latest: () => latest.get(key)?.run_id as string | undefined,
    reserve: (id: string, request: string, instance: string) =>
      insert.run(key, id, request, instance).changes === 1,
    instance: (id: string) => owner.get(key, id)?.instance as string | undefined,
    finish: (id: string) => finish.run(key, id),
    close: () => db.close(),
  };
}
