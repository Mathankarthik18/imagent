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


def _span(kind="agent", **kw):
    at = dt.datetime(2026, 12, 1)
    return {"span_id": kind, "parent_span_id": "", "trace_id": "t", "name": kind, "kind": kind, "start_time": at, "end_time": at, "input": "q",
            "output": "a", "status": "ok", "duration_ms": 1.0, "project": "p", "metadata": ""} | kw


JEV = {"model": evals.JEV, "key": "k", "base_url": "https://openrouter.ai/api/v1"}


def test_jev_marks_without_reasons_and_a_shaky_fail_does_not_fail_the_answer(monkeypatch):
    seen, facts = {}, {"choice": "fail", "probabilities": {"fail": 0.55, "pass": 0.45}}

    def decide(state, questions, cfg, **kw):
        seen["state"], seen["q"] = state, questions
        return {"facts": facts, "clear": {"choice": "pass", "probabilities": {"pass": 0.9}}, "expected": {"choice": "pass", "probabilities": {"pass": 1}}}, 0.0002

    monkeypatch.setattr(evals.judge, "_decide", decide)
    score = lambda: asyncio.run(evals.score_run([_span()], JEV, CHECKS, 70, expected=["names him"], channel="signal", request="who?", answer="Northwind"))  # noqa: E731
    g = score()
    assert g["passed"] and g["score"] == 100 and g["cost"] == 0.0002 and g["summary"] == "Not sure: Facts"
    assert [c["result"] for c in g["checks"]] == ["unsure", "pass", "pass"] and not any(c["reason"] for c in g["checks"])
    assert "Northwind" in seen["state"] and "names him" in seen["q"]["expected"]["instructions"] and "signal" in seen["q"]["facts"]["instructions"]
    facts["probabilities"]["fail"] = 0.95
    g = score()
    assert not g["passed"] and g["critical"] == ["Facts"] and g["summary"] == "Fails: Facts"


def test_jev_is_the_default_only_where_it_can_be_reached(monkeypatch):
    monkeypatch.setattr(evals.judge, "API_KEY", "")
    openrouter = {"judge_key": "k", "judge_model": "haiku"}
    other = openrouter | {"judge_base_url": "https://api.example.com/v1"}
    es = evals.settings(None)
    assert evals._config(openrouter, es)["model"] == evals.JEV and evals._explainer(openrouter)["model"] == "haiku"
    assert evals._config(other, es)["model"] == "haiku" == evals._config(other, es | {"model": evals.JEV})["model"]
    assert evals._config(openrouter, es | {"model": "opus"})["model"] == "opus"
    assert evals.checklist_hash(CHECKS, 70, "a") != evals.checklist_hash(CHECKS, 70, "b")  # two judges' scores don't compare


def test_facts_saved_about_the_person_reach_the_judge():
    from imagent_server.investigator import evidence_context, known_facts
    prompt = "# Rules\n- be brief\n\nWhat you know about this user:\n- Runs 3 Capesizes\n- Based in Chennai\n\n## CURRENT TIME\n- noon"
    llm = _span("llm", parent_span_id="agent", input=json.dumps([{"role": "system", "content": prompt}, {"role": "user", "content": "q"}]))
    root = _span()
    assert known_facts([root, llm], root) == "- Runs 3 Capesizes\n- Based in Chennai"
    context = evidence_context([root, llm], None)
    assert "3 Capesizes" in context and "be brief" not in context
    sent = _span(metadata=json.dumps({"known_facts": ["Prefers short answers"]}))
    assert known_facts([sent, llm], sent) == "- Prefers short answers"
    assert known_facts([root], root) == "" and "saved about this person" not in evidence_context([root], None)


def test_explaining_replaces_the_marks_and_keeps_what_was_marked_first(monkeypatch):
    from imagent_server import projects
    saved, billed = [], []
    row = evals._row("p", "t", trace_id="t", channel="web", answer="Northwind", score=0.0, judge_cost=0.0002, model=evals.JEV,
                     checks=json.dumps([{"id": "facts", "name": "Facts", "result": "fail", "reason": ""}]))

    async def get(p): return {"judge_key": "k", "judge_model": "haiku", "evals": json.dumps({"checklist": CHECKS})}
    async def query(sql, params=None): return [row] if evals.RESULTS in sql else [{"c": 0}]
    async def trace(t): return [_span(output="Northwind")]
    async def save(rows): saved.extend(rows)
    async def bill(p, m, c): billed.append((m, c))
    async def earlier(spans): return ""
    monkeypatch.setattr(projects, "get", get)
    monkeypatch.setattr(evals, "query", query)
    monkeypatch.setattr(evals.queries, "get_trace", trace)
    monkeypatch.setattr(evals, "_save", save)
    monkeypatch.setattr(evals, "_bill", bill)
    monkeypatch.setattr("imagent_server.investigator.earlier_turns", earlier)
    monkeypatch.setattr(evals.judge, "_call", lambda msgs, cfg, **k: (json.dumps(
        {"checks": [{"id": "facts", "result": "pass", "reason": "It is in the saved facts."}], "summary": "Right."}), 0.001))
    r = asyncio.run(evals.explain("p", "t"))
    assert r["passed"] and r["score"] == 100 and r["model"] == "haiku" and billed == [("haiku", 0.001)] and len(saved) == 1
    assert r["checks"][0]["quick"] == "fail" and r["checks"][0]["reason"] and r["judge_cost"] == pytest.approx(0.0012)
    row["answer"] = ""
    with pytest.raises(ValueError, match="no answer"):
        asyncio.run(evals.explain("p", "t"))


