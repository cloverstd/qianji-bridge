import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  chmodSync,
} from "node:fs";
import { join } from "node:path";
import { SqlStore } from "./sql-store.js";
export { emptySnapshot, type Session } from "./sql-store.js";
export class Store extends SqlStore {
  declare db: DatabaseSync;
  constructor(directory: string, secret?: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const keyfile = join(directory, ".key");
    if (secret && !/^[a-f\d]{64}$/i.test(secret))
      throw new Error("SESSION_KEY 必须为 64 位十六进制字符串");
    if (!secret && !existsSync(keyfile))
      writeFileSync(keyfile, randomBytes(32), { mode: 0o600, flag: "wx" });
    const key = secret ? Buffer.from(secret, "hex") : readFileSync(keyfile);
    const db = new DatabaseSync(join(directory, "qianji.db"));
    chmodSync(join(directory, "qianji.db"), 0o600);
    db.exec("PRAGMA journal_mode=WAL");
    super(db, key);
  }
  close() {
    this.db.close();
  }
}
