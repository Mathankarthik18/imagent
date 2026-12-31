"""Imagent server: OTLP/HTTP ingest, read API, and the built UI."""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import hmac
import logging
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceResponse

from . import activity, agent_view, blueprints, checks, cost, fix_chat, compare, db, diagnose, engine, evals, experiments, github, investigator, learning, rules, screener, judge, live, price_sync, projects, queries, stitch
from . import pricing
from .config import settings
from .ingest import decode_request, split_rows

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("imagent_server")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.ensure_schema()
    tasks = []
    if settings.stitch_enabled:
        tasks.append(asyncio.create_task(stitch.run_forever()))
    if settings.price_sync:
        tasks.append(asyncio.create_task(price_sync.run_forever()))
    else:
        await db.query("SELECT 1")
    tasks.append(asyncio.create_task(live.reap_forever()))  # close runs that stopped reporting
    tasks.append(asyncio.create_task(judge.worker()))  # judges projects that have a key (theirs or the server's)
    tasks.append(asyncio.create_task(diagnose.worker()))  # groups failures into issues every few hours
    tasks.append(asyncio.create_task(evals.worker()))  # scores chat answers and dataset runs
    tasks.append(asyncio.create_task(checks.verify_worker()))  # grades fix verifications when their replays finish
    tasks.append(asyncio.create_task(github.keep_fresh_forever()))  # renews GitHub App tokens before they expire
    yield
    for t in tasks:
        t.cancel()
    await db.close()


app = FastAPI(title="Imagent", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"])


def _presented_key(request: Request) -> str:
    key = request.headers.get("x-imagent-key", "") or request.headers.get("x-harness-key", "")
    auth = request.headers.get("authorization", "")
    if not key and auth.lower().startswith("bearer "):
        key = auth[7:]
    return key


def _require(expected: str):
    def check(request: Request) -> None:
        if expected and not hmac.compare_digest(_presented_key(request), expected):
            raise HTTPException(status_code=401, detail="invalid or missing imagent key")
    return check


require_ingest = _require(settings.ingest_key)
require_read = _require(settings.read_key)


async def ingest_project(request: Request) -> str | None:
    """Which project an SDK call writes to. A project key (imk_…) pins it; the server-wide
    ingest key — or no key on an open server — falls back to the app's service name."""
    key = _presented_key(request)
    if key.startswith(projects.KEY_PREFIX):
        pid = await projects.project_for_key(key)
        if pid is None:
            raise HTTPException(status_code=401, detail="unknown or rotated project key")
        return pid
    if settings.ingest_key and not hmac.compare_digest(key, settings.ingest_key):
        raise HTTPException(status_code=401, detail="invalid or missing imagent key")
    return None


IngestProject = Annotated[str | None, Depends(ingest_project)]


# ── ingest ───────────────────────────────────────────────────────────────────
@app.post("/v1/traces")
async def ingest_traces(request: Request, project: IngestProject) -> Response:
    body = await request.body()
    content_type = request.headers.get("content-type", "application/x-protobuf")
    try:
        req = decode_request(body, content_type, request.headers.get("content-encoding", ""))
        rows, running = split_rows(req, project)
    except Exception as exc:
        logger.warning("rejected OTLP payload: %s", exc)
        raise HTTPException(status_code=400, detail=f"invalid OTLP payload: {exc}") from exc
    await db.insert_spans(rows)
    await db.insert_running(running)
    if "json" in content_type:
        return Response(content="{}", media_type="application/json")
    return Response(content=ExportTraceServiceResponse().SerializeToString(), media_type="application/x-protobuf")


# ── read API ─────────────────────────────────────────────────────────────────
def _parse_time(value: str | None, default: dt.datetime) -> dt.datetime:
    if not value:
        return default
    try:
        t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"bad timestamp: {value}") from exc
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def filters(
    start: str | None = None,
    end: str | None = None,
    project: str | None = None,
    environment: str | None = None,
    q: str | None = None,
    status: str | None = None,
    model: str | None = None,
    agent: str | None = None,
    thread_id: str | None = None,
    user_id: str | None = None,
    tag: str | None = None,
    name: str | None = None,
    origin: str | None = None,
) -> queries.Filters:
    now = dt.datetime.now(dt.timezone.utc)
    end_t = _parse_time(end, now)
    start_t = _parse_time(start, end_t - dt.timedelta(hours=24))
    if start_t >= end_t:
        raise HTTPException(status_code=422, detail="start must be before end")
    return queries.Filters(start=start_t, end=end_t, project=project or None, environment=environment or None,
                           q=q or None, status=status or None, model=model or None, agent=agent or None,
                           thread_id=thread_id or None, user_id=user_id or None, tag=tag or None,
                           name=name or None, origin=origin or None)


F = Annotated[queries.Filters, Depends(filters)]
read = [Depends(require_read)]


@app.get("/api/health")
async def health() -> dict:
    await db.query("SELECT 1")
    return {"ok": True}


@app.get("/api/projects", dependencies=read)
async def api_projects() -> dict:
    """Projects (with 24h activity) and project names in the data that no project owns yet."""
    return await projects.list_projects()


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field("", max_length=1000)
    adopt: str | None = Field(None, max_length=200, description="Existing data name to take over as this project's id")


class ProjectPatch(BaseModel):
    name: str | None = Field(None, max_length=120)
    description: str | None = Field(None, max_length=1000)
    archived: bool | None = None
    rubric: str | None = Field(None, max_length=4000)
    judge_key: str | None = Field(None, max_length=400)
    judge_model: str | None = Field(None, max_length=200)
    judge_base_url: str | None = Field(None, max_length=400)
    github_repo: str | None = Field(None, max_length=200, pattern=r"^$|^[\w.-]+/[\w.-]+$")
    github_token: str | None = Field(None, max_length=400)
    github_branch: str | None = Field(None, max_length=200)
    github_path: str | None = Field(None, max_length=300)
    engine: dict | None = None        # issue engine settings (merged into the saved ones)
    preferences: dict | None = None   # learned preferences, as edited in Settings
    overview: str | None = Field(None, max_length=20000)
    cost_budget_usd: float | None = Field(None, ge=0, le=1_000_000)  # monthly AI budget; 0 clears it


