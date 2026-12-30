import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Drawer } from "../components/Drawer";
import { EvalDetail, evalUrl, ScoreBadge } from "../components/EvalBits";
import { Icon } from "../components/icons";
import { Time } from "../components/Time";
import { controlCls, Empty, ErrorBox, framedTable, PageHeader, Section, Segmented, Spinner, StatStrip, td, th } from "../components/ui";
import { api, apiPost, type EvalCheck, type EvalDatasetDetail, type EvalDatasetRow, type EvalIdentity, type EvalResult, type EvalResults,
  type EvalRun, type EvalRunDetail, type EvalSettings, type EvalStatus, type EvalVersion } from "../lib/api";
import { fmtCost, fmtDuration, fmtPct } from "../lib/format";
import { pp } from "../lib/project";
import { useAppState, useBaseParams } from "../lib/state";

const primary = "inline-flex h-7 items-center gap-1.5 rounded-md bg-ink px-3 text-[12.5px] font-medium text-bg disabled:opacity-40";
const ghost = "inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12.5px] text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40";
const area = `${controlCls} h-auto w-full py-1.5 leading-5`;
type Tab = "results" | "checklist" | "datasets";
const TABS: { id: Tab; label: string }[] = [{ id: "results", label: "Results" }, { id: "checklist", label: "Checklist" }, { id: "datasets", label: "Datasets" }];

const useStatus = () => {
  const { project } = useAppState();
  return useQuery({ queryKey: ["eval-status", project], queryFn: () => api<EvalStatus>(evalUrl(project, "/status")), refetchInterval: 20_000 });
};

function useSaveSettings() {
  const { project } = useAppState();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: Partial<EvalSettings>) => apiPost<EvalSettings>(evalUrl(project, "/settings"), b, "PATCH"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["eval-status"] }),
  });
}

/** Scoring is paused because the judge refuses calls. */
function JudgeProblem() {
  const why = useStatus().data?.problem;
  return why ? (
    <div className="flex items-start gap-2.5 rounded-lg border border-accent/40 bg-accent/5 px-4 py-3 text-[12.5px] leading-5 text-ink">
      <Icon.warning size={14} className="mt-0.5 shrink-0 text-accent" />
      <span className="flex-1">Scoring is paused: {why}. Answers wait and are scored once it works again; it retries every 5 minutes.</span>
      <Link to={pp("/settings?s=model")} className="shrink-0 font-medium text-accent hover:underline">Fix in Settings →</Link>
    </div>
  ) : null;
}

const Err = ({ m }: { m: { isError: boolean; error: unknown } }) => (m.isError ? <p className="mt-2 text-[12.5px] text-critical">{(m.error as Error).message}</p> : null);

export function Evals() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get("tab"))?.id ?? "results";
  const st = useStatus();
  const save = useSaveSettings();
  const s = st.data?.settings;
  return (
    <div className="space-y-5">
      <PageHeader title="Evals" meta="Are chat answers good, and is the new version better than the old one?">
        {s && (
          <>
            <span className="text-[12px] text-ink-3">{fmtCost(st.data!.month_spend)} of {fmtCost(s.monthly_cap_usd)} this month</span>
            <button className={s.enabled ? ghost : primary} disabled={save.isPending} onClick={() => save.mutate({ enabled: !s.enabled })}
              title={s.enabled ? "Stop scoring new chats" : "Score every new web and Signal answer from now on"}>
              {s.enabled ? <><span className="size-1.5 rounded-full bg-good" /> Scoring new chats · Stop</> : "Start scoring new chats"}
            </button>
          </>
        )}
      </PageHeader>
      <Err m={save} />
      <JudgeProblem />
      <div role="tablist" className="flex gap-6 border-b border-line">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setParams({ tab: t.id }, { replace: true })}
            className={`-mb-px border-b-2 pb-2.5 pt-1 text-[13.5px] ${tab === t.id ? "border-ink font-semibold text-ink" : "border-transparent text-ink-3 hover:text-ink-2"}`}>{t.label}</button>
        ))}
      </div>
      {st.isError ? <ErrorBox error={st.error} /> : !st.data ? <Spinner /> : tab === "results" ? <Results st={st.data} />
        : tab === "checklist" ? <Checklist key={JSON.stringify(s)} st={st.data} /> : <Datasets />}
    </div>
  );
}