def test_suggestions_are_new_and_carry_points_not_saved(monkeypatch):
    from imagent_server import projects
    seen = {}

    async def get(p): return {"judge_key": "k", "judge_model": "haiku"}
    async def dataset(d): return {"project": "p", "id": d}
    async def items(d): return [{"question": "Where is Aurora?"}]
    async def query(sql, params=None):
        if "kind = 'tool'" in sql:
            return [{"name": "hire_ledger"}]
        if "max(start_time)" in sql:
            return [{"trace_id": "t1"}]
        return [{"trace_id": "t1", "input": "", "metadata": json.dumps({"user_message": "who owes hire?"})}] if "metadata, input FROM" in sql else []
    async def bill(p, m, c): seen["bill"] = (m, c)
    monkeypatch.setattr(projects, "get", get)
    for name, fn in (("_dataset", dataset), ("_items", items), ("query", query), ("_bill", bill)):
        monkeypatch.setattr(evals, name, fn)

    def call(msgs, cfg, **kw):
        seen["sys"], seen["user"] = msgs[0]["content"], msgs[1]["content"]
        return json.dumps({"questions": [{"question": "where is aurora?", "expected": []}, {"question": "Unpaid hire?", "expected": ["names the vessel"], "why": "ledger"},
                                         {"question": "Unpaid hire?"}, "junk"]}), 0.002

    monkeypatch.setattr(evals.judge, "_call", call)
    out = asyncio.run(evals.suggest("p", "d", 5, "hire"))
    assert out == [{"question": "Unpaid hire?", "expected": ["names the vessel"], "why": "ledger"}] and seen["bill"] == ("haiku", 0.002)
    assert "who owes hire?" in seen["user"] and "hire_ledger" in seen["user"] and "about: hire" in seen["sys"]


def test_each_checklist_is_edited_on_its_own():
    es = evals.settings({"evals": json.dumps({"enabled": True, "checklist": CHECKS})})   # saved before conversations existed
    assert es["chats"] and [c["id"] for c in es["chat_checklist"]] == [c["id"] for c in evals.CHAT_CHECKLIST]
    out = evals.clean({"chat_checklist": [{"name": "Polite"}], "chats": False}, es)
    assert out["checklist"] == CHECKS and [c["id"] for c in out["chat_checklist"]] == ["polite"] and not out["chats"]


def test_a_score_comes_with_the_evidence_behind_it(monkeypatch):
    row = evals._row("p", "t", trace_id="t", answer="cut short")
    spans = [_span(output="The full answer"), _span("tool", name="hire_ledger", parent_span_id="agent", input='{"vessel": "Aurora"}', output="Hire 10,000")]

    async def query(sql, params=None): return [row]
    async def trace(t): return spans
    monkeypatch.setattr(evals, "query", query)
    monkeypatch.setattr(evals.queries, "get_trace", trace)
    d = asyncio.run(evals.result_detail("p", "t"))
    assert d["answer"] == "The full answer" and d["stored"] and [(x["name"], x["output"]) for x in d["lookups"]] == [("hire_ledger", "Hire 10,000")]
    spans.clear()                                      # the run was cleaned up: the score still opens
    d = asyncio.run(evals.result_detail("p", "t"))
    assert d["answer"] == "cut short" and not d["stored"] and d["lookups"] == []


def test_a_run_says_which_question_what_it_does_and_how_long_is_left(monkeypatch):
    now = dt.datetime.now(dt.timezone.utc)
    ago = lambda s: (now - dt.timedelta(seconds=s)).replace(tzinfo=None)  # noqa: E731 — as ClickHouse returns it
    job = lambda i, status, claimed=None, finished=None: {"id": f"j{i}", "source_trace_id": f"item:q{i}", "status": status,  # noqa: E731
                                                         "claimed_at": claimed, "finished_at": finished}
    jobs = [job(1, "done", ago(170), ago(110)), job(2, "done", ago(110), ago(50)), job(3, "running", ago(20)), job(4, "queued")]

    async def _jobs(*a): return jobs
    async def query(sql, params=None):
        assert params["t"] == "eval-j3"
        return [{"name": "hire_ledger", "last": ago(5)}]
    monkeypatch.setattr(experiments, "_jobs", _jobs)
    monkeypatch.setattr(experiments, "runners", lambda p: [])
    monkeypatch.setattr(evals, "query", query)
    run = {"project": "p", "experiment_id": "e", "agent": "bot@v1", "created_at": ago(180),
           "config": json.dumps({"items": [{"id": f"q{i}"} for i in range(1, 5)]})}
    p = asyncio.run(evals._progress(run, {"j1"}))
    assert p["states"] == {"q1": "scored", "q2": "scoring", "q3": "answering", "q4": "waiting"}
    assert (p["asked"], p["left"], p["connected"]) == (2, 2, False) and 95 <= p["seconds_left"] <= 101   # 60s each, 20s in
    assert p["current"]["number"] == 3 and p["current"]["step"] == "hire_ledger" and 19 <= p["current"]["seconds"] <= 22
    jobs[:] = [job(1, "queued")]
    p = asyncio.run(evals._progress(run, set()))
    assert p["current"] is None and p["seconds_left"] is None and not p["connected"]


def test_a_slip_in_the_judges_json_keeps_its_marks():
    good = '{"checks": [{"id": "facts", "result": "pass", "reason": "says \\"yes\\" twice"}, {"id": "clear", "result": "fail", "reason": "long"}]'
    for slip in ('}, "summary": "ok"}', '," "summary": "ok"}', ', "summary": "ok"'):      # an extra brace, a stray quote, cut off
        out = evals._reply(good + slip)
        assert [(c["id"], c["result"]) for c in out["checks"]] == [("facts", "pass"), ("clear", "fail")] and out["summary"] == "ok"
        assert out["checks"][0]["reason"] == 'says "yes" twice'
    with pytest.raises(ValueError):
        evals._reply("I can't grade this.")
