import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { Time } from "./Time";
import { ErrorBox, Section, Spinner, StatStrip, controlCls, td, th } from "./ui";
import { api, apiPost, type Project } from "../lib/api";
import { fmtCost, fmtNum, fmtPct } from "../lib/format";
import { pp } from "../lib/project";
import { useAppState, useBaseParams } from "../lib/state";

type Budget = {
  tz: string; month: string; today: string; days_in_month: number; days_left: number;
  spent_usd: number; today_usd: number; daily_rate_usd: number; forecast_usd: number; budget_usd: number | null;
  prev_month_usd: number; prev_month_to_date_usd: number;
  daily: { day: string; cost_usd: number; future: boolean }[];
  spikes: { day: string; cost_usd: number; usual_usd: number; times: number | null; drivers: { agent: string; cost_usd: number }[] }[];
};
type Reason = "error" | "cancelled" | "never_finished" | "loop";
type Wasted = {
  total_cost_usd: number; total_runs: number; wasted_cost_usd: number; wasted_runs: number; loop_min_calls: number;
  reasons: { reason: Reason; label: string; runs: number; cost_usd: number }[];
  by_agent: { key: string; runs: number; cost_usd: number }[];
  top_runs: { trace_id: string; cost_usd: number; reason: Reason; message: string; agent: string; start_time: string;
    llm_calls: number; loop_tool: string; loop_calls: number }[];
};
type CacheRow = { model: string; agent: string; calls: number; runs: number; input_tokens: number; cache_read_tokens: number;
  cache_write_tokens: number; cost_usd: number; hit_rate: number; priced: boolean;
  saved_usd: number | null; write_extra_usd: number | null; potential_usd: number | null };
type Cache = { hit_rate: number; input_tokens: number; cache_read_tokens: number; saved_usd: number; write_extra_usd: number;
  potential_usd: number; unpriced_models: string[]; rows: CacheRow[] };

const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const axis = { tick: { fill: "var(--text-3)", fontSize: 12 }, tickLine: false, axisLine: { stroke: "var(--border)" } } as const;
const REASON_TONE: Record<Reason, string> = { error: "var(--critical)", cancelled: "var(--series-2)", never_finished: "var(--series-3, #a3a3a3)", loop: "var(--series-1)" };

// ── Budget & forecast ───────────────────────────────────────────────────────

/** This calendar month's spend, forecast and budget (shared by the headline numbers and the Cost tab). */
export function useMonthBudget() {
  const { project } = useAppState();
  return useQuery({ queryKey: ["cost-budget", project, TZ], queryFn: () => api<Budget>("/api/cost/budget", { project, tz: TZ }) });
}