// ── Results ─────────────────────────────────────────────────────────────────

function Results({ st }: { st: EvalStatus }) {
  const { project, rangeLabel } = useAppState();
  const base = useBaseParams();
  const qc = useQueryClient();
  const [only, setOnly] = useState<"" | "failed" | "passed" | "other">("");
  const [channel, setChannel] = useState("");
  const [open, setOpen] = useState<EvalResult | null>(null);
  const q = useQuery({
    queryKey: ["eval-results", project, base.start, base.end, only, channel],
    queryFn: () => api<EvalResults>(evalUrl(project, "/results"), { start: base.start, end: base.end, only, channel }), refetchInterval: 15_000,
  });
  const recent = useMutation({
    mutationFn: () => apiPost<{ started: number }>(evalUrl(project, "/recent?limit=20"), {}),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ["eval-results"] }), 8000),
  });
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const d = q.data;
  const chats = Object.values(st.channels_7d).reduce((a, b) => a + b, 0);
  const past = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className={ghost} disabled={recent.isPending} onClick={() => recent.mutate()} title="One judge call per chat, within the monthly cap">Score last 20 chats</button>
      {recent.data && <span className="text-[12px] text-ink-3">{recent.data.started ? `Scoring ${recent.data.started}…` : "No unscored chats found."}</span>}
    </span>
  );
  return (
    <div className="space-y-6">
      {chats === 0 && (
        <p className="rounded-lg border border-line px-4 py-3 text-[12.5px] leading-5 text-ink-2">
          No {st.settings.channels.join(" or ")} chats in the last 7 days. Only runs your app labels with a chat <span className="font-mono">channel</span> count;
          email, scheduled and automatic runs are never scored.
        </p>
      )}
      <StatStrip items={[
        { label: "Average score", value: d.score == null ? "–" : Math.round(d.score), sub: `pass mark ${st.settings.threshold}` },
        { label: "Failed", value: d.n ? fmtPct(d.failed / d.n) : "–", sub: `${d.failed} of ${d.n} answers`, tone: d.failed ? "critical" : undefined },
        { label: "Chats, last 7 days", value: chats, sub: Object.entries(st.channels_7d).map(([k, v]) => `${v} ${k}`).join(" · ") || "none" },
        { label: "Judge", value: <span className="font-mono text-[13px]">{st.judge_model || "not set"}</span>, sub: `${fmtCost(st.month_spend)} this month` },
      ]} />
      {d.n > 0 && (
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0">
          <Section title="Score per day">
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={d.days} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey="day" tick={{ fill: "var(--text-3)", fontSize: 11 }} tickLine={false} axisLine={{ stroke: "var(--border)" }}
                    tickFormatter={(v: string) => new Date(`${v}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })} />
                  <YAxis domain={[0, 100]} width={32} tick={{ fill: "var(--text-3)", fontSize: 11 }} tickLine={false} axisLine={false} />
                  <Tooltip cursor={{ fill: "var(--subtle)" }} content={({ active, payload }) => (active && payload?.length ? (
                    <div className="rounded-md border border-line bg-bg px-3 py-2 text-[12px] shadow-lg">
                      <div className="text-ink-3">{payload[0].payload.day}</div>
                      <div className="font-medium">Score {payload[0].payload.score} · {payload[0].payload.failed} of {payload[0].payload.n} failed</div>
                    </div>) : null)} />
                  <Bar dataKey="score" maxBarSize={28} radius={[3, 3, 0, 0]}>
                    {d.days.map((x) => <Cell key={x.day} fill={x.score < st.settings.threshold ? "var(--critical)" : "var(--series-1)"} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Section>
          <Section title="Which checks fail">
            <ul className="space-y-2.5">
              {[...d.checks].sort((a, b) => b.fail + b.partial - a.fail - a.partial).map((c) => {
                const n = c.pass + c.partial + c.fail || 1;
                return (
                  <li key={c.id} className="text-[12.5px]">
                    <div className="flex gap-2"><span className="text-ink-2">{c.name}</span>
                      <span className="num ml-auto text-ink-3">{c.fail} failed{c.partial ? ` · ${c.partial} partly` : ""} of {c.pass + c.partial + c.fail}</span></div>
                    <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-subtle">
                      <span className="bg-good" style={{ width: `${(c.pass / n) * 100}%` }} /><span className="bg-accent" style={{ width: `${(c.partial / n) * 100}%` }} />
                      <span className="bg-critical" style={{ width: `${(c.fail / n) * 100}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Section>
        </div>
      )}
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented value={only} onChange={setOnly} options={[{ id: "", label: "All" }, { id: "failed", label: "Failed" }, { id: "passed", label: "Passed" }, { id: "other", label: "Not scored" }]} />
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className={controlCls} aria-label="Channel">
            <option value="">All channels</option>{st.settings.channels.map((c) => <option key={c}>{c}</option>)}
          </select>
          <span className="text-[12px] text-ink-3">{rangeLabel}</span>
          <span className="ml-auto">{past}</span>
        </div>
        <Err m={recent} />
        {!d.rows.length ? <Empty title="No scored answers here" hint="Review the checklist, then start scoring new chats or score the last 20." /> : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className={`${framedTable} min-w-[760px] text-[12.5px]`}>
              <thead><tr><th className={`${th} pl-4`}>Score</th><th className={th}>Question</th><th className={th}>What the judge said</th><th className={th}>From</th><th className={`${th} pr-4 text-right`}>When</th></tr></thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.id} onClick={() => setOpen(r)} className="cursor-pointer hover:bg-hover">
                    <td className={`${td} pl-4`}><ScoreBadge r={r} /></td>
                    <td className={`${td} max-w-[280px] truncate text-ink`}>{r.question || "—"}</td>
                    <td className={`${td} max-w-[380px] truncate text-ink-2`}>{r.summary}</td>
                    <td className={`${td} max-w-[160px] truncate text-ink-3`}>{[r.channel, r.user_name].filter(Boolean).join(" · ")}</td>
                    <td className={`${td} whitespace-nowrap pr-4 text-right text-ink-3`}><Time value={r.run_start} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && <Drawer title="Checklist score" onClose={() => setOpen(null)}><div className="p-4"><EvalDetail r={open} /></div></Drawer>}
    </div>
  );
}

