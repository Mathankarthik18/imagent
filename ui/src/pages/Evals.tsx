import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Drawer } from "../components/Drawer";
import { evalUrl, ScoreBadge } from "../components/EvalBits";
import { EvalDetail, evalPath } from "../components/EvalDetail";
import { EvalResultsView } from "../components/EvalResults";
import { Icon } from "../components/icons";
import { Time } from "../components/Time";
import { controlCls, ErrorBox, framedTable, PageHeader, Section, Segmented, Spinner, td, th } from "../components/ui";
import { api, apiPost, type EvalAskState, type EvalCheck, type EvalDatasetDetail, type EvalDatasetRow, type EvalIdentity, type EvalResult,
  type EvalRun, type EvalRunDetail, type EvalSettings, type EvalStatus, type EvalSuggestion, type EvalVersion } from "../lib/api";
import { fmtCost, fmtDuration } from "../lib/format";
import { useActivity } from "../lib/live";
import { pp } from "../lib/project";
import { useAppState } from "../lib/state";

const primary = "inline-flex h-7 items-center gap-1.5 rounded-md bg-ink px-3 text-[12.5px] font-medium text-bg disabled:opacity-40";
const ghost = "inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12.5px] text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40";
const area = `${controlCls} h-auto w-full py-1.5 leading-5`;
type Tab = "results" | "chats" | "checklist" | "datasets";
const TABS: { id: Tab; label: string }[] = [{ id: "results", label: "Answers" }, { id: "chats", label: "Conversations" }, { id: "datasets", label: "Datasets" }, { id: "checklist", label: "Checklist" }];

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
            <span className="text-[12px] text-ink-3" title={`Judge: ${st.data!.judge_model || "not set"}`}>{fmtCost(st.data!.month_spend)} of {fmtCost(s.monthly_cap_usd)} this month</span>
            <button className={s.enabled ? ghost : primary} disabled={save.isPending} onClick={() => save.mutate({ enabled: !s.enabled })}
              title={s.enabled ? "Stop scoring new chats" : "Score every new web and Signal answer from now on"}>
              {s.enabled ? <><span className="size-1.5 rounded-full bg-good" /> Scoring new chats · Stop</> : "Start scoring new chats"}
            </button>
          </>
        )}
      </PageHeader>
      <Err m={save} />
      <JudgeProblem />
      <div role="tablist" className="flex gap-6 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] border-line">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setParams({ tab: t.id }, { replace: true })}
            className={`-mb-px whitespace-nowrap border-b-2 pb-2.5 pt-1 text-[13.5px] ${tab === t.id ? "border-accent font-semibold text-accent" : "border-transparent text-ink-3 hover:text-ink-2"}`}>{t.label}</button>
        ))}
      </div>
      {st.isError ? <ErrorBox error={st.error} /> : !st.data ? <Spinner /> : tab === "results" || tab === "chats" ? <EvalResultsView key={tab} st={st.data} chats={tab === "chats"} />
        : tab === "checklist" ? <Checklist key={JSON.stringify(s)} st={st.data} /> : <Datasets />}
    </div>
  );
}

/** A score on its own page, for sharing or opening in a new tab. */
export function EvalResultPage() {
  const { resultId = "" } = useParams();
  const { project } = useAppState();
  const q = useQuery({ queryKey: ["eval-result", project, resultId], queryFn: () => api<EvalResult>(evalUrl(project, `/results/${encodeURIComponent(resultId)}`)) });
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const r = q.data, set = r.run_id && !r.turns;
  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-3 text-[12px] text-ink-3">
        <Link to={pp(set ? "/evals?tab=datasets" : r.turns ? "/evals?tab=chats" : "/evals")} className="hover:text-ink">Evals › {set ? "Datasets" : r.turns ? "Conversations" : "Answers"}</Link>
      </div>
      <EvalDetail r={r} addable={!r.run_id} />
    </div>
  );
}

// ── Checklist ───────────────────────────────────────────────────────────────

type Scope = "checklist" | "chat_checklist";

