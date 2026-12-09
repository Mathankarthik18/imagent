import asyncio
import datetime as dt

from imagent_server import cost


def test_reason_classifies_failed_cancelled_unfinished_and_loops():
    assert cost._reason(1, "Didn't finish: no activity for 30 min.", 0) == "never_finished"
    assert cost._reason(1, "CancelledError: Task cancelled", 0) == "cancelled"
    assert cost._reason(1, "ValueError: bad", 0) == "error"
    assert cost._reason(0, "", cost.LOOP_MIN_CALLS) == "loop"
    assert cost._reason(0, "", 3) == ""


def test_budget_forecast_and_spikes(monkeypatch):
    now = dt.datetime(2026, 12, 10, 6, 0, tzinfo=dt.timezone.utc)  # Dec 10 in UTC
    rows = [{"day": f"2026-12-{d:02d}", "agent": "a", "c": 1.0} for d in range(1, 10)]   # $1/day Dec 1–9
    rows += [{"day": "2026-12-10", "agent": "a", "c": 0.5}]                               # today so far
    rows += [{"day": f"2026-11-{d:02d}", "agent": "a", "c": 1.0} for d in range(1, 31)]  # $1/day November
    rows += [{"day": "2026-12-05", "agent": "b", "c": 9.0}]                               # spike on Dec 5

    async def q(sql, params=None):
        return rows

    monkeypatch.setattr(cost, "query", q)
    b = asyncio.run(cost.budget("p", "UTC", 50.0, now=now))
    assert b["month"] == "2026-12" and b["days_in_month"] == 31 and b["days_left"] == 21
    assert round(b["spent_usd"], 2) == 18.5            # 9 × $1 + $9 spike + $0.50 today
    # last 7 full days (Dec 3–9) = 7 + 9 spike → rate 16/7; forecast = before today + max(today, rate) + rate × 21
    rate = 16 / 7
    assert abs(b["forecast_usd"] - (18.0 + rate + rate * 21)) < 1e-9
    assert b["prev_month_usd"] == 30.0 and b["prev_month_to_date_usd"] == 10.0
    spike = next(s for s in b["spikes"] if s["day"] == "2026-12-05")
    assert spike["drivers"][0]["agent"] == "b" and spike["times"] == 10.0
    assert b["budget_usd"] == 50.0
