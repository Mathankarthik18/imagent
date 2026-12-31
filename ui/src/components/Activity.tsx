import { Link } from "react-router-dom";
import type { RunningRun, Work } from "../lib/api";
import { elapsed, useActivity, useNow } from "../lib/live";
import { pp } from "../lib/project";
import { Icon } from "./icons";

const what = (w: Work) => ({
  dataset: `Testing ${w.label}`, experiment: `Experiment ${w.label}`, scoring: `Scoring ${w.count} chat${w.count === 1 ? "" : "s"}`,
  screening: "Checking for issues", diagnosing: `Diagnosing ${w.label}`,
})[w.kind];

const Spin = () => <span className="block size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-line-strong border-t-accent" />;
// One width for every item, so a changing step name never makes the row jump.
const item = "flex h-8 w-56 shrink-0 items-center gap-2 rounded-md border border-line px-2.5 text-[12px] leading-[14px] hover:border-line-strong hover:bg-hover";

function Run({ r, now }: { r: RunningRun; now: number }) {
  return (
    <Link to={pp(`/traces/${r.trace_id}`)} className={item} title={r.stalled ? `${r.name}: no sign of work for ${elapsed(r.last_activity, now)}` : `${r.name}, now: ${r.current.name}`}>
      {r.stalled ? <Icon.warning size={12} className="shrink-0 text-accent" /> : <Spin />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ink">{r.name}</span>
        <span className={`block truncate text-[11px] ${r.stalled ? "text-accent" : "text-ink-3"}`}>{r.stalled ? "gone quiet" : r.current.name}</span>
      </span>
      <span className="num shrink-0 text-[11px] text-ink-3">{elapsed(r.started, now)}</span>
    </Link>
  );
}

function Job({ w }: { w: Work }) {
  const done = w.done ?? 0, total = w.total ?? 0;
  return (
    <Link to={pp(w.to)} className={item} title={`${what(w)}${total ? `: ${done} of ${total} answered` : ""}${w.active ? "" : ", waiting for your app"}`}>
      {w.active ? <Spin /> : <Icon.warning size={12} className="shrink-0 text-accent" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ink">{what(w)}</span>
        {!w.active ? <span className="block truncate text-[11px] text-accent">waiting for your app</span>
          : total > 0 && <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line-strong"><span className="block h-full bg-accent" style={{ width: `${(done / total) * 100}%` }} /></span>}
      </span>
      {total > 0 && <span className="num shrink-0 text-[11px] text-ink-3">{done}/{total}</span>}
    </Link>
  );
}

/** What is happening right now, side by side and always in view: live runs of the app, then imagent's own work.
 *  Sits in the header's free space on a wide screen; on a small one it is a row of its own, only while busy. */
export function Activity({ row = false }: { row?: boolean }) {
  const q = useActivity();
  const runs = [...(q.data?.runs ?? [])].sort((a, b) => Number(a.stalled) - Number(b.stalled) || a.started.localeCompare(b.started));
  const work = q.data?.work ?? [];
  const idle = !runs.length && !work.length;
  const now = useNow(runs.length > 0);
  if (!q.data || (row && idle)) return null;
  const live = runs.filter((r) => !r.stalled).length;
  return (
    <div role="status" aria-label="Activity" className={row ? "flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 md:hidden" : "hidden min-w-0 flex-1 items-center gap-2 md:flex"}>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-ink-3">
        <span className={`size-1.5 rounded-full ${live ? "animate-pulse bg-accent" : "bg-ink-3/50"}`} />
        {idle ? "Nothing running" : <span className="num"><b className="font-semibold text-ink">{live}</b> live</span>}
      </span>
      {!idle && (
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]">
          {work.map((w) => <Job key={w.kind + w.to} w={w} />)}
          {runs.map((r) => <Run key={r.trace_id} r={r} now={now} />)}
          <span className="w-4 shrink-0" />
        </div>
      )}
    </div>
  );
}