function Checklist({ st }: { st: EvalStatus }) {
  const [scope, setScope] = useState<Scope>("checklist");
  const [lists, setLists] = useState<Record<Scope, EvalCheck[]>>({ checklist: st.settings.checklist, chat_checklist: st.settings.chat_checklist });
  const [chats, setChats] = useState(st.settings.chats);
  const [threshold, setThreshold] = useState(String(st.settings.threshold));
  const [cap, setCap] = useState(String(st.settings.monthly_cap_usd));
  const [model, setModel] = useState(st.settings.model);
  const save = useSaveSettings();
  const list = lists[scope];
  const setList = (l: EvalCheck[]) => setLists({ ...lists, [scope]: l });
  const set = (i: number, p: Partial<EvalCheck>) => setList(list.map((c, k) => (k === i ? { ...c, ...p } : c)));
  const next = { ...lists, chats, threshold: Number(threshold || 0), monthly_cap_usd: Number(cap || 0), model };
  const s = st.settings;
  const changed = JSON.stringify(next) !== JSON.stringify({ checklist: s.checklist, chat_checklist: s.chat_checklist, chats: s.chats, threshold: s.threshold, monthly_cap_usd: s.monthly_cap_usd, model: s.model });
  const field = (l: string, el: ReactNode, hint: string) => (
    <label className="block text-[12.5px]"><span className="font-medium text-ink">{l}</span><span className="mt-1.5 block">{el}</span><span className="mt-1 block text-[11.5px] leading-4 text-ink-3">{hint}</span></label>
  );
  return (
    <div className="max-w-4xl space-y-6">
      <p className="max-w-[72ch] text-[13px] leading-5 text-ink-2">
        The judge marks every check. The score is the weighted share that passed. Something <b className="font-medium text-ink">fails</b> when it scores under the pass mark,
        or when a <b className="font-medium text-ink">critical</b> check fails, whatever the score.
      </p>
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Segmented value={scope} onChange={setScope} options={[{ id: "checklist", label: "Single answers" }, { id: "chat_checklist", label: "Whole conversations" }]} />
          {scope === "chat_checklist" && <label className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2"><input type="checkbox" checked={chats} onChange={(e) => setChats(e.target.checked)} /> Score conversations too, once they've been quiet for 15 minutes</label>}
        </div>
        <ul className={`divide-y divide-line/70 rounded-xl border border-line ${scope === "chat_checklist" && !chats ? "opacity-50" : ""}`}>
          {list.map((c, i) => (
            <li key={i} className={`space-y-2 px-4 py-3 ${c.on ? "" : "opacity-50"}`}>
              <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-2">
                <input type="checkbox" checked={c.on} onChange={(e) => set(i, { on: e.target.checked })} aria-label={`Use ${c.name}`} />
                <input value={c.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Check name" aria-label="Check name" className={`${controlCls} min-w-32 flex-1 font-medium`} />
                <label className="inline-flex items-center gap-1.5" title="How much it counts in the score">Weight
                  <select value={c.weight} onChange={(e) => set(i, { weight: Number(e.target.value) })} className={controlCls}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></label>
                <label className="inline-flex items-center gap-1.5" title="Failing this one fails the whole thing"><input type="checkbox" checked={c.critical} onChange={(e) => set(i, { critical: e.target.checked })} /> Critical</label>
                <button onClick={() => setList(list.filter((_, k) => k !== i))} className="text-ink-3 hover:text-critical" aria-label={`Remove ${c.name}`}><Icon.close size={13} /></button>
              </div>
              <textarea rows={2} value={c.description} onChange={(e) => set(i, { description: e.target.value })} placeholder="What must be true for this to pass?" aria-label="What must be true" className={area} />
            </li>
          ))}
        </ul>
        <button className={`${ghost} mt-3`} onClick={() => setList([...list, { id: "", name: "", description: "", weight: 1, critical: false, on: true }])}><Icon.plus size={12} /> Add a check</button>
      </div>
      <div className="grid gap-6 border-t border-line pt-6 sm:grid-cols-3">
        {field("Pass mark", <input inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/\D/g, ""))} className={`${controlCls} w-24`} />, "0–100. Under it, an answer or conversation fails.")}
        {field("Monthly cap, USD", <input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^\d.]/g, ""))} className={`${controlCls} w-24`} />, "All scoring stops here. Separate from the issue engine's cap; dataset runs count too.")}
        {field("Judge model", <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={st.judge_model || "project's AI model"} className={`${controlCls} w-full font-mono`} />,
          `Empty: Jev, a fast decision model that marks without reasons (needs an OpenRouter key). “Explain it” uses ${st.explain_model || "the project's AI model"}.`)}
      </div>
      <div className="sticky bottom-0 -mx-1 flex items-center gap-3 border-t border-line bg-bg px-1 py-3">
        <button className={primary} disabled={save.isPending || !changed} onClick={() => save.mutate(next)}>Save checklist</button>
        <span className="text-[12.5px] text-ink-3">{changed ? "Not saved yet. Changes apply to what is scored from then on." : "Everything is saved."}</span>
      </div>
      <Err m={save} />
    </div>
  );
}

// ── Datasets ────────────────────────────────────────────────────────────────

type Start = "chats" | "suggest" | "empty";
const STARTS: { id: Start; title: string; hint: string }[] = [
  { id: "chats", title: "Real questions", hint: "The last 10 different questions people asked, with the chat before them" },
  { id: "suggest", title: "AI suggestions", hint: "New questions in the style of your chats. You pick which to keep" },
  { id: "empty", title: "Empty", hint: "Type or paste your own" },
];

const useVersions = () => {
  const { project } = useAppState();
  return useQuery({ queryKey: ["eval-versions", project], queryFn: () => api<EvalVersion[]>(evalUrl(project, "/versions")), refetchInterval: 5000 });
};

/** Everything about a dataset on one page: pick a set on top, its scores, run controls and questions below. */
function Datasets() {
  const { project } = useAppState();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ["eval-datasets", project], queryFn: () => api<EvalDatasetRow[]>(evalUrl(project, "/datasets")),
    refetchInterval: (x) => (x.state.data?.some((d) => d.runs.some((r) => r.status === "running")) ? 4000 : 15_000),
  });
  const versions = useVersions().data;
  // While it answers, an app stops reporting in: busy, not gone.
  const busy = useActivity().data?.work.find((w) => w.active && w.version)?.version;
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const open = creating || !q.data.length;
  const set = params.get("set") || q.data[0]?.id || "";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <p className="max-w-[64ch] flex-1 basis-80 text-[13px] leading-5 text-ink-2">
          A fixed set of questions you ask every version of your app. Run it before and after a big change to see what got better or worse.
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {versions && !versions.length && busy ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" title="Your app is answering test questions"><span className="size-1.5 animate-pulse rounded-full bg-accent" />Busy answering: <span className="font-mono text-ink-2">{busy}</span></span>
          ) : versions && <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" title={versions.length ? "Ready to be tested" : "Start your app with IMAGENT_EXPERIMENTS=true to test it"}>
            <span className={`size-1.5 rounded-full ${versions.length ? "bg-good" : "bg-ink-3/50"}`} />
            {versions.length ? <>Connected: <span className="font-mono text-ink-2">{versions.map((v) => v.version).join(", ")}</span></> : "No app version connected"}</span>}
          {!open && <button className={ghost} onClick={() => setCreating(true)}><Icon.plus size={12} /> New dataset</button>}
        </div>
      </div>
      {open && <NewDataset onCancel={q.data.length ? () => setCreating(false) : undefined} onDone={() => setCreating(false)} />}
      {q.data.length > 1 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2" role="tablist" aria-label="Datasets">
          {q.data.map((d) => <SetTab key={d.id} d={d} on={d.id === set} pick={() => setParams({ tab: "datasets", set: d.id }, { replace: true })} />)}
        </div>
      )}
      {set && <DatasetView key={set} id={set} />}
    </div>
  );
}