// ── Checklist ───────────────────────────────────────────────────────────────

function Checklist({ st }: { st: EvalStatus }) {
  const [list, setList] = useState<EvalCheck[]>(st.settings.checklist);
  const [threshold, setThreshold] = useState(String(st.settings.threshold));
  const [cap, setCap] = useState(String(st.settings.monthly_cap_usd));
  const [model, setModel] = useState(st.settings.model);
  const save = useSaveSettings();
  const set = (i: number, p: Partial<EvalCheck>) => setList(list.map((c, k) => (k === i ? { ...c, ...p } : c)));
  const field = (l: string, el: ReactNode, hint: string) => (
    <label className="block text-[12.5px]"><span className="font-medium text-ink">{l}</span><span className="mt-1.5 block">{el}</span><span className="mt-1 block text-[11.5px] leading-4 text-ink-3">{hint}</span></label>
  );
  return (
    <div className="max-w-4xl space-y-6">
      <p className="max-w-[80ch] text-[13px] leading-5 text-ink-2">
        A judge model marks each check pass, partly, fail or n/a. The score is the weighted share that passed. An answer <b className="font-medium text-ink">fails</b> when
        it scores under the pass mark, or when a <b className="font-medium text-ink">critical</b> check fails, whatever the score.
      </p>
      <ul className="divide-y divide-line/70 rounded-xl border border-line">
        {list.map((c, i) => (
          <li key={i} className={`space-y-2 px-4 py-3 ${c.on ? "" : "opacity-50"}`}>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-2">
              <input type="checkbox" checked={c.on} onChange={(e) => set(i, { on: e.target.checked })} aria-label={`Use ${c.name}`} />
              <input value={c.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Check name" className={`${controlCls} min-w-0 flex-1 font-medium`} />
              <label className="inline-flex items-center gap-1.5" title="How much it counts in the score">Weight
                <select value={c.weight} onChange={(e) => set(i, { weight: Number(e.target.value) })} className={controlCls}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></label>
              <label className="inline-flex items-center gap-1.5" title="Failing this one fails the answer"><input type="checkbox" checked={c.critical} onChange={(e) => set(i, { critical: e.target.checked })} /> Critical</label>
              <button onClick={() => setList(list.filter((_, k) => k !== i))} className="text-ink-3 hover:text-critical" aria-label={`Remove ${c.name}`}><Icon.close size={13} /></button>
            </div>
            <textarea rows={2} value={c.description} onChange={(e) => set(i, { description: e.target.value })} placeholder="What must be true for this to pass?" className={area} />
          </li>
        ))}
      </ul>
      <button className={ghost} onClick={() => setList([...list, { id: "", name: "", description: "", weight: 1, critical: false, on: true }])}><Icon.plus size={12} /> Add a check</button>
      <div className="grid gap-6 sm:grid-cols-3">
        {field("Pass mark", <input inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/\D/g, ""))} className={`${controlCls} w-24`} />, "0–100. Under it, the answer fails.")}
        {field("Monthly cap, USD", <input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^\d.]/g, ""))} className={`${controlCls} w-24`} />, "Scoring of new chats stops here. Separate from the issue engine's cap; dataset runs count too.")}
        {field("Judge model", <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={st.judge_model || "project's AI model"} className={`${controlCls} w-full font-mono`} />, "Empty: the project's AI model. A stronger judge is fairer.")}
      </div>
      <div className="flex items-center gap-3">
        <button className={primary} disabled={save.isPending} onClick={() => save.mutate({ checklist: list, threshold: Number(threshold || 0), monthly_cap_usd: Number(cap || 0), model })}>Save checklist</button>
        {save.isSuccess && <span className="text-[12.5px] text-good">Saved. Applies to answers scored from now on.</span>}
      </div>
      <Err m={save} />
    </div>
  );
}

