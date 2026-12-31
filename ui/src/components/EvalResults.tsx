import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, apiPost, type EvalMark, type EvalResult, type EvalResults, type EvalStatus } from "../lib/api";
import { pp } from "../lib/project";
import { useAppState, useBaseParams } from "../lib/state";
import { Drawer } from "./Drawer";
import { evalUrl, MARK } from "./EvalBits";
import { EvalDetail, evalPath } from "./EvalDetail";
import { Icon } from "./icons";
import { Time } from "./Time";
import { Button, controlCls, Empty, ErrorBox, Segmented, Spinner } from "./ui";

type Show = "all" | "look" | "passed" | "other";
const isProblem = (m: EvalMark) => m === "fail" || m === "partial" || m === "unsure";
/** Worth a person's time: it failed, or the judge couldn't decide on something critical. */
const needsLook = (r: EvalResult) => r.status === "error" || (r.status === "done" && (!r.passed || r.checks.some((c) => c.critical && c.result === "unsure")));
const shown: Record<Show, (r: EvalResult) => boolean> = {
  all: () => true, look: needsLook, passed: (r) => r.status === "done" && r.passed, other: (r) => r.status !== "done",
};

const CLOSED = "imagent.evals.closed";
const loadClosed = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(CLOSED) ?? "[]")); } catch { return new Set<string>(); } };

type Group = { key: string; thread: string; rows: EvalResult[]; total: number };
const ms = (t: string) => Date.parse(/[Z+]/.test(t.slice(10)) ? t : `${t}Z`);
const NEW_CHAT_AFTER = 24 * 3600_000; // a Signal thread never ends: a longer silence starts a new chat, as in scoring

/** Newest first; answers from one chat stay together, in the order they were asked. */
function byChat(rows: EvalResult[]): Group[] {
  const threads = new Map<string, EvalResult[]>();
  for (const r of [...rows].sort((a, b) => ms(a.run_start) - ms(b.run_start))) {
    const k = r.thread_id || r.id;
    threads.set(k, [...(threads.get(k) ?? []), r]);
  }
  const out: Group[] = [];
  for (const [thread, list] of threads) {
    list.forEach((r, i) => {
      if (i && ms(r.run_start) - ms(list[i - 1].run_start) <= NEW_CHAT_AFTER) { const g = out[out.length - 1]; g.rows.push(r); g.total++; }
      else out.push({ key: r.id, thread, rows: [r], total: 1 });
    });
  }
  const last = (g: Group) => ms(g.rows[g.rows.length - 1].run_start);
  return out.sort((a, b) => last(b) - last(a));
}

const DOT: Record<EvalMark, string> = {
  pass: "bg-good/60", partial: "bg-accent", fail: "bg-critical", na: "bg-line-strong", unsure: "border border-ink-3",
};

