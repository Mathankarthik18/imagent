import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BudgetSection, CacheSection, useMonthBudget, WastedSection } from "../components/CostSections";
import { EmptyWindow } from "../components/EmptyWindow";
import { RunningStrip } from "../components/Live";
import { Icon } from "../components/icons";
import { Time } from "../components/Time";
import { ErrorBox, PageHeader, Section, Segmented, Spinner, StatStrip, td, th } from "../components/ui";
import { api, type Stats } from "../lib/api";
import { fmtCost, fmtDuration, fmtNum, fmtPct, parseTime } from "../lib/format";
import { useAppState, useBaseParams } from "../lib/state";
import { pp } from "../lib/project";

type TabId = "health" | "cost" | "usage";
const TABS: { id: TabId; label: string; question: string }[] = [
  { id: "health", label: "Health", question: "Is it working? Runs, failures and speed." },
  { id: "cost", label: "Cost", question: "What does it cost, where does the money go, and what's wasted?" },
  { id: "usage", label: "Usage", question: "Who and what uses it: people, agents, models and tokens." },
];

export function Dashboard() {
  const base = useBaseParams();
  const { rangeLabel } = useAppState();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id) ?? (saved("imagent.overview.tab", "health") as TabId);
  const pick = (t: TabId) => { keep("imagent.overview.tab", t); setParams((p) => { p.set("tab", t); return p; }, { replace: true }); };
  const q = useQuery({ queryKey: ["stats", base], queryFn: () => api<Stats>("/api/stats", base) });
  const month = useMonthBudget();

  if (q.isError) return <ErrorBox error={q.error} />;
  if (q.isPending) return <Spinner />;
  const { summary: s, series, by_model, by_agent, by_tool, errors, bucket_seconds } = q.data;
  if (!s.traces) return <><PageHeader title="Overview" /><RunningStrip onOpen={(r) => navigate(pp(`/traces/${r.trace_id}`))} /><EmptyWindow what="traces" /></>;

  const multiDay = bucket_seconds >= 6 * 3600;
  const fmtTick = (t: string) => {
    const d = parseTime(t);
    return multiDay ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  };
  // Empty buckets have no latency — draw a gap, not a dive to zero.
  const data = series.map((p) => ({
    ...p, label: fmtTick(p.t),
    llm_p50_ms: p.llm_calls ? p.llm_p50_ms : null, llm_p95_ms: p.llm_calls ? p.llm_p95_ms : null,
  }));
  const m = month.data;
  const over = m?.budget_usd ? m.forecast_usd - m.budget_usd : null;
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <div className="space-y-6">
      <PageHeader title="Overview" meta={rangeLabel} />
      <RunningStrip onOpen={(r) => navigate(pp(`/traces/${r.trace_id}`))} />

      {/* The five numbers to read first; each tab below explains one of them. */}
      <StatStrip items={[
        { label: "Runs", value: fmtNum(s.traces), sub: `${fmtNum(s.llm_calls)} LLM · ${fmtNum(s.tool_calls)} tool calls` },
        { label: "Failed runs", value: fmtPct(s.error_traces / s.traces), sub: `${s.error_traces} of ${s.traces}`, tone: s.error_traces ? "critical" : undefined },
        { label: "LLM latency", value: fmtDuration(s.llm_p95_ms), sub: `p95 · p50 ${fmtDuration(s.llm_p50_ms)}` },
        { label: "Cost", value: fmtCost(s.cost_usd), sub: s.unpriced_llm_calls ? `${s.unpriced_llm_calls} calls unpriced` : `${fmtCost(s.cost_usd / s.traces)} per run` },
        { label: "This month, forecast", value: m ? fmtCost(m.forecast_usd) : "—", tone: over != null && over > 0 ? "critical" : undefined,
          sub: !m ? "" : m.budget_usd ? (over! > 0 ? `${fmtCost(over!)} over the ${fmtCost(m.budget_usd)} budget` : `within the ${fmtCost(m.budget_usd)} budget`) : `${fmtCost(m.spent_usd)} spent so far` },
      ]} />

      <div>
        <div role="tablist" className="flex gap-6 border-b border-line">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => pick(t.id)}
              className={`-mb-px border-b-2 pb-2.5 pt-1 text-[13.5px] ${tab === t.id ? "border-accent font-semibold text-accent" : "border-transparent text-ink-3 hover:text-ink-2"}`}>
              {t.label}
            </button>
          ))}
        </div>
        <p className="mt-2.5 text-[12.5px] text-ink-3">{current.question}</p>
      </div>

      {tab === "health" && (
        <div className="space-y-8">
          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2 [&>*]:min-w-0">
            <Chart title="Runs">
              <BarChart data={data} margin={chartMargin} barCategoryGap={2}>
                <Grid /><XAxis dataKey="label" {...axis} minTickGap={32} />
                <YAxis {...axis} width={36} allowDecimals={false} />
                <Tooltip content={<Tip format={fmtNum} />} cursor={{ fill: "var(--subtle)" }} />
                <Bar dataKey="traces" name="Runs" fill="var(--series-1)" radius={[3, 3, 0, 0]} maxBarSize={22} />
              </BarChart>
            </Chart>
            <Chart title="Failed steps">
              <BarChart data={data} margin={chartMargin} barCategoryGap={2}>
                <Grid /><XAxis dataKey="label" {...axis} minTickGap={32} />
                <YAxis {...axis} width={36} allowDecimals={false} />
                <Tooltip content={<Tip format={fmtNum} />} cursor={{ fill: "var(--subtle)" }} />
                <Bar dataKey="errors" name="Failed" fill="var(--critical)" radius={[3, 3, 0, 0]} maxBarSize={22} />
              </BarChart>
            </Chart>
            <Chart title="LLM latency" legend={[["p50", "var(--series-1)"], ["p95", "var(--series-2)"]]}>
              <LineChart data={data} margin={chartMargin}>
                <Grid /><XAxis dataKey="label" {...axis} minTickGap={32} />
                <YAxis {...axis} width={52} tickFormatter={(v: number) => fmtDuration(v)} />
                <Tooltip content={<Tip format={fmtDuration} />} cursor={{ stroke: "var(--border-strong)" }} />
                <Line type="monotone" dataKey="llm_p50_ms" name="p50" stroke="var(--series-1)" strokeWidth={1.75} dot={false} activeDot={{ r: 3.5, stroke: "var(--bg)", strokeWidth: 2 }} />
                <Line type="monotone" dataKey="llm_p95_ms" name="p95" stroke="var(--series-2)" strokeWidth={1.75} dot={false} activeDot={{ r: 3.5, stroke: "var(--bg)", strokeWidth: 2 }} />
              </LineChart>
            </Chart>
            <Section title="Top failures">
              {errors.length === 0 ? <p className="border-t border-line py-3 text-ink-3">No failures in this window.</p> : (
                <ul className="max-h-48 overflow-y-auto border-t border-line">
                  {errors.map((e, i) => (
                    <li key={i} onClick={() => navigate(pp(`/traces/${e.sample_trace_id}`))} className="cursor-pointer border-b border-line/70 py-2.5 hover:bg-hover">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium">{e.name}</span>
                        <span className="num shrink-0 text-[12px] text-ink-3">{e.count}× · <Time value={e.last_seen} /></span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[12px] text-critical">{e.message || "no message"}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
          <Section title="Tools · failures and speed">
            <Table head={["Tool", "Calls", "Failure rate", "Avg", "p95"]}
              rows={[...by_tool].sort((a, b) => b.errors - a.errors || b.p95_ms - a.p95_ms).map((t) => [
                <span className="font-mono text-[12px]" key="t">{t.name}</span>, fmtNum(t.calls),
                <span key="r" className={t.errors ? "text-critical" : ""}>{fmtPct(t.calls ? t.errors / t.calls : 0)}</span>,
                fmtDuration(t.avg_ms), fmtDuration(t.p95_ms),
              ])} />
          </Section>
        </div>
      )}

      {tab === "cost" && (
        <div className="space-y-10">
          <BudgetSection />
          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2 [&>*]:min-w-0">
            <Chart title={`Cost · ${rangeLabel}`}>
              <AreaChart data={data} margin={chartMargin}>
                <defs>
                  <linearGradient id="costFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--series-1)" stopOpacity={0.18} />
                    <stop offset="100%" stopColor="var(--series-1)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <Grid /><XAxis dataKey="label" {...axis} minTickGap={32} />
                <YAxis {...axis} width={52} tickFormatter={(v: number) => fmtCost(v)} />
                <Tooltip content={<Tip format={fmtCost} />} cursor={{ stroke: "var(--border-strong)" }} />
                <Area type="monotone" dataKey="cost_usd" name="Cost" stroke="var(--series-1)" strokeWidth={1.75} fill="url(#costFill)"
                  activeDot={{ r: 3.5, stroke: "var(--bg)", strokeWidth: 2 }} />
              </AreaChart>
            </Chart>
            <Section title="Where the money goes">
              <ShareBars rows={[
                ...by_agent.filter((a) => a.cost_usd > 0).map((a) => ({ label: a.agent === "(none)" ? "unattributed" : a.agent, kind: "agent", cost: a.cost_usd })),
              ]} total={s.cost_usd} />
              <div className="mt-4" />
              <ShareBars rows={by_model.filter((x) => x.cost_usd > 0).map((x) => ({ label: x.model || "unknown", kind: "model", cost: x.cost_usd }))} total={s.cost_usd} />
            </Section>
          </div>
          <CostWindow />
          <WastedSection rangeLabel={rangeLabel} />
          <CacheSection rangeLabel={rangeLabel} />
        </div>
      )}

      {tab === "usage" && (
        <div className="space-y-8">
          <StatStrip items={[
            { label: "Tokens", value: fmtNum(s.input_tokens + s.output_tokens), sub: `${fmtNum(s.input_tokens)} in · ${fmtNum(s.output_tokens)} out` },
            { label: "Cached tokens", value: fmtNum(s.cache_read_tokens), sub: `${fmtPct(s.input_tokens ? s.cache_read_tokens / s.input_tokens : 0)} of input` },
            { label: "LLM calls", value: fmtNum(s.llm_calls), sub: `${(s.llm_calls / s.traces).toFixed(1)} per run` },
            { label: "Tool calls", value: fmtNum(s.tool_calls), sub: `${(s.tool_calls / s.traces).toFixed(1)} per run` },
          ]} />
          <People stats={q.data} onPick={(u) => navigate(pp(`/traces?user_id=${encodeURIComponent(u)}`))} />
          <Section title="Agents">
            <Table head={["Agent", "Runs", "LLM", "Tools", "Run p95", "Failed", "Cost"]}
              onRow={(i) => by_agent[i].agent !== "(none)" && navigate(pp(`/traces?agent=${encodeURIComponent(by_agent[i].agent)}`))}
              rows={by_agent.map((a) => [
                a.agent === "(none)" ? <span className="text-ink-3" key="a">unattributed</span> : a.agent,
                fmtNum(a.traces), fmtNum(a.llm_calls), fmtNum(a.tool_calls), fmtDuration(a.p95_ms),
                <Fail n={a.errors} key="e" />, <span className="text-ink" key="c">{fmtCost(a.cost_usd)}</span>,
              ])} />
          </Section>
          <Section title="Models">
            <Table head={["Model", "Calls", "In / out", "Cache", "p95", "Failed", "Cost"]}
              rows={by_model.map((m) => [
                <span className="font-mono text-[12px]" key="m">{m.model || "unknown"}</span>, fmtNum(m.calls),
                `${fmtNum(m.input_tokens)} / ${fmtNum(m.output_tokens)}`, fmtPct(m.input_tokens ? m.cache_read_tokens / m.input_tokens : 0),
                fmtDuration(m.p95_ms), <Fail n={m.errors} key="e" />, <span className="text-ink" key="c">{fmtCost(m.cost_usd)}</span>,
              ])} />
          </Section>
        </div>
      )}
    </div>
  );
}

/** Top cost shares as labelled bars (top 6, rest folded into "other"). */
function ShareBars({ rows, total }: { rows: { label: string; kind: string; cost: number }[]; total: number }) {
  if (!rows.length) return <p className="text-[12.5px] text-ink-3">No cost recorded.</p>;
  const sorted = [...rows].sort((a, b) => b.cost - a.cost);
  const top = sorted.slice(0, 6);
  const rest = sorted.slice(6).reduce((a, r) => a + r.cost, 0);
  const all = rest > 0 ? [...top, { label: "other", kind: top[0].kind, cost: rest }] : top;
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">By {top[0].kind}</div>
      <ul className="space-y-1.5">
        {all.map((r, i) => (
          <li key={`${r.label}-${i}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-[12.5px]">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="truncate font-mono text-[12px] text-ink-2">{r.label}</span>
                <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{fmtPct(total ? r.cost / total : 0)}</span>
              </div>
              <div className="mt-0.5 h-1.5 rounded-full bg-subtle"><div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${total ? (r.cost / total) * 100 : 0}%` }} /></div>
            </div>
            <span className="num w-16 text-right font-medium text-ink">{fmtCost(r.cost)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const chartMargin = { top: 6, right: 4, bottom: 0, left: 0 };
const axis = { tick: { fill: "var(--text-3)", fontSize: 11 }, tickLine: false, axisLine: { stroke: "var(--border)" } } as const;

function Grid() {
  return <CartesianGrid stroke="var(--grid)" vertical={false} />;
}

function Chart({ title, legend, children }: { title: string; legend?: [string, string][]; children: ReactNode }) {
  return (
    <Section title={title} actions={legend && (
      <div className="flex gap-3 text-[11.5px] text-ink-3">
        {legend.map(([l, c]) => <span key={l} className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 rounded" style={{ background: c }} />{l}</span>)}
      </div>
    )}>
      <div className="h-48"><ResponsiveContainer width="100%" height="100%">{children as never}</ResponsiveContainer></div>
    </Section>
  );
}

function Tip({ active, label, payload, format }: {
  active?: boolean; label?: string; payload?: { name: string; value: number; color: string }[]; format: (v: number) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-line bg-bg px-3 py-2 text-[12px] shadow-lg">
      <div className="mb-1 text-ink-3">{label}</div>
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="h-0.5 w-3 rounded" style={{ background: p.color }} />
          <span className="text-ink-2">{p.name}</span>
          <span className="num ml-auto pl-4 font-medium">{p.value == null ? "—" : format(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Fail({ n }: { n: number }) {
  return <span className={n ? "text-critical" : "text-ink-3"}>{n || "—"}</span>;
}

function Table({ head, rows, onRow }: { head: string[]; rows: ReactNode[][]; onRow?: (i: number) => void }) {
  if (rows.length === 0) return <p className="border-t border-line py-3 text-ink-3">Nothing recorded.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] border-separate border-spacing-0">
        <thead><tr>{head.map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : ""} first:pl-0 last:pr-0`}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} onClick={onRow ? () => onRow(i) : undefined} className={`border-b border-line/70 ${onRow ? "cursor-pointer hover:bg-hover" : ""}`}>
              {r.map((c, j) => <td key={j} className={`${td} num whitespace-nowrap border-b border-line/70 first:pl-0 last:pr-0 ${j ? "text-right text-ink-2" : "max-w-[240px] truncate"}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


/** Who the work was for: asked by people vs automatic, then usage, cost and activity per person. */
function People({ stats, onPick }: { stats: Stats; onPick: (user: string) => void }) {
  const rows = stats.by_user ?? [];
  if (!rows.length || !rows.some((r) => r.user)) return null; // the app doesn't send users
  const people = rows.filter((r) => r.user);
  const auto = rows.find((r) => !r.user);
  const sum = (k: "runs" | "cost_usd") => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const share = (k: "runs" | "cost_usd") => { const all = sum(k); return all ? people.reduce((a, r) => a + r[k], 0) / all : 0; };
  // runs per bucket per person, on the same timeline as the charts
  const times = stats.series.map((p) => p.t);
  const byUser = new Map<string, Map<string, number>>();
  for (const p of stats.user_series ?? []) {
    if (!byUser.has(p.user)) byUser.set(p.user, new Map());
    byUser.get(p.user)!.set(p.t, p.runs);
  }
  const spark = (user: string) => times.map((t) => byUser.get(user)?.get(t) ?? 0);
  const ordered = [...people, ...(auto ? [auto] : [])];
  return (
    <Section title="People" actions={<span className="text-[12px] text-ink-3">who the runs were for</span>}>
      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <Split label="Runs" people={share("runs")} detail={`${fmtNum(people.reduce((a, r) => a + r.runs, 0))} asked by people · ${fmtNum(auto?.runs ?? 0)} automatic`} />
        <Split label="Cost" people={share("cost_usd")} detail={`${fmtCost(people.reduce((a, r) => a + r.cost_usd, 0))} people · ${fmtCost(auto?.cost_usd ?? 0)} automatic`} />
      </div>
      <Table head={["Person", "Runs", "Conversations", "Tokens", "Cost", "Per run", "Activity", "Last active"]}
        onRow={(i) => ordered[i].user && onPick(ordered[i].user)}
        rows={ordered.map((r) => [
          r.user ? <span key="u" className="text-ink">{r.user}</span>
            : <span key="u" className="text-ink-3" title="Runs nobody asked for (e.g. email processing), and calls made outside an agent run">Automatic</span>,
          fmtNum(r.runs), r.conversations ? fmtNum(r.conversations) : "—", fmtNum(r.tokens),
          <span className="text-ink" key="c">{fmtCost(r.cost_usd)}</span>,
          r.runs ? fmtCost(r.cost_usd / r.runs) : "—",
          <Sparkline key="s" values={spark(r.user)} muted={!r.user} />,
          <Time key="t" value={r.last_active} />,
        ])} />
    </Section>
  );
}

function Split({ label, people, detail }: { label: string; people: number; detail: string }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3">
      <div className="mb-2 flex items-baseline justify-between gap-3 text-[12.5px]">
        <span className="font-medium text-ink">{label}</span>
        <span className="text-ink-3"><b className="font-medium text-ink">{fmtPct(people)}</b> people · {fmtPct(1 - people)} automatic</span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-subtle">
        <div className="bg-[var(--series-1)]" style={{ width: `${people * 100}%` }} />
        <div className="bg-ink-3/30" style={{ width: `${(1 - people) * 100}%` }} />
      </div>
      <div className="mt-1.5 text-[11.5px] text-ink-3">{detail}</div>
    </div>
  );
}

function Sparkline({ values, muted }: { values: number[]; muted?: boolean }) {
  const max = Math.max(1, ...values);
  const w = 96, h = 20;
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 1 - (v / max) * (h - 3)).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} className="ml-auto block" aria-label="runs over time">
      <polyline points={pts} fill="none" stroke={muted ? "var(--text-3)" : "var(--series-1)"} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}


type WindowDay = { day: string; cost_usd: number; day_cost_usd: number; input_tokens: number; output_tokens: number;
  cache_read_tokens: number; llm_calls: number; runs: number };

const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const saved = (k: string, d: string) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

/** Each day's AI cost and tokens inside a time window the viewer types (e.g. 06:00–12:00, their clock). */
function CostWindow() {
  const base = useBaseParams();
  const [from, setFrom] = useState(() => saved("imagent.costWindow.from", "06:00"));
  const [to, setTo] = useState(() => saved("imagent.costWindow.to", "12:00"));
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");
  const [showTable, setShowTable] = useState(false);
  const valid = /^\d{2}:\d{2}$/.test(from) && /^\d{2}:\d{2}$/.test(to);
  const params = { ...base, from_min: toMin(from), to_min: to === "00:00" && from !== "00:00" ? 1440 : toMin(to), tz: TZ };
  const q = useQuery({
    queryKey: ["cost-window", params], enabled: valid,
    queryFn: () => api<{ tz: string; days: WindowDay[] }>("/api/stats/cost-window", params),
  });

  // Every day of the range gets a bar, even a quiet one.
  const byDay = new Map((q.data?.days ?? []).map((d) => [d.day, d]));
  const days: (WindowDay & { label: string; rest: number; tokens: number })[] = [];
  const end = new Date(base.end);
  for (const d = new Date(base.start); d <= end && days.length < 400; d.setDate(d.getDate() + 1)) {
    const key = d.toLocaleDateString("en-CA", { timeZone: TZ });
    if (days.length && days[days.length - 1].day === key) continue;
    const r = byDay.get(key) ?? { day: key, cost_usd: 0, day_cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, llm_calls: 0, runs: 0 };
    days.push({ ...r, label: new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      rest: Math.max(0, r.day_cost_usd - r.cost_usd), tokens: r.input_tokens + r.output_tokens });
  }
  const total = days.reduce((a, d) => a + d.cost_usd, 0);
  const dayTotal = days.reduce((a, d) => a + d.day_cost_usd, 0);
  const tokens = days.reduce((a, d) => a + d.tokens, 0);
  const active = days.filter((d) => d.cost_usd > 0 || d.tokens > 0);
  const peak = active.reduce<typeof days[number] | null>((a, d) => (!a || (metric === "cost" ? d.cost_usd > a.cost_usd : d.tokens > a.tokens) ? d : a), null);
  const span = `${from}–${to}`;

  return (
    <Section title={`Cost by time of day · ${span}`} actions={
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">From
          <TimePick value={from} onChange={(v) => { setFrom(v); keep("imagent.costWindow.from", v); }} /></span>
        <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">to
          <TimePick value={to} onChange={(v) => { setTo(v); keep("imagent.costWindow.to", v); }} /></span>
        <Segmented value={metric} onChange={setMetric} options={[{ id: "cost", label: "Cost" }, { id: "tokens", label: "Tokens" }]} />
      </div>
    }>
      {q.isError ? <ErrorBox error={q.error} /> : (
        <>
          <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-[12.5px] text-ink-3">
            <span><b className="num font-semibold text-ink">{fmtCost(total)}</b> in {span} over {days.length} day{days.length === 1 ? "" : "s"}</span>
            <span><b className="num font-medium text-ink-2">{fmtCost(active.length ? total / active.length : 0)}</b> per active day</span>
            <span><b className="num font-medium text-ink-2">{fmtPct(dayTotal ? total / dayTotal : 0)}</b> of all cost in this range</span>
            <span><b className="num font-medium text-ink-2">{fmtNum(tokens)}</b> tokens</span>
            {peak && <span>highest: <b className="font-medium text-ink-2">{peak.label}</b> ({metric === "cost" ? fmtCost(peak.cost_usd) : fmtNum(peak.tokens)})</span>}
            <span className="ml-auto">times in {TZ}</span>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={days} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="18%">
                <Grid /><XAxis dataKey="label" {...axis} minTickGap={16} />
                <YAxis {...axis} width={56} tickFormatter={(v: number) => (metric === "cost" ? fmtCost(v) : fmtNum(v))} />
                <Tooltip cursor={{ fill: "var(--subtle)" }} content={<WindowTip span={span} />} />
                {metric === "cost" ? (
                  <>
                    <Bar dataKey="cost_usd" name={span} stackId="c" fill="var(--series-1)" maxBarSize={40} />
                    <Bar dataKey="rest" name="Rest of day" stackId="c" fill="var(--series-1)" fillOpacity={0.18} radius={[3, 3, 0, 0]} maxBarSize={40} />
                  </>
                ) : (
                  <>
                    <Bar dataKey="input_tokens" name="Input" stackId="t" fill="var(--series-1)" maxBarSize={40} />
                    <Bar dataKey="output_tokens" name="Output" stackId="t" fill="var(--series-2)" radius={[3, 3, 0, 0]} maxBarSize={40} />
                  </>
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex items-center gap-4 text-[11.5px] text-ink-3">
            {metric === "cost" ? <>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-1)]" />{span}</span>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-1)] opacity-20" />rest of the day</span>
            </> : <>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-1)]" />input</span>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-[var(--series-2)]" />output</span>
            </>}
            <button onClick={() => setShowTable(!showTable)} className="ml-auto hover:text-ink">{showTable ? "Hide" : "Show"} daily numbers</button>
          </div>
          {showTable && (
            <div className="mt-3">
              <Table head={["Day", `Cost ${span}`, "Share of day", "Input tokens", "Output tokens", "Cached", "LLM calls", "Runs"]}
                rows={[...active].reverse().map((d) => [
                  d.label, <span className="text-ink" key="c">{fmtCost(d.cost_usd)}</span>,
                  fmtPct(d.day_cost_usd ? d.cost_usd / d.day_cost_usd : 0), fmtNum(d.input_tokens), fmtNum(d.output_tokens),
                  fmtNum(d.cache_read_tokens), fmtNum(d.llm_calls), fmtNum(d.runs),
                ])} />
            </div>
          )}
        </>
      )}
    </Section>
  );
}

function WindowTip({ active, payload, span }: { active?: boolean; payload?: { payload: WindowDay & { label: string } }[]; span: string }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  const row = (l: string, v: string) => <div className="flex gap-4"><span className="text-ink-3">{l}</span><span className="num ml-auto font-medium">{v}</span></div>;
  return (
    <div className="min-w-[200px] space-y-0.5 rounded-md border border-line bg-bg px-3 py-2 text-[12px] shadow-lg">
      <div className="mb-1 text-ink-3">{d.label} · {span}</div>
      {row("Cost", fmtCost(d.cost_usd))}
      {row("Share of the day", fmtPct(d.day_cost_usd ? d.cost_usd / d.day_cost_usd : 0))}
      {row("Whole day", fmtCost(d.day_cost_usd))}
      {row("Tokens in / out", `${fmtNum(d.input_tokens)} / ${fmtNum(d.output_tokens)}`)}
      {row("Cached", fmtNum(d.cache_read_tokens))}
      {row("LLM calls · runs", `${fmtNum(d.llm_calls)} · ${fmtNum(d.runs)}`)}
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const MINUTES = [0, 15, 30, 45];

/** A 24-hour time picker in the app's own style (the browser's native one ignores the theme). */
function TimePick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [h, m] = value.split(":").map(Number);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const cell = (on: boolean) => `h-7 rounded-md text-[12px] num ${on ? "bg-accent font-medium text-bg" : "text-ink-2 hover:bg-subtle hover:text-ink"}`;
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open}
        className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[12.5px] text-ink num ${open ? "border-accent" : "border-line hover:border-line-strong"}`}>
        <Icon.clock size={12} className="text-ink-3" />{value}
      </button>
      {open && (
        <div role="dialog" className="absolute right-0 z-30 mt-1 w-[248px] rounded-lg border border-line bg-bg p-2.5 shadow-lg">
          <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">Hour</div>
          <div className="grid grid-cols-6 gap-1">
            {Array.from({ length: 24 }, (_, i) => (
              <button key={i} onClick={() => onChange(`${pad(i)}:${pad(m || 0)}`)} className={cell(i === h)}>{pad(i)}</button>
            ))}
          </div>
          <div className="mb-1.5 mt-2.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">Minute</div>
          <div className="grid grid-cols-4 gap-1">
            {MINUTES.map((mm) => (
              <button key={mm} onClick={() => { onChange(`${pad(h || 0)}:${pad(mm)}`); setOpen(false); }} className={cell(mm === m)}>:{pad(mm)}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
