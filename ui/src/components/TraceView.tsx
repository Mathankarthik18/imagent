import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AgentHandoff } from "./AgentView";
import { useCallback, useRef, useState } from "react";
import { api, apiPost, ISSUE_KIND, type Feedback, type Signal, type Span } from "../lib/api";
import { fmtCost, fmtDuration, fmtNum, parseTime } from "../lib/format";
import { useHotkey } from "../lib/keys";
import { FlowView, isScope } from "./FlowView";
import { NowPlaying, PlayerBar, usePlayer } from "./Replay";
import { SpanTree } from "./SpanTree";
import { StepsTree } from "./StepsTree";
import { LiveDot } from "./Live";
import { SpanPanel } from "./SpanPanel";
import { Split } from "./Split";
import { ErrorBox, Panel, Spinner } from "./ui";
import { Icon } from "./icons";
import { Link } from "react-router-dom";
import { pp } from "../lib/project";
import { DiagnosisPanel, useTraceDiagnosis } from "./Diagnosis";
import { EvalRunButton } from "./EvalDetail";
import { Drawer } from "./Drawer";

export function useTrace(traceId: string) {
  return useQuery({
    queryKey: ["trace", traceId],
    queryFn: () => api<{ trace_id: string; spans: Span[]; running?: boolean }>(`/api/traces/${traceId}`),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === traceId ? prev : undefined),
    refetchInterval: (query) => (query.state.data?.running ? 3_000 : false),
  });
}

const EMPTY: Span[] = [];

export function traceStats(spans: Span[]) {
  const ids = new Set(spans.map((s) => s.span_id));
  const root = spans.find((s) => !ids.has(s.parent_span_id)) ?? spans[0];
  const starts = spans.map((s) => parseTime(s.start_time).getTime());
  const t0 = Math.min(...starts);
  const running = spans.some((s) => s.status === "running");
  const t1 = running ? Date.now() : Math.max(...spans.map((s, i) => starts[i] + s.duration_ms));
  return {
    root,
    running,
    duration: Math.max(t1 - t0, 0),
    cost: spans.reduce((a, s) => a + s.cost_usd, 0),
    tokens: spans.reduce((a, s) => a + s.input_tokens + s.output_tokens, 0),
    llm: spans.filter((s) => s.kind === "llm").length,
    tools: spans.filter((s) => s.kind === "tool").length,
    failed: spans.filter((s) => s.status === "error").length,
  };
}

