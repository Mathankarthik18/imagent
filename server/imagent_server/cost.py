"""Cost page: money wasted on runs that produced nothing, what prompt caching saves (and could),
and this month's spend against a budget with a forecast and spike days.

Everything reads numeric columns plus a run's root status — never inputs/outputs — so a month of
data stays cheap on a small ClickHouse.
"""

from __future__ import annotations

import datetime as dt
import statistics
from typing import Any
from zoneinfo import ZoneInfo

from . import pricing
from .db import SPANS, query
from .diagnose import LOOP_MIN_CALLS
from .queries import Filters, _base_where

TOP_RUNS = 15
SPIKE_FACTOR = 2.0       # a day costing this many times its usual is a spike
SPIKE_MIN_USD = 0.05     # ignore noise on near-zero days
BASELINE_DAYS = 14


def _reason(failed: int, msg: str, loop_calls: int) -> str:
    if failed:
        if msg.startswith("Didn't finish") or "Never finished" in msg:
            return "never_finished"
        if "Cancelled" in msg or "cancelled" in msg:
            return "cancelled"
        return "error"
    return "loop" if loop_calls >= LOOP_MIN_CALLS else ""


REASONS = {
    "error": "Failed with an error",
    "cancelled": "Cancelled",
    "never_finished": "Never finished (app stopped or restarted)",
    "loop": f"Looped (a tool called {LOOP_MIN_CALLS}+ times)",
}


