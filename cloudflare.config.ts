import { bindings, defineConfig, exports, triggers } from "cf/config";
const name = "qianji-bridge";
export default defineConfig({
  worker: {
    name,
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-06-01",
    compatibilityFlags: ["nodejs_compat"],
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    workersDev: false,
    domains: ["qianji.cloverstd.com"],
    previewUrls: false,
    assets: {
      runWorkerFirst: true,
      notFoundHandling: "single-page-application",
    },
    env: {
      ASSETS: bindings.assets(),
      OAUTH_KV: bindings.kv(),
      LEDGER: bindings.durableObject({ worker: name, exportName: "Ledger" }),
      AUTH_LIMIT: bindings.rateLimit({
        namespace: "1001",
        simple: { limit: 20, period: 60 },
      }),
      OWNER_EMAIL: bindings.secret(),
      SESSION_KEY: bindings.secret(),
      APP_ORIGIN: bindings.secret(),
    },
    exports: { Ledger: exports.durableObject({ storage: "sqlite" }) },
  },
});