/** Span tree + details for one trace. `[` / `]` step through spans. */
export function TraceView({ traceId, selected, onSelect, splitId = "trace", height = "calc(100vh - 196px)" }: {
  traceId: string; selected: string | null; onSelect: (spanId: string) => void; splitId?: string; height?: string;
}) {
  const q = useTrace(traceId);
  const player = usePlayer(q.data?.spans ?? EMPTY);
  const [main, setMain] = useState<"flow" | "steps">("flow");
  // Space toggles play/pause while replaying.
  useHotkey(" ", (e) => { if (player.on) { e.preventDefault(); if (player.playing) player.pause(); else player.play(); } });
  const order = useRef<string[]>([]);
  const setOrder = useCallback((ids: string[]) => { order.current = ids; }, []);

  const spans = q.data?.spans ?? [];
  const stats = spans.length ? traceStats(spans) : null;
  const current = selected && spans.some((s) => s.span_id === selected) ? selected : stats?.root?.span_id ?? null;

  const step = (dir: 1 | -1) => {
    const ids = order.current;
    if (!ids.length) return;
    const i = current ? ids.indexOf(current) : -1;
    onSelect(ids[Math.min(Math.max(i + dir, 0), ids.length - 1)]);
  };
  useHotkey("]", () => step(1));
  useHotkey("[", () => step(-1));

  if (q.isError) return <ErrorBox error={q.error} />;
  if (q.isPending || !stats) return <Spinner />;
  const span = spans.find((s) => s.span_id === current) ?? spans[0];

  return (
    <div className="space-y-3">
      <div className="num flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-ink-3">
        {!player.on && (
          <button onClick={() => { setMain("flow"); player.start(); }} title="Play the run back as it happened"
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-ink px-2.5 text-[12px] font-medium text-bg"><Icon.play size={11} /> Replay</button>
        )}
        {!player.on && stats.llm > 0 && <TryModel traceId={traceId} root={stats.root} span={span} spans={spans} />}
        {!player.on && <DiagnoseRun traceId={traceId} failed={stats.failed > 0} />}
        {!player.on && stats.root?.kind === "agent" && <EvalRunButton traceId={traceId} />}
        {!player.on && <FlagRun traceId={traceId} />}
        {!player.on && <AgentHandoff kind="trace" id={traceId} />}
        {!player.on && <RunSignals traceId={traceId} onSelect={onSelect} />}
        <span><span className="text-ink">{fmtDuration(stats.duration)}</span> {stats.running ? "so far" : "total"}</span>
        <span><span className="text-ink">{spans.length}</span> spans</span>
        <span><span className="text-ink">{stats.llm}</span> LLM · <span className="text-ink">{stats.tools}</span> tool calls</span>
        <span><span className="text-ink">{fmtNum(stats.tokens)}</span> tokens</span>
        <span><span className="text-ink">{fmtCost(stats.cost)}</span></span>
        {stats.running && <span className="inline-flex items-center gap-1.5 text-accent"><LiveDot /> running · updates every 3s</span>}
        {stats.failed > 0 && <span className="text-critical">{stats.failed} failed span{stats.failed > 1 ? "s" : ""}</span>}
        <span className="ml-auto hidden lg:inline"><kbd>[</kbd> <kbd>]</kbd> step through</span>
      </div>
      <Split id={`${splitId}-flow`} initial={56}
        height={player.on ? `calc(${height} - 66px)` : height}
        left={<Panel className="flex h-full flex-col overflow-hidden">
          {main === "steps" && !player.on ? (
            <>
              <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">Steps</span>
                <span className="text-[12px] text-ink-3">· full tree with timings</span>
                <button onClick={() => setMain("flow")} className="ml-auto rounded px-2 py-0.5 text-[12px] text-ink-2 hover:bg-subtle hover:text-ink">← Back to flow</button>
              </div>
              <div className="min-h-0 flex-1"><SpanTree spans={spans} selectedId={span.span_id} onSelect={(s) => onSelect(s.span_id)} onOrder={setOrder} /></div>
            </>
          ) : <FlowView spans={spans} selectedId={span.span_id} onSelect={(s) => onSelect(s.span_id)} player={player} />}
        </Panel>}
        right={player.on ? <NowPlaying player={player} spans={spans} /> : main === "steps" ? <SpanPanel span={span} /> : (
          <div className="flex h-full min-h-0 flex-col gap-3">
            <div className="min-h-0 flex-1"><SpanPanel span={span} /></div>
            <Panel className="h-[36%] min-h-[160px] shrink-0 overflow-hidden">
              <StepsTree spans={spans} selectedId={span.span_id} onSelect={(s) => onSelect(s.span_id)} onOrder={setOrder} onExpand={() => setMain("steps")} />
            </Panel>
          </div>
        )} />
      {player.on && <PlayerBar player={player} />}
    </div>
  );
}


/** What the rule checks found in this run; click one to jump to the step. */
function RunSignals({ traceId, onSelect }: { traceId: string; onSelect: (spanId: string) => void }) {
  const q = useQuery({ queryKey: ["signals", traceId], queryFn: () => api<Signal[]>(`/api/traces/${traceId}/signals`) });
  if (!q.data?.length) return null;
  // One chip per (category, place), pointing at its biggest step; the count says how many steps.
  const groups = new Map<string, Signal[]>();
  for (const s of q.data) groups.set(`${s.category}|${s.location}`, [...(groups.get(`${s.category}|${s.location}`) ?? []), s]);
  const chips = [...groups.values()];
  return (
    <>
      {chips.slice(0, 3).map((g) => (
        <button key={g[0].category + g[0].location} onClick={() => onSelect(g[0].span_id)}
          title={g.map((s) => s.detail).join("\n")}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#eda100]/40 bg-[#eda100]/5 px-2.5 text-[12px] text-ink-2 hover:text-ink">
          <Icon.warning size={12} className="text-[#eda100]" /> {ISSUE_KIND[g[0].category] ?? g[0].category}
          <span className="max-w-[140px] truncate font-mono text-ink-3">{g[0].location}</span>
          {g.length > 1 && <span className="text-ink-3">×{g.length}</span>}
        </button>
      ))}
      {chips.length > 3 && <span className="text-[12px] text-ink-3" title={chips.slice(3).map((g) => `${ISSUE_KIND[g[0].category]} · ${g[0].location}`).join("\n")}>+{chips.length - 3} more</span>}
    </>
  );
}


