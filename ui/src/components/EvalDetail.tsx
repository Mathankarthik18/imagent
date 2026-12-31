import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, apiPost, type EvalDatasetRow, type EvalMark, type EvalResult, type EvalResultDetail } from "../lib/api";
import { fmtCost, fmtDuration } from "../lib/format";
import { pp } from "../lib/project";
import { useAppState } from "../lib/state";
import { Drawer } from "./Drawer";
import { evalUrl, MARK, ScoreBadge } from "./EvalBits";
import { Icon } from "./icons";
import { CollapsibleMarkdown } from "./Markdown";
import { Time } from "./Time";
import { controlCls } from "./ui";

const POINTS: Partial<Record<EvalMark, number>> = { pass: 1, partial: 0.5, fail: 0 };
const ORDER: EvalMark[] = ["fail", "partial", "unsure", "pass", "na"];
export const evalPath = (id: string) => `/evals/results/${encodeURIComponent(id)}`;

/** One scored answer or conversation: what was said and looked up on the left, the scorecard beside it. */
export function EvalDetail({ r: given, addable = true }: { r: EvalResult; addable?: boolean }) {
  const { project } = useAppState();
  const q = useQuery({
    queryKey: ["eval-result", project, given.id, given.created_at], queryFn: () => api<EvalResultDetail>(evalUrl(project, `/results/${encodeURIComponent(given.id)}`)),
  });
  const more = q.data;
  const r: EvalResult = more ?? given;
  const meta = [r.channel, r.user_name].filter(Boolean).join(" · ");
  return (
    <div className="@container">
      <header className="mb-5">
        <h2 className="line-clamp-4 whitespace-pre-wrap text-[17px] font-semibold leading-6 tracking-[-0.01em] text-ink">{r.question || "—"}</h2>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-3">
          <span>{r.turns ? `Conversation, ${r.turns.length} turns` : "Answer"}{meta && ` · ${meta}`}</span>
          <Time value={r.run_start} />
          {r.duration_ms > 0 && <span className="num" title={r.turns ? "Time spent answering, all turns" : "Time to answer"}>{fmtDuration(r.duration_ms)}</span>}
          {r.run_cost > 0 && <span className="num" title="What answering cost">{fmtCost(r.run_cost)}</span>}
          {r.turns ? <Link to={pp(`/threads/${encodeURIComponent(r.item_id)}`)} className="text-ink-2 hover:text-ink">Open chat →</Link>
            : r.trace_id && more?.stored !== false && <Link to={pp(`/traces/${r.trace_id}`)} className="text-ink-2 hover:text-ink">Open full run →</Link>}
        </div>
      </header>
      <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_minmax(300px,360px)] @3xl:items-start">
        <div className="space-y-4 @3xl:sticky @3xl:top-0 @3xl:col-start-2 @3xl:row-start-1">
          <Scorecard r={r} />
          {addable && r.trace_id && more?.stored !== false && <AddToDataset traceId={r.trace_id} />}
        </div>
        <div className="min-w-0 space-y-6 @3xl:col-start-1 @3xl:row-start-1">
          {r.turns ? <Turns turns={r.turns} /> : (
            <>
              <Block title="Answer">{r.answer ? <CollapsibleMarkdown text={r.answer} maxHeight={560} /> : <p className="text-ink-3">No answer.</p>}</Block>
              {more && more.expected.length > 0 && <Block title="A good answer must contain"><ul className="list-disc space-y-1 pl-5 text-[14px] text-ink-2">{more.expected.map((e) => <li key={e}>{e}</li>)}</ul></Block>}
              {more?.stored === false ? <p className="text-[13.5px] text-ink-3">The run itself is no longer stored, so what it looked up can't be shown.</p>
                : more && <Block title="What it looked up" hint={more.lookups.length ? "Check the answer against this" : undefined}><Lookups list={more.lookups} /></Block>}
              {more?.facts && <Block title="What it already knew about the person" hint="Saved from earlier chats"><CollapsibleMarkdown text={more.facts} maxHeight={140} /></Block>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-[13.5px] font-medium text-ink">{title}{hint && <span className="text-[13px] font-normal text-ink-3">{hint}</span>}</h3>
      {children}
    </section>
  );
}

function Scorecard({ r }: { r: EvalResult }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const go = useMutation({
    mutationFn: () => apiPost<{ result: EvalResult }>(evalUrl(project, `/results/${encodeURIComponent(r.id)}/explain`), {}),
    onSuccess: () => { for (const k of ["eval-result", "eval-results", "eval-trace", "eval-run", "eval-status"]) qc.invalidateQueries({ queryKey: [k] }); },
  });
  const explained = r.checks.some((c) => c.reason);
  const critical = r.checks.filter((c) => c.critical && c.result === "fail");
  const counted = r.checks.filter((c) => c.result in POINTS);
  const total = counted.reduce((a, c) => a + c.weight, 0), got = counted.reduce((a, c) => a + c.weight * (POINTS[c.result] ?? 0), 0);
  const done = r.status === "done";
  const why = !done ? "No score" : r.passed ? "Passed" : "Failed";
  const because = !done ? r.summary : r.passed ? "" : critical.length ? `because ${critical.map((c) => `“${c.name}”`).join(" and ")} must pass` : "because the score is under the pass mark";
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <div className={`border-b px-4 py-4 ${!done ? "border-line" : r.passed ? "border-line bg-good/5" : "border-line bg-critical/5"}`}>
        <div className="flex items-end gap-3">
          {done && <span className={`num text-[38px] font-semibold leading-9 tracking-[-0.03em] ${r.passed ? "text-good" : "text-critical"}`}>{Math.round(r.score)}</span>}
          <span className="min-w-0 text-[14px] leading-5"><span className="font-semibold text-ink">{why}</span>{because && <span className="text-ink-2"> {because}</span>}</span>
        </div>
        {explained && r.summary && <p className="mt-3 text-[14px] leading-5 text-ink-2">{r.summary}</p>}
      </div>
      {r.checks.length > 0 && (
        <ul className="divide-y divide-line/70">
          {[...r.checks].sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result)).map((c) => {
            const pts = POINTS[c.result];
            return (
              <li key={c.id} className="px-4 py-3 text-[13.5px]">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 font-medium text-ink">{c.name}</span>
                  <span className={`shrink-0 font-medium ${MARK[c.result].cls}`}>{MARK[c.result].text}</span>
                </div>
                {c.reason && <p className="mt-1 leading-5 text-ink-2">{c.reason}</p>}
                <p className="num mt-0.5 text-[12.5px] text-ink-3">{[
                  pts == null ? "not counted" : `${pts * c.weight} of ${c.weight} point${c.weight === 1 ? "" : "s"}`, c.critical && "must pass",
                  !c.reason && c.p != null && `judge ${Math.round(c.p * 100)}% sure`, c.quick && c.quick !== c.result && `first marked ${MARK[c.quick].text.toLowerCase()}`,
                ].filter(Boolean).join(" · ")}</p>
              </li>
            );
          })}
        </ul>
      )}
      {(r.answer || r.turns) && r.status !== "skipped" && !explained && (
        <div className="border-t border-line px-4 py-3.5">
          <button onClick={() => go.mutate()} disabled={go.isPending} className="h-8 w-full rounded-md bg-ink px-3 text-[14px] font-medium text-bg disabled:opacity-40">{go.isPending ? "Reading it again…" : "Explain it"}</button>
          <p className={`mt-2 text-[12.5px] leading-4 ${go.isError ? "text-critical" : "text-ink-3"}`}>{go.isError ? (go.error as Error).message : "An AI model checks it again and gives a reason for each mark. The score can change."}</p>
        </div>
      )}
      <p className="num border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">{done && total > 0 && `${got} of ${total} points · `}<span className="font-mono">{r.model.replace(/^~/, "")}</span> · {r.judge_cost > 0 && r.judge_cost < 0.0001 ? "under $0.0001" : fmtCost(r.judge_cost)}</p>
    </div>
  );
}

