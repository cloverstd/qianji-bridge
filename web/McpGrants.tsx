import { useState } from "react";
import { api, useRemote } from "./api";
import { Field, Notice } from "./ui";
export function McpGrants() {
  const [version, refresh] = useState(0),
    [key, setKey] = useState(""),
    [name, setName] = useState(""),
    [write, setWrite] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const remote = useRemote<
    { id: string; name: string; kind: string; writable: number }[]
  >("/settings/grants", version);
  async function change(id?: string) {
    setBusy(true);
    setKey("");
    setError("");
    try {
      if (id) await api("/settings/grants/revoke", { id });
      else {
        const result = await api("/settings/grants", { name, writable: write });
        setKey(result.token);
        setName("");
        setWrite(false);
      }
      refresh((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grants-section">
      <div className="subsection-header">
        <h3>客户端授权</h3>
      </div>
      {(error || remote.error) && (
        <Notice kind="error">{error || remote.error}</Notice>
      )}
      {remote.data && remote.data.length > 0 && (
        <div className="grants-list">
          {remote.data.map((g) => (
            <div className="grant-row" key={g.id}>
              <div className="grant-meta">
                <strong>{g.name}</strong>
                <span className="status-pill neutral">{g.kind}</span>
                <span className={"status-pill " + (g.writable ? "" : "ready")}>
                  {g.writable ? "读写" : "只读"}
                </span>
              </div>
              <button
                className="danger-ghost"
                disabled={busy}
                onClick={() => change(g.id)}
              >
                撤销
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        className="grants-form"
        onSubmit={(e) => {
          e.preventDefault();
          void change();
        }}
      >
        <Field label="密钥名称">
          <input
            required
            maxLength={100}
            placeholder="例如：本地脚本"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          允许同步和账单写入
        </label>
        <button className="primary" disabled={busy}>
          创建 API Key
        </button>
      </form>
      {key && (
        <div className="token-reveal" role="status">
          <span>
            请立即复制，仅显示一次：<code>{key}</code>
          </span>
          <button className="secondary" onClick={() => setKey("")}>
            关闭
          </button>
        </div>
      )}
    </div>
  );
}
