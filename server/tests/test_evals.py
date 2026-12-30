import asyncio
import datetime as dt
import json

import pytest

from imagent_server import evals, experiments

CHECKS = [{"id": "facts", "name": "Facts", "description": "", "weight": 3, "critical": True, "on": True},
          {"id": "clear", "name": "Clear", "description": "", "weight": 1, "critical": False, "on": True}]


def test_a_critical_fail_fails_a_high_score_and_na_is_left_out():
    many = [CHECKS[0] | {"weight": 1}, *[CHECKS[1] | {"id": f"c{i}"} for i in range(9)]]
    g = evals.grade(many, [{"id": "facts", "result": "fail"}, *[{"id": f"c{i}", "result": "pass"} for i in range(9)]], 70)
    assert g["score"] == 90 and not g["passed"] and g["critical"] == ["Facts"]
    g = evals.grade(CHECKS, [{"id": "facts", "result": "pass"}, {"id": "clear", "result": "na"}], 70)
    assert g["score"] == 100 and g["passed"]
    g = evals.grade(CHECKS, [{"id": "facts", "result": "partial"}, {"id": "clear", "result": "pass"}], 70)
    assert g["score"] == 62.5 and not g["passed"] and not g["critical"]  # under the bar, nothing critical


def test_expected_points_are_a_critical_check():
    raw = [{"id": "facts", "result": "pass"}, {"id": "clear", "result": "pass"}, {"id": "expected", "result": "fail"}]
    assert evals.grade(CHECKS, raw, 50, expected=True)["critical"] == ["Contains what was expected"]
    assert evals.grade(CHECKS, raw, 50)["passed"]  # no expected points: that mark is ignored


def test_an_empty_judgement_is_an_error_not_a_zero():
    with pytest.raises(ValueError):
        evals.grade(CHECKS, [], 70)


def test_settings_start_off_and_switching_on_only_covers_new_chats():
    es = evals.settings(None)
    assert not es["enabled"] and es["channels"] == ["web", "signal"]
    on = evals.clean({"enabled": True}, es)
    assert dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(on["enabled_at"]) < dt.timedelta(seconds=5)
    assert evals.clean({"threshold": 80}, on)["enabled_at"] == on["enabled_at"]
    with pytest.raises(ValueError):
        evals.clean({"checklist": [{"name": "x", "on": False}]}, es)
    ids = [c["id"] for c in evals.clean({"checklist": [{"name": "Same"}, {"name": "Same"}, {"name": "Expected"}]}, es)["checklist"]]
    assert len(set(ids)) == 3 and "expected" not in ids


def test_question_is_the_persons_own_words():
    wrapped = json.dumps({"messages": [{"role": "user", "content": "[TURN CONTEXT]\nUTC now\n[END TURN CONTEXT]\n\nWho is Krait's charterer?"}]})
    assert evals.question_of({"input": wrapped, "metadata": ""}) == "Who is Krait's charterer?"
    assert evals.question_of({"input": wrapped, "metadata": json.dumps({"user_message": "hi"})}) == "hi"


def test_only_versioned_agents_can_answer_a_dataset(monkeypatch):
    monkeypatch.setattr(experiments, "runners", lambda p: [{"host": "mac", "ready": True, "agents": [
        {"name": "bosun_orchestrator_v1"}, {"name": "bosun_chat@5f97e63d"}, {"name": "bosun_chat@abc-v2"}]}])
    assert [v["version"] for v in evals.versions("p")] == ["5f97e63d", "abc-v2"]


def test_the_judge_sees_the_checklist_the_channel_and_the_answer(monkeypatch):
    seen = {}

    def call(msgs, cfg, **kw):
        seen["sys"], seen["user"] = msgs[0]["content"], msgs[1]["content"]
        return json.dumps({"checks": [{"id": "facts", "result": "pass", "reason": "ok"}], "summary": "good"}), 0.01

    monkeypatch.setattr(evals.judge, "_call", call)
    span = {"span_id": "a", "parent_span_id": "", "trace_id": "t", "name": "chat", "kind": "agent", "start_time": dt.datetime(2026, 12, 1),
            "end_time": dt.datetime(2026, 12, 1), "input": "q", "output": "a", "status": "ok", "duration_ms": 1.0, "project": "p"}
    g = asyncio.run(evals.score_run([span], {"model": "m"}, CHECKS, 70, expected=["names the charterer"], channel="signal",
                                    request="who?", answer="Cargill"))
    assert "names the charterer" in seen["sys"] and "signal" in seen["sys"] and "Cargill" in seen["user"]
    assert g["score"] == 100 and g["cost"] == 0.01


def test_a_judge_outage_records_nothing_and_backs_off(monkeypatch):
    import urllib.error

    async def broke(*a, **k):
        raise urllib.error.HTTPError("u", 402, "Payment Required", {}, None)

    monkeypatch.setattr(evals, "score_run", broke)
    with pytest.raises(evals.JudgeDown, match="out of credit"):
        asyncio.run(evals._judge("p1", []))
    assert "out of credit" in evals.judge_problem("p1") and evals.judge_problem("p2") == ""

    async def works(*a, **k):
        return {"score": 1}

    monkeypatch.setattr(evals, "score_run", works)
    assert asyncio.run(evals._judge("p1", [])) == {"score": 1} and evals.judge_problem("p1") == ""


def test_an_unreadable_reply_is_not_an_outage():
    assert evals._outage(ValueError("bad json")) == ""
