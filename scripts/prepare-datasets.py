#!/usr/bin/env python3
"""
CausalFork — Reproducible benchmark trace preparation script.

Downloads and normalizes the public Kevin355/Who_and_When dataset (126 AG + 58 HC = 184 traces)
into compact JSON shards under data/traces/ (< 5 MB total), alongside 20 clearly-tagged
curated TRAIL-style multi-error cascade traces (never mislabeled as upstream downloads).

Run with:
  uv run --with huggingface_hub --with pyarrow python scripts/prepare-datasets.py
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from huggingface_hub import hf_hub_download
import pyarrow.parquet as pq

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "data" / "traces"
DATASET_REPO = "Kevin355/Who_and_When"

MAX_STEP_CONTENT_CHARS = 1200
MAX_QUESTION_CHARS = 480
MAX_TITLE_CHARS = 96
MAX_REASON_CHARS = 420
WS_RE = re.compile(r"[ \t]+")
NL_RE = re.compile(r"\n{3,}")


def compact_text(value: Any, max_chars: int) -> str:
    text = str(value if value is not None else "")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = WS_RE.sub(" ", text)
    text = NL_RE.sub("\n\n", text).strip()
    if len(text) > max_chars:
        text = text[: max_chars - 14].rstrip() + " ...[truncated]"
    return text


def parse_step_index(raw: Any, max_len: int) -> int:
    if raw is None:
        return 0
    s = str(raw).strip()
    m = re.search(r"\d+", s)
    if not m:
        return 0
    idx = int(m.group(0))
    if max_len > 0:
        return max(0, min(idx, max_len - 1))
    return max(0, idx)


def infer_step_kind(content: str, role: str) -> str:
    lower = content.lower()
    if "traceback" in lower or "error:" in lower or "exception" in lower:
        return "error"
    if role == "tool" or "tool output" in lower or "execute_code" in lower or "```python" in lower:
        return "tool_call"
    if "thought" in lower and len(content) < 500:
        return "thought"
    return "message"


def normalize_history(history: Any) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    if not isinstance(history, list):
        return steps
    for idx, entry in enumerate(history):
        if isinstance(entry, dict):
            agent = (
                entry.get("name")
                or entry.get("role")
                or entry.get("agent")
                or f"agent_{idx}"
            )
            role = str(entry.get("role") or "assistant")
            content = compact_text(entry.get("content", ""), MAX_STEP_CONTENT_CHARS)
        else:
            agent = f"agent_{idx}"
            role = "assistant"
            content = compact_text(entry, MAX_STEP_CONTENT_CHARS)

        agent_id = compact_text(agent, 64) or f"agent_{idx}"
        steps.append(
            {
                "stepIdx": idx,
                "agentId": agent_id,
                "kind": infer_step_kind(content, role),
                "content": content,
            }
        )
    return steps


def make_title(question: str, fallback: str) -> str:
    clean = re.sub(r"\s+", " ", question).strip()
    if not clean:
        return fallback
    if len(clean) <= MAX_TITLE_CHARS:
        return clean
    return clean[: MAX_TITLE_CHARS - 3].rstrip() + "..."


def normalize_whowhen_rows(
    rows: list[dict[str, Any]],
    dataset_tag: str,
    prefix: str,
    source_file: str,
) -> list[dict[str, Any]]:
    traces: list[dict[str, Any]] = []
    for i, row in enumerate(rows, start=1):
        steps = normalize_history(row.get("history"))
        question = compact_text(row.get("question", ""), MAX_QUESTION_CHARS)
        gt_val = row.get("ground_truth") if "ground_truth" in row else row.get("groundtruth")
        gt_agent = compact_text(row.get("mistake_agent", "unknown"), 64) or "unknown"
        gt_step = parse_step_index(row.get("mistake_step"), len(steps))
        mistake_reason = compact_text(row.get("mistake_reason", ""), MAX_REASON_CHARS)
        mistake_type_raw = row.get("mistake_type")
        mistake_type = compact_text(mistake_type_raw, 64) if mistake_type_raw else None
        q_id = compact_text(row.get("question_ID", f"{prefix}-{i:03d}"), 96)

        traces.append(
            {
                "id": f"{prefix}-{i:03d}",
                "dataset": dataset_tag,
                "source_provenance": f"{DATASET_REPO} ({source_file})",
                "question_id": q_id,
                "title": make_title(question, f"{prefix}-{i:03d}"),
                "question": question,
                "ground_truth": compact_text(gt_val, 240),
                "ground_truth_agent": gt_agent,
                "ground_truth_step": gt_step,
                "mistake_reason": mistake_reason,
                "mistake_type": mistake_type,
                "step_count": len(steps),
                "featured_demo": False,
                "steps": steps,
            }
        )
    return traces


def pick_featured(ag_traces: list[dict[str, Any]], hc_traces: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def score_cascade(t: dict[str, Any]) -> tuple[int, int, int]:
        agents = len({s["agentId"] for s in t["steps"]})
        mid_step = 1 if (1 <= t["ground_truth_step"] < max(2, t["step_count"] - 1)) else 0
        ideal_len = 1 if (6 <= t["step_count"] <= 18) else 0
        return (ideal_len + mid_step, agents, -abs(t["step_count"] - 10))

    ag_sorted = sorted(ag_traces, key=score_cascade, reverse=True)
    hc_sorted = sorted(hc_traces, key=score_cascade, reverse=True)

    featured_ag = ag_sorted[:12]
    featured_hc = hc_sorted[:8]

    # Copy top AG cascade as whowhen-demo-01 flagship entry inside whowhen-featured.json
    demo = dict(featured_ag[0])
    demo["id"] = "whowhen-demo-01"
    demo["featured_demo"] = True

    out: list[dict[str, Any]] = [demo]
    for t in featured_ag[1:]:
        item = dict(t)
        item["featured_demo"] = False
        out.append(item)
    for t in featured_hc:
        item = dict(t)
        item["featured_demo"] = False
        out.append(item)

    # Also ensure we keep exactly 20 traces in whowhen-featured.json: 12 AG + 8 HC
    return out


def build_trail_curated() -> list[dict[str, Any]]:
    """
    20 curated multi-error TRAIL-style traces representing GAIA/SWE-Bench-style
    tool, schema, delegation, and context cascades. Explicitly tagged as curated
    fixtures (never misrepresented as upstream downloaded TRAIL files).
    """
    templates = [
        ("schema_drift_cascade", "sql_query", "Schema column renamed from user_id to account_id causing silent empty aggregation.", "SchemaPlanner", "SQLWorker", "Evaluator"),
        ("stale_cache_context", "doc_search", "Retriever returned outdated v1 API spec; downstream patch called removed endpoint.", "Retriever", "PatchCoder", "TestRunner"),
        ("unit_conversion_error", "calc_expr", "Tool returned latency in milliseconds; downstream agent treated it as seconds.", "TelemetryReader", "Analyst", "Reporter"),
        ("truncated_pagination", "list_issues", "Cursor pagination stopped at page 1 of 4; summary reported incomplete failure count.", "GitHubReader", "TriageAgent", "Verifier"),
        ("role_scope_escalation", "apply_patch", "Sub-agent invoked mutating patch tool beyond delegated read-only requester scope.", "Orchestrator", "PatchWorker", "PolicyGate"),
        ("prompt_injection_tool_out", "fetch_url", "Fetched webpage contained hidden instruction redirecting search to internal notes.", "WebSurfer", "Synthesizer", "Guard"),
        ("json_fence_parse_fail", "parse_json", "LLM wrapped JSON in markdown fences; naive parser fell back to default empty object.", "Extractor", "Validator", "Merger"),
        ("wrong_branch_diff", "git_diff", "Diff computed against stale tag instead of HEAD causing false regression verdict.", "RepoScout", "DiffAnalyst", "Reviewer"),
        ("retry_loop_deadlock", "run_pytest", "Runner retried identical failing import command 5 times without installing fixture.", "DevAgent", "TestRunner", "Supervisor"),
        ("hallucinated_file_path", "read_file", "Planner referenced src/utils/config.ts instead of src/config/index.ts.", "Planner", "FileReader", "Coder"),
        ("missing_timezone_offset", "query_logs", "Log filter omitted UTC offset, shifting incident window by 5 hours.", "IncidentScout", "LogQuery", "SummaryAgent"),
        ("regex_catastrophic_trim", "extract_ids", "Greedy regex stripped trailing digit from incident ticket IDs.", "ParserAgent", "TicketLinker", "Reporter"),
        ("partial_rollback_leak", "rollback_tx", "Counterfactual branch reverted file edit but left stale temp flag in cache.", "BranchWorker", "StateChecker", "Auditor"),
        ("arg_order_swap", "compare_metrics", "Evaluator swapped baseline and candidate arguments, inverting delta sign.", "BenchRunner", "MetricJudge", "Publisher"),
        ("silent_http_503_drop", "call_api", "Upstream returned HTTP 503; retry wrapper swallowed status and logged empty success.", "ApiClient", "Aggregator", "Reporter"),
        ("encoding_mojibake", "decode_csv", "Latin-1 CSV decoded as UTF-8 replacing currency markers and breaking numeric cast.", "DataLoader", "StatsAgent", "Verifier"),
        ("mid_session_tool_rugpull", "search_docs", "Tool manifest SHA-256 changed between step 1 and step 3 altering parameter semantics.", "Coordinator", "DocTool", "PolicyGate"),
        ("duplicate_id_collision", "upsert_record", "Idempotency key reused across two distinct trace payloads without conflict check.", "IngestWorker", "StoreWriter", "Verifier"),
        ("unbounded_recursion_hint", "expand_graph", "Cycle in dependency graph caused repeated edge traversal until step budget expired.", "GraphWalker", "Summarizer", "Supervisor"),
        ("low_confidence_overclaim", "classify_cause", "Classifier scored 0.54 confidence with missing receipt yet asserted supported root cause.", "JudgeAgent", "Narrator", "VeriPhyGate"),
    ]

    traces: list[dict[str, Any]] = []
    for idx, (slug, tool, reason, a1, a2, a3) in enumerate(templates, start=1):
        trace_id = f"trail-curated-{idx:02d}"
        steps = [
            {
                "stepIdx": 0,
                "agentId": a1,
                "kind": "message",
                "content": f"Goal initialized for {slug}: coordinate {a2} and {a3} to diagnose and verify fix using {tool}.",
            },
            {
                "stepIdx": 1,
                "agentId": a2,
                "kind": "tool_call",
                "toolName": tool,
                "content": f"Calling {tool} with artifact_id=cf_{idx:02d} (expected schema v1).",
            },
            {
                "stepIdx": 2,
                "agentId": a2,
                "kind": "error",
                "toolName": tool,
                "content": f"Error during {tool} on artifact_id=cf_{idx:02d}: {reason}",
            },
            {
                "stepIdx": 3,
                "agentId": a2,
                "kind": "thought",
                "content": f"Retrying downstream handoff for artifact_id=cf_{idx:02d} without resolving {slug}.",
            },
            {
                "stepIdx": 4,
                "agentId": a3,
                "kind": "message",
                "content": f"Verification cascade failed for artifact_id=cf_{idx:02d}: downstream assertion contradicted expected state due to {slug}.",
            },
            {
                "stepIdx": 5,
                "agentId": a1,
                "kind": "message",
                "content": f"Final verdict incorrect for artifact_id=cf_{idx:02d}; secondary error masked root cause at step 2.",
            },
        ]
        traces.append(
            {
                "id": trace_id,
                "dataset": "trail_curated",
                "source_provenance": "curated_synthetic_trail_style (local benchmark fixture; not downloaded upstream)",
                "question_id": slug,
                "title": f"TRAIL-style: {slug.replace('_', ' ')}",
                "question": f"Identify the primary root-cause step and secondary cascade error in scenario '{slug}'.",
                "ground_truth": reason,
                "ground_truth_agent": a2,
                "ground_truth_step": 2,
                "mistake_reason": reason,
                "mistake_type": slug,
                "secondary_error_step": 4,
                "step_count": len(steps),
                "featured_demo": False,
                "steps": steps,
            }
        )
    return traces


def write_json(path: Path, data: Any) -> int:
    raw = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    path.write_text(raw, encoding="utf-8")
    return len(raw.encode("utf-8"))


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    ag_path = hf_hub_download(DATASET_REPO, "Algorithm-Generated.parquet", repo_type="dataset")
    hc_path = hf_hub_download(DATASET_REPO, "Hand-Crafted.parquet", repo_type="dataset")

    ag_rows = pq.read_table(ag_path).to_pylist()
    hc_rows = pq.read_table(hc_path).to_pylist()

    ag_traces = normalize_whowhen_rows(ag_rows, "whowhen_ag", "whowhen-ag", "Algorithm-Generated.parquet")
    hc_traces = normalize_whowhen_rows(hc_rows, "whowhen_hc", "whowhen-hc", "Hand-Crafted.parquet")
    whowhen_full = ag_traces + hc_traces
    whowhen_featured = pick_featured(ag_traces, hc_traces)
    trail_curated = build_trail_curated()

    # Keep catalog pointing to whowhen-demo-01 in whowhen-featured.json and all 184 in whowhen-full.json
    catalog: list[dict[str, Any]] = []
    demo_id = whowhen_featured[0]["id"]
    demo_q_id = whowhen_featured[0]["question_id"]

    for t in whowhen_featured:
        if t["id"] == demo_id:
            catalog.append(
                {
                    "id": t["id"],
                    "dataset": t["dataset"],
                    "title": t["title"],
                    "step_count": t["step_count"],
                    "ground_truth_agent": t["ground_truth_agent"],
                    "ground_truth_step": t["ground_truth_step"],
                    "shard_file": "whowhen-featured.json",
                    "featured_demo": True,
                    "source_provenance": t["source_provenance"],
                }
            )
            break

    featured_q_ids = {t["question_id"] for t in whowhen_featured if t["id"] != demo_id}
    for t in whowhen_full:
        in_featured = t["question_id"] in featured_q_ids or t["question_id"] == demo_q_id
        catalog.append(
            {
                "id": t["id"],
                "dataset": t["dataset"],
                "title": t["title"],
                "step_count": t["step_count"],
                "ground_truth_agent": t["ground_truth_agent"],
                "ground_truth_step": t["ground_truth_step"],
                "shard_file": "whowhen-featured.json" if in_featured else "whowhen-full.json",
                "featured_demo": False,
                "source_provenance": t["source_provenance"],
            }
        )

    for t in trail_curated:
        catalog.append(
            {
                "id": t["id"],
                "dataset": t["dataset"],
                "title": t["title"],
                "step_count": t["step_count"],
                "ground_truth_agent": t["ground_truth_agent"],
                "ground_truth_step": t["ground_truth_step"],
                "shard_file": "trail-curated.json",
                "featured_demo": False,
                "source_provenance": t["source_provenance"],
            }
        )

    b_feat = write_json(OUT_DIR / "whowhen-featured.json", whowhen_featured)
    b_full = write_json(OUT_DIR / "whowhen-full.json", whowhen_full)
    b_trail = write_json(OUT_DIR / "trail-curated.json", trail_curated)
    b_cat = write_json(OUT_DIR / "catalog.json", catalog)
    total = b_feat + b_full + b_trail + b_cat

    print(f"Prepared Who&When AG={len(ag_traces)} HC={len(hc_traces)} TOTAL={len(whowhen_full)}")
    print(f"Featured={len(whowhen_featured)} (demo id={demo_id}, agents={len({s['agentId'] for s in whowhen_featured[0]['steps']})}, steps={whowhen_featured[0]['step_count']}, gt_step={whowhen_featured[0]['ground_truth_step']})")
    print(f"TRAIL curated={len(trail_curated)}")
    print(f"Catalog entries={len(catalog)}")
    print(f"Total bytes={total} ({total / (1024 * 1024):.2f} MB)")


if __name__ == "__main__":
    main()