/** Scores of single answers, or of whole conversations: how it's going, what goes wrong, and the list to work through. */
export function EvalResultsView({ st, chats }: { st: EvalStatus; chats: boolean }) {
  const { project, rangeLabel } = useAppState();
  const base = useBaseParams();
  const qc = useQueryClient();
  const [show, setShow] = useState<Show>("all");
  const [check, setCheck] = useState("");
  const [channel, setChannel] = useState("");
  const [find, setFind] = useState("");
  const [open, setOpen] = useState("");
  const [closed, setClosed] = useState(loadClosed);
  const q = useQuery({
    queryKey: ["eval-results", project, chats, base.start, base.end, channel],
    queryFn: () => api<EvalResults>(evalUrl(project, "/results"), { start: base.start, end: base.end, channel, chats: String(chats) }), refetchInterval: 15_000,
  });
  const recent = useMutation({
    mutationFn: () => apiPost<{ started: number }>(evalUrl(project, `/recent?limit=20&chats=${chats}`), {}),
    onSuccess: () => { for (const s of [5, 12, 25]) setTimeout(() => qc.invalidateQueries({ queryKey: ["eval-results"] }), s * 1000); },
  });
  const noun = chats ? "conversation" : "answer";
  const all = q.data?.rows ?? [];
  const term = find.trim().toLowerCase();
  const matching = all.filter((r) => (!check || r.checks.some((c) => c.id === check && isProblem(c.result)))
    && (!term || `${r.question} ${r.answer} ${r.user_name} ${r.summary} ${(r.turns ?? []).map((t) => `${t.question} ${t.answer}`).join(" ")}`.toLowerCase().includes(term)));
  const visible = new Set(matching.filter(shown[show]).map((r) => r.id));
  const groups = byChat(all).map((g) => ({ ...g, rows: g.rows.filter((r) => visible.has(r.id)) })).filter((g) => g.rows.length);
  // Closed chats stay closed on the next visit. While filtering they open, so no match is hidden.
  const filtering = !!check || !!term || show !== "all";
  const isOpen = (g: Group) => filtering || !closed.has(g.key);
  const toggle = (gs: Group[], open: boolean) => {
    const next = new Set(closed);
    for (const g of gs) { if (open) next.delete(g.key); else next.add(g.key); }
    setClosed(next);
    try { localStorage.setItem(CLOSED, JSON.stringify([...next].slice(-500))); } catch { /* private window: not remembered */ }
  };
  const chatGroups = groups.filter((g) => g.total > 1);
  const rows = groups.flatMap((g) => g.rows); // the order on screen, so previous/next follows it
  const at = rows.findIndex((r) => r.id === open);
  const current = all.find((r) => r.id === open);
  const step = useCallback((d: number) => { const n = rows[at + d]; if (n) setOpen(n.id); }, [rows, at]);

  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,select") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j") step(1);
      if (e.key === "k") step(-1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [open, step]);

  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const d = q.data;
  const recentButton = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button onClick={() => !recent.isPending && recent.mutate()} title="Uses the judge, within the monthly cap">{recent.isPending ? "Starting…" : `Score last 20 ${noun}s`}</Button>
      {recent.data && <span className="text-[13px] text-ink-3">{recent.data.started ? `Scoring ${recent.data.started}…` : `No unscored ${noun}s found.`}</span>}
      {recent.isError && <span className="text-[13px] text-critical">{(recent.error as Error).message}</span>}
    </span>
  );
  if (!all.length) {
    const seen = Object.values(st.channels_7d).reduce((a, b) => a + b, 0);
    return (
      <div className="rounded-xl border border-line">
        <Empty title={`No scored ${noun}s in ${rangeLabel.toLowerCase()}`} action={recentButton}
          hint={!seen ? `No ${st.settings.channels.join(" or ")} chats in the last 7 days. Only runs your app labels with a chat channel are scored; email and scheduled runs never are.`
            : chats ? "A conversation is scored once it has two or more questions and has been quiet for 15 minutes."
              : st.settings.enabled ? "New chats are scored a minute or two after the answer." : "Start scoring new chats above, or score the ones you already have."} />
      </div>
    );
  }
  const count = (s: Show) => matching.filter(shown[s]).length;
  const passed = d.n - d.failed;
  return (
    <div className="space-y-6">
      <div className="grid overflow-hidden rounded-xl border border-line lg:grid-cols-[248px_minmax(0,1fr)]">
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-line px-5 py-4 max-lg:border-b lg:flex-col lg:items-stretch lg:justify-center lg:border-r">
          <div>
            <div className="flex items-baseline gap-2">
              <span className={`num text-[34px] font-semibold leading-9 tracking-[-0.02em] ${d.score != null && d.score < st.settings.threshold ? "text-critical" : "text-ink"}`}>{d.score == null ? "–" : Math.round(d.score)}</span>
              <span className="text-[13px] text-ink-3">average · pass mark {st.settings.threshold}</span>
            </div>
            <p className="mt-1 text-[14px] text-ink-2">{d.n ? <>{passed} of {d.n} passed{d.failed > 0 && <>, <span className="font-medium text-critical">{d.failed} failed</span></>}</> : `No ${noun} could be scored`}</p>
          </div>
          {d.days.length > 1 && <Days days={d.days} threshold={st.settings.threshold} />}
        </div>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] content-center gap-x-3 gap-y-0.5 p-2.5">
          {[...d.checks].sort((a, b) => b.fail * 2 + b.partial - a.fail * 2 - a.partial).map((c) => {
            const n = c.pass + c.partial + c.fail, on = check === c.id;
            const bad = [c.fail && `${c.fail} failed`, c.partial && `${c.partial} partly`].filter(Boolean).join(" · ") || (c.unsure ? `${c.unsure} not sure` : "");
            const all = [`${c.pass} passed`, `${c.partial} partly`, `${c.fail} failed`, `${c.unsure} not sure`, `${c.na} didn't apply`].join(", ");
            return (
              <li key={c.id} className="min-w-0">
                <button onClick={() => { setCheck(on ? "" : c.id); setShow("all"); }} disabled={!bad} aria-pressed={on} title={`${c.name}: ${all}`}
                  className={`block w-full rounded-md px-2.5 py-2 text-left text-[13.5px] ${on ? "bg-subtle" : bad ? "hover:bg-hover" : ""}`}>
                  <span className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                    <span className={`num shrink-0 text-[13px] ${c.fail ? "text-critical" : "text-ink-3"}`}>{bad || (n ? "all pass" : "didn't apply")}</span>
                  </span>
                  <span className="mt-1.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-subtle">
                    {([["bg-critical", c.fail], ["bg-accent", c.partial], ["bg-line-strong", c.pass]] as const).map(([cls, v]) => v > 0 && <span key={cls} className={cls} style={{ width: `${(v / (n || 1)) * 100}%` }} />)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented value={show} onChange={setShow} options={([["all", "All"], ["look", "Needs a look"], ["passed", "Passed"], ["other", "Not scored"]] as const)
            .filter(([id]) => id !== "other" || count("other") > 0 || show === "other").map(([id, l]) => ({ id, label: `${l} ${count(id)}` }))} />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search" aria-label="Search" className={`${controlCls} w-44`} />
          {st.settings.channels.length > 1 && (
            <select value={channel} onChange={(e) => setChannel(e.target.value)} className={controlCls} aria-label="Channel">
              <option value="">All channels</option>{st.settings.channels.map((c) => <option key={c}>{c}</option>)}
            </select>
          )}
          {check && (
            <button onClick={() => setCheck("")} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-subtle px-2.5 text-[13px] font-medium text-ink">
              {d.checks.find((c) => c.id === check)?.name} <Icon.close size={11} />
            </button>
          )}
          <span className="ml-auto inline-flex flex-wrap items-center gap-2">
            {chatGroups.length > 1 && !filtering && (
              <Button onClick={() => toggle(chatGroups, !chatGroups.some(isOpen))}>{chatGroups.some(isOpen) ? "Close all chats" : "Open all chats"}</Button>
            )}
            {recentButton}
          </span>
        </div>
        {!rows.length ? <div className="rounded-xl border border-line"><Empty title={show === "look" ? "Nothing needs a look" : "Nothing matches"} /></div> : (
          <ul className="divide-y divide-line/70 overflow-hidden rounded-xl border border-line">
            {groups.map((g) => g.total < 2 ? <li key={g.key}><Row r={g.rows[0]} chats={chats} active={g.rows[0].id === open} onOpen={() => setOpen(g.rows[0].id)} /></li> : (
              <li key={g.key}>
                <GroupHead g={g} open={isOpen(g)} toggle={() => toggle([g], !isOpen(g))} />
                {isOpen(g) && (
                  <ul className="mb-2 ml-5 border-l-2 border-line">
                    {g.rows.map((r) => <li key={r.id}><Row r={r} chats={chats} active={r.id === open} onOpen={() => setOpen(r.id)} /></li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        {all.length >= 200 && <p className="mt-2 text-[13px] text-ink-3">The latest 200 are listed. Pick a shorter time range to see older ones.</p>}
      </div>

      {current && (
        <Drawer href={pp(evalPath(current.id))} onClose={() => setOpen("")} title={(
          <span className="flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate">{chats ? "Conversation" : "Answer"}{at >= 0 && <span className="num ml-2 font-normal text-ink-3">{at + 1} of {rows.length}</span>}</span>
            {([[-1, "Previous (k)", Icon.chevronLeft], [1, "Next (j)", Icon.chevronRight]] as const).map(([dir, label, I]) => (
              <button key={dir} onClick={() => step(dir)} disabled={at < 0 || !rows[at + dir]} title={label} aria-label={label}
                className="inline-flex size-7 items-center justify-center rounded-md text-ink-2 hover:bg-subtle hover:text-ink disabled:opacity-30"><I size={14} /></button>
            ))}
          </span>)}>
          <EvalDetail key={current.id} r={current} />
        </Drawer>
      )}
    </div>
  );
}

/** Above answers that came from one chat: how many, and how the chat went as a whole. Closed, it also says what was asked and how the answers did. */
function GroupHead({ g, open, toggle }: { g: Group; open: boolean; toggle: () => void }) {
  const r = g.rows[g.rows.length - 1];
  const chat = r.chat && ms(r.chat.run_start) >= ms(g.rows[0].run_start) ? r.chat : null;
  const failed = g.rows.filter((x) => x.status === "done" && !x.passed).length;
  return (
    <div className={`flex items-start gap-x-3 px-4 pt-3 text-[13px] text-ink-3 ${open ? "pb-1" : "pb-3"}`}>
      <button onClick={toggle} aria-expanded={open} className="group flex min-w-0 flex-1 items-start gap-2 text-left">
        <Icon.chevronRight size={13} className={`mt-[3px] shrink-0 transition-transform group-hover:text-ink ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0">
          <span className="font-medium text-ink-2 group-hover:text-ink">One chat, {g.rows.length < g.total ? `${g.rows.length} of ${g.total}` : g.total} questions</span>
          {!open && (
            <>
              <span className="mt-0.5 block truncate text-[14px] font-medium text-ink">{g.rows[0].question || "—"}</span>
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-[13px]">
                <span className="num">Scores {g.rows.map((x, i) => <span key={x.id}>{i > 0 && ", "}<span className={x.status !== "done" ? "" : x.passed ? "text-good" : "text-critical"}>{x.status === "done" ? Math.round(x.score) : "–"}</span></span>)}</span>
                {failed > 0 && <span className="font-medium text-critical">{failed} failed</span>}
              </span>
            </>
          )}
        </span>
      </button>
      <span className="flex shrink-0 flex-wrap justify-end gap-x-3">
        {chat ? <Link to={pp(evalPath(chat.id))} className="hover:text-ink">Whole chat: <span className={`num font-medium ${chat.passed ? "text-good" : "text-critical"}`}>{Math.round(chat.score)}</span> →</Link>
          : <span className="max-sm:hidden" title="A chat is scored as a whole after 15 quiet minutes">Whole chat: not scored yet</span>}
        <Link to={pp(`/threads/${encodeURIComponent(g.thread)}`)} className="hover:text-ink">Open chat →</Link>
        {!open && <span className="max-sm:hidden"><Time value={r.run_start} /></span>}
      </span>
    </div>
  );
}

function Row({ r, chats, active, onOpen }: { r: EvalResult; chats: boolean; active: boolean; onOpen: () => void }) {
  const problems = r.checks.filter((c) => isProblem(c.result));
  const turns = chats ? r.turns?.length : 0;
  return (
      <button onClick={onOpen} className={`flex w-full items-start gap-4 px-4 py-3 text-left ${active ? "bg-subtle" : "hover:bg-hover"}`}>
        <span className={`num w-8 shrink-0 text-[16px] font-semibold leading-5 ${r.status !== "done" ? "text-ink-3" : r.passed ? "text-good" : "text-critical"}`}>{r.status === "done" ? Math.round(r.score) : "–"}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium leading-5 text-ink">{r.question || "—"}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-ink-3">
            {r.status !== "done" ? <span className="truncate">{r.summary}</span> : problems.length ? problems.map((c) => (
              <span key={c.id} className={MARK[c.result].cls}>{c.name}: {MARK[c.result].text.toLowerCase()}</span>
            )) : <span>No problems found</span>}
          </span>
        </span>
        <span className="shrink-0 text-right text-[13px] leading-5 text-ink-3 max-sm:hidden">
          <span className="flex items-center justify-end gap-3">
            <span className="flex items-center gap-1" aria-hidden>{r.checks.map((c) => <span key={c.id} title={`${c.name}: ${MARK[c.result].text}`} className={`size-2 rounded-[2px] ${DOT[c.result]}`} />)}</span>
            <Time value={r.run_start} />
          </span>
          <span className="block max-w-56 truncate">{[turns ? `${turns} turns` : "", r.channel, r.user_name].filter(Boolean).join(" · ")}</span>
        </span>
      </button>
  );
}

function Days({ days, threshold }: { days: EvalResults["days"]; threshold: number }) {
  const label = (d: string) => new Date(`${d}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div style={{ maxWidth: days.length * 36 }} className="min-w-28">
      <div className="relative flex h-10 items-end gap-1" role="img" aria-label={`Average score per day: ${days.map((d) => `${label(d.day)} ${Math.round(d.score)}`).join(", ")}`}>
        <span className="absolute inset-x-0 border-t border-dashed border-line-strong" style={{ bottom: `${threshold}%` }} />
        {days.map((d) => (
          <span key={d.day} title={`${label(d.day)}: ${Math.round(d.score)}, ${d.failed} of ${d.n} failed`} className="flex h-full flex-1 items-end">
            <span className={`w-full rounded-t-[3px] ${d.score < threshold ? "bg-critical" : "bg-ink-3/60"}`} style={{ height: `${Math.max(3, d.score)}%` }} />
          </span>
        ))}
      </div>
      <div className="num mt-1.5 flex justify-between whitespace-nowrap text-[12px] text-ink-3"><span>{label(days[0].day)}</span><span>{label(days[days.length - 1].day)}</span></div>
    </div>
  );
}
