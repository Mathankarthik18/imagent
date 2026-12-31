"""What is going on in a project right now, for the strip in the top bar: live runs of the app,
and imagent's own work (dataset runs, experiments, scoring, screening, diagnosing)."""

from __future__ import annotations

from typing import Any

from . import diagnose, evals, experiments, live, screener
from .db import query

TEST_THREADS = ("eval-", "experiment:")   # runs imagent asked for itself: shown as that work, not as live traffic


async def _asking(project: str) -> list[dict[str, Any]]:
    """Dataset runs and experiments with questions still to answer or score."""
    rows = await query(f"""
        SELECT experiment_id AS id, count() AS total, countIf(status IN ('queued', 'running')) AS left, countIf(status = 'running') AS active,
               any(agent) AS agent
        FROM {experiments.JOBS} FINAL WHERE experiment_id IN (SELECT id FROM {experiments.EXPERIMENTS} FINAL WHERE project = {{p:String}})
        GROUP BY experiment_id""", {"p": project})
    by = {r["id"]: r for r in rows}
    runs = await query(f"""
        SELECT r.id AS id, r.experiment_id AS experiment_id, r.dataset_id AS dataset_id, r.version AS version, d.name AS name
        FROM (SELECT * FROM {evals.RUNS} FINAL WHERE project = {{p:String}}) AS r
        LEFT JOIN (SELECT id, name FROM {evals.DATASETS} FINAL WHERE project = {{p:String}}) AS d ON d.id = r.dataset_id
        WHERE r.status = 'running'""", {"p": project})
    mine = {r["experiment_id"] for r in await query(f"SELECT experiment_id FROM {evals.RUNS} FINAL WHERE project = {{p:String}}", {"p": project})}
    ready = {a["name"] for r in experiments.runners(project) for a in r["agents"]}

    def active(j: dict[str, Any]) -> bool:   # answering, between two questions, or only scoring is left
        return bool(j["active"]) or not j["left"] or j["agent"] in ready

    out = []
    for r in runs:
        j = by.get(r["experiment_id"])
        if j:
            out.append({"kind": "dataset", "label": r["name"], "version": r["version"], "done": j["total"] - j["left"], "total": j["total"],
                        "active": active(j), "to": f"/evals?tab=datasets&set={r['dataset_id']}"})
    waiting = [i for i, j in by.items() if j["left"] and i not in mine]
    if waiting:
        names = {r["id"]: r["name"] for r in await query(f"SELECT id, name FROM {experiments.EXPERIMENTS} FINAL WHERE id IN {{ids:Array(String)}}",
                                                       {"ids": waiting})}
        out += [{"kind": "experiment", "label": names.get(i, ""), "version": evals.split_version(by[i]["agent"])[1], "done": by[i]["total"] - by[i]["left"],
                 "total": by[i]["total"], "active": active(by[i]), "to": f"/experiments/{i}"} for i in waiting]
    return out


async def now(project: str) -> dict[str, Any]:
    running = await live.running_runs(project)
    runs = [r for r in running["runs"] if not r["thread_id"].startswith(TEST_THREADS)]
    work = await _asking(project)
    scoring = evals.judging(project)
    if scoring:
        work.append({"kind": "scoring", "label": "", "count": scoring, "active": True, "to": "/evals"})
    if screener.status(project):
        work.append({"kind": "screening", "label": "", "active": True, "to": "/issues"})
    ids = [t.removeprefix("issue:") for t in diagnose._running if t.startswith("issue:")]
    if ids:
        found = await query(f"SELECT id, title FROM {diagnose.ISSUES} FINAL WHERE project = {{p:String}} AND id IN {{ids:Array(String)}}",
                            {"p": project, "ids": ids})
        work += [{"kind": "diagnosing", "label": i["title"], "active": True, "to": f"/issues/{i['id']}"} for i in found]
    return {"runs": runs, "work": work, "server_time": running["server_time"]}