// ── Datasets ────────────────────────────────────────────────────────────────

function Datasets() {
  const { project } = useAppState();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const q = useQuery({ queryKey: ["eval-datasets", project], queryFn: () => api<EvalDatasetRow[]>(evalUrl(project, "/datasets")), refetchInterval: 15_000 });
  const create = useMutation({
    mutationFn: () => apiPost<{ id: string }>(evalUrl(project, "/datasets"), { name }), onSuccess: (d) => navigate(pp(`/evals/datasets/${d.id}`)),
  });
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  return (
    <div className="space-y-5">
      <p className="max-w-[80ch] text-[13px] leading-5 text-ink-2">
        A dataset is a fixed set of chat questions. Run it on the version you have now, make the big change, run it again, and compare the two.
      </p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New dataset, e.g. Core chat questions" className={`${controlCls} w-72`} />
        <button className={primary} disabled={!name.trim() || create.isPending}>Create</button>
      </form>
      <Err m={create} />
      {!q.data.length ? <Empty title="No datasets yet" hint="Create one, then type questions or add real chats from Results." /> : (
        <ul className="divide-y divide-line/70 rounded-xl border border-line">
          {q.data.map((d) => (
            <li key={d.id}><Link to={pp(`/evals/datasets/${d.id}`)} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-[13px] hover:bg-hover">
              <span className="min-w-0 flex-1"><span className="font-medium text-ink">{d.name}</span><span className="ml-2 text-[12px] text-ink-3">{d.items} question{d.items === 1 ? "" : "s"}</span></span>
              {d.runs.length ? <span className="num text-[12px] text-ink-2">{d.runs.map((r) => `${r.version}: ${r.score == null ? "running" : Math.round(r.score)}`).join("  ←  ")}</span>
                : <span className="text-[12px] text-ink-3">not run yet</span>}
              <Icon.chevronRight size={13} className="text-ink-3" />
            </Link></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EvalDataset() {
  const { datasetId = "" } = useParams();
  const { project } = useAppState();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["eval-dataset", project, datasetId];
  const q = useQuery({
    queryKey: key, queryFn: () => api<EvalDatasetDetail>(evalUrl(project, `/datasets/${datasetId}`)),
    refetchInterval: (x) => (x.state.data?.runs.some((r) => r.status === "running") ? 4000 : false),
  });
  const people = useQuery({ queryKey: ["eval-people", project], queryFn: () => api<EvalIdentity[]>(evalUrl(project, "/identities")) });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const edit = useMutation({ mutationFn: (b: object) => apiPost(evalUrl(project, `/datasets/${datasetId}`), b, "PATCH"), onSuccess: refresh });
  const [pair, setPair] = useState<[string, string]>(["", ""]);
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const d = q.data;
  const finished = d.runs.filter((r) => r.graded > 0);
  const newer = pair[1] || finished[0]?.id || "", older = pair[0] || finished.find((r) => r.id !== newer)?.id || "";
  return (
    <div className="space-y-8">
      <div>
        <div className="mb-1 text-[12px] text-ink-3"><Link to={pp("/evals?tab=datasets")} className="hover:text-ink">Evals › Datasets</Link></div>
        <PageHeader title={d.name} meta={`${d.items.length} question${d.items.length === 1 ? "" : "s"}`}>
          <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" title="The app answers with this person's organisation and access">Ask as
            <select className={`${controlCls} max-w-56`} value={d.identity.user_id ? `${d.identity.user_id}|${d.identity.org_id}` : ""}
              onChange={(e) => { const p = people.data?.find((x) => `${x.user_id}|${x.org_id}` === e.target.value); if (p) edit.mutate({ identity: { user_id: p.user_id, org_id: p.org_id, role: p.role, user_name: p.user_name } }); }}>
              <option value="">Choose a person</option>
              {d.identity.user_id && !people.data?.some((p) => p.user_id === d.identity.user_id && p.org_id === d.identity.org_id) &&
                <option value={`${d.identity.user_id}|${d.identity.org_id}`}>{d.identity.user_name || d.identity.user_id}</option>}
              {(people.data ?? []).map((p) => <option key={p.user_id + p.org_id} value={`${p.user_id}|${p.org_id}`}>{p.user_name || p.user_id}</option>)}
            </select></label>
          <button className={ghost} onClick={() => { if (confirm(`Delete the dataset “${d.name}”?`)) edit.mutate({ deleted: true }, { onSuccess: () => navigate(pp("/evals?tab=datasets")) }); }}>Delete</button>
        </PageHeader>
        <Err m={edit} />
      </div>
      <JudgeProblem />
      <RunBox d={d} onStarted={refresh} />
      {d.runs.length > 0 && <Runs runs={d.runs} older={older} newer={newer} pick={(o, n) => setPair([o, n])} refresh={refresh} />}
      {finished.length > 0 && <CompareRuns newer={newer} older={older} />}
      <Questions d={d} refresh={refresh} />
    </div>
  );
}

function RunBox({ d, onStarted }: { d: EvalDatasetDetail; onStarted: () => void }) {
  const { project } = useAppState();
  const v = useQuery({ queryKey: ["eval-versions", project], queryFn: () => api<EvalVersion[]>(evalUrl(project, "/versions")), refetchInterval: 5000 });
  const [agent, setAgent] = useState("");
  const [repeats, setRepeats] = useState(1);
  const [note, setNote] = useState("");
  const target = v.data?.find((x) => x.agent === agent)?.agent ?? v.data?.[0]?.agent ?? "";
  const start = useMutation({ mutationFn: () => apiPost(evalUrl(project, `/datasets/${d.id}/runs`), { agent: target, repeats, note }), onSuccess: () => { setNote(""); onStarted(); } });
  return (
    <div className="rounded-xl border border-line px-4 py-3.5">
      {!v.data ? <Spinner /> : !v.data.length && d.runs.some((r) => r.status === "running" && r.answered < r.total) ? (
        <p className="text-[12.5px] leading-5 text-ink-2">The connected version is busy answering. It shows up here again between questions and when the run is finished.</p>
      ) : !v.data.length ? (
        <p className="text-[12.5px] leading-5 text-ink-2"><b className="font-medium text-ink">No app version is connected.</b> Start the version you want to test with <span className="font-mono">IMAGENT_EXPERIMENTS=true</span>. It appears here by its commit. To compare old and new side by side, start both.</p>
      ) : (
        <form className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-2" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
          Run on
          <select value={target} onChange={(e) => setAgent(e.target.value)} className={`${controlCls} font-mono`} aria-label="Version">
            {v.data.map((x) => <option key={x.agent} value={x.agent}>{x.version} · {x.host}</option>)}
          </select>
          <select value={repeats} onChange={(e) => setRepeats(Number(e.target.value))} className={controlCls} aria-label="Times" title="AI answers vary: asking more than once gives a steadier score">
            <option value={1}>once each</option><option value={2}>2 times each</option><option value={3}>3 times each</option>
          </select>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, e.g. before new memory" className={`${controlCls} w-56`} />
          <button className={primary} disabled={start.isPending || !d.items.length || !d.identity.user_id}>Run {d.items.length * repeats} question{d.items.length * repeats === 1 ? "" : "s"}</button>
          <span className="w-full text-[11.5px] text-ink-3">{!d.identity.user_id ? "Choose who to ask as first." : "Reads live data. Anything that sends, changes or searches email is blocked. Costs one full agent answer plus one judge call per question."}</span>
        </form>
      )}
      <Err m={start} />
    </div>
  );
}

function Runs({ runs, older, newer, pick, refresh }: { runs: EvalRun[]; older: string; newer: string; pick: (o: string, n: string) => void; refresh: () => void }) {
  const { project } = useAppState();
  const stop = useMutation({ mutationFn: (id: string) => apiPost(evalUrl(project, `/runs/${id}/cancel`), {}), onSuccess: refresh });
  return (
    <Section title="Runs">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className={`${framedTable} min-w-[820px] text-[12.5px]`}>
          <thead><tr>{["Old", "New", "Version", "Score", "Passed", "Avg time", "Cost", "Started"].map((h, i) => <th key={h} className={`${th} ${i < 2 ? "w-10 pl-4" : i > 2 ? "text-right" : ""} last:pr-4`}>{h}</th>)}</tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className={`${td} pl-4`}><input type="radio" name="old" disabled={!r.graded} checked={older === r.id} onChange={() => pick(r.id, newer === r.id ? older : newer)} aria-label={`Old: ${r.version}`} /></td>
                <td className={`${td} pl-4`}><input type="radio" name="new" disabled={!r.graded} checked={newer === r.id} onChange={() => pick(older === r.id ? newer : older, r.id)} aria-label={`New: ${r.version}`} /></td>
                <td className={td}><span className="font-mono text-ink">{r.version}</span>{r.note && <span className="ml-2 text-ink-3">{r.note}</span>}</td>
                <td className={`${td} num text-right font-medium text-ink`}>{r.score == null ? "–" : Math.round(r.score)}</td>
                <td className={`${td} num text-right`}>{r.status === "running" ? <span className="text-accent">{r.answered} of {r.total} scored <button className="ml-1 text-ink-3 hover:text-critical" onClick={() => stop.mutate(r.id)}>stop</button></span> : `${r.passed} of ${r.graded}`}</td>
                <td className={`${td} num text-right text-ink-2`}>{r.avg_ms ? fmtDuration(r.avg_ms) : "–"}</td>
                <td className={`${td} num text-right text-ink-2`} title={`${fmtCost(r.run_cost)} answers + ${fmtCost(r.judge_cost)} judge`}>{fmtCost(r.run_cost + r.judge_cost)}</td>
                <td className={`${td} whitespace-nowrap pr-4 text-right text-ink-3`}><Time value={r.created_at} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Err m={stop} />
    </Section>
  );
}

const avg = (rs: EvalResult[]) => { const d = rs.filter((r) => r.status === "done"); return d.length ? d.reduce((a, r) => a + r.score, 0) / d.length : null; };
const passes = (rs: EvalResult[]) => { const d = rs.filter((r) => r.status === "done"); return d.length ? d.filter((r) => r.passed).length / d.length : null; };

/** Old vs new, question by question. */
function CompareRuns({ older, newer }: { older: string; newer: string }) {
  const { project } = useAppState();
  const load = (id: string) => ({ queryKey: ["eval-run", project, id], enabled: !!id, queryFn: () => api<EvalRunDetail>(evalUrl(project, `/runs/${id}`)), refetchInterval: 6000 });
  const n = useQuery(load(newer)), o = useQuery(load(older));
  const [open, setOpen] = useState<EvalResult | null>(null);
  if (n.isError) return <ErrorBox error={n.error} />;
  if (!n.data || (older && !o.data)) return <Spinner />;
  const prev = new Map((older ? o.data!.items : []).map((i) => [i.id, i]));
  // A pass that turns into a fail (or back) outranks a few points either way; smaller moves are judge noise.
  const rows = n.data.items.map((i) => {
    const old = prev.get(i.id);
    const a = old ? avg(old.results) : null, b = avg(i.results), pa = old ? passes(old.results) : null, pb = passes(i.results);
    const move = a == null || b == null || pa == null || pb == null ? "" : pb > pa ? "better" : pb < pa ? "worse" : b - a >= 10 ? "better" : a - b >= 10 ? "worse" : "same";
    return { i, old, a, b, move };
  }).sort((x, y) => ["worse", "better", "same", ""].indexOf(x.move) - ["worse", "better", "same", ""].indexOf(y.move));
  const count = (m: string) => rows.filter((r) => r.move === m).length;
  const comparable = !older || n.data.hash === o.data!.hash;
  const cell = (rs: EvalResult[] | undefined) => (!rs?.length ? <span className="text-ink-3">–</span> : (
    <span className="inline-flex flex-wrap gap-1.5">{rs.map((r) => <button key={r.id} onClick={() => setOpen(r)} className="rounded border border-line px-1.5 py-0.5 hover:border-line-strong"><ScoreBadge r={r} /></button>)}</span>));
  return (
    <Section title={older ? `Old ${o.data!.version} → new ${n.data.version}` : `Answers of ${n.data.version}`}>
      {older && (
        <div className="mb-3 flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-xl border border-line px-4 py-3 text-[13px]">
          <span className="num text-[20px] font-semibold text-ink">{o.data!.score == null ? "–" : Math.round(o.data!.score)} → {n.data.score == null ? "–" : Math.round(n.data.score)}</span>
          <span className="text-critical">{count("worse")} worse</span><span className="text-good">{count("better")} better</span><span className="text-ink-3">{count("same")} the same</span>
          {!comparable && <span className="w-full text-[12.5px] text-accent">The checklist or pass mark changed between these runs, so the scores don't compare fairly. Run the old version again.</span>}
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className={`${framedTable} min-w-[640px] text-[12.5px]`}>
          <thead><tr><th className={`${th} pl-4`}>Question</th>{older && <th className={th}>Old</th>}<th className={th}>{older ? "New" : "Score"}</th>{older && <th className={`${th} pr-4 text-right`}>Change</th>}</tr></thead>
          <tbody>
            {rows.map(({ i, old, a, b, move }) => (
              <tr key={i.id}>
                <td className={`${td} max-w-[460px] pl-4 text-ink`}><span className="line-clamp-2">{i.question}</span></td>
                {older && <td className={td}>{cell(old?.results)}</td>}
                <td className={td}>{cell(i.results)}</td>
                {older && <td className={`${td} num pr-4 text-right font-medium ${move === "worse" ? "text-critical" : move === "better" ? "text-good" : "text-ink-3"}`}>
                  {move ? `${move === "same" ? "same" : move} ${b! - a! >= 0 ? "+" : "−"}${Math.abs(Math.round(b! - a!))}` : old ? "–" : "new question"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <Drawer title="Checklist score" onClose={() => setOpen(null)}><div className="p-4"><EvalDetail r={open} addable={false} /></div></Drawer>}
    </Section>
  );
}

function Questions({ d, refresh }: { d: EvalDatasetDetail; refresh: () => void }) {
  const { project } = useAppState();
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: async () => { for (const question of text.split("\n").map((l) => l.trim()).filter(Boolean)) await apiPost(evalUrl(project, `/datasets/${d.id}/items`), { question }); },
    onSuccess: () => setText(""), onSettled: refresh,
  });
  return (
    <Section title="Questions">
      <div className="mb-3">
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} className={area} placeholder={"Type or paste questions, one per line\nWho is Krait's charterer now?"} />
        <button className={`${primary} mt-2`} disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>{add.isPending ? "Adding…" : "Add questions"}</button>
        <Err m={add} />
      </div>
      {d.items.length > 0 && <ul className="divide-y divide-line/70 rounded-xl border border-line">{d.items.map((i) => <Question key={i.id} i={i} refresh={refresh} />)}</ul>}
    </Section>
  );
}

function Question({ i, refresh }: { i: EvalDatasetDetail["items"][number]; refresh: () => void }) {
  const { project } = useAppState();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(i.expected.join("\n"));
  useEffect(() => setText(i.expected.join("\n")), [i.expected]);
  const save = useMutation({ mutationFn: (b: object) => apiPost(evalUrl(project, `/items/${i.id}`), b, "PATCH"), onSuccess: () => { setOpen(false); refresh(); } });
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex items-start gap-3">
        <button onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left">
          <span className="text-ink">{i.question}</span>
          <span className="mt-0.5 block text-[12px] text-ink-3">{i.expected.length ? `Must: ${i.expected.join(" · ")}` : "No expected points: scored on the checklist only"}{i.history ? " · with earlier conversation" : ""}</span>
        </button>
        {i.source_trace_id && <Link to={pp(`/traces/${i.source_trace_id}`)} className="text-[12px] text-ink-3 hover:text-ink">real chat</Link>}
        <button onClick={() => save.mutate({ deleted: true })} className="mt-0.5 text-ink-3 hover:text-critical" aria-label="Remove question"><Icon.close size={13} /></button>
      </div>
      {open && (
        <div className="mt-2">
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} className={area} placeholder={"What a good answer must contain, one point per line"} />
          <p className="mt-1 text-[11.5px] text-ink-3">Runs read live data, so prefer points that stay true, like “names the charterer and the redelivery date”, over today's exact figures.</p>
          <button className={`${primary} mt-2`} disabled={save.isPending} onClick={() => save.mutate({ expected: text.split("\n") })}>Save points</button>
        </div>
      )}
      <Err m={save} />
    </li>
  );
}