/** "Flag for engine": this run went wrong — the next issue scan investigates it first. */
function FlagRun({ traceId }: { traceId: string }) {
  const qc = useQueryClient();
  const fb = useQuery({ queryKey: ["feedback", traceId], queryFn: () => api<Feedback[]>(`/api/traces/${traceId}/feedback`) });
  const flag = useMutation({
    mutationFn: (comment: string) => apiPost<{ id: string }>(`/api/traces/${traceId}/flag`, { comment }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["feedback", traceId] }),
  });
  const flagged = (fb.data ?? []).find((f) => f.key === "flag");
  const negative = (fb.data ?? []).filter((f) => f.key !== "flag" && f.score !== null && f.score < 0.5);
  return (
    <>
      {negative.length > 0 && (
        <span className="text-critical" title={negative.map((f) => f.comment || "👎").join("\n")}>👎 {negative.length} from users</span>
      )}
      {flagged ? (
        <span className="inline-flex h-7 items-center gap-1.5 text-[12px] text-ink-2" title={flagged.comment || "Flagged for the issue engine"}>
          <Icon.warning size={12} className="text-[#eda100]" /> Flagged for engine
        </span>
      ) : (
        <button onClick={() => { const c = window.prompt("What went wrong in this run? (optional)"); if (c !== null) flag.mutate(c); }}
          disabled={flag.isPending} title="Mark this run as wrong — the next issue scan investigates it first"
          className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line px-2.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50">
          <Icon.warning size={12} /> Flag for engine
        </button>
      )}
    </>
  );
}


/** Diagnose this run: root cause and a suggested fix, in a side panel. */
function DiagnoseRun({ traceId, failed }: { traceId: string; failed: boolean }) {
  const [open, setOpen] = useState(false);
  const d = useTraceDiagnosis(traceId, true);
  const state = d.data?.status;
  return (
    <>
      <button onClick={() => setOpen(true)} title="Find the root cause of what went wrong in this run, and a fix"
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-[12px] font-medium hover:border-line-strong hover:text-ink ${failed && !state ? "border-critical/50 text-critical" : "border-line text-ink-2"}`}>
        <Icon.issues size={12} /> {state === "running" ? "Diagnosing…" : state === "done" ? "Diagnosis" : "Diagnose"}
      </button>
      {open && (
        <Drawer title="Diagnose this run" onClose={() => setOpen(false)}>
          <div className="p-4">
            <DiagnosisPanel diagnosis={d.data} startPath={`/api/traces/${traceId}/diagnose`} queryKey={["diagnosis", "trace", traceId]} compact />
          </div>
        </Drawer>
      )}
    </>
  );
}


/** Start an experiment from this run: replay it with another model — for the selected sub-agent
 *  when one is selected. Not offered on experiment replays themselves. */
/** Fields TryModel needs — trace spans and the thread view's lighter spans both fit. */
type RunSpan = { span_id: string; parent_span_id: string; name: string; kind: string; thread_id?: string };

export function TryModel({ traceId, root, span, spans }: { traceId: string; root?: RunSpan | null; span?: RunSpan; spans: RunSpan[] }) {
  if (!root || root.name.startsWith("replay:") || root.thread_id?.startsWith("experiment:")) return null;
  const sub = span ? subAgentOf(span, root, spans) : "";
  const to = `/experiments/new?root=${encodeURIComponent(root.name)}&sources=${traceId}${sub ? `&focus=${encodeURIComponent(sub)}` : ""}`;
  return (
    <Link to={pp(to)} title={sub ? `Replay this run with a different model for ${sub}` : "Replay this run with a different model and compare the answers"}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line px-2.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink">
      <Icon.experiments size={12} /> {sub ? <>Try another model for <span className="max-w-[160px] truncate font-mono">{sub}</span></> : "Try another model"}
    </Link>
  );
}


/** The sub-agent a span belongs to: the span itself or its nearest enclosing sub-agent (an agent
 *  span, or a deepagents sub-agent — a chain run by a tool); a `task` call → the sub-agent it started. */
function subAgentOf(span: RunSpan, root: RunSpan, spans: RunSpan[]): string {
  const byId = new Map(spans.map((s) => [s.span_id, s as never]));
  const kids = (id: string) => spans.filter((s) => s.parent_span_id === id);
  if (span.kind === "tool") {
    const started = kids(span.span_id).find((c) => isScope(c as never, byId));
    if (started) return started.name;
  }
  for (let s: RunSpan | undefined = span; s && s.span_id !== root.span_id; s = byId.get(s.parent_span_id) as RunSpan | undefined) {
    if (isScope(s as never, byId)) return s.name;
  }
  return "";
}
