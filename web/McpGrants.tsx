import { useState } from "react";
import { api, useRemote } from "./api";
import { Notice } from "./ui";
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
    <div>
      <h3>客户端授权</h3>
      {(error || remote.error) && (
        <Notice kind="error">{error || remote.error}</Notice>
      )}
      {remote.data?.map((g) => (
        <p key={g.id}>
          {g.name} · {g.kind} · {g.writable ? "读写" : "只读"}{" "}
          <button disabled={busy} onClick={() => change(g.id)}>
            撤销
          </button>
        </p>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void change();
        }}
      >
        <label>
          密钥名称
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          允许同步和账单写入
        </label>
        <button disabled={busy}>创建 API Key</button>
      </form>
      {key && (
        <p>
          请立即复制，仅显示一次。<code>{key}</code>{" "}
          <button onClick={() => setKey("")}>关闭</button>
        </p>
      )}
    </div>
  );
}