const pretty = (t: string) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; } };

function Lookups({ list }: { list: EvalResultDetail["lookups"] }) {
  const [open, setOpen] = useState("");
  if (!list.length) return <p className="text-[14px] text-ink-3">Nothing. It answered without using any tool.</p>;
  return (
    <ul className="divide-y divide-line/70 overflow-hidden rounded-xl border border-line">
      {list.map((t) => {
        const on = open === t.span_id, args = t.input.replace(/^\{\s*\}$/, "");
        return (
          <li key={t.span_id}>
            <button onClick={() => setOpen(on ? "" : t.span_id)} aria-expanded={on} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13.5px] hover:bg-hover">
              <Icon.chevronRight size={12} className={`shrink-0 text-ink-3 ${on ? "rotate-90" : ""}`} />
              <span className="shrink-0 font-mono text-[13px] text-ink">{t.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-ink-3">{args}</span>
              {t.status === "error" && <span className="shrink-0 text-critical">failed</span>}
              <span className="num shrink-0 text-ink-3">{fmtDuration(t.duration_ms)}</span>
            </button>
            {on && <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-line/70 bg-panel px-4 py-3 font-mono text-[12.5px] leading-[18px] text-ink-2">{pretty(t.output) || "(empty)"}</pre>}
          </li>
        );
      })}
    </ul>
  );
}

/** A graded conversation, turn by turn. */
function Turns({ turns }: { turns: NonNullable<EvalResult["turns"]> }) {
  return (
    <ol className="space-y-6">
      {turns.map((t, i) => (
        <li key={t.trace_id}>
          <div className="mb-2 flex gap-3">
            <span className="num mt-2 w-4 shrink-0 text-right text-[13px] text-ink-3" title={`Turn ${i + 1}`}>{i + 1}</span>
            <p className="min-w-0 whitespace-pre-wrap rounded-xl bg-subtle px-3.5 py-2 text-[14px] leading-5 text-ink">{t.question || "—"}</p>
          </div>
          <div className="pl-7">
            {t.answer ? <CollapsibleMarkdown text={t.answer} maxHeight={220} /> : <p className="text-[14px] text-ink-3">No text.</p>}
            <div className="mt-1.5 flex flex-wrap gap-x-4 text-[13px] text-ink-3">
              <Link to={pp(`/traces/${t.trace_id}`)} className="hover:text-ink">Open full run →</Link>
              {t.tools.length > 0 && <span className="min-w-0 truncate">Looked up with <span className="font-mono text-[12.5px]">{t.tools.join(", ")}</span></span>}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Keep a real question as a test case, with the points a good answer must contain. */
function AddToDataset({ traceId }: { traceId: string }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const sets = useQuery({ queryKey: ["eval-datasets", project], queryFn: () => api<EvalDatasetRow[]>(evalUrl(project, "/datasets")) });
  const [did, setDid] = useState("");
  const [expected, setExpected] = useState("");
  const [open, setOpen] = useState(false);
  const target = did || sets.data?.[0]?.id || "";
  const add = useMutation({
    mutationFn: () => apiPost(evalUrl(project, `/datasets/${target}/items`), { trace_id: traceId, expected: expected.split("\n") }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["eval-datasets"] }),
  });
  if (!sets.data) return null;
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-line text-[13.5px] text-ink-2 hover:border-line-strong hover:text-ink"><Icon.plus size={12} /> Keep as a test question</button>;
  return (
    <div className="rounded-xl border border-line px-4 py-3">
      <div className="mb-2 text-[13.5px] font-medium text-ink">Keep as a test question</div>
      {!sets.data.length ? <p className="text-[13.5px] text-ink-3">Create one under <Link className="text-accent hover:underline" to={pp("/evals?tab=datasets")}>Evals › Datasets</Link> first.</p>
        : add.isSuccess ? <p className="inline-flex items-center gap-1.5 text-[13.5px] text-good"><Icon.check size={13} /> Added. It will be asked in the next run.</p> : (
          <>
            <textarea rows={2} value={expected} onChange={(e) => setExpected(e.target.value)} className={`${controlCls} h-auto w-full py-1.5 leading-5`}
              placeholder={"Optional: what a good answer must contain, one point per line\ne.g. Says who the charterer is and until when"} />
            <div className="mt-2 flex items-center gap-2">
              <select value={target} onChange={(e) => setDid(e.target.value)} className={controlCls} aria-label="Dataset">
                {sets.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <button onClick={() => add.mutate()} disabled={add.isPending} className="h-7 rounded-md bg-ink px-3 text-[13.5px] font-medium text-bg disabled:opacity-40">Add question</button>
              {add.isError && <span className="text-[13px] text-critical">{(add.error as Error).message}</span>}
            </div>
          </>
        )}
    </div>
  );
}

/** On a run: its score, or a button to score it now. */
export function EvalRunButton({ traceId }: { traceId: string }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const key = ["eval-trace", project, traceId];
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: key, queryFn: () => api<{ result: EvalResult | null }>(evalUrl(project, `/traces/${traceId}`)) });
  const run = useMutation({
    mutationFn: () => apiPost<{ result: EvalResult }>(evalUrl(project, `/traces/${traceId}`), {}),
    onSuccess: (d) => { qc.setQueryData(key, d); qc.invalidateQueries({ queryKey: ["eval-results"] }); setOpen(true); },
  });
  const r = q.data?.result;
  return (
    <>
      <button onClick={() => (r ? setOpen(true) : run.mutate())} disabled={run.isPending} title={r ? "Checklist score" : "Score this answer against the checklist (one judge call)"}
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[13px] text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50">
        <Icon.evals size={12} /> {run.isPending ? "Scoring…" : r ? <ScoreBadge r={r} /> : "Evaluate"}
      </button>
      {run.isError && <span className="text-critical">{(run.error as Error).message}</span>}
      {open && r && (
        <Drawer title="Score" href={pp(evalPath(r.id))} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            {!r.run_id && <button onClick={() => run.mutate()} disabled={run.isPending} className="text-[13px] text-ink-3 hover:text-ink">{run.isPending ? "Scoring…" : "Score again"}</button>}
            <EvalDetail r={r} addable={!r.run_id} />
          </div>
        </Drawer>
      )}
    </>
  );
}
