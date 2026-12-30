import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, apiPost, type EvalDatasetRow, type EvalMark, type EvalResult } from "../lib/api";
import { fmtCost } from "../lib/format";
import { pp } from "../lib/project";
import { useAppState } from "../lib/state";
import { Drawer } from "./Drawer";
import { Icon } from "./icons";
import { Markdown } from "./Markdown";
import { controlCls } from "./ui";

export const evalUrl = (project: string, path: string) => `/api/evals/${encodeURIComponent(project)}${path}`;
const label = "text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3";
const MARK: Record<EvalMark, { text: string; cls: string }> = {
  pass: { text: "Pass", cls: "text-good" }, partial: { text: "Partly", cls: "text-accent" },
  fail: { text: "Fail", cls: "text-critical" }, na: { text: "n/a", cls: "text-ink-3" },
};

/** "84" in green, "61 failed" in red, or why there is no score. */
export function ScoreBadge({ r }: { r: EvalResult }) {
  if (r.status !== "done") return <span className="text-ink-3">{r.status === "skipped" ? "skipped" : "not scored"}</span>;
  return (
    <span className={`num inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${r.passed ? "text-good" : "text-critical"}`}>
      {Math.round(r.score)}{!r.passed && <span className="rounded bg-critical/10 px-1.5 py-px text-[11px]">Failed</span>}
    </span>
  );
}

/** One scored answer: the checklist with reasons, the question and the answer. */
export function EvalDetail({ r, addable = true }: { r: EvalResult; addable?: boolean }) {
  const critical = r.checks.filter((c) => c.critical && c.result === "fail");
  return (
    <div className="space-y-5">
      <div className={`rounded-xl border px-4 py-3 ${r.status !== "done" ? "border-line" : r.passed ? "border-good/40 bg-good/5" : "border-critical/40 bg-critical/5"}`}>
        <div className="flex flex-wrap items-baseline gap-3">
          {r.status === "done" && <span className={`num text-[26px] font-semibold leading-8 ${r.passed ? "text-good" : "text-critical"}`}>{Math.round(r.score)}</span>}
          <span className="text-[13px] font-medium text-ink">
            {r.status !== "done" ? "No score" : r.passed ? "Passed" : critical.length ? `Failed: ${critical.map((c) => c.name).join(", ")} is critical` : "Failed: score too low"}
          </span>
          {r.trace_id && <Link to={pp(`/traces/${r.trace_id}`)} className="ml-auto text-[12px] text-ink-3 hover:text-ink">Open run →</Link>}
        </div>
        {r.summary && <p className="mt-1 text-[13px] leading-5 text-ink-2">{r.summary}</p>}
      </div>
      {r.checks.length > 0 && (
        <ul className="divide-y divide-line/70 rounded-xl border border-line">
          {r.checks.map((c) => (
            <li key={c.id} className="flex gap-3 px-4 py-2.5 text-[12.5px]">
              <span className={`w-12 shrink-0 font-medium ${MARK[c.result].cls}`}>{MARK[c.result].text}</span>
              <span className="min-w-0">
                <span className="font-medium text-ink">{c.name}</span>
                {c.critical && <span className="ml-1.5 text-[11px] text-ink-3">critical</span>}
                {c.reason && <span className="mt-0.5 block leading-5 text-ink-2">{c.reason}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <div className={`${label} mb-1.5`}>Question{r.channel ? ` · ${r.channel}` : ""}</div>
        <p className="whitespace-pre-wrap text-[13px] text-ink">{r.question || "—"}</p>
      </div>
      <div>
        <div className={`${label} mb-1.5`}>Answer</div>
        {r.answer ? <Markdown text={r.answer} className="max-w-[80ch] text-[13px]" /> : <p className="text-[13px] text-ink-3">No answer.</p>}
      </div>
      {addable && r.trace_id && <AddToDataset traceId={r.trace_id} />}
      <p className="text-[11.5px] text-ink-3">Judged by {r.model} · {fmtCost(r.judge_cost)}</p>
    </div>
  );
}

/** Keep a real question as a test case, with the points a good answer must contain. */
export function AddToDataset({ traceId }: { traceId: string }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const sets = useQuery({ queryKey: ["eval-datasets", project], queryFn: () => api<EvalDatasetRow[]>(evalUrl(project, "/datasets")) });
  const [did, setDid] = useState("");
  const [expected, setExpected] = useState("");
  const target = did || sets.data?.[0]?.id || "";
  const add = useMutation({
    mutationFn: () => apiPost(evalUrl(project, `/datasets/${target}/items`), { trace_id: traceId, expected: expected.split("\n") }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["eval-datasets"] }),
  });
  if (!sets.data) return null;
  return (
    <div className="rounded-xl border border-line px-4 py-3">
      <div className={`${label} mb-2`}>Add to a dataset</div>
      {!sets.data.length ? <p className="text-[12.5px] text-ink-3">Create one under <Link className="text-accent hover:underline" to={pp("/evals?tab=datasets")}>Evals › Datasets</Link> first.</p>
        : add.isSuccess ? <p className="inline-flex items-center gap-1.5 text-[12.5px] text-good"><Icon.check size={13} /> Added. It will be asked in the next run.</p> : (
          <>
            <textarea rows={2} value={expected} onChange={(e) => setExpected(e.target.value)} className={`${controlCls} h-auto w-full py-1.5 leading-5`}
              placeholder={"Optional: what a good answer must contain, one point per line\ne.g. Says who the charterer is and until when"} />
            <div className="mt-2 flex items-center gap-2">
              <select value={target} onChange={(e) => setDid(e.target.value)} className={controlCls} aria-label="Dataset">
                {sets.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <button onClick={() => add.mutate()} disabled={add.isPending} className="h-7 rounded-md bg-ink px-3 text-[12.5px] font-medium text-bg disabled:opacity-40">Add question</button>
              {add.isError && <span className="text-[12px] text-critical">{(add.error as Error).message}</span>}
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
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50">
        <Icon.evals size={12} /> {run.isPending ? "Scoring…" : r ? <ScoreBadge r={r} /> : "Evaluate"}
      </button>
      {run.isError && <span className="text-critical">{(run.error as Error).message}</span>}
      {open && r && (
        <Drawer title="Checklist score" onClose={() => setOpen(false)}>
          <div className="space-y-4 p-4">
            {!r.run_id && <button onClick={() => run.mutate()} disabled={run.isPending} className="text-[12px] text-ink-3 hover:text-ink">{run.isPending ? "Scoring…" : "Score again"}</button>}
            <EvalDetail r={r} addable={!r.run_id} />
          </div>
        </Drawer>
      )}
    </>
  );
}
