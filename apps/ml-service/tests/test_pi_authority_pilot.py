import json

import numpy as np
import pytest

from scripts import validate_pi_authority_pilot as pilot


def test_scope_is_jurisdiction_code_and_group_specific():
    ca = {"jurisdiction": "CA", "code": "VEH", "section": "21705"}
    assert pilot.section_scope(ca) == "auto"
    assert pilot.section_scope({**ca, "code": "GOV"}) is None
    assert pilot.section_scope({**ca, "jurisdiction": "DC"}) is None
    assert pilot.section_scope({**ca, "section": "21799"}) is None


def test_local_search_respects_jurisdiction_pi_and_topic_even_at_higher_similarity():
    documents = [
        {"external_id": "1", "jurisdiction": "FL", "citation": "out of state",
         "metadata": {"pi_relevant": True, "pilot_topic": "auto"}},
        {"external_id": "2", "jurisdiction": "CA", "citation": "not PI",
         "metadata": {"pi_relevant": False, "pilot_topic": "auto"}},
        {"external_id": "3", "jurisdiction": "CA", "citation": "medical",
         "metadata": {"pi_relevant": True, "pilot_topic": "medical_malpractice"}},
        {"external_id": "4", "jurisdiction": "CA", "citation": "correct",
         "metadata": {"pi_relevant": True, "pilot_topic": "auto"}},
    ]
    vectors = np.array([[1.0, 0.0], [1.0, 0.0], [1.0, 0.0], [0.8, 0.6]])
    cases = [{"id": "test", "jurisdiction": "CA", "topic": "auto", "expected": ["correct"]}]
    nearest = pilot.local_nearest(documents, vectors, np.array([[1.0, 0.0]]))
    result, = pilot.evaluate(cases, nearest)
    assert result["passed"] and result["citations"] == ["correct"]


def test_eval_does_not_pass_if_unrelated_authority_appears_even_at_rank_five():
    case = {"id": "test", "jurisdiction": "CA", "topic": "auto",
            "expected": ["correct"], "unrelated": ["unrelated"]}
    candidates = [
        {"citation": cite, "jurisdiction": "CA", "metadata": {"pi_relevant": True, "pilot_topic": "auto"}}
        for cite in ["correct", "similar-1", "similar-2", "similar-3", "unrelated"]
    ]
    assert not pilot.assess(case, candidates)["passed"]


def test_qa_url_allows_tunnel_and_rejects_non_qa_or_overrides(tmp_path):
    env = tmp_path / "qa.env"
    qa_host = "clearcaseiq-qa.example123.us-east-1.rds.amazonaws.com"
    prefix = f"postgresql://test:test@{qa_host}"
    valid = f"{prefix}:15432/postgres?sslmode=require&hostaddr=127.0.0.1"
    env.write_text(f"DATABASE_URL={valid}\n", encoding="utf-8")
    assert pilot.qa_url(env) == valid
    for invalid in (
        valid.replace(qa_host, "clearcaseiq-prod.example.com"),
        valid.replace(qa_host, qa_host + ".example.com"),
        valid.replace("127.0.0.1", "192.0.2.1"),
        valid + "&host=wrong.example.com",
        valid.replace("require", "disable"),
    ):
        env.write_text(f"DATABASE_URL={invalid}\n", encoding="utf-8")
        with pytest.raises(ValueError, match="QA RDS hostname"):
            pilot.qa_url(env)


def test_failing_local_bundle_never_attempts_qa_connection(tmp_path, monkeypatch):
    import psycopg

    def no_connection(*args, **kwargs):
        pytest.fail("A failed local bundle must not connect to QA")

    monkeypatch.setattr(psycopg, "connect", no_connection)
    vectors = np.zeros((1, pilot.DIM), dtype=np.float32)
    vectors[0, 0] = 1.0
    data = tmp_path / "vectors.npz"
    np.savez_compressed(data, docs=vectors, queries=vectors)
    payload = {
        "model": pilot.MODEL, "top_k": pilot.TOP_K,
        "cases": [{"id": "test", "jurisdiction": "CA", "topic": "auto", "expected": ["correct"]}],
        "documents": [{"external_id": "1", "citation": "wrong", "jurisdiction": "CA",
                       "metadata": {"pi_relevant": True, "pilot_topic": "auto"}}],
        "vectors_sha256": pilot.sha256(data.read_bytes()),
    }
    (tmp_path / "pilot.json").write_text(json.dumps(payload), encoding="utf-8")
    with pytest.raises(ValueError, match="Local pilot gate did not pass"):
        pilot.verify_pgvector(tmp_path, "postgresql://unused.test/db", temporary=False)