function SetTab({ d, on, pick }: { d: EvalDatasetRow; on: boolean; pick: () => void }) {
  const running = d.runs.some((r) => r.status === "running");
  const [last, prev] = d.runs.filter((r) => r.score != null && r.status === "done");
  const delta = last && prev && last.hash === prev.hash ? Math.round(last.score!) - Math.round(prev.score!) : 0;
  return (
    <button role="tab" aria-selected={on} onClick={pick} className={`rounded-lg border px-3.5 py-2.5 text-left ${on ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong"}`}>
      <span className={`block truncate text-[13px] ${on ? "font-semibold text-ink" : "font-medium text-ink-2"}`}>{d.name}</span>
      <span className="num mt-0.5 flex items-baseline gap-2 text-[12px] text-ink-3">
        {d.items} question{d.items === 1 ? "" : "s"}
        <span className="ml-auto">{running ? <span className="text-accent">running</span> : last ? <><b className="font-semibold text-ink">{Math.round(last.score!)}</b>{!!delta && <span className={delta > 0 ? "text-good" : "text-critical"}> {delta > 0 ? "+" : "−"}{Math.abs(delta)}</span>}</> : "not run"}</span>
      </span>
    </button>
  );
}

function NewDataset({ onCancel, onDone }: { onCancel?: () => void; onDone: () => void }) {
  const { project } = useAppState();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [start, setStart] = useState<Start>("chats");
  const create = useMutation({
    mutationFn: () => apiPost<{ id: string }>(evalUrl(project, "/datasets"), { name, from_chats: start === "chats" ? 10 : 0 }),
    onSuccess: (d) => { onDone(); navigate(pp(`/evals?tab=datasets&set=${d.id}${start === "suggest" ? "&suggest=1" : ""}`)); },
  });
  return (
    <form className="rounded-xl border border-line p-5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
      <label className="block text-[12.5px] font-medium text-ink">Name
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hire and invoices" className={`${controlCls} mt-1.5 block w-full max-w-sm font-normal`} /></label>
      <fieldset className="mt-4">
        <legend className="mb-1.5 text-[12.5px] font-medium text-ink">Start with</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {STARTS.map((x) => (
            <label key={x.id} className={`flex cursor-pointer gap-2.5 rounded-lg border px-3.5 py-3 ${start === x.id ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong"}`}>
              <input type="radio" name="start" className="mt-0.5 shrink-0" checked={start === x.id} onChange={() => setStart(x.id)} />
              <span className="text-[12.5px] leading-[18px]"><span className="font-medium text-ink">{x.title}</span><span className="block text-ink-3">{x.hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 flex items-center gap-2">
        <button className={primary} disabled={!name.trim() || create.isPending}>{create.isPending ? "Creating…" : "Create dataset"}</button>
        {onCancel && <button type="button" className={ghost} onClick={onCancel}>Cancel</button>}
      </div>
      <Err m={create} />
    </form>
  );
}

/** Old links to a dataset's own page. */
export function EvalDataset() {
  const { datasetId = "" } = useParams();
  return <Navigate to={pp(`/evals?tab=datasets&set=${datasetId}`)} replace />;
}

function DatasetView({ id }: { id: string }) {
  const { project } = useAppState();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["eval-dataset", project, id];
  const q = useQuery({
    queryKey: key, queryFn: () => api<EvalDatasetDetail>(evalUrl(project, `/datasets/${id}`)),
    refetchInterval: (x) => (x.state.data?.runs.some((r) => r.status === "running") ? 4000 : false),
  });
  const people = useQuery({ queryKey: ["eval-people", project], queryFn: () => api<EvalIdentity[]>(evalUrl(project, "/identities")) });
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["eval-datasets"] }); };
  const edit = useMutation({ mutationFn: (b: object) => apiPost(evalUrl(project, `/datasets/${id}`), b, "PATCH"), onSuccess: refresh });
  const [pair, setPair] = useState<[string, string]>(["", ""]);
  const [gone, setGone] = useState<EvalRun | null>(null);
  const del = useMutation({
    mutationFn: ({ r, deleted }: { r: EvalRun; deleted: boolean }) => apiPost(evalUrl(project, `/runs/${r.id}`), { deleted }, "PATCH"),
    onSuccess: (_, { r, deleted }) => { setGone(deleted ? r : null); refresh(); },
  });
  const remove = (r: EvalRun) => del.mutate({ r, deleted: true });
  if (q.isError) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const d = q.data;
  const finished = d.runs.filter((r) => r.graded > 0 || r.status === "running");
  const has = (x: string) => finished.some((r) => r.id === x) && x; // a picked run may since be deleted
  const newer = has(pair[1]) || finished[0]?.id || "", older = (pair[0] !== newer && has(pair[0])) || finished.find((r) => r.id !== newer)?.id || "";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-[17px] font-semibold leading-6 tracking-[-0.01em] text-ink">{d.name}</h2>
          {d.description && <p className="mt-0.5 max-w-[70ch] text-[13px] leading-5 text-ink-2">{d.description}</p>}
        </div>
        <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-3" title="The app answers with this person's organisation and access">Ask as
          <select className={`${controlCls} max-w-56 ${d.identity.user_id ? "" : "border-accent"}`} value={d.identity.user_id ? `${d.identity.user_id}|${d.identity.org_id}` : ""}
            onChange={(e) => { const p = people.data?.find((x) => `${x.user_id}|${x.org_id}` === e.target.value); if (p) edit.mutate({ identity: { user_id: p.user_id, org_id: p.org_id, role: p.role, user_name: p.user_name } }); }}>
            <option value="">Choose a person</option>
            {d.identity.user_id && !people.data?.some((p) => p.user_id === d.identity.user_id && p.org_id === d.identity.org_id) &&
              <option value={`${d.identity.user_id}|${d.identity.org_id}`}>{d.identity.user_name || d.identity.user_id}</option>}
            {(people.data ?? []).map((p) => <option key={p.user_id + p.org_id} value={`${p.user_id}|${p.org_id}`}>{p.user_name || p.user_id}</option>)}
          </select></label>
        <button className={ghost} onClick={() => { if (confirm(`Delete the dataset “${d.name}”?`)) edit.mutate({ deleted: true }, { onSuccess: () => navigate(pp("/evals?tab=datasets")) }); }}>Delete dataset</button>
      </div>
      <Err m={edit} />
      <JudgeProblem />
      {gone && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-subtle px-4 py-2 text-[12.5px] text-ink-2">
          <span>Deleted the run of <span className="font-mono text-ink">{gone.version}</span>{gone.score != null && ` with score ${Math.round(gone.score)}`}.</span>
          <button className="font-medium text-accent hover:underline" disabled={del.isPending} onClick={() => del.mutate({ r: gone, deleted: false })}>Undo</button>
          <button className="ml-auto text-ink-3 hover:text-ink" onClick={() => setGone(null)} aria-label="Dismiss"><Icon.close size={12} /></button>
        </div>
      )}
      <Err m={del} />
      <Board runs={d.runs.length > 0 && <Runs runs={d.runs} refresh={refresh} remove={remove} removing={del.isPending} />} remove={remove} removing={del.isPending} d={d} finished={finished} newer={newer} older={older} pick={(o, n) => setPair([o, n])} refresh={refresh} />
    </div>
  );
}