@app.post("/api/projects", dependencies=read)
async def api_create_project(body: ProjectIn) -> dict:
    """New project; the response carries its API key — the only time it is shown."""
    try:
        return await projects.create(body.name, body.description, project_id=body.adopt)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/api/projects/{project_id}", dependencies=read)
async def api_project(project_id: str) -> dict:
    p = await projects.get(project_id)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    return projects.public(p)


@app.patch("/api/projects/{project_id}", dependencies=read)
async def api_update_project(project_id: str, body: ProjectPatch) -> dict:
    p = await projects.update(project_id, name=body.name, description=body.description, archived=body.archived,
                              rubric=body.rubric, judge_key=body.judge_key, judge_model=body.judge_model,
                              judge_base_url=body.judge_base_url,
                              github={k: getattr(body, k) for k in ("github_repo", "github_token", "github_branch", "github_path")},
                              engine_patch=body.engine, overview=body.overview,
                              preferences=json.dumps(learning.clean(body.preferences)) if body.preferences is not None else None,
                              cost_budget_usd=body.cost_budget_usd)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    return p


@app.post("/api/projects/{project_id}/rotate-key", dependencies=read)
async def api_rotate_project_key(project_id: str) -> dict:
    p = await projects.rotate_key(project_id)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    return p


@app.get("/api/running", dependencies=read)
async def api_running(project: str | None = None) -> dict:
    """Runs in progress right now, with their current step and progress so far."""
    return await live.running_runs(project or None)


@app.get("/api/activity", dependencies=read)
async def api_activity(project: str) -> dict:
    """Everything happening now: live runs of the app, and imagent's own work on them."""
    return await activity.now(project)


@app.get("/api/latest", dependencies=read)
async def api_latest(project: str | None = None) -> dict:
    """When the newest span arrived — lets the UI tell "no data in this window" from "server down"."""
    return await queries.latest(project or None)


@app.get("/api/facets", dependencies=read)
async def api_facets(f: F) -> dict:
    return await queries.facets(f)


@app.get("/api/traces", dependencies=read)
async def api_traces(f: F, limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
                     order: str = Query("desc", pattern="^(asc|desc)$")) -> dict:
    try:
        return await queries.list_traces(f, limit, offset, order)
    except Exception as exc:  # noqa: BLE001 — never a bare 500
        raise _search_failed(exc, f) from exc


def _search_failed(exc: Exception, f) -> HTTPException:
    """A list query that failed — a text search over a long window is the usual cause; say what to do."""
    msg = str(exc)
    if f.q and ("TIMEOUT_EXCEEDED" in msg or "Code: 159" in msg or "MEMORY_LIMIT_EXCEEDED" in msg or "Code: 241" in msg):
        return HTTPException(status_code=504, detail="Searching this much history took too long. Pick a shorter time "
                                                     "range, or add an agent, user or status filter, and search again.")
    logger.exception("trace list failed")
    return HTTPException(status_code=500, detail=f"Couldn't list runs: {diagnose.scan_error(exc)}")


@app.get("/api/traces/by-thread", dependencies=read)
async def api_traces_by_thread(f: F, sort: str = "recent", limit: int = Query(50, ge=1, le=500),
                               offset: int = Query(0, ge=0)) -> dict:
    try:
        return await queries.thread_groups(f, sort=sort, include_unthreaded=True, limit=limit, offset=offset)
    except Exception as exc:  # noqa: BLE001 — never a bare 500
        raise _search_failed(exc, f) from exc


@app.get("/api/traces/{trace_id}", dependencies=read)
async def api_trace(trace_id: str) -> dict:
    trace_id = trace_id.lower()
    spans = await queries.get_trace(trace_id)
    running = [live.as_span(r) for r in await live.open_spans(trace_ids=[trace_id])]
    if not spans and not running:
        raise HTTPException(status_code=404, detail="trace not found")
    return {"trace_id": trace_id, "spans": spans + running, "running": len(running) > 0}


@app.get("/api/threads", dependencies=read)
async def api_threads(f: F, sort: str = "recent", limit: int = Query(50, ge=1, le=500),
                      offset: int = Query(0, ge=0)) -> dict:
    return await queries.thread_groups(f, sort=sort, limit=limit, offset=offset)


@app.get("/api/threads/{thread_id}", dependencies=read)
async def api_thread(thread_id: str, f: F, limit: int = Query(200, ge=1, le=1000)) -> dict:
    f.thread_id = thread_id
    f.start = min(f.start, f.end - dt.timedelta(days=settings.retention_days))  # whole retained history
    return await queries.list_traces(f, limit, 0, "asc", preview_chars=20_000)


@app.get("/api/threads/{thread_id}/spans", dependencies=read)
async def api_thread_spans(thread_id: str, f: F) -> dict:
    f.start = min(f.start, f.end - dt.timedelta(days=settings.retention_days))
    result = await queries.thread_spans(thread_id, f)
    trace_ids = list({s["trace_id"] for s in result["spans"]})
    running = {r["span_id"]: r for r in await live.open_spans(project=f.project, thread_id=thread_id)}
    running.update({r["span_id"]: r for r in await live.open_spans(project=f.project, trace_ids=trace_ids)})
    result["spans"] += [live.as_span(r) for r in running.values()]
    result["running"] = bool(running)
    return result


@app.get("/api/threads/{thread_id}/summary", dependencies=read)
async def api_thread_summary(thread_id: str, f: F) -> dict:
    f.start = min(f.start, f.end - dt.timedelta(days=settings.retention_days))
    result = await queries.thread_summary(thread_id, f)
    if result["summary"] is None:
        raise HTTPException(status_code=404, detail="thread not found")
    return result


