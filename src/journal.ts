import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
  db.exec("COMMIT; PRAGMA busy_timeout=10;");
  const key = JSON.stringify([config.origin, config.controller, config.arm]);
  // Stop must be able to invalidate preflight in every process even while
  // SQLite has a writer. Rename publishes a complete, unique token atomically.
  const marker = join(config.directory, "interrupt-" + createHash("sha256").update(key).digest("hex") + ".token");
  function generation() {
    try { return readFileSync(marker, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }
  function interrupt() {
    const token = randomUUID();
    const temp = marker + "." + token;
    try {
      writeFileSync(temp, token, { flag: "wx", mode: 0o600 });
      try { renameSync(temp, marker); }
      catch (error) { unlinkSync(temp); throw error; }
      return true;
    } catch {
      // A storage failure must never suppress a verified stop.
      return false;
    }
  }
  const find = db.prepare("SELECT run_id FROM runs WHERE target=? AND pending=1");
  const latest = db.prepare("SELECT run_id FROM runs WHERE target=? AND dispatched=1 ORDER BY rowid DESC LIMIT 1");
  const insert = db.prepare("INSERT OR IGNORE INTO runs VALUES (?,?,?,?,1,0)");
  const claim = db.prepare("UPDATE runs SET dispatched=1 WHERE target=? AND run_id=? AND pending=1 AND dispatched=0");
  const dispatched = db.prepare("SELECT dispatched FROM runs WHERE target=? AND run_id=?");
  const remove = db.prepare("DELETE FROM runs WHERE target=? AND run_id=? AND pending=1 AND dispatched=?");
  async function withdraw(id: string, ownUnsentClaim = false) {
    const deadline = performance.now() + 5000;
    for (;;) {
      try { return remove.run(key, id, Number(ownUnsentClaim)).changes === 1; }
      catch (error) {
        // SQLITE_BUSY. Yield to controls and other clients between attempts.
        if ((error as { errcode?: number }).errcode !== 5 || performance.now() >= deadline) throw error;
        await sleep(50);
      }
    }
  }
  const owner = db.prepare("SELECT instance FROM runs WHERE target=? AND run_id=?");
  const finish = db.prepare("UPDATE runs SET pending=0 WHERE target=? AND run_id=?");
  return {
    pending: () => find.get(key)?.run_id as string | undefined,
    latest: () => latest.get(key)?.run_id as string | undefined,
    interrupt, generation,
    async cancelUnsent(id: string) {
      if (dispatched.get(key, id)?.dispatched === 1) return false;
      // The owner may have concurrently withdrawn or claimed this row.
      return await withdraw(id) || !dispatched.get(key, id);
    },
    reserve(id: string, request: string, instance: string) {
      if (!insert.run(key, id, request, instance).changes) return;
      // Only the original admitting caller can undo its own claim when
      // the final synchronous check fails before transport starts.
      let claimed = false;
      return {
        claim() { claimed = claim.run(key, id).changes === 1; return claimed; },
        withdrawUnsent: () => withdraw(id, claimed),
      };
    },
    instance: (id: string) => owner.get(key, id)?.instance as string | undefined,
    finish: (id: string) => finish.run(key, id),
    close: () => db.close(),
  };
}
