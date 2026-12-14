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
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS runs (
      target TEXT NOT NULL, run_id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
      instance TEXT NOT NULL, pending INTEGER NOT NULL, dispatched INTEGER NOT NULL DEFAULT 1
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON runs(target) WHERE pending = 1;
  `);
  // Legacy pending rows may already have moved the arm. Never withdraw them.
  if (!db.prepare("PRAGMA table_info(runs)").all().some(row => row.name === "dispatched")) {
    db.exec("ALTER TABLE runs ADD COLUMN dispatched INTEGER NOT NULL DEFAULT 1");
  }
  db.exec("COMMIT");
  const key = JSON.stringify([config.origin, config.controller, config.arm]);
  const find = db.prepare("SELECT run_id FROM runs WHERE target=? AND pending=1");
  const latest = db.prepare("SELECT run_id FROM runs WHERE target=? AND dispatched=1 ORDER BY rowid DESC LIMIT 1");
  const insert = db.prepare("INSERT OR IGNORE INTO runs VALUES (?,?,?,?,1,0)");
  const claim = db.prepare("UPDATE runs SET dispatched=1 WHERE target=? AND run_id=? AND pending=1 AND dispatched=0");
  const withdraw = db.prepare("DELETE FROM runs WHERE target=? AND run_id=? AND dispatched=0");
  const discardClaim = db.prepare("DELETE FROM runs WHERE target=? AND run_id=? AND pending=1 AND dispatched=1");
  const owner = db.prepare("SELECT instance FROM runs WHERE target=? AND run_id=?");
  const finish = db.prepare("UPDATE runs SET pending=0 WHERE target=? AND run_id=?");
  return {
    pending: () => find.get(key)?.run_id as string | undefined,
    latest: () => latest.get(key)?.run_id as string | undefined,
    reserve: (id: string, request: string, instance: string) =>
      insert.run(key, id, request, instance).changes === 1,
    // These competing atomic writes decide whether the submission crossed
    // the dispatch boundary, even if another process requests a stop.
    dispatch(id: string, stillValid: () => boolean) {
      if (claim.run(key, id).changes !== 1) return false;
      // SQLite can wait for a writer. Only the caller that just won the claim
      // can discard it, and only before it returns permission to send.
      if (stillValid()) return true;
      discardClaim.run(key, id);
      return false;
    },
    withdraw: (id: string) => withdraw.run(key, id).changes === 1,
    instance: (id: string) => owner.get(key, id)?.instance as string | undefined,
    finish: (id: string) => finish.run(key, id),
    close: () => db.close(),
  };
}
