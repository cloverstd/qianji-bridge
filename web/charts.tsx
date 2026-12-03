import { Decimal } from "decimal.js";
import {
  AreaChart,
  Area,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { ArrowUpRight, ArrowDownLeft, Wallet } from "lucide-react";
import type { Statistics, Raw } from "../shared/types";
import { money } from "./format";
import { Empty, Notice, Loading } from "./ui";
export function Trend({
  data,
  group = "day",
}: {
  data: Statistics["trend"];
  group?: string;
}) {
  if (!data.length) return <Empty text="这个期间还没有账单" />;
  const chart = data.map((x) => ({
    ...x,
    spend: Number(x.spend),
    income: Number(x.income),
    label: group === "day" ? x.date.slice(5) : x.date,
  }));
  return (
    <div className="chart" aria-label="收支趋势图">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={chart}
          margin={{ top: 15, right: 12, left: 0, bottom: 5 }}
        >
          <defs>
            <linearGradient id="spendFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#d07244" stopOpacity={0.22} />
              <stop offset="100%" stopColor="#d07244" stopOpacity={0.01} />
            </linearGradient>
            <linearGradient id="incomeFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0d7a5f" stopOpacity={0.18} />
              <stop offset="100%" stopColor="#0d7a5f" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="#eceae3"
          />
          <XAxis
            dataKey="label"
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11.5, fill: "#7a8780" }}
            minTickGap={24}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11.5, fill: "#7a8780" }}
            width={48}
            tickFormatter={(n) => (n >= 1000 ? n / 1000 + "k" : String(n))}
          />
          <Tooltip
            formatter={(v) => money(v)}
            contentStyle={{
              borderRadius: 12,
              border: "1px solid #e5e3dc",
              backgroundColor: "rgba(255, 255, 255, 0.97)",
              boxShadow: "0 8px 24px -6px rgba(20, 32, 26, 0.14)",
              fontSize: 12.5,
              padding: "10px 14px",
            }}
            labelStyle={{
              color: "#6f7d76",
              marginBottom: 4,
              fontWeight: 600,
            }}
          />
          <Area
            isAnimationActive={false}
            type="monotone"
            dataKey="income"
            name="收入"
            stroke="#0d7a5f"
            fill="url(#incomeFill)"
            strokeWidth={2.25}
            activeDot={{ r: 4.5, stroke: "#ffffff", strokeWidth: 2 }}
          />
          <Area
            isAnimationActive={false}
            type="monotone"
            dataKey="spend"
            name="净支出"
            stroke="#d07244"
            fill="url(#spendFill)"
            strokeWidth={2.25}
            activeDot={{ r: 4.5, stroke: "#ffffff", strokeWidth: 2 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
export function Cards({
  stats,
  currency,
}: {
  stats: Statistics["totals"];
  currency: string;
}) {
  return (
    <div className="summary-grid">
      {[
        {
          label: "净支出",
          value: stats.spend,
          icon: ArrowUpRight,
          cls: "spend",
          desc: `已扣除退款 ${money(stats.refund)}`,
        },
        {
          label: "总收入",
          value: stats.income,
          icon: ArrowDownLeft,
          cls: "income",
          desc: "普通收入，不含账户转入",
        },
        {
          label: "净结余",
          value: stats.net,
          icon: Wallet,
          cls: "balance",
          desc: `共 ${stats.count} 笔账单`,
        },
      ].map((x) => (
        <section className={"summary-card " + x.cls} key={x.label}>
          <div className="summary-label">
            <span>{x.label}</span>
            <span className="summary-icon">
              <x.icon size={17} />
            </span>
          </div>
          <strong>
            <small>{currency === "CNY" ? "¥" : currency}</small>
            {money(x.value)}
          </strong>
          <span className="summary-desc">{x.desc}</span>
        </section>
      ))}
    </div>
  );
}
export function CategoryRanking({ stats }: { stats: Statistics }) {
  const max = Math.max(
    1,
    ...stats.categories.map((c) => Math.abs(Number(c.money))),
  );
  const sum = stats.categories.reduce(
    (n, c) => n.plus(c.money),
    new Decimal(0),
  );
  return (
    <section className="panel ranking">
      <div className="panel-heading">
        <h2>支出去向</h2>
        <span className="muted small">一级分类 · 净额</span>
      </div>
      {!stats.categories.length ? (
        <Empty />
      ) : (
        <div className="ranking-list">
          {stats.categories.slice(0, 8).map((c, i) => (
            <div className="rank-row" key={c.id}>
              <span className="rank-number">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="rank-main">
                <div>
                  <span className="rank-name">{c.name}</span>
                  <strong>
                    {money(c.money)}{" "}
                    <small className="muted">
                      {sum.gt(0)
                        ? new Decimal(c.money).div(sum).times(100).toFixed(1) +
                          "%"
                        : "—"}
                    </small>
                  </strong>
                </div>
                <div className="track">
                  <i
                    style={{
                      width:
                        Math.min(100, (Math.abs(Number(c.money)) / max) * 100) +
                        "%",
                      background: [
                        "#0f6e5a",
                        "#d07244",
                        "#3b7a9e",
                        "#c59a3b",
                        "#6d8a74",
                        "#8c7a94",
                      ][i % 6],
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
export function BudgetPanel({
  data,
  error,
  loading,
  full = false,
}: {
  data: Raw | null;
  error: string;
  loading: boolean;
  full?: boolean;
}) {
  if (error) return <Notice kind="error">{error}</Notice>;
  if (loading) return <Loading />;
  if (!data?.list.length)
    return (
      <Empty
        text="这个期间还没有预算"
        detail="可在钱迹 App 设置预算，然后在这里查看进度。"
      />
    );
  return (
    <div className={full ? "budget-grid" : ""}>
      {data.list.map((b: Raw) => {
        const total = new Decimal(b.money),
          used = new Decimal(b.used),
          remaining = total.minus(used),
          percent = total.gt(0) ? used.div(total).times(100).toNumber() : 0;
        const isOver = remaining.lt(0);
        const isWarn = !isOver && percent >= 80;
        return (
          <section
            className={"budget-card " + (full ? "panel" : "")}
            key={b.budgetid}
          >
            <div className="budget-title">
              <span className={"budget-icon " + (isOver ? "over" : "")}>
                <Wallet size={19} />
              </span>
              <div>
                <h3>
                  {Number(b.flag) === 1
                    ? "总预算"
                    : (b.category?.name ?? "分类预算")}
                </h3>
                <span className="muted small">
                  {isOver ? "已超出预算" : "稳稳掌握每一笔"}
                </span>
              </div>
              <strong className={isOver ? "negative" : isWarn ? "warn" : ""}>
                {percent.toFixed(0)}
                <small>%</small>
              </strong>
            </div>
            <div
              className={
                "track budget-track " + (isOver ? "over" : isWarn ? "warn" : "")
              }
            >
              <i style={{ width: Math.max(0, Math.min(100, percent)) + "%" }} />
            </div>
            <div className="budget-numbers">
              <div>
                <small>已使用</small>
                <strong>{money(used)}</strong>
              </div>
              <div>
                <small>预算额度</small>
                <strong>{money(total)}</strong>
              </div>
            </div>
            <p className={"budget-remaining " + (isOver ? "negative" : "")}>
              {isOver ? "已超支" : "还可支出"} <b>{money(remaining.abs())}</b>
            </p>
          </section>
        );
      })}
    </div>
  );
}