/** This month: spend so far, forecast, budget and spike days. */
export function BudgetSection() {
  const q = useMonthBudget();
  if (q.isError) return <Section title="This month"><ErrorBox error={q.error} /></Section>;
  if (!q.data) return <Section title="This month"><Spinner /></Section>;
  const b = q.data;
  const monthName = new Date(`${b.month}-15T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const vsLast = b.prev_month_to_date_usd ? b.spent_usd / b.prev_month_to_date_usd - 1 : null;
  const over = b.budget_usd ? b.forecast_usd - b.budget_usd : null;
  const status = !b.budget_usd ? null : over! > 0
    ? { tone: "text-critical", text: `Heading ${fmtCost(over!)} over budget` }
    : b.forecast_usd > b.budget_usd * 0.85 ? { tone: "text-accent", text: `Close to budget — ${fmtCost(-over!)} to spare` }
    : { tone: "text-good", text: `On track — ${fmtCost(-over!)} under budget` };
  const cap = Math.max(b.forecast_usd, b.budget_usd ?? 0, b.spent_usd) || 1;
  const data = b.daily.map((d) => ({
    ...d, label: String(Number(d.day.slice(8))),
    actual: d.future ? 0 : d.cost_usd, projected: d.future ? b.daily_rate_usd : 0,
    spike: b.spikes.some((s) => s.day === d.day),
  }));

  return (
    <Section title={`This month · ${monthName}`} actions={<BudgetEditor current={b.budget_usd} />}>
      <p className="-mt-1 mb-3 text-[13px] text-ink-3">The calendar month in your time zone — not affected by the date range at the top.</p>
      <StatStrip items={[
        { label: "Spent so far", value: fmtCost(b.spent_usd),
          sub: vsLast == null ? `${b.days_in_month - b.days_left} of ${b.days_in_month} days` : `${vsLast >= 0 ? "▲" : "▼"} ${fmtPct(Math.abs(vsLast))} vs same point last month` },
        { label: "Forecast for the month", value: fmtCost(b.forecast_usd), sub: `at ${fmtCost(b.daily_rate_usd)}/day (last 7 days)`,
          tone: over != null && over > 0 ? "critical" : undefined },
        { label: "Budget", value: b.budget_usd ? fmtCost(b.budget_usd) : "Not set",
          sub: status ? <span className={status.tone}>{status.text}</span> : "Set one to track against it" },
        { label: "Today", value: fmtCost(b.today_usd), sub: `${b.days_left} day${b.days_left === 1 ? "" : "s"} left after today` },
        { label: "Last month", value: fmtCost(b.prev_month_usd), sub: "whole month" },
      ]} />

      {/* spent → forecast → budget on one line */}
      <div className="mt-4">
        <div className="relative h-2.5 overflow-hidden rounded-full bg-subtle">
          <div className="absolute inset-y-0 left-0 rounded-full bg-[var(--series-1)] opacity-25" style={{ width: `${(b.forecast_usd / cap) * 100}%` }} />
          <div className="absolute inset-y-0 left-0 rounded-full bg-[var(--series-1)]" style={{ width: `${(b.spent_usd / cap) * 100}%` }} />
          {b.budget_usd ? <div className="absolute inset-y-[-2px] w-0.5 bg-ink" style={{ left: `calc(${(b.budget_usd / cap) * 100}% - 1px)` }} /> : null}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-4 text-[12.5px] text-ink-3">
          <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-1)]" />spent</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-1)] opacity-25" />forecast</span>
          {b.budget_usd ? <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-0.5 bg-ink" />budget</span> : null}
          <span className="ml-auto">days in {b.tz}</span>
        </div>
      </div>

      <div className="mt-4 h-44">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="label" {...axis} interval={0} tick={{ ...axis.tick, fontSize: 11.5 }} />
            <YAxis {...axis} width={52} tickFormatter={(v: number) => fmtCost(v)} />
            <Tooltip cursor={{ fill: "var(--subtle)" }} content={<DayTip />} />
            {b.daily_rate_usd > 0 && <ReferenceLine y={b.daily_rate_usd} stroke="var(--text-3)" strokeDasharray="3 3" />}
            <Bar dataKey="actual" stackId="d" maxBarSize={22} radius={[3, 3, 0, 0]}>
              {data.map((d) => <Cell key={d.day} fill={d.spike ? "var(--critical)" : "var(--series-1)"} />)}
            </Bar>
            <Bar dataKey="projected" stackId="d" fill="var(--series-1)" fillOpacity={0.2} maxBarSize={22} radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-3">Each day's AI cost; faded bars are the forecast, the dashed line the recent daily average, red bars spike days.</p>

      {b.spikes.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 text-[13px] font-medium text-ink-2">Spike days <span className="font-normal text-ink-3">· cost {"≥"} 2× the usual day, last 45 days</span></h3>
          <ul className="divide-y divide-line/70 rounded-lg border border-line">
            {b.spikes.slice(0, 8).map((s) => (
              <li key={s.day} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5 text-[13.5px]">
                <span className="w-24 shrink-0 font-medium text-ink">{fmtDay(s.day)}</span>
                <span className="num w-20 shrink-0 font-medium text-critical">{fmtCost(s.cost_usd)}</span>
                <span className="w-40 shrink-0 text-ink-3">{s.times ? `${s.times.toFixed(1)}× the usual ${fmtCost(s.usual_usd)}` : "usually ~$0"}</span>
                <span className="min-w-0 max-w-full flex-1 truncate text-ink-2">
                  {s.drivers.map((d, i) => <span key={d.agent}>{i ? " · " : ""}<span className="font-mono text-[12.5px]">{d.agent}</span> {fmtCost(d.cost_usd)}</span>)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function BudgetEditor({ current }: { current: number | null }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(current ? String(current) : "");
  const save = useMutation({
    mutationFn: (usd: number) => apiPost<Project>(`/api/projects/${project}`, { cost_budget_usd: usd }, "PATCH"),
    onSuccess: () => { setEditing(false); qc.invalidateQueries({ queryKey: ["cost-budget"] }); qc.invalidateQueries({ queryKey: ["project", project] }); },
  });
  if (!editing) {
    return <button onClick={() => { setValue(current ? String(current) : ""); setEditing(true); }}
      className="h-7 rounded-md border border-line px-2.5 text-[13px] text-ink-2 hover:border-line-strong hover:text-ink">
      {current ? "Change budget" : "Set monthly budget"}</button>;
  }
  const n = Number(value);
  return (
    <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (value === "" || n >= 0) save.mutate(value === "" ? 0 : n); }}>
      <span className="text-[13px] text-ink-3">$</span>
      <input autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))}
        placeholder="e.g. 50" className={`${controlCls} h-7 w-24`} />
      <span className="text-[13px] text-ink-3">/ month</span>
      <button type="submit" disabled={save.isPending} className="h-7 rounded-md bg-ink px-2.5 text-[13px] font-medium text-bg disabled:opacity-50">Save</button>
      {current ? <button type="button" onClick={() => save.mutate(0)} className="h-7 px-1.5 text-[13px] text-ink-3 hover:text-ink">Remove</button> : null}
      <button type="button" onClick={() => setEditing(false)} className="h-7 px-1.5 text-[13px] text-ink-3 hover:text-ink">Cancel</button>
      {save.isError && <span className="text-[13px] text-critical">{(save.error as Error).message}</span>}
    </form>
  );
}

function DayTip({ active, payload }: { active?: boolean; payload?: { payload: { day: string; cost_usd: number; future: boolean; spike: boolean; projected: number } }[] }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-md border border-line bg-bg px-3 py-2 text-[13px] shadow-lg">
      <div className="mb-0.5 text-ink-3">{fmtDay(d.day)}{d.spike ? " · spike" : ""}</div>
      <div className="num font-medium">{d.future ? `~${fmtCost(d.projected)} forecast` : fmtCost(d.cost_usd)}</div>
    </div>
  );
}

// ── Wasted spend ────────────────────────────────────────────────────────────

export function WastedSection({ rangeLabel }: { rangeLabel: string }) {
  const base = useBaseParams();
  const q = useQuery({ queryKey: ["cost-wasted", base], queryFn: () => api<Wasted>("/api/cost/wasted", base) });
  if (q.isError) return <Section title="Wasted spend"><ErrorBox error={q.error} /></Section>;
  if (!q.data) return <Section title="Wasted spend"><Spinner /></Section>;
  const w = q.data;
  const share = w.total_cost_usd ? w.wasted_cost_usd / w.total_cost_usd : 0;
  const maxReason = Math.max(...w.reasons.map((r) => r.cost_usd), 0.000001);
  return (
    <Section title={`Wasted spend · ${rangeLabel}`}>
      <p className="mb-3 max-w-[90ch] text-[13.5px] text-ink-3">
        AI money spent on runs that produced nothing usable: they failed, were cancelled, never finished, or got stuck calling
        the same tool {w.loop_min_calls}+ times.
      </p>
      <StatStrip items={[
        { label: "Wasted", value: fmtCost(w.wasted_cost_usd), sub: `${fmtPct(share)} of ${fmtCost(w.total_cost_usd)} spent`, tone: share > 0.1 ? "critical" : undefined },
        { label: "Runs", value: fmtNum(w.wasted_runs), sub: `of ${fmtNum(w.total_runs)} runs` },
        ...w.reasons.slice(0, 3).map((r) => ({ label: r.label.replace(/ \(.*\)$/, ""), value: fmtCost(r.cost_usd), sub: `${fmtNum(r.runs)} run${r.runs === 1 ? "" : "s"}` })),
      ]} />

      <div className="mt-5 grid gap-x-10 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0">
        <div>
          <h3 className="mb-2 text-[13px] font-medium text-ink-2">Why</h3>
          <ul className="space-y-2">
            {w.reasons.map((r) => (
              <li key={r.reason} className="text-[13.5px]">
                <div className="flex items-baseline gap-2">
                  <span className="text-ink-2">{r.label}</span>
                  <span className="ml-auto text-ink-3">{fmtNum(r.runs)} runs</span>
                  <span className="num w-16 text-right font-medium text-ink">{fmtCost(r.cost_usd)}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-subtle">
                  <div className="h-full rounded-full" style={{ width: `${(r.cost_usd / maxReason) * 100}%`, background: REASON_TONE[r.reason] }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="mb-2 text-[13px] font-medium text-ink-2">By agent</h3>
          {w.by_agent.length === 0 ? <p className="text-[13.5px] text-ink-3">Nothing wasted in this range.</p> : (
            <SimpleTable head={["Agent", "Runs", "Wasted"]} rows={w.by_agent.map((a) => [
              <span className="font-mono text-[13px]" key="a">{a.key}</span>, fmtNum(a.runs), <span className="text-ink" key="c">{fmtCost(a.cost_usd)}</span>])} />
          )}
        </div>
      </div>

      {w.top_runs.some((r) => r.cost_usd > 0) && (
        <div className="mt-6">
          <h3 className="mb-2 text-[13px] font-medium text-ink-2">Most expensive wasted runs</h3>
          <SimpleTable head={["Run", "Agent", "What happened", "LLM calls", "Cost"]} rows={w.top_runs.filter((r) => r.cost_usd > 0).map((r) => [
            <Link key="t" to={pp(`/traces/${r.trace_id}`)} className="font-mono text-[13px] text-ink-2 hover:text-accent">
              {r.trace_id.slice(0, 10)} <span className="text-ink-3"><Time value={r.start_time} /></span></Link>,
            <span className="font-mono text-[13px]" key="a">{r.agent}</span>,
            <span key="w" className="block max-w-[420px] truncate" title={r.message}>
              <span className="mr-1.5 inline-block size-1.5 rounded-full align-middle" style={{ background: REASON_TONE[r.reason] }} />
              {r.reason === "loop" ? `${r.loop_tool} called ${r.loop_calls}×` : r.message || "Failed"}</span>,
            fmtNum(r.llm_calls), <span className="text-ink" key="c">{fmtCost(r.cost_usd)}</span>,
          ])} />
        </div>
      )}
    </Section>
  );
}

// ── Cache savings ───────────────────────────────────────────────────────────

export function CacheSection({ rangeLabel }: { rangeLabel: string }) {
  const base = useBaseParams();
  const q = useQuery({ queryKey: ["cost-cache", base], queryFn: () => api<Cache>("/api/cost/cache", base) });
  if (q.isError) return <Section title="Prompt caching"><ErrorBox error={q.error} /></Section>;
  if (!q.data) return <Section title="Prompt caching"><Spinner /></Section>;
  const c = q.data;
  const rows = c.rows.filter((r) => r.input_tokens > 0);
  return (
    <Section title={`Prompt caching · ${rangeLabel}`}>
      <p className="mb-3 max-w-[90ch] text-[13.5px] text-ink-3">
        When an agent sends the same prompt start again (instructions, tools, earlier messages), the provider can read it from cache at
        about a tenth of the price. A low hit rate on an agent that makes many calls per run is money left on the table.
      </p>
      <StatStrip items={[
        { label: "Cache hit rate", value: fmtPct(c.hit_rate), sub: `${fmtNum(c.cache_read_tokens)} of ${fmtNum(c.input_tokens)} input tokens` },
        { label: "Saved by caching", value: fmtCost(c.saved_usd), sub: "vs paying full input price" },
        { label: "Paid to write the cache", value: fmtCost(c.write_extra_usd), sub: "the extra on cache writes" },
        { label: "Could still save", value: `up to ${fmtCost(c.potential_usd)}`, sub: "if repeated input were all cached" },
      ]} />
      {c.unpriced_models.length > 0 && <p className="mt-2 text-[13px] text-ink-3">No price known for {c.unpriced_models.join(", ")} — not counted in savings.</p>}
      <div className="mt-5">
        <SimpleTable head={["Model · agent", "Calls / run", "Input tokens", "Hit rate", "Saved", "Could save", ""]} rows={rows.map((r) => {
          const perRun = r.runs ? r.calls / r.runs : 0;
          const hint = !r.priced ? "no price" : perRun <= 1.5 ? "one call per run — little to cache"
            : r.hit_rate < 0.2 ? "turn on prompt caching" : r.hit_rate < 0.6 ? "keep the prompt start stable" : "caching well";
          return [
            <span key="m" className="block max-w-[320px] truncate"><span className="text-ink">{r.model}</span> <span className="font-mono text-[12.5px] text-ink-3">{r.agent}</span></span>,
            perRun.toFixed(1), fmtNum(r.input_tokens),
            <span key="h" className="inline-flex items-center justify-end gap-2">
              <span className="h-1.5 w-14 overflow-hidden rounded-full bg-subtle"><span className="block h-full rounded-full bg-[var(--series-1)]" style={{ width: `${r.hit_rate * 100}%` }} /></span>
              <span className="w-9 text-right">{fmtPct(r.hit_rate)}</span></span>,
            r.saved_usd == null ? "—" : fmtCost(r.saved_usd),
            r.potential_usd ? <span className="font-medium text-ink" key="p">{fmtCost(r.potential_usd)}</span> : "—",
            <span key="x" className={hint === "turn on prompt caching" ? "text-accent" : "text-ink-3"}>{hint}</span>,
          ];
        })} />
      </div>
    </Section>
  );
}

// ── bits ────────────────────────────────────────────────────────────────────

function fmtDay(day: string) {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function SimpleTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  if (rows.length === 0) return <p className="text-[13.5px] text-ink-3">Nothing recorded.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] border-separate border-spacing-0">
        <thead><tr>{head.map((h, i) => <th key={i} className={`${th} ${i ? "text-right" : ""} first:pl-0 last:pr-0`}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => <td key={j} className={`${td} num whitespace-nowrap first:pl-0 last:pr-0 ${j ? "text-right text-ink-2" : ""} text-[13.5px]`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
