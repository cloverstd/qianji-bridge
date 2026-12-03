import type { Ledger } from "./index";
export interface Env {
  APP_ORIGIN: string;
  OWNER_EMAIL: string;
  SESSION_KEY: string;
  ASSETS: Fetcher;
  OAUTH_KV: KVNamespace;
  LEDGER: DurableObjectNamespace<Ledger>;
  AUTH_LIMIT: RateLimit;
}
