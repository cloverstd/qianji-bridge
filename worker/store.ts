import { SqlStore, emptySnapshot, type Session } from "../server/sql-store";
import type { Snapshot } from "../shared/types";
export class WorkerStore extends SqlStore {
  constructor(
    readonly storage: DurableObjectStorage,
    secret: string,
  ) {
    if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error("Invalid SESSION_KEY");
    const sql = storage.sql;
    super(
      {
        exec: (text) => sql.exec(text),
        prepare: (text) => ({
          get: (...args) => sql.exec(text, ...args).toArray()[0],
          run: (...args) => sql.exec(text, ...args),
          all: (...args) => sql.exec(text, ...args).toArray(),
        }),
      },
      Buffer.from(secret, "hex"),
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS bills(uid TEXT, position INTEGER, value TEXT, PRIMARY KEY(uid,position)); CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, digest TEXT UNIQUE, uid TEXT, name TEXT, kind TEXT, writable INTEGER, created INTEGER); CREATE TABLE IF NOT EXISTS exchanges(digest TEXT PRIMARY KEY,expires INTEGER)",
    );
  }
  saveScheduledAccount(account: Session) {
    this.storage.sql.exec(
      "INSERT OR REPLACE INTO integrations VALUES ('cron',?)",
      this.encrypt(account),
    );
  }

  scheduledAccount(email: string): Session | undefined {
    const owner = email?.trim().toLowerCase();
    if (!owner) return;
    const sql = this.storage.sql;
    // Upgrade existing installations using the newest active login or MCP credential.
    const credentials = sql.exec<{ source: string; value: string }>(
      `SELECT name AS source, value FROM integrations WHERE name='cron'
       UNION ALL SELECT 'session', value FROM (SELECT value FROM sessions WHERE expires>? ORDER BY expires DESC)
       UNION ALL SELECT name, value FROM integrations WHERE name='mcp'`,
      Date.now(),
    );
    for (const row of credentials) {
      const account: Session = this.decrypt(row.value);
      if (
        !account.demo &&
        !account.uid.startsWith("__") &&
        account.token &&
        account.user.email?.toLowerCase() === owner
      ) {
        if (row.source !== "cron") this.saveScheduledAccount(account);
        return account;
      }
    }
  }

  override snapshot(uid: string): Snapshot {
    const sql = this.storage.sql,
      meta = sql
        .exec<{ value: string }>("SELECT value FROM snapshots WHERE uid=?", uid)
        .toArray()[0];
    if (!meta) return emptySnapshot();
    const bills = Array.from(
      sql.exec<{ value: string }>(
        "SELECT value FROM bills WHERE uid=? ORDER BY position",
        uid,
      ),
      (r) => JSON.parse(r.value),
    );
    return { ...JSON.parse(meta.value), bills };
  }
  override save(uid: string, value: Snapshot) {
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        "INSERT OR REPLACE INTO snapshots VALUES(?,?)",
        uid,
        JSON.stringify({ ...value, bills: [] }),
      );
      this.storage.sql.exec("DELETE FROM bills WHERE uid=?", uid);
      value.bills.forEach((bill, i) =>
        this.storage.sql.exec(
          "INSERT INTO bills VALUES(?,?,?)",
          uid,
          i,
          JSON.stringify(bill),
        ),
      );
    });
  }
  override disconnectMcp(uid: string) {
    this.storage.transactionSync(() => {
      super.disconnectMcp(uid);
      this.storage.sql.exec("DELETE FROM grants WHERE uid=?", uid);
    });
  }
}