const mins = (sec: number) => (sec < 60 ? "under a minute" : `about ${Math.round(sec / 60)} min`);
const clock = (sec: number) => (sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`);

/** A run while it happens: which question, what the app is doing, how long is left, or why nothing moves. */
function Progress({ d, run, stop, stopping }: { d: EvalDatasetDetail; run: EvalRun; stop: () => void; stopping: boolean }) {
  const { project } = useAppState();
  const q = useQuery({ queryKey: ["eval-run", project, run.id], queryFn: () => api<EvalRunDetail>(evalUrl(project, `/runs/${run.id}`)), refetchInterval: 3000 });
  const live = q.data?.live;
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const since = q.dataUpdatedAt ? Math.max(0, Math.floor((Date.now() - q.dataUpdatedAt) / 1000)) : 0;
  const cur = live?.current;
  const seconds = cur ? cur.seconds + since : 0;
  const asking = cur && d.items.find((i) => i.id === cur.item_id)?.question;
  // Silence: no app to answer, or one question far past what they take.
  const stuck = !live ? "" : !cur && live.left > 0 && !live.connected ? "Your app isn't connected, so nothing is being asked. Start it with IMAGENT_EXPERIMENTS=true and the run carries on."
    : cur && seconds > 300 && (cur.quiet_seconds ?? seconds) > 180 ? `No sign of work for ${clock((cur.quiet_seconds ?? cur.seconds) + since)}. Your app may have stopped. Restart it, or stop the run.` : "";
  const total = run.total || 1, done = q.data?.answered ?? run.answered, asked = live?.asked ?? done;
  return (
    <div aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {stuck ? <Icon.warning size={14} className="shrink-0 text-accent" /> : <span className="size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-line-strong border-t-accent" />}
        <span className="text-[13px] font-medium text-ink">{stuck ? "Waiting" : live && !live.left ? "Scoring the last answers" : "Running"}</span>
        <span className="num text-ink-2">{asked} of {total} answered{asked > done && `, ${asked - done} being scored`}</span>
        {live?.seconds_left != null && !stuck && <span className="num text-ink-3">{mins(Math.max(0, live.seconds_left - since))} left</span>}
        <button className={`${ghost} ml-auto`} disabled={stopping} onClick={stop}>{stopping ? "Stopping…" : "Stop"}</button>
      </div>
      <div className="mt-3 flex h-1.5 gap-[3px]" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={asked}>
        {Array.from({ length: total }, (_, i) => <span key={i} className={`flex-1 rounded-full ${i < asked ? "bg-accent" : i === asked && cur ? "animate-pulse bg-accent/50" : "bg-line-strong"}`} />)}
      </div>
      {stuck ? <p className="mt-2.5 leading-5 text-accent">{stuck}</p> : cur ? (
        <p className="mt-2.5 flex flex-wrap gap-x-3 leading-5 text-ink-2">
          <span className="min-w-0">Now asking: <span className="text-ink">{asking || `question ${cur.number}`}</span></span>
          <span className="num text-ink-3">{clock(seconds)}</span>
          <span className="text-ink-3">{cur.step ? <>using <span className="font-mono text-[11.5px]">{cur.step}</span></> : "thinking"}</span>
        </p>
      ) : <p className="mt-2.5 text-ink-3">{live?.left ? "Getting the next question…" : "Almost done."}</p>}
      <p className="mt-1.5 text-[11.5px] text-ink-3">You can leave this page. Questions are asked one at a time to <span className="font-mono">{run.version}</span>, and scores appear below as they come in.</p>
    </div>
  );
}

function RunBar({ d, onStarted }: { d: EvalDatasetDetail; onStarted: () => void }) {
  const { project } = useAppState();
  const v = useVersions();
  const [agent, setAgent] = useState("");
  const [repeats, setRepeats] = useState(1);
  const [note, setNote] = useState("");
  const target = v.data?.find((x) => x.agent === agent)?.agent ?? v.data?.[0]?.agent ?? "";
  const start = useMutation({ mutationFn: () => apiPost(evalUrl(project, `/datasets/${d.id}/runs`), { agent: target, repeats, note }), onSuccess: () => { setNote(""); onStarted(); } });
  const stop = useMutation({ mutationFn: (run: string) => apiPost(evalUrl(project, `/runs/${run}/cancel`), {}), onSuccess: onStarted });
  const running = d.runs.find((r) => r.status === "running");
  const n = d.items.length * repeats;
  const blocked = !d.items.length ? "Add questions first." : !d.identity.user_id ? "Choose who to ask as first (top right)." : "";
  return (
    <div className="border-t border-line bg-panel px-5 py-3 text-[12.5px]">
      {running ? (
        <Progress d={d} run={running} stopping={stop.isPending} stop={() => stop.mutate(running.id)} />
      ) : !v.data ? <span className="text-ink-3">Looking for your app…</span> : !v.data.length ? (
        <p className="leading-5 text-ink-2"><b className="font-medium text-ink">No app version is connected.</b> Start the version you want to test with <span className="font-mono">IMAGENT_EXPERIMENTS=true</span> and it appears here. To compare old and new side by side, start both.</p>
      ) : (
        <form className="flex flex-wrap items-center gap-2.5 text-ink-2" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
          <button className={primary} disabled={start.isPending || !!blocked} title="Reads live data; nothing is sent or changed. Costs one full answer plus one score per question."><Icon.play size={11} /> {start.isPending ? "Starting…" : `Run ${n} question${n === 1 ? "" : "s"}`}</button>
          on
          <select value={target} onChange={(e) => setAgent(e.target.value)} className={`${controlCls} max-w-64 font-mono`} aria-label="Version">
            {v.data.map((x) => <option key={x.agent} value={x.agent}>{x.version}</option>)}
          </select>
          <select value={repeats} onChange={(e) => setRepeats(Number(e.target.value))} className={controlCls} aria-label="Times" title="AI answers vary: asking more than once gives a steadier score">
            <option value={1}>once each</option><option value={2}>2 times each</option><option value={3}>3 times each</option>
          </select>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, e.g. before new memory" aria-label="Note" className={`${controlCls} w-52`} />
          {blocked && <span className="text-accent">{blocked}</span>}
        </form>
      )}
      <Err m={start} /><Err m={stop} />
    </div>
  );
}

/** The last runs, oldest first. */
function RunBars({ runs, newer, older }: { runs: EvalRun[]; newer: string; older: string }) {
  return (
    <div className="flex items-end gap-2" role="img" aria-label={`Scores, oldest first: ${[...runs].reverse().map((r) => `${r.version} ${Math.round(r.score!)}`).join(", ")}`}>
      {[...runs].reverse().map((r) => (
        <span key={r.id} title={`${r.version}${r.note ? ` · ${r.note}` : ""}: ${Math.round(r.score!)}, ${r.passed} of ${r.graded} passed`} className="w-14 text-center">
          <span className="num block text-[11.5px] text-ink-2">{Math.round(r.score!)}</span>
          <span className="mt-1 flex h-14 items-end"><span className={`w-full rounded-t-[3px] ${r.id === newer ? "bg-accent" : r.id === older ? "bg-ink-3" : "bg-line-strong"}`} style={{ height: `${Math.max(4, r.score!)}%` }} /></span>
          <span className="mt-1 block truncate font-mono text-[10.5px] text-ink-3">{r.version}</span>
        </span>
      ))}
    </div>
  );
}

function Runs({ runs, refresh, remove, removing }: { runs: EvalRun[]; refresh: () => void; remove: (r: EvalRun) => void; removing: boolean }) {
  const { project } = useAppState();
  const stop = useMutation({ mutationFn: (id: string) => apiPost(evalUrl(project, `/runs/${id}/cancel`), {}), onSuccess: refresh });
  return (
    <Section title="All runs">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className={`${framedTable} min-w-[720px] text-[12.5px]`}>
          <thead><tr>{["Version", "Score", "Passed", "Avg time", "Cost", "Started"].map((h, i) => <th key={h} className={`${th} ${i ? "text-right" : "pl-4"} last:pr-4`}>{h}</th>)}<th className={`${th} w-10`}><span className="sr-only">Delete</span></th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className={`${td} pl-4`}><span className="font-mono text-ink">{r.version}</span>{r.note && <span className="ml-2 text-ink-3">{r.note}</span>}</td>
                <td className={`${td} num text-right font-medium text-ink`}>{r.score == null ? "–" : Math.round(r.score)}</td>
                <td className={`${td} num text-right`}>{r.status === "running" ? <span className="text-accent">{r.answered} of {r.total} scored <button className="ml-1 text-ink-3 hover:text-critical" onClick={() => stop.mutate(r.id)}>stop</button></span> : `${r.passed} of ${r.graded}`}</td>
                <td className={`${td} num text-right text-ink-2`}>{r.avg_ms ? fmtDuration(r.avg_ms) : "–"}</td>
                <td className={`${td} num text-right text-ink-2`} title={`${fmtCost(r.run_cost)} answers + ${fmtCost(r.judge_cost)} judge`}>{fmtCost(r.run_cost + r.judge_cost)}</td>
                <td className={`${td} whitespace-nowrap text-right text-ink-3`}><Time value={r.created_at} /></td>
                <td className={`${td} pr-3 text-right`}><button disabled={r.status === "running" || removing} onClick={() => remove(r)} title={r.status === "running" ? "Stop it first" : "Delete this run"}
                  aria-label={`Delete the run of ${r.version}`} className="inline-flex size-6 items-center justify-center rounded text-ink-3 hover:bg-subtle hover:text-critical disabled:opacity-30"><Icon.close size={12} /></button></td>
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

/** "now fails −12", "better +11", "same" */
function change(move: string, flip: string, a: number | null, b: number | null, old: boolean) {
  if (!move || a == null || b == null) return old ? "–" : "new question";
  const d = Math.round(b - a);
  return [flip || move, d && `${d > 0 ? "+" : "−"}${Math.abs(d)}`].filter(Boolean).join(" ");
}

/** Scores, run controls and every question with its results, old beside new. */
function Board({ d, finished, older, newer, pick, refresh, remove, removing, runs }: {
  remove: (r: EvalRun) => void; removing: boolean; runs: ReactNode;
  d: EvalDatasetDetail; finished: EvalRun[]; older: string; newer: string; pick: (o: string, n: string) => void; refresh: () => void;
}) {
  const { project } = useAppState();
  const [params] = useSearchParams();
  const load = (id: string) => ({ queryKey: ["eval-run", project, id], enabled: !!id, queryFn: () => api<EvalRunDetail>(evalUrl(project, `/runs/${id}`)), refetchInterval: 4000 });
  const n = useQuery(load(newer)), o = useQuery(load(older));
  const [open, setOpen] = useState<EvalResult | null>(null);
  const [adding, setAdding] = useState(params.has("suggest"));
  const results = (run: EvalRunDetail | undefined) => new Map((run?.items ?? []).map((i) => [i.id, i.results]));
  const now = results(n.data), before = results(older ? o.data : undefined);
  // A pass that turns into a fail (or back) outranks a few points either way; smaller moves are judge noise.
  const rows = d.items.map((i) => {
    const cur = now.get(i.id) ?? [], old = before.get(i.id) ?? [];
    const a = avg(old), b = avg(cur), pa = passes(old), pb = passes(cur);
    const move = a == null || b == null || pa == null || pb == null ? "" : pb > pa ? "better" : pb < pa ? "worse" : b - a >= 10 ? "better" : a - b >= 10 ? "worse" : "same";
    const flip = !move || pa === pb ? "" : pb! > pa! ? "now passes" : "now fails";
    return { i, cur, old, a, b, move, flip, failed: pb != null && pb < 1 };
  });
  const rank = (r: (typeof rows)[number]) => (r.move === "worse" ? 0 : r.failed ? 1 : r.move === "better" ? 2 : 3);
  const live = n.data?.live;
  if (newer && !live) rows.sort((x, y) => rank(x) - rank(y)); // while it runs, keep the order they are asked in
  const count = (m: string) => rows.filter((r) => r.move === m).length;
  const comparable = !older || !n.data || !o.data || n.data.hash === o.data.hash;
  const dropped = n.data ? n.data.items.filter((i) => !d.items.some((x) => x.id === i.id)).length : 0;
  const choose = (l: string, value: string, other: string, set: (id: string) => void) => (
    <label className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">{l}
      <select value={value} onChange={(e) => set(e.target.value)} className={`${controlCls} max-w-64 font-mono`}>
        {finished.filter((x) => x.id !== other).map((x) => <option key={x.id} value={x.id}>{x.version} · {new Date(/[Z+]/.test(x.created_at.slice(10)) ? x.created_at : `${x.created_at}Z`).toLocaleDateString(undefined, { month: "short", day: "numeric" })}{x.note ? ` · ${x.note}` : ""}</option>)}
      </select></label>
  );
  const big = (v: number | null | undefined) => (v == null ? "–" : Math.round(v));
  const delta = older && o.data?.score != null && n.data?.score != null ? Math.round(n.data.score) - Math.round(o.data.score) : null;
  const verdict = delta == null ? "" : count("worse") > count("better") ? "The new version is worse on more questions than it is better." : count("better") > count("worse") ? "The new version is better on more questions than it is worse." : "No clear winner.";
  const shownRun = finished.find((r) => r.id === newer);
  const scored = finished.filter((r) => r.score != null && r.status === "done");
  const showAdd = adding || !d.items.length;
  return (
    <>
      <div className="overflow-hidden rounded-xl border border-line">
        {newer ? (
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5 p-5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{older && choose("Old", older, newer, (x) => pick(x, newer))}{choose(older ? "New" : "Version", newer, older, (x) => pick(older, x))}
                {shownRun && shownRun.status !== "running" && (
                  <button className={`${ghost} hover:border-critical/50 hover:text-critical`} disabled={removing} onClick={() => remove(shownRun)} title={`Delete the run of ${shownRun.version}`}>
                    <Icon.close size={11} /> Delete {older ? "new run" : "this run"}</button>
                )}</div>
              {!(live && !n.data?.graded) && <div className="mt-4 flex flex-wrap items-end gap-x-8 gap-y-3">
                <span className="num text-[34px] font-semibold leading-9 tracking-[-0.02em] text-ink">{older && !live && <><span className="text-ink-3">{big(o.data?.score)}</span><span className="mx-2 text-[22px] font-normal text-ink-3">→</span></>}{big(n.data?.score)}
                  {!!delta && !live && <span className={`ml-2.5 text-[15px] tracking-normal ${delta > 0 ? "text-good" : "text-critical"}`}>{delta > 0 ? "+" : "−"}{Math.abs(delta)}</span>}</span>
                {older ? <span className="num flex gap-5 pb-1 text-[13px]"><span className={count("worse") ? "font-medium text-critical" : "text-ink-3"}>{count("worse")} worse</span><span className={count("better") ? "font-medium text-good" : "text-ink-3"}>{count("better")} better</span><span className="text-ink-3">{count("same")} the same</span></span>
                  : n.data && <span className="num pb-1 text-[13px] text-ink-3">{n.data.passed} of {n.data.graded} passed{live ? " so far" : ". Run another version to compare."}</span>}
              </div>}
              {live && <p className="mt-2 text-[13px] text-ink-2">{n.data!.graded ? `Score so far, from ${n.data!.graded} question${n.data!.graded === 1 ? "" : "s"}. It settles when the run is finished.` : "No scores yet. The first one comes shortly after the first answer."}</p>}
              {older && !live && <p className={`mt-2 text-[13px] leading-5 ${comparable ? "text-ink-2" : "text-accent"}`}>{comparable ? verdict : "The checklist, pass mark or judge changed between these runs, so the scores don't compare fairly. Run the old version again."}</p>}
            </div>
            {scored.length > 2 && <RunBars runs={scored.slice(0, 8)} newer={newer} older={older} />}
          </div>
        ) : !d.runs.length && <p className="px-5 py-4 text-[13px] leading-5 text-ink-2">Not run yet. The first run gives you a score to compare the next version with.</p>}
        <RunBar d={d} onStarted={refresh} />
      </div>

      {runs}

      <section>
        <div className="mb-2 flex min-h-7 items-center gap-3">
          <h3 className="text-[13px] font-medium text-ink">Questions <span className="num font-normal text-ink-3">{d.items.length}</span></h3>
          {newer && d.items.length > 0 && <span className="text-[12px] text-ink-3 max-sm:hidden">{live ? "Scores appear as they come in." : "Problems first."} Click a score to see the answer.</span>}
          {!showAdd && <button className={`${ghost} ml-auto`} onClick={() => setAdding(true)}><Icon.plus size={12} /> Add questions</button>}
        </div>
        {showAdd && <div className="mb-4"><AddQuestions d={d} refresh={refresh} onClose={d.items.length ? () => setAdding(false) : undefined} /></div>}
        {rows.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-line">
            {newer && (
              <div className="flex items-center gap-4 border-b border-line px-4 py-2 text-[11.5px] font-medium text-ink-3 max-sm:hidden">
                <span className="flex-1">Question</span>{older && <span className="w-24">Old</span>}<span className="w-24">{older ? "New" : "Score"}</span>{older && <span className="w-28 text-right">Change</span>}<span className="w-12" />
              </div>
            )}
            <ul className="divide-y divide-line/70">
              {rows.map(({ i, cur, old, a, b, move, flip }) => (
                <Question key={i.id} i={i} refresh={refresh}>
                  {newer && (
                    <span className="flex shrink-0 items-start gap-4 text-[12.5px] max-sm:order-last max-sm:w-full">
                      {older && <span className="w-24"><span className="mb-0.5 block text-[11px] text-ink-3 sm:hidden">Old</span><Scores rs={old} open={setOpen} /></span>}
                      <span className="w-24"><span className="mb-0.5 block text-[11px] text-ink-3 sm:hidden">{older ? "New" : "Score"}</span>{!cur.length && live?.states[i.id] ? <AskState s={live.states[i.id]} /> : <Scores rs={cur} open={setOpen} />}</span>
                      {older && <span className={`num w-28 text-right font-medium leading-6 max-sm:ml-auto max-sm:mt-4 ${move === "worse" ? "text-critical" : move === "better" ? "text-good" : "text-ink-3"}`}>{change(move, flip, a, b, !!old.length)}</span>}
                    </span>
                  )}
                </Question>
              ))}
            </ul>
          </div>
        )}
        {dropped > 0 && <p className="mt-2 text-[12px] text-ink-3">{dropped} question{dropped === 1 ? " was" : "s were"} in this run but {dropped === 1 ? "has" : "have"} since been removed. The scores above still count {dropped === 1 ? "it" : "them"}.</p>}
      </section>
      {open && <Drawer title="Answer" href={pp(evalPath(open.id))} onClose={() => setOpen(null)}><EvalDetail r={open} addable={false} /></Drawer>}
    </>
  );
}

function AskState({ s }: { s: EvalAskState }) {
  if (s === "answering") return <span className="inline-flex items-center gap-1.5 leading-6 text-accent"><span className="size-2.5 animate-spin rounded-full border-[1.5px] border-line-strong border-t-accent" />asking</span>;
  return <span className="leading-6 text-ink-3">{s === "scoring" ? "scoring…" : s === "waiting" ? "waiting" : "–"}</span>;
}

function Scores({ rs, open }: { rs: EvalResult[]; open: (r: EvalResult) => void }) {
  if (!rs.length) return <span className="leading-6 text-ink-3">–</span>;
  return <span className="flex flex-wrap gap-1">{rs.map((r) => <button key={r.id} onClick={() => open(r)} title="See the answer" className="rounded border border-line px-1.5 py-0.5 hover:border-line-strong"><ScoreBadge r={r} /></button>)}</span>;
}

function AddQuestions({ d, refresh, onClose }: { d: EvalDatasetDetail; refresh: () => void; onClose?: () => void }) {
  const { project } = useAppState();
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: async () => { for (const question of text.split("\n").map((l) => l.trim()).filter(Boolean)) await apiPost(evalUrl(project, `/datasets/${d.id}/items`), { question }); },
    onSuccess: () => setText(""), onSettled: refresh,
  });
  return (
    <div className="space-y-3">
      <div>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} className={area} aria-label="Questions" placeholder={"Type or paste questions, one per line\nWho is Aurora's charterer now?"} />
        <div className="mt-2 flex gap-2">
          <button className={primary} disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>{add.isPending ? "Adding…" : "Add questions"}</button>
          {onClose && <button className={ghost} onClick={onClose}>Done</button>}
        </div>
        <Err m={add} />
      </div>
      <Suggest d={d} refresh={refresh} />
    </div>
  );
}

/** Draft questions from what people really ask; the person picks which to keep. */
function Suggest({ d, refresh }: { d: EvalDatasetDetail; refresh: () => void }) {
  const { project } = useAppState();
  const [about, setAbout] = useState("");
  const [off, setOff] = useState<Record<number, boolean>>({});
  const ask = useMutation({
    mutationFn: () => apiPost<{ questions: EvalSuggestion[] }>(evalUrl(project, `/datasets/${d.id}/suggest`), { about }), onSuccess: () => setOff({}),
  });
  const [params, setParams] = useSearchParams();
  const asked = params.has("suggest");
  useEffect(() => {
    if (!asked) return;
    setParams((p) => { p.delete("suggest"); return p; }, { replace: true });   // once: a reload mustn't pay for it again
    ask.mutate();
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = ask.data?.questions ?? [];
  const picked = list.filter((_, i) => !off[i]);
  const add = useMutation({
    mutationFn: async () => { for (const { question, expected } of picked) await apiPost(evalUrl(project, `/datasets/${d.id}/items`), { question, expected }); },
    onSuccess: () => ask.reset(), onSettled: refresh,
  });
  return (
    <div className="rounded-xl border border-line">
      <form className="flex flex-wrap items-center gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
        <span className="mr-1 text-[12.5px] text-ink-2">Or have AI suggest some from your real chats</span>
        <input value={about} onChange={(e) => setAbout(e.target.value)} placeholder="About (optional), e.g. hire invoices" aria-label="What the questions should be about" className={`${controlCls} min-w-40 flex-1`} />
        <button className={ghost} disabled={ask.isPending}>{ask.isPending ? "Writing questions…" : list.length ? "Suggest others" : "Suggest questions"}</button>
      </form>
      {(ask.isError || add.isError) && <div className="px-4 pb-3"><Err m={ask} /><Err m={add} /></div>}
      {list.length > 0 && (
        <>
          <ul className="divide-y divide-line/70 border-t border-line">
            {list.map((q, i) => (
              <li key={q.question}><label className={`flex cursor-pointer items-start gap-3 px-4 py-2.5 text-[13px] hover:bg-hover ${off[i] ? "opacity-50" : ""}`}>
                <input type="checkbox" className="mt-0.5" checked={!off[i]} onChange={(e) => setOff({ ...off, [i]: !e.target.checked })} />
                <span className="min-w-0"><span className="text-ink">{q.question}</span>
                  <span className="mt-0.5 block text-[12px] leading-5 text-ink-3">{q.expected.length > 0 && <>Must: {q.expected.join(" · ")}</>}{q.why && <span className="block">Tests: {q.why}</span>}</span></span>
              </label></li>
            ))}
          </ul>
          <div className="flex items-center gap-2 border-t border-line px-4 py-3">
            <button className={primary} disabled={!picked.length || add.isPending} onClick={() => add.mutate()}>{add.isPending ? "Adding…" : `Add ${picked.length} question${picked.length === 1 ? "" : "s"}`}</button>
            <button className={ghost} onClick={() => ask.reset()}>Discard</button>
          </div>
        </>
      )}
    </div>
  );
}

function Question({ i, refresh, children }: { i: EvalDatasetDetail["items"][number]; refresh: () => void; children?: ReactNode }) {
  const { project } = useAppState();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(i.expected.join("\n"));
  useEffect(() => setText(i.expected.join("\n")), [i.expected]);
  const save = useMutation({ mutationFn: (b: object) => apiPost(evalUrl(project, `/items/${i.id}`), b, "PATCH"), onSuccess: () => { setOpen(false); refresh(); } });
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex items-start gap-x-4 gap-y-2 max-sm:flex-wrap">
        <span className="min-w-0 flex-1">
          <span className="block leading-6 text-ink">{i.question}</span>
          <span className="flex flex-wrap gap-x-3 text-[12px] leading-5 text-ink-3">
            <button onClick={() => setOpen(!open)} aria-expanded={open} className="min-w-0 text-left hover:text-ink">{i.expected.length ? `Must contain: ${i.expected.join(" · ")}` : "+ what a good answer must contain"}</button>
            {i.source_trace_id && <Link to={pp(`/traces/${i.source_trace_id}`)} className="hover:text-ink">from a real chat{i.history ? ", with what came before" : ""}</Link>}
          </span>
        </span>
        {children}
        <button onClick={() => { if (confirm("Remove this question from the dataset?")) save.mutate({ deleted: true }); }} className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-ink-3 hover:text-critical sm:w-12" aria-label={`Remove: ${i.question}`}><Icon.close size={12} /></button>
      </div>
      {open && (
        <div className="mt-2">
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} className={area} aria-label="What a good answer must contain" placeholder={"What a good answer must contain, one point per line"} />
          <p className="mt-1 text-[11.5px] text-ink-3">Runs read live data, so prefer points that stay true, like “names the charterer and the redelivery date”, over today's exact figures.</p>
          <button className={`${primary} mt-2`} disabled={save.isPending} onClick={() => save.mutate({ expected: text.split("\n") })}>Save points</button>
        </div>
      )}
      <Err m={save} />
    </li>
  );
}