@app.post("/api/stitch", dependencies=read)
async def api_stitch(days: int = Query(2, ge=1, le=90)) -> dict:
    """Merge broken-off runs now (also runs every 30 s in the background)."""
    return {"merged": await stitch.stitch_once(dt.timedelta(days=days))}


@app.post("/api/prices/sync", dependencies=read)
async def api_price_sync() -> dict:
    """Refresh the model price catalog now and re-price unpriced spans."""
    n = await price_sync.refresh()
    return {"models": n, "repriced": await price_sync.reprice(settings.retention_days)}


@app.get("/api/prices", dependencies=read)
async def api_prices() -> dict:
    return {"catalog_models": pricing.catalog_size(), "source": settings.price_source}


# ── compare & experiments ────────────────────────────────────────────────────
@app.get("/api/compare", dependencies=read)
async def api_compare(a: str, b: str) -> dict:
    """Side-by-side diff of two runs (A = baseline, B = candidate)."""
    a_spans, b_spans = await queries.get_trace(a.lower()), await queries.get_trace(b.lower())
    if not a_spans or not b_spans:
        raise HTTPException(status_code=404, detail="trace not found")
    return {"a": a.lower(), "b": b.lower(), **compare.compare(a_spans, b_spans)}


class ExperimentIn(BaseModel):
    name: str = ""
    agent: str
    project: str = ""
    source_trace_ids: list[str] = Field(min_length=1, max_length=200)
    variants: list[dict] = Field(min_length=1, max_length=10)
    repeats: int = Field(1, ge=1, le=10)
    tool_mode: str = Field("recorded", pattern="^(recorded|live_reads|live)$")  # live: every tool runs for real


@app.get("/api/experiments", dependencies=read)
async def api_experiments(project: str | None = None) -> list[dict]:
    return await experiments.list_experiments(project=project or None)


@app.post("/api/experiments", dependencies=read)
async def api_create_experiment(body: ExperimentIn) -> dict:
    for v in body.variants:
        if not str(v.get("name", "")).strip():
            raise HTTPException(status_code=422, detail="every variant needs a name")
    if not body.project:
        raise HTTPException(status_code=422, detail="experiments belong to a project")
    # No runner connected yet is fine: jobs wait in the queue until the app connects.
    name = body.name or f"{body.agent}: " + " vs ".join(v["name"] for v in body.variants)
    return await experiments.create(name=name, agent=body.agent, project=body.project,
                                    source_trace_ids=[t.lower() for t in body.source_trace_ids],
                                    variants=body.variants, repeats=body.repeats, tool_mode=body.tool_mode)


@app.get("/api/experiments/source-agents", dependencies=read)
async def api_source_agents(trace_ids: str = "") -> list[dict]:
    """Agents that made model calls in these runs (comma-separated trace ids)."""
    return await experiments.agents_in_runs([t.strip().lower() for t in trace_ids.split(",") if t.strip()][:200])


@app.get("/api/experiments/candidates", dependencies=read)
async def api_candidates(project: str, root_name: str, agents: str = "", limit: int = Query(10, ge=1, le=100)) -> dict:
    """Latest runs that used these agents (comma-separated) — what a Blueprint experiment replays."""
    return await experiments.candidate_runs(project, root_name, [a.strip() for a in agents.split(",") if a.strip()], limit)


@app.get("/api/models", dependencies=read)
async def api_models(project: str | None = None) -> dict:
    """Models to pick from: this project's (most used first) and the price catalog."""
    return await experiments.models(project or None)


@app.get("/api/experiments/sources", dependencies=read)
async def api_experiment_sources(root_name: str, project: str | None = None, limit: int = Query(20, ge=1, le=100)) -> list[dict]:
    return await experiments.recent_sources(project or None, root_name, limit)


@app.get("/api/experiments/{exp_id}", dependencies=read)
async def api_experiment(exp_id: str) -> dict:
    d = await experiments.detail(exp_id)
    if d is None:
        raise HTTPException(status_code=404, detail="experiment not found")
    return d


@app.post("/api/experiments/{exp_id}/cancel", dependencies=read)
async def api_cancel_experiment(exp_id: str) -> dict:
    return {"cancelled": await experiments.cancel(exp_id)}


@app.get("/api/judge", dependencies=read)
async def api_judge(project: str | None = None) -> dict:
    """Whether the AI judge is set up for a project (its own key, or the server's), and with which model."""
    return judge.status(await projects.get(project) if project else None)


class JudgeTestIn(BaseModel):
    key: str = Field("", max_length=400)       # empty: test the saved key
    model: str = Field("", max_length=200)
    base_url: str = Field("", max_length=400)


@app.post("/api/projects/{project_id}/judge/test", dependencies=read)
async def api_test_judge(project_id: str, body: JudgeTestIn) -> dict:
    """Try a key/model before (or after) saving it."""
    p = await projects.get(project_id)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    cfg = judge.config_for({**p, **({"judge_key": body.key} if body.key else {}),
                            **({"judge_model": body.model} if body.model else {}),
                            **({"judge_base_url": body.base_url} if body.base_url else {})})
    if cfg is None:
        return {"ok": False, "error": "No API key — enter one first."}
    return await judge.test(cfg)


class GithubTestIn(BaseModel):
    repo: str = Field("", max_length=200)      # empty: test the saved settings
    token: str = Field("", max_length=400)
    branch: str = Field("", max_length=200)
    path: str = Field("", max_length=300)


@app.post("/api/projects/{project_id}/github/test", dependencies=read)
async def api_test_github(project_id: str, body: GithubTestIn) -> dict:
    """Check imagent can read the repo before (or after) saving it."""
    p = await projects.get(project_id)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    try:
        saved = await github.config_for_project(p) or {}
    except RuntimeError as exc:
        return {"ok": False, "error": str(exc)}
    cfg = github.config_for({**p, "github_token": saved.get("token", ""),
                             **{f"github_{k}": v for k, v in body.model_dump().items() if v}})
    if cfg is None:
        return {"ok": False, "error": "Enter a repository (owner/name) first."}
    return await asyncio.to_thread(github.check, cfg)


