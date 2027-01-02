"""Multi-round interview debrief & consensus synthesizer (#20).

All numeric statistics (averages, spread, AI-vs-human delta, verdict counts,
disagreement flag, calibration trigger) are computed deterministically in Python.
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from app.agent.graph import PROMPT_INJECTION_GUARD, escape_resume_delimiters
from app.db.models import InterviewScorecard, ResumeTask, ScreeningBatch
from app.router.model_router import TieredModelRouter
from app.schemas import (
    DebriefCalibrationSuggestion,
    DebriefMetricsOut,
    DebriefResponse,
)
from app.services.pii_redactor import redact_pii_text

LocaleType = Literal["en", "zh"]
DecisionType = Literal["OFFER", "EXTRA_ROUND", "HOLD", "REJECT"]

VERDICT_KEYS: tuple[str, ...] = ("STRONG_HIRE", "HIRE", "LEAN_NO", "NO_HIRE")
VERDICT_ANCHORS: dict[str, float] = {
    "STRONG_HIRE": 92.0,
    "HIRE": 82.0,
    "LEAN_NO": 58.0,
    "NO_HIRE": 42.0,
}


def _strip_pii(text: str, raw_filename: str, blind_masked: bool) -> str:
    if not blind_masked or not text:
        return (text or "").strip()
    out = redact_pii_text(text)
    stem = re.sub(r"\.[^.]+$", "", (raw_filename or "").strip())
    for token in re.split(r"[_\-\s\.]+", stem):
        tok = token.strip()
        if len(tok) >= 2 and not tok.isdigit() and tok.lower() not in {
            "resume", "cv", "pdf", "docx", "txt", "candidate", "senior", "junior",
            "backend", "frontend", "fullstack", "engineer", "product", "manager",
            "design", "sales", "marketing", "ops", "ai", "rag", "tier",
        }:
            out = re.sub(re.escape(tok), "[REDACTED]", out, flags=re.IGNORECASE)
    return out.strip()


def _card_numeric_score(sc: InterviewScorecard) -> float:
    if sc.overall_score is not None:
        return float(sc.overall_score)
    verdict = str(sc.overall_verdict or "").upper()
    return VERDICT_ANCHORS.get(verdict, 65.0)


def compute_debrief_metrics(
    task: ResumeTask,
    submitted_scorecards: list[InterviewScorecard],
    locale: LocaleType,
) -> tuple[DebriefMetricsOut, DebriefCalibrationSuggestion]:
    """Pure Python deterministic statistics — never delegated to an LLM."""
    scores = [_card_numeric_score(sc) for sc in submitted_scorecards]
    round_count = len(submitted_scorecards)

    ai_raw = task.ai_original_score if task.ai_original_score is not None else task.final_score
    ai_score = round(float(ai_raw), 1) if ai_raw is not None else None
    avg_human = round(sum(scores) / round_count, 1)
    spread = round(max(scores) - min(scores), 1) if round_count >= 2 else 0.0
    delta = round(avg_human - ai_score, 1) if ai_score is not None else None

    verdict_counts: dict[str, int] = {k: 0 for k in VERDICT_KEYS}
    for sc in submitted_scorecards:
        v = str(sc.overall_verdict or "").strip().upper()
        if v in verdict_counts:
            verdict_counts[v] += 1

    has_positive = (verdict_counts["STRONG_HIRE"] + verdict_counts["HIRE"]) > 0
    has_negative = (verdict_counts["LEAN_NO"] + verdict_counts["NO_HIRE"]) > 0
    has_disagreement = (spread >= 15.0) or (has_positive and has_negative)

    metrics = DebriefMetricsOut(
        round_count=round_count,
        ai_score=ai_score,
        avg_interviewer_score=avg_human,
        score_spread=spread,
        ai_vs_human_delta=delta,
        verdict_counts=verdict_counts,
        has_disagreement=has_disagreement,
    )

    should_calibrate = delta is not None and abs(delta) >= 12.0
    if should_calibrate and ai_score is not None:
        direction_zh = "高于" if delta > 0 else "低于"
        direction_en = "above" if delta > 0 else "below"
        reason = (
            f"多轮面试合议校准：面试官均分 {avg_human:.1f} {direction_zh} AI 初筛 {ai_score:.1f}（偏差 {delta:+.1f} 分，共 {round_count} 轮）。"
            if locale == "zh"
            else f"Debrief calibration: interviewer avg {avg_human:.1f} was {abs(delta):.1f} pts {direction_en} AI score {ai_score:.1f} across {round_count} round(s)."
        )
        cal = DebriefCalibrationSuggestion(
            should_calibrate=True,
            original_score=ai_score,
            adjusted_score=round(max(0.0, min(100.0, avg_human)), 1),
            reason=reason,
        )
    else:
        cal = DebriefCalibrationSuggestion(
            should_calibrate=False,
            original_score=ai_score,
            adjusted_score=avg_human,
            reason="",
        )
    return metrics, cal


def _recommend_decision(metrics: DebriefMetricsOut) -> DecisionType:
    vc = metrics.verdict_counts
    has_positive = (vc["STRONG_HIRE"] + vc["HIRE"]) > 0
    has_negative = (vc["LEAN_NO"] + vc["NO_HIRE"]) > 0

    if metrics.has_disagreement:
        return "HOLD" if metrics.avg_interviewer_score < 60.0 else "EXTRA_ROUND"
    if metrics.avg_interviewer_score >= 78.0 and not has_negative:
        return "OFFER"
    if metrics.avg_interviewer_score < 60.0 or (has_negative and not has_positive):
        return "REJECT"
    return "HOLD"


def render_debrief_markdown(data: dict[str, Any]) -> str:
    is_zh = data.get("locale") == "zh"
    m: dict[str, Any] = data["metrics"]
    decision = str(data.get("recommended_decision") or "HOLD")
    decision_zh = {
        "OFFER": "建议发 Offer",
        "EXTRA_ROUND": "建议加面消歧",
        "HOLD": "暂缓观察",
        "REJECT": "建议淘汰",
    }
    decision_en = {
        "OFFER": "Extend Offer",
        "EXTRA_ROUND": "Add Calibration Round",
        "HOLD": "Hold",
        "REJECT": "Pass / Reject",
    }
    dec_label = (decision_zh if is_zh else decision_en).get(decision, decision)
    ai_str = f"{m['ai_score']:.1f}" if m.get("ai_score") is not None else "-"
    delta_str = f"{m['ai_vs_human_delta']:+.1f}" if m.get("ai_vs_human_delta") is not None else "-"

    lines: list[str] = []
    if is_zh:
        lines.append(f"# {data['candidate_label']} — 面试合议总结纪要")
        lines.append("")
        lines.append(
            f"- **已提交轮次**：{m['round_count']}  |  **AI 初筛分**：{ai_str}  |  **面试官均分**：{m['avg_interviewer_score']:.1f}  |  **极差**：{m['score_spread']:.1f}  |  **偏差（人-AI）**：{delta_str}"
        )
        lines.append(
            f"- **票型分布**：强烈推荐 {m['verdict_counts']['STRONG_HIRE']} / 推荐 {m['verdict_counts']['HIRE']} / 倾向不录 {m['verdict_counts']['LEAN_NO']} / 不录 {m['verdict_counts']['NO_HIRE']}"
        )
        lines.append(f"- **建议决策**：**{dec_label}** — {data['decision_rationale']}")
        if m.get("has_disagreement"):
            lines.append("- **分歧告警**：检测到显著评分极差或正反结论冲突，建议先对齐关键证据后再拍板。")
        lines.append("")
        lines.append("## 共识点")
        for item in data.get("consensus_points") or []:
            lines.append(f"- {item}")
        lines.append("")
        lines.append("## 分歧点")
        for item in data.get("divergence_points") or []:
            lines.append(f"- {item}")
        lines.append("")
        lines.append("## 未解决风险")
        for item in data.get("unresolved_risks") or []:
            lines.append(f"- {item}")
    else:
        lines.append(f"# {data['candidate_label']} — Hiring Debrief Summary")
        lines.append("")
        lines.append(
            f"- **Rounds**: {m['round_count']}  |  **AI Score**: {ai_str}  |  **Interviewer Avg**: {m['avg_interviewer_score']:.1f}  |  **Spread**: {m['score_spread']:.1f}  |  **Delta (Human-AI)**: {delta_str}"
        )
        lines.append(
            f"- **Verdicts**: Strong Hire {m['verdict_counts']['STRONG_HIRE']} / Hire {m['verdict_counts']['HIRE']} / Lean No {m['verdict_counts']['LEAN_NO']} / No Hire {m['verdict_counts']['NO_HIRE']}"
        )
        lines.append(f"- **Recommended Decision**: **{dec_label}** — {data['decision_rationale']}")
        if m.get("has_disagreement"):
            lines.append("- **Disagreement Alert**: Material spread or conflicting hire/no-hire verdicts detected.")
        lines.append("")
        lines.append("## Consensus Points")
        for item in data.get("consensus_points") or []:
            lines.append(f"- {item}")
        lines.append("")
        lines.append("## Divergence Points")
        for item in data.get("divergence_points") or []:
            lines.append(f"- {item}")
        lines.append("")
        lines.append("## Unresolved Risks")
        for item in data.get("unresolved_risks") or []:
            lines.append(f"- {item}")
    return "\n".join(lines).strip()


def build_deterministic_debrief(
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
    submitted_scorecards: list[InterviewScorecard],
    locale: LocaleType,
    blind_masked: bool,
    candidate_label: str,
) -> dict[str, Any]:
    is_zh = locale == "zh"
    metrics, cal_suggestion = compute_debrief_metrics(task, submitted_scorecards, locale)
    decision = _recommend_decision(metrics)

    strong_notes: list[str] = []
    red_flag_notes: list[str] = []
    round_summaries: list[str] = []

    for sc in submitted_scorecards:
        sc_score = _card_numeric_score(sc)
        r_name = _strip_pii(sc.round_name, task.filename, blind_masked)
        verdict = str(sc.overall_verdict or "UNKNOWN").upper()
        note = _strip_pii(str(sc.summary_notes or ""), task.filename, blind_masked)
        if note:
            round_summaries.append(f"{r_name}（{verdict}, {sc_score:.1f}）：{note[:140]}" if is_zh else f"{r_name} ({verdict}, {sc_score:.1f}): {note[:140]}")
        else:
            round_summaries.append(f"{r_name}：{verdict}（{sc_score:.1f} 分）" if is_zh else f"{r_name}: {verdict} ({sc_score:.1f})")

        raw_res = sc.responses_json if isinstance(sc.responses_json, list) else []
        for ans in raw_res:
            if not isinstance(ans, dict):
                continue
            sig = str(ans.get("signal_hit") or "").lower()
            ans_note = _strip_pii(str(ans.get("notes") or ""), task.filename, blind_masked)
            if sig == "strong" and ans_note:
                strong_notes.append(f"{r_name}: {ans_note[:120]}")
            elif sig == "red_flag" and ans_note:
                red_flag_notes.append(f"{r_name}: {ans_note[:120]}")

    consensus_points: list[str] = []
    if not metrics.has_disagreement:
        consensus_points.append(
            f"各轮面试结论方向一致（均分 {metrics.avg_interviewer_score:.1f}，极差 {metrics.score_spread:.1f}）。"
            if is_zh
            else f"Interviewers are aligned on overall direction (avg {metrics.avg_interviewer_score:.1f}, spread {metrics.score_spread:.1f})."
        )
    consensus_points.extend(strong_notes[:2])
    if not consensus_points:
        consensus_points.extend(round_summaries[:2])

    divergence_points: list[str] = []
    if metrics.has_disagreement:
        divergence_points.append(
            f"面试官间出现显著分歧（评分极差 {metrics.score_spread:.1f} 分），或同时存在录用与不录用结论。"
            if is_zh
            else f"Material disagreement across rounds (score spread {metrics.score_spread:.1f} pts or conflicting hire/no-hire verdicts)."
        )
    if metrics.ai_vs_human_delta is not None and abs(metrics.ai_vs_human_delta) >= 12.0:
        divergence_points.append(
            f"AI 初筛（{metrics.ai_score:.1f}）与人类均分（{metrics.avg_interviewer_score:.1f}）相差 {metrics.ai_vs_human_delta:+.1f} 分，建议触发校准记忆沉淀。"
            if is_zh
            else f"AI initial score ({metrics.ai_score:.1f}) diverges from human average ({metrics.avg_interviewer_score:.1f}) by {metrics.ai_vs_human_delta:+.1f} pts; consider calibration."
        )
    if not divergence_points:
        divergence_points.append(
            "当前各轮评分与 AI 初筛预期基本一致，无明显冲突。"
            if is_zh
            else "No significant divergence detected across interview rounds or versus the AI baseline."
        )

    unresolved_risks: list[str] = list(red_flag_notes[:3])
    raw_flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
    for fl in raw_flags[:2]:
        reason = str(fl.get("reason") or fl.get("matched") or "").strip() if isinstance(fl, dict) else str(fl or "").strip()
        if reason:
            unresolved_risks.append(
                _strip_pii(
                    (f"初筛风险待闭环：{reason}" if is_zh else f"Unresolved screening flag: {reason}"),
                    task.filename,
                    blind_masked,
                )
            )
    if not unresolved_risks:
        unresolved_risks.append(
            "暂无显著未解决红旗风险，建议按岗位标准完成常规背景核验。"
            if is_zh
            else "No major unresolved red flags reported; proceed with standard reference checks."
        )

    rationale_map_zh = {
        "OFFER": f"面试均分达 {metrics.avg_interviewer_score:.1f} 且无负面否决票，建议推进 Offer 流程。",
        "EXTRA_ROUND": f"轮次间存在分歧（极差 {metrics.score_spread:.1f}），建议加面聚焦分歧点消歧后再决定。",
        "HOLD": f"面试均分 {metrics.avg_interviewer_score:.1f} 处于边缘区间，建议与其他候选人横向对比后拍板。",
        "REJECT": f"面试均分 {metrics.avg_interviewer_score:.1f} 或共识偏负，建议暂不推进当前岗位。",
    }
    rationale_map_en = {
        "OFFER": f"Strong aligned interview signal ({metrics.avg_interviewer_score:.1f} avg, zero negative verdicts); recommend Offer.",
        "EXTRA_ROUND": f"Conflicting round feedback (spread {metrics.score_spread:.1f}); run one focused calibration round before deciding.",
        "HOLD": f"Borderline outcome ({metrics.avg_interviewer_score:.1f} avg); hold and compare against shortlisted peers.",
        "REJECT": f"Consistent negative signal or low average ({metrics.avg_interviewer_score:.1f}); recommend passing for this role.",
    }
    decision_rationale = (rationale_map_zh if is_zh else rationale_map_en)[decision]

    out: dict[str, Any] = {
        "task_id": str(task.id),
        "candidate_label": candidate_label,
        "locale": locale,
        "metrics": metrics.model_dump(),
        "consensus_points": consensus_points[:4],
        "divergence_points": divergence_points[:4],
        "unresolved_risks": unresolved_risks[:4],
        "recommended_decision": decision,
        "decision_rationale": decision_rationale,
        "suggested_calibration_rule": {
            **cal_suggestion.model_dump(),
            "reason": _strip_pii(cal_suggestion.reason, task.filename, blind_masked),
        },
        "blind_masked": blind_masked,
        "model_used": "deterministic-debrief",
        "degraded": False,
    }
    out["markdown_debrief"] = render_debrief_markdown(out)
    return out


async def synthesize_debrief_with_llm(
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
    submitted_scorecards: list[InterviewScorecard],
    locale: LocaleType,
    blind_masked: bool,
    candidate_label: str,
    byok_override: dict[str, Any] | None = None,
) -> DebriefResponse:
    det = build_deterministic_debrief(
        task=task,
        batch=batch,
        submitted_scorecards=submitted_scorecards,
        locale=locale,
        blind_masked=blind_masked,
        candidate_label=candidate_label,
    )
    lang_hint = "Simplified Chinese" if locale == "zh" else "English"
    rounds_digest = [
        {
            "round": _strip_pii(sc.round_name, task.filename, blind_masked),
            "verdict": sc.overall_verdict,
            "score": _card_numeric_score(sc),
            "notes": _strip_pii(str(sc.summary_notes or "")[:500], task.filename, blind_masked),
        }
        for sc in submitted_scorecards
    ]
    digest = {
        "candidate_label": candidate_label,
        "job_title": batch.job_title,
        "python_verified_metrics": det["metrics"],
        "rounds": rounds_digest,
        "blind_masked": blind_masked,
        "screening_flags": [
            _strip_pii(
                str(f.get("reason") or f.get("matched") or "") if isinstance(f, dict) else str(f or ""),
                task.filename,
                blind_masked,
            )
            for f in (task.inflation_flags or [])[:3]
        ],
    }
    safe_digest = escape_resume_delimiters(json.dumps(digest, ensure_ascii=False))
    system_prompt = (
        f"You are a neutral hiring-committee facilitator summarizing interview feedback in {lang_hint}. "
        "Python has ALREADY computed all numbers in python_verified_metrics; NEVER contradict or invent numbers. "
        "If blind_masked is true, NEVER output candidate names, phones, emails, or schools. "
        f"{PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"consensus_points": [str], "divergence_points": [str], '
        '"unresolved_risks": [str], "recommended_decision": "OFFER"|"EXTRA_ROUND"|"HOLD"|"REJECT", '
        '"decision_rationale": str}.'
    )
    user_prompt = (
        f"Output Language: {lang_hint}\n"
        f"<resume_text>\n{safe_digest}\n</resume_text>"
    )

    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload={
                "consensus_points": det["consensus_points"],
                "divergence_points": det["divergence_points"],
                "unresolved_risks": det["unresolved_risks"],
                "recommended_decision": det["recommended_decision"],
                "decision_rationale": det["decision_rationale"],
            },
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}

    def _clean_list(key: str) -> list[str]:
        raw = parsed.get(key)
        if isinstance(raw, list):
            items = [_strip_pii(str(x or ""), task.filename, blind_masked) for x in raw[:4]]
            items = [x for x in items if x]
            if items:
                return items
        return list(det[key])

    raw_dec = str(parsed.get("recommended_decision") or "").strip().upper()
    decision: DecisionType = (
        raw_dec  # type: ignore[assignment]
        if raw_dec in {"OFFER", "EXTRA_ROUND", "HOLD", "REJECT"}
        else det["recommended_decision"]
    )
    rationale = _strip_pii(
        str(parsed.get("decision_rationale") or det["decision_rationale"]).strip()
        or det["decision_rationale"],
        task.filename,
        blind_masked,
    )

    merged = {
        **det,
        "consensus_points": _clean_list("consensus_points"),
        "divergence_points": _clean_list("divergence_points"),
        "unresolved_risks": _clean_list("unresolved_risks"),
        "recommended_decision": decision,
        "decision_rationale": rationale,
        "model_used": res.model_used,
        "degraded": bool(res.degraded),
    }
    # Metrics and calibration rule ALWAYS remain strictly Python-computed
    merged["markdown_debrief"] = render_debrief_markdown(merged)

    return DebriefResponse(
        task_id=task.id,
        candidate_label=merged["candidate_label"],
        metrics=DebriefMetricsOut(**det["metrics"]),
        consensus_points=merged["consensus_points"],
        divergence_points=merged["divergence_points"],
        unresolved_risks=merged["unresolved_risks"],
        recommended_decision=merged["recommended_decision"],
        decision_rationale=merged["decision_rationale"],
        suggested_calibration_rule=DebriefCalibrationSuggestion(
            **det["suggested_calibration_rule"]
        ),
        markdown_debrief=merged["markdown_debrief"],
        blind_masked=blind_masked,
        model_used=merged["model_used"],
        degraded=merged["degraded"],
    )