async def wasted(f: Filters) -> dict[str, Any]:
    """Runs that failed, were cancelled, never finished, or looped — and what they cost."""
    params: dict[str, Any] = {"loop": LOOP_MIN_CALLS}
    where = " AND ".join(_base_where(f, params))
    rows = await query(f"""
        WITH runs AS (
            SELECT trace_id,
                   sum(cost_usd) AS run_cost,
                   max(is_root = 1 AND status = 'error') AS run_failed,
                   anyIf(status_message, is_root = 1) AS run_msg,
                   anyIf(agent_name, is_root = 1) AS run_agent,
                   anyIf(name, is_root = 1) AS run_name,
                   min(start_time) AS run_start,
                   countIf(kind = 'llm') AS run_llm
            FROM {SPANS} WHERE {where} GROUP BY trace_id
        ), loops AS (
            SELECT trace_id, max(c) AS loop_calls, argMax(name, c) AS loop_tool
            FROM (SELECT trace_id, name, count() AS c FROM {SPANS} WHERE {where} AND kind = 'tool' GROUP BY trace_id, name)
            GROUP BY trace_id
        )
        SELECT runs.trace_id AS trace_id, run_cost, run_failed, substring(run_msg, 1, 300) AS run_msg, run_agent,
               run_name, toString(run_start) AS run_start, run_llm,
               loops.loop_calls AS loop_calls, loops.loop_tool AS loop_tool
        FROM runs LEFT JOIN loops ON runs.trace_id = loops.trace_id
        WHERE run_failed = 1 OR loops.loop_calls >= {{loop:UInt32}}""", params)
    total = await query(f"SELECT sum(cost_usd) AS c, uniqExact(trace_id) AS n FROM {SPANS} WHERE {where}", params)
    total_cost, total_runs = (float(total[0]["c"] or 0), int(total[0]["n"] or 0)) if total else (0.0, 0)

    runs = []
    for r in rows:
        reason = _reason(int(r["run_failed"]), r["run_msg"] or "", int(r["loop_calls"] or 0))
        if not reason:
            continue
        runs.append({"trace_id": r["trace_id"], "cost_usd": float(r["run_cost"] or 0), "reason": reason,
                     "message": r["run_msg"] or "", "agent": r["run_agent"] or r["run_name"] or "",
                     "start_time": r["run_start"], "llm_calls": int(r["run_llm"] or 0),
                     "loop_tool": r["loop_tool"] or "", "loop_calls": int(r["loop_calls"] or 0)})

    def group(key: str) -> list[dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        for run in runs:
            g = out.setdefault(run[key] or "(unknown)", {"key": run[key] or "(unknown)", "runs": 0, "cost_usd": 0.0})
            g["runs"] += 1
            g["cost_usd"] += run["cost_usd"]
        return sorted(out.values(), key=lambda g: -g["cost_usd"])

    by_day: dict[str, dict[str, Any]] = {}
    for run in runs:
        day = run["start_time"][:10]
        d = by_day.setdefault(day, {"day": day, "cost_usd": 0.0, **{k: 0.0 for k in REASONS}})
        d["cost_usd"] += run["cost_usd"]
        d[run["reason"]] += run["cost_usd"]
    wasted_cost = sum(r["cost_usd"] for r in runs)
    return {
        "total_cost_usd": total_cost, "total_runs": total_runs,
        "wasted_cost_usd": wasted_cost, "wasted_runs": len(runs),
        "reasons": [{"reason": k, "label": REASONS[k], **next((g for g in group("reason") if g["key"] == k),
                                                              {"runs": 0, "cost_usd": 0.0})} for k in REASONS],
        "by_agent": group("agent")[:10],
        "by_day": sorted(by_day.values(), key=lambda d: d["day"]),
        "top_runs": sorted(runs, key=lambda r: -r["cost_usd"])[:TOP_RUNS],
        "loop_min_calls": LOOP_MIN_CALLS,
    }


def _price(model: str) -> pricing.Price | None:
    return pricing.lookup(model) if model else None


async def cache(f: Filters) -> dict[str, Any]:
    """Per model and agent: how much input was read from cache, what that saved, and what's left."""
    params: dict[str, Any] = {}
    where = " AND ".join(_base_where(f, params))
    rows = await query(f"""
        SELECT model AS m, agent_name AS a, count() AS calls, uniqExact(trace_id) AS runs,
               sum(input_tokens) AS inp, sum(cache_read_tokens) AS cr, sum(cache_write_tokens) AS cw,
               sum(cost_usd) AS cost
        FROM {SPANS} WHERE {where} AND kind = 'llm' GROUP BY m, a""", params)
    out = []
    for r in rows:
        inp, cr, cw = int(r["inp"] or 0), int(r["cr"] or 0), int(r["cw"] or 0)
        price = _price(r["m"])
        row = {"model": r["m"] or "(unknown)", "agent": r["a"] or "(none)", "calls": int(r["calls"]), "runs": int(r["runs"]),
               "input_tokens": inp, "cache_read_tokens": cr, "cache_write_tokens": cw, "cost_usd": float(r["cost"] or 0),
               "hit_rate": cr / inp if inp else 0.0, "priced": price is not None,
               "saved_usd": None, "write_extra_usd": None, "potential_usd": None}
        if price:
            cr_price = price.cache_read if price.cache_read is not None else price.input * 0.1
            cw_price = price.cache_write if price.cache_write is not None else price.input * 1.25
            uncached = max(inp - cr - cw, 0)
            row["saved_usd"] = cr * (price.input - cr_price) / 1e6          # cache hits vs paying full input price
            row["write_extra_usd"] = cw * (cw_price - price.input) / 1e6    # the premium paid to write the cache
            # Upper bound: every uncached input token of a multi-call agent read from cache instead.
            calls_per_run = row["calls"] / row["runs"] if row["runs"] else 0
            row["potential_usd"] = uncached * (price.input - cr_price) / 1e6 if calls_per_run > 1.5 else 0.0
        out.append(row)
    out.sort(key=lambda r: -(r["potential_usd"] or 0) - (r["cost_usd"] or 0) * 1e-6)
    inp = sum(r["input_tokens"] for r in out)
    cr = sum(r["cache_read_tokens"] for r in out)
    return {"hit_rate": cr / inp if inp else 0.0, "input_tokens": inp, "cache_read_tokens": cr,
            "saved_usd": sum(r["saved_usd"] or 0 for r in out),
            "write_extra_usd": sum(r["write_extra_usd"] or 0 for r in out),
            "potential_usd": sum(r["potential_usd"] or 0 for r in out),
            "unpriced_models": sorted({r["model"] for r in out if not r["priced"]}),
            "rows": out}


def _tz(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except Exception:  # noqa: BLE001 — unknown zone: fall back to UTC
        return ZoneInfo("UTC")


async def budget(project: str, tz_name: str, monthly_budget: float, now: dt.datetime | None = None) -> dict[str, Any]:
    """This month's spend so far, a forecast to month end, the budget, and spike days (in ``tz``)."""
    tz = _tz(tz_name)
    now_local = (now or dt.datetime.now(dt.timezone.utc)).astimezone(tz)
    month_start = now_local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    prev_start = (month_start - dt.timedelta(days=1)).replace(day=1)
    next_month = (month_start + dt.timedelta(days=32)).replace(day=1)
    since = min(prev_start, month_start - dt.timedelta(days=BASELINE_DAYS + 31))
    rows = await query(f"""
        SELECT toString(toDate(toTimeZone(start_time, {{tz:String}}))) AS day,
               if(agent_name != '', agent_name, if(model != '', model, name)) AS agent, sum(cost_usd) AS c
        FROM {SPANS}
        WHERE project = {{p:String}} AND origin = '' AND start_time >= {{since:DateTime64(6, 'UTC')}}
        GROUP BY day, agent HAVING c > 0""",
        {"tz": str(tz.key), "p": project, "since": since.astimezone(dt.timezone.utc)})
    daily: dict[str, float] = {}
    drivers: dict[str, list[tuple[str, float]]] = {}
    for r in rows:
        daily[r["day"]] = daily.get(r["day"], 0.0) + float(r["c"])
        drivers.setdefault(r["day"], []).append((r["agent"] or "(none)", float(r["c"])))

    today = now_local.date()
    def days(a: dt.date, b: dt.date) -> list[dt.date]:
        return [a + dt.timedelta(days=i) for i in range((b - a).days)]
    month_days = days(month_start.date(), next_month.date())
    spent = sum(daily.get(d.isoformat(), 0.0) for d in month_days if d <= today)
    before_today = sum(daily.get(d.isoformat(), 0.0) for d in month_days if d < today)
    today_cost = daily.get(today.isoformat(), 0.0)
    last7 = [daily.get((today - dt.timedelta(days=i)).isoformat(), 0.0) for i in range(1, 8)]
    rate = sum(last7) / 7
    remaining = len([d for d in month_days if d > today])
    forecast = before_today + max(today_cost, rate) + rate * remaining
    prev_days = days(prev_start.date(), month_start.date())
    prev_total = sum(daily.get(d.isoformat(), 0.0) for d in prev_days)
    # Same point last month, for a fair "vs last month".
    prev_to_date = sum(daily.get(d.isoformat(), 0.0) for d in prev_days if d.day <= today.day)

    spikes = []
    for i in range(45):
        d = today - dt.timedelta(days=i)
        c = daily.get(d.isoformat(), 0.0)
        base = [daily.get((d - dt.timedelta(days=j)).isoformat(), 0.0) for j in range(1, BASELINE_DAYS + 1)]
        usual = statistics.median(base)
        if c >= SPIKE_MIN_USD and c > SPIKE_FACTOR * max(usual, SPIKE_MIN_USD / SPIKE_FACTOR):
            top = sorted(drivers.get(d.isoformat(), []), key=lambda x: -x[1])[:3]
            spikes.append({"day": d.isoformat(), "cost_usd": c, "usual_usd": usual,
                           "times": c / usual if usual else None,
                           "drivers": [{"agent": a, "cost_usd": v} for a, v in top]})
    return {
        "tz": str(tz.key), "month": month_start.strftime("%Y-%m"), "today": today.isoformat(),
        "days_in_month": len(month_days), "days_left": remaining,
        "spent_usd": spent, "today_usd": today_cost, "daily_rate_usd": rate, "forecast_usd": forecast,
        "budget_usd": monthly_budget or None,
        "prev_month_usd": prev_total, "prev_month_to_date_usd": prev_to_date,
        "daily": [{"day": d.isoformat(), "cost_usd": daily.get(d.isoformat(), 0.0), "future": d > today}
                  for d in month_days],
        "spikes": spikes,
    }