@app.get("/api/github", dependencies=read)
async def api_github_app() -> dict:
    """Whether "Connect GitHub" is set up on this server (a GitHub App's client ID)."""
    return github.app_status()


_device_codes: dict[str, str] = {}  # project → device code of a "Connect GitHub" in progress


@app.post("/api/projects/{project_id}/github/connect", dependencies=read)
async def api_github_connect(project_id: str) -> dict:
    """Start "Connect GitHub": returns the code to enter on github.com."""
    if not github.CLIENT_ID:
        raise HTTPException(status_code=400, detail="Connect GitHub isn't set up on this server (IMAGENT_GITHUB_CLIENT_ID)")
    if not await projects.get(project_id):
        raise HTTPException(status_code=404, detail="project not found")
    d = await asyncio.to_thread(github.device_start)
    if "device_code" not in d:
        raise HTTPException(status_code=502, detail=d.get("error_description") or d.get("error") or "GitHub refused the request")
    _device_codes[project_id] = d["device_code"]
    return {k: d[k] for k in ("user_code", "verification_uri", "expires_in", "interval")}


@app.post("/api/projects/{project_id}/github/poll", dependencies=read)
async def api_github_poll(project_id: str) -> dict:
    """Has the user approved the code yet? Saves the connection when they have."""
    code = _device_codes.get(project_id)
    if not code:
        return {"status": "expired"}
    r = await asyncio.to_thread(github.device_poll, code)
    if r["status"] == "connected":
        _device_codes.pop(project_id, None)
        await projects.set_github_auth(project_id, token=r["token"], refresh=r["refresh"], expires=r["expires"], login=r["login"])
        return {"status": "connected", "login": r["login"]}
    if r["status"] in ("expired", "denied", "error"):
        _device_codes.pop(project_id, None)
    return {k: r[k] for k in ("status", "error", "interval") if r.get(k)}


async def _github_token(project_id: str) -> str:
    p = await projects.get(project_id)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    try:
        cfg = await github.config_for_project({**p, "github_repo": p.get("github_repo") or "-/-"})
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not cfg or not cfg["token"]:
        raise HTTPException(status_code=409, detail="GitHub isn't connected for this project")
    return cfg["token"]


@app.get("/api/projects/{project_id}/github/repos", dependencies=read)
async def api_github_repos(project_id: str) -> list[dict]:
    """Repos the connected account lets imagent read."""
    token = await _github_token(project_id)
    return await asyncio.to_thread(github.repos, token)


@app.get("/api/projects/{project_id}/github/suggest", dependencies=read)
async def api_github_suggest(project_id: str, repo: str = Query(pattern=r"^[\w.-]+/[\w.-]+$"), branch: str = "") -> dict:
    """Which folder of the repo is this app — found by searching for its agent and tool names."""
    token = await _github_token(project_id)
    names = await queries.app_names(project_id)
    return await asyncio.to_thread(github.suggest_folder, {"repo": repo, "token": token, "branch": branch, "path": ""}, names)


# ── Issues & diagnosis ──

@app.get("/api/issues", dependencies=read)
async def api_issues(project: str, status: str = Query("open", pattern="^(open|resolved|dismissed|all)$")) -> list[dict]:
    return await diagnose.list_issues(project, status)


@app.post("/api/issues/scan", dependencies=read)
async def api_scan_issues(project: str, days: int = Query(diagnose.WINDOW_DAYS, ge=1, le=90)) -> dict:
    """Look for issues now instead of waiting for the next scheduled scan."""
    try:
        return await diagnose.scan(project, days=days)
    except Exception as exc:  # noqa: BLE001 — never a bare 500
        logger.exception("scan %s failed", project)
        raise HTTPException(status_code=500, detail=f"The scan failed — {diagnose.scan_error(exc)}") from exc


@app.get("/api/issues/{issue_id}", dependencies=read)
async def api_issue(issue_id: str) -> dict:
    i = await diagnose.get_issue(issue_id)
    if not i:
        raise HTTPException(status_code=404, detail="issue not found")
    return i | {"diagnosis": await diagnose.get_diagnosis(f"issue:{issue_id}"),
                "evidence": await investigator.evidence(issue_id), "check": await checks.get_check(issue_id),
                "examples": await checks.examples(issue_id), "verification": await checks.get_verify(issue_id)}


@app.post("/api/issues/{issue_id}/check", dependencies=read)
async def api_issue_check(issue_id: str) -> dict:
    """Write (or rewrite) the issue's check and test it on its evidence — in the background."""
    i = await diagnose.get_issue(issue_id)
    if not i:
        raise HTTPException(status_code=404, detail="issue not found")
    if i["kind"] not in checks.AI_KINDS:
        raise HTTPException(status_code=400, detail="this issue's rule check already finds every new case")
    return {"started": checks.start_propose(issue_id)}


class CheckPatch(BaseModel):
    status: str = Field(pattern="^(active|draft|off)$")


@app.patch("/api/issues/{issue_id}/check", dependencies=read)
async def api_issue_check_status(issue_id: str, body: CheckPatch) -> dict:
    c = await checks.set_check_status(issue_id, body.status)
    if not c:
        raise HTTPException(status_code=404, detail="no check for this issue")
    return c


@app.post("/api/issues/{issue_id}/verify", dependencies=read)
async def api_issue_verify(issue_id: str) -> dict:
    """Replay the issue's regression examples on the app's current code and grade them."""
    try:
        return await checks.start_verify(issue_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class IssuePatch(BaseModel):
    status: str = Field("", pattern="^(|open|watching|fixing|resolved|ignored|incorrect)$")
    reason: str = Field("", max_length=1000)  # e.g. why it was incorrectly flagged
    severity: str | None = Field(None, pattern="^(high|medium|low)$")


@app.patch("/api/issues/{issue_id}", dependencies=read)
async def api_update_issue(issue_id: str, body: IssuePatch) -> dict:
    i = await diagnose.set_status(issue_id, body.status, body.reason, body.severity)
    if i:  # a person's choice: the engine learns from it at the next scan
        if body.severity:
            await learning.log(i, "severity", body.severity)
        if body.status in ("incorrect", "ignored", "resolved", "watching"):
            await learning.log(i, body.status, reason=body.reason)
    if not i:
        raise HTTPException(status_code=404, detail="issue not found")
    return i


class DiagnoseIn(BaseModel):
    note: str = Field("", max_length=2000)  # what the developer noticed, e.g. "the answer ignores the CP terms"


@app.post("/api/issues/{issue_id}/diagnose", dependencies=read)
async def api_diagnose_issue(issue_id: str, body: DiagnoseIn) -> dict:
    i = await diagnose.get_issue(issue_id)
    if not i:
        raise HTTPException(status_code=404, detail="issue not found")
    return {"started": await diagnose.start(f"issue:{issue_id}", i["project"], body.note)}


@app.post("/api/traces/{trace_id}/diagnose", dependencies=read)
async def api_diagnose_trace(trace_id: str, body: DiagnoseIn) -> dict:
    spans = await queries.get_trace(trace_id)
    if not spans:
        raise HTTPException(status_code=404, detail="trace not found")
    return {"started": await diagnose.start(f"trace:{trace_id}", spans[0]["project"], body.note)}


async def _fix(target: str) -> dict:
    try:
        return await diagnose.create_fix(target)
    except diagnose.StaleFix as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except (ValueError, github.WriteError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:  # GitHub reads: urllib HTTPError/URLError, timeouts
        logger.warning("fix %s: %s", target, exc)
        raise HTTPException(status_code=502, detail=github.explain(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — never a bare 500: say what broke
        logger.exception("fix %s failed", target)
        raise HTTPException(status_code=500, detail=f"Creating the fix branch failed: {type(exc).__name__}: {exc}"[:400]) from exc


@app.post("/api/issues/{issue_id}/fix", dependencies=read)
async def api_issue_fix(issue_id: str) -> dict:
    """Commit the diagnosis's fix to a new branch and open a draft PR."""
    return await _fix(f"issue:{issue_id}")


@app.post("/api/traces/{trace_id}/fix", dependencies=read)
async def api_trace_fix(trace_id: str) -> dict:
    return await _fix(f"trace:{trace_id}")


# ── Discuss a diagnosis ──

class ChatIn(BaseModel):
    message: str = Field(..., max_length=4000)


async def _chat_get(target: str) -> dict:
    d = await diagnose.get_diagnosis(target)
    since = d["created_at"] if d else None
    return {"messages": await fix_chat.messages(target, since) if d else [], "thinking": fix_chat.thinking(target)}


async def _chat_post(target: str, body: ChatIn) -> dict:
    try:
        return {"message": await fix_chat.ask(target, body.message)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


async def _chat_adopt(target: str, message_id: str) -> dict:
    try:
        return {"result": await fix_chat.adopt(target, message_id)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/issues/{issue_id}/chat", dependencies=read)
async def api_issue_chat(issue_id: str) -> dict:
    return await _chat_get(f"issue:{issue_id}")


@app.post("/api/issues/{issue_id}/chat", dependencies=read)
async def api_issue_chat_post(issue_id: str, body: ChatIn) -> dict:
    """Ask about the diagnosis; answered in the background (poll the GET)."""
    return await _chat_post(f"issue:{issue_id}", body)


@app.post("/api/issues/{issue_id}/chat/{message_id}/adopt", dependencies=read)
async def api_issue_chat_adopt(issue_id: str, message_id: str) -> dict:
    """Use a revised fix from the conversation as the diagnosis's fix."""
    return await _chat_adopt(f"issue:{issue_id}", message_id)


@app.get("/api/traces/{trace_id}/chat", dependencies=read)
async def api_trace_chat(trace_id: str) -> dict:
    return await _chat_get(f"trace:{trace_id}")


@app.post("/api/traces/{trace_id}/chat", dependencies=read)
async def api_trace_chat_post(trace_id: str, body: ChatIn) -> dict:
    return await _chat_post(f"trace:{trace_id}", body)


@app.post("/api/traces/{trace_id}/chat/{message_id}/adopt", dependencies=read)
async def api_trace_chat_adopt(trace_id: str, message_id: str) -> dict:
    return await _chat_adopt(f"trace:{trace_id}", message_id)


# ── Agent view: a run or an issue as one text document for coding agents ──

def _origin(request: Request, base: str) -> str:
    if base.startswith(("http://", "https://")):
        return base
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


@app.get("/api/traces/{trace_id}/agent-view", dependencies=read, response_class=PlainTextResponse)
async def api_trace_agent_view(trace_id: str, request: Request, base: str = "") -> PlainTextResponse:
    """The whole run as Markdown: request, answer, failures in full, every step and tool call, its issues."""
    text = await agent_view.trace_text(trace_id, _origin(request, base))
    if text is None:
        raise HTTPException(status_code=404, detail="run not found")
    return PlainTextResponse(text, media_type="text/markdown; charset=utf-8")


@app.get("/api/issues/{issue_id}/agent-view", dependencies=read, response_class=PlainTextResponse)
async def api_issue_agent_view(issue_id: str, request: Request, base: str = "") -> PlainTextResponse:
    """The issue, its diagnosis and fix discussion, its runs, and the latest run in full — as Markdown."""
    text = await agent_view.issue_text(issue_id, _origin(request, base))
    if text is None:
        raise HTTPException(status_code=404, detail="issue not found")
    return PlainTextResponse(text, media_type="text/markdown; charset=utf-8")


@app.get("/api/traces/{trace_id}/diagnosis", dependencies=read)
async def api_trace_diagnosis(trace_id: str) -> dict:
    return {"diagnosis": await diagnose.get_diagnosis(f"trace:{trace_id}")}


# ── Issue engine: categories, tools, feedback ──

@app.get("/api/engine/categories", dependencies=read)
async def api_engine_categories() -> dict:
    return {"categories": engine.CATEGORIES, "levels": engine.LEVELS}


@app.get("/api/projects/{project_id}/tools", dependencies=read)
async def api_project_tools(project_id: str) -> list[dict]:
    """The app's tools (last 30 days) and how often each paused for approval."""
    try:
        return await engine.tools(project_id)
    except Exception as exc:  # noqa: BLE001 — say why the list is empty instead of showing none
        logger.warning("tools list %s failed: %s", project_id, exc)
        raise HTTPException(status_code=503, detail=f"Couldn't load the app's tools — {diagnose.scan_error(exc)}") from exc


class FeedbackIn(BaseModel):
    trace_id: str = Field("", max_length=64)
    thread_id: str = Field("", max_length=300)
    score: float | None = Field(None, ge=0, le=1)
    comment: str = Field("", max_length=4000)
    key: str = Field("user", max_length=40)
    source: str = Field("app", max_length=40)
    user_id: str = Field("", max_length=200)
    at: str | None = None
    project: str = Field("", max_length=200)  # the app's service name; a project key overrides it


@app.post("/api/feedback")
async def api_feedback(body: FeedbackIn, project: IngestProject) -> dict:
    """Feedback from the app (SDK ``imagent.feedback``) on a run, or on a thread's latest run."""
    pid = project or body.project
    if not pid or not (body.trace_id or body.thread_id):
        raise HTTPException(status_code=422, detail="needs a project key and a trace_id or thread_id")
    at = _parse_time(body.at, dt.datetime.now(dt.timezone.utc))
    row = await engine.add_feedback(pid, trace_id=body.trace_id, thread_id=body.thread_id, score=body.score,
                                    comment=body.comment, key=body.key, source=body.source, user_id=body.user_id, at=at)
    return {"id": row["id"], "trace_id": row["trace_id"]}


@app.get("/api/engine/status", dependencies=read)
async def api_engine_status(project: str) -> dict:
    """Is a screening running, what's been read in the last week, and this month's spend vs the cap."""
    p = await projects.get(project)
    es = engine.settings(p)
    rows = await db.query(f"""
        SELECT count() AS screened, countIf(flagged = 1) AS flagged FROM {screener.SCREENED}
        WHERE project = {{p:String}} AND screened_at >= now() - INTERVAL 7 DAY""", {"p": project})
    waiting = await db.query(f"SELECT count() AS n FROM {rules.SIGNALS} FINAL WHERE project = {{p:String}} "
                             f"AND rule = 'screener' AND verdict = ''", {"p": project})
    return {"screening": screener.status(project), "screened_7d": rows[0]["screened"] if rows else 0,
            "to_investigate": waiting[0]["n"] if waiting else 0,
            "flagged_7d": rows[0]["flagged"] if rows else 0, "month_spend": round(await screener.month_spend(project), 4),
            "monthly_cap": es["monthly_cap_usd"], "enabled": es["enabled"],
            "last_screen": screener.last(project), "db_warning": await db.background_jobs()}


@app.get("/api/traces/{trace_id}/signals", dependencies=read)
async def api_trace_signals(trace_id: str) -> list[dict]:
    """What the rule checks found in this run (context explosion, guardrail bypass …)."""
    return await rules.for_trace(trace_id)


@app.get("/api/traces/{trace_id}/feedback", dependencies=read)
async def api_trace_feedback(trace_id: str) -> list[dict]:
    return await engine.feedback_for(trace_id)


class FlagIn(BaseModel):
    comment: str = Field("", max_length=4000)


@app.post("/api/traces/{trace_id}/flag", dependencies=read)
async def api_flag_trace(trace_id: str, body: FlagIn) -> dict:
    """"Flag for engine": this run went wrong — the next scan investigates it first."""
    spans = await queries.get_trace(trace_id)
    if not spans:
        raise HTTPException(status_code=404, detail="trace not found")
    row = await engine.add_feedback(spans[0]["project"], trace_id=trace_id, thread_id=spans[0].get("thread_id") or "",
                                    score=0, comment=body.comment, key="flag", source="imagent")
    return {"id": row["id"]}


class ReviewIn(BaseModel):
    better: str | None = Field(None, pattern="^(new|original|tie)$")  # None clears the review
    note: str = Field("", max_length=1000)


@app.post("/api/experiments/{exp_id}/rejudge", dependencies=read)
async def api_rejudge(exp_id: str) -> dict:
    """Judge an experiment's answers again (e.g. after changing the judge model or rules)."""
    return {"queued": await experiments.rejudge(exp_id)}


@app.post("/api/experiments/jobs/{job_id}/review", dependencies=read)
async def api_review_job(job_id: str, body: ReviewIn) -> dict:
    """A person's verdict on one replay — overrides the AI judge."""
    if not await experiments.save_review(job_id, body.better, body.note):
        raise HTTPException(status_code=404, detail="replay not found")
    return {"ok": True}


@app.get("/api/runners", dependencies=read)
async def api_runners(project: str | None = None) -> list[dict]:
    return experiments.runners(project or None)


class ClaimIn(BaseModel):
    runner_id: str
    host: str = ""
    agents: list[dict] = []
    project: str = ""  # the app's service name; a project key overrides it
    ready: bool = True  # False: the app hasn't run an agent yet, so it can't replay one
    live_agents: list[str] | None = None  # agents that can take live-tool jobs now (None: older SDK, no limit)


class CompleteIn(BaseModel):
    job_id: str
    trace_id: str = ""
    status: str = "ok"
    error: str = ""
    output: str = ""


class BlueprintIn(BaseModel):
    project: str = Field("", max_length=200)  # the app's service name; a project key overrides it
    name: str = Field(min_length=1, max_length=200)
    hash: str = Field(max_length=64)
    blueprint: dict


@app.post("/api/blueprints")
async def api_publish_blueprint(body: BlueprintIn, project: IngestProject) -> dict:
    """Called by the SDK at app startup (imagent.publish_blueprint)."""
    pid = project or body.project
    if not pid:
        raise HTTPException(status_code=422, detail="no project: send with a project key")
    return await blueprints.upsert(pid, body.name, body.blueprint, body.hash)


@app.get("/api/blueprints", dependencies=read)
async def api_blueprints(project: str | None = None) -> list[dict]:
    return await blueprints.list_blueprints(project or None)


@app.get("/api/blueprints/{project:path}/{name}", dependencies=read)
async def api_blueprint(project: str, name: str, days: int = Query(7, ge=1, le=90)) -> dict:
    bp = await blueprints.get(project, name, days)
    if bp is None:
        raise HTTPException(404, "blueprint not found")
    return bp


@app.post("/api/runner/claim")
async def api_runner_claim(body: ClaimIn, project: IngestProject) -> Response:
    """Runners (imagent SDK inside the app) poll here; 204 = nothing to do."""
    job = await experiments.claim(body.runner_id, body.agents, body.host, project or body.project, ready=body.ready,
                                  live_agents=body.live_agents)
    if job is None:
        return Response(status_code=204)
    return Response(content=json.dumps(job, default=str), media_type="application/json")


@app.post("/api/runner/complete")
async def api_runner_complete(body: CompleteIn, project: IngestProject) -> dict:
    await experiments.complete(body.job_id, trace_id=body.trace_id, status=body.status, error=body.error, output=body.output)
    return {"ok": True}


# ── Evals: chat answers against a checklist, and datasets run on app versions ──

async def _evals(coro):
    """Evals calls explain themselves with ValueError."""
    try:
        return await coro
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class EvalSettingsIn(BaseModel):
    enabled: bool | None = None
    threshold: int | None = Field(None, ge=0, le=100)
    monthly_cap_usd: float | None = Field(None, ge=0, le=100_000)
    model: str | None = Field(None, max_length=200)
    channels: list[str] | None = Field(None, max_length=20)
    checklist: list[dict] | None = Field(None, max_length=20)
    chats: bool | None = None
    chat_checklist: list[dict] | None = Field(None, max_length=20)


class DatasetIn(BaseModel):
    name: str | None = Field(None, max_length=120)
    description: str | None = Field(None, max_length=1000)
    identity: dict[str, str | None] | None = None
    deleted: bool = False
    from_chats: int = Field(0, ge=0, le=50)   # when creating: start with this many real questions


class EvalItemIn(BaseModel):
    question: str = Field("", max_length=4000)
    expected: list[str] | None = Field(None, max_length=10)
    channel: str = Field("", max_length=40)
    trace_id: str = Field("", max_length=64)


class EvalSuggestIn(BaseModel):
    n: int = Field(8, ge=1, le=20)
    about: str = Field("", max_length=500)


class EvalItemPatch(BaseModel):
    question: str | None = Field(None, max_length=4000)
    expected: list[str] | None = Field(None, max_length=10)
    deleted: bool = False


class EvalRunIn(BaseModel):
    agent: str = Field(max_length=200)
    repeats: int = Field(1, ge=1, le=3)
    note: str = Field("", max_length=200)


@app.get("/api/evals/{project}/status", dependencies=read)
async def api_evals_status(project: str) -> dict:
    return await evals.status(project, await projects.get(project))


@app.patch("/api/evals/{project}/settings", dependencies=read)
async def api_evals_settings(project: str, body: EvalSettingsIn) -> dict:
    p = await projects.get(project)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    try:
        es = evals.clean(body.model_dump(exclude_none=True), evals.settings(p))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await projects.update(project, evals_json=json.dumps(es))
    return es


@app.get("/api/evals/{project}/results", dependencies=read)
async def api_evals_results(project: str, f: F, only: str = "", channel: str = "", chats: bool = False) -> dict:
    return await evals.results(project, f.start, f.end, only=only, channel=channel, chats=chats)


@app.post("/api/evals/{project}/recent", dependencies=read)
async def api_evals_recent(project: str, limit: int = Query(20, ge=1, le=100), chats: bool = False) -> dict:
    """Score past answers, or whole conversations, that have no score yet."""
    return {"started": await _evals(evals.evaluate_recent(project, limit, chats=chats))}


@app.get("/api/evals/{project}/traces/{trace_id}", dependencies=read)
async def api_eval_trace(project: str, trace_id: str) -> dict:
    return {"result": await evals.for_trace(project, trace_id)}


@app.post("/api/evals/{project}/traces/{trace_id}", dependencies=read)
async def api_eval_trace_now(project: str, trace_id: str) -> dict:
    return {"result": await _evals(evals.evaluate_trace(project, trace_id))}


@app.get("/api/evals/{project}/results/{result_id:path}", dependencies=read)
async def api_eval_result(project: str, result_id: str) -> dict:
    r = await evals.result_detail(project, result_id)
    if not r:
        raise HTTPException(status_code=404, detail="score not found")
    return r


@app.post("/api/evals/{project}/results/{result_id:path}/explain", dependencies=read)
async def api_eval_explain(project: str, result_id: str) -> dict:
    """Grade one scored answer again with the project's AI model, this time with reasons."""
    return {"result": await _evals(evals.explain(project, result_id))}


@app.get("/api/evals/{project}/identities", dependencies=read)
async def api_evals_identities(project: str) -> list[dict]:
    return await evals.identities(project)


@app.get("/api/evals/{project}/versions", dependencies=read)
async def api_evals_versions(project: str) -> list[dict]:
    return evals.versions(project)


@app.get("/api/evals/{project}/datasets", dependencies=read)
async def api_datasets(project: str) -> list[dict]:
    return await evals.list_datasets(project)


@app.post("/api/evals/{project}/datasets", dependencies=read)
async def api_dataset_create(project: str, body: DatasetIn) -> dict:
    d = await _evals(evals.save_dataset(project, name=body.name or "", description=body.description, identity=body.identity))
    return d | {"added": await _evals(evals.fill_from_chats(project, d["id"], body.from_chats)) if body.from_chats else 0}


@app.get("/api/evals/{project}/datasets/{did}", dependencies=read)
async def api_dataset(project: str, did: str) -> dict:
    d = await evals.dataset_detail(project, did)
    if not d:
        raise HTTPException(status_code=404, detail="dataset not found")
    return d


@app.patch("/api/evals/{project}/datasets/{did}", dependencies=read)
async def api_dataset_edit(project: str, did: str, body: DatasetIn) -> dict:
    return await _evals(evals.save_dataset(project, did=did, name=body.name, description=body.description, identity=body.identity,
                                           deleted=body.deleted))


@app.post("/api/evals/{project}/datasets/{did}/items", dependencies=read)
async def api_dataset_item(project: str, did: str, body: EvalItemIn) -> dict:
    return await _evals(evals.add_item(project, did, question=body.question, expected=body.expected, channel=body.channel,
                                       trace_id=body.trace_id))


@app.post("/api/evals/{project}/datasets/{did}/suggest", dependencies=read)
async def api_dataset_suggest(project: str, did: str, body: EvalSuggestIn) -> dict:
    """Draft questions from what people really ask. Nothing is added until someone picks them."""
    return {"questions": await _evals(evals.suggest(project, did, body.n, body.about))}


@app.patch("/api/evals/{project}/items/{item_id}", dependencies=read)
async def api_dataset_item_edit(project: str, item_id: str, body: EvalItemPatch) -> dict:
    await _evals(evals.edit_item(project, item_id, question=body.question, expected=body.expected, deleted=body.deleted))
    return {"ok": True}


@app.post("/api/evals/{project}/datasets/{did}/runs", dependencies=read)
async def api_dataset_run(project: str, did: str, body: EvalRunIn) -> dict:
    """Ask one connected app version every question and score the answers."""
    return await _evals(evals.start_run(project, did, body.agent, repeats=body.repeats, note=body.note))


@app.get("/api/evals/{project}/runs/{run_id}", dependencies=read)
async def api_eval_run(project: str, run_id: str) -> dict:
    r = await evals.run_detail(project, run_id)
    if not r:
        raise HTTPException(status_code=404, detail="run not found")
    return r


@app.post("/api/evals/{project}/runs/{run_id}/cancel", dependencies=read)
async def api_eval_run_cancel(project: str, run_id: str) -> dict:
    return {"cancelled": await evals.cancel_run(project, run_id)}


class EvalRunPatch(BaseModel):
    deleted: bool


@app.patch("/api/evals/{project}/runs/{run_id}", dependencies=read)
async def api_eval_run_edit(project: str, run_id: str, body: EvalRunPatch) -> dict:
    """Delete a finished run, or undo that."""
    await _evals(evals.set_run_deleted(project, run_id, body.deleted))
    return {"ok": True}


@app.get("/api/stats", dependencies=read)
async def api_stats(f: F) -> dict:
    return await queries.stats(f)


@app.get("/api/cost/wasted", dependencies=read)
async def api_cost_wasted(f: F) -> dict:
    """Runs in the range that failed, were cancelled, never finished or looped — and their cost."""
    return await cost.wasted(f)


@app.get("/api/cost/cache", dependencies=read)
async def api_cost_cache(f: F) -> dict:
    """Prompt caching per model and agent: hit rate, money saved, and the most it could still save."""
    return await cost.cache(f)


@app.get("/api/cost/budget", dependencies=read)
async def api_cost_budget(project: str, tz: str = Query("UTC", max_length=64)) -> dict:
    """This month's spend, forecast to month end, the project's budget and spike days."""
    p = await projects.get(project)
    if not p:
        raise HTTPException(status_code=404, detail="project not found")
    return await cost.budget(project, tz, projects.budget_of(p))


@app.get("/api/stats/cost-window", dependencies=read)
async def api_cost_window(f: F, from_min: int = Query(360, ge=0, le=1439), to_min: int = Query(720, ge=0, le=1440),
                          tz: str = Query("UTC", max_length=64)) -> dict:
    """AI cost and tokens per day inside a daily time window, e.g. 06:00–12:00 in the viewer's time zone."""
    try:
        return await queries.cost_by_window(f, from_min, to_min % 1440, tz)
    except Exception as exc:  # noqa: BLE001 — e.g. a time zone ClickHouse doesn't know
        logger.warning("cost window failed: %s", exc)
        raise HTTPException(status_code=400, detail=f"Couldn't compute the time-window cost: {str(exc).splitlines()[0][:200]}") from exc


# ── UI (built SPA) ───────────────────────────────────────────────────────────
if (settings.ui_dir / "index.html").exists():
    class _ImmutableAssets(StaticFiles):
        async def get_response(self, path, scope):  # content-hashed file names → safe to cache forever
            resp = await super().get_response(path, scope)
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return resp

    app.mount("/assets", _ImmutableAssets(directory=settings.ui_dir / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str) -> FileResponse:
        if path.startswith(("api/", "v1/")):
            raise HTTPException(status_code=404)
        candidate = (settings.ui_dir / path).resolve()
        if path and candidate.is_file() and settings.ui_dir.resolve() in candidate.parents:
            return FileResponse(candidate)
        # The page must always be fresh so a rebuild shows up on a normal reload.
        return FileResponse(settings.ui_dir / "index.html", headers={"Cache-Control": "no-cache, must-revalidate"})
