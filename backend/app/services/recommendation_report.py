"""Single-candidate executive recommendation One-Pager generator (#18).

Strictly grounded in persisted task evidence, sub-scores, inflation flags,
GitHub verification, interview questions, submitted scorecards, and (for
internal calls only) reviewer notes.
"""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from app.agent.graph import PROMPT_INJECTION_GUARD, escape_resume_delimiters
from app.agent.role_profiles import get_role_profile, normalize_job_family
from app.db.models import InterviewScorecard, ResumeTask, ScreeningBatch
from app.router.model_router import TieredModelRouter
from app.schemas import (
    RecommendationHighlightItem,
    RecommendationReportResponse,
    RecommendationRiskItem,
)
from app.services.pii_redactor import redact_pii_text

AudienceType = Literal["hiring_manager", "executive", "client"]
LocaleType = Literal["en", "zh"]
TierType = Literal["S", "A", "B", "C"]
VerdictType = Literal["STRONG_RECOMMEND", "RECOMMEND", "CONDITIONAL", "HOLD"]


def score_to_tier(score: float | None) -> TierType:
    if score is None:
        return "C"
    if score >= 85.0:
        return "S"
    if score >= 72.0:
        return "A"
    if score >= 55.0:
        return "B"
    return "C"


def _compute_fit_verdict(
    score: float | None,
    inflation_flags: list[Any],
    scorecards: list[InterviewScorecard],
) -> VerdictType:
    high_flags = sum(
        1
        for f in inflation_flags
        if isinstance(f, dict) and str(f.get("severity") or "").lower() == "high"
    )
    negative_sc = any(
        str(sc.overall_verdict or "").upper() in {"NO_HIRE", "LEAN_NO"}
        for sc in scorecards
        if sc.status == "SUBMITTED"
    )
    if negative_sc:
        return "HOLD" if (score is None or score < 65.0) else "CONDITIONAL"
    if score is None:
        return "CONDITIONAL"
    if score >= 85.0 and high_flags == 0:
        return "STRONG_RECOMMEND"
    if score >= 72.0 and high_flags == 0:
        return "RECOMMEND"
    if score >= 55.0:
        return "CONDITIONAL"
    return "HOLD"


def _format_flag_reason(flag: Any) -> str:
    if isinstance(flag, dict):
        return str(flag.get("reason") or flag.get("matched") or flag.get("type") or "").strip()
    return str(flag or "").strip()


def _normalize_for_match(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).lower()


def _extract_raw_snippets(raw_text: str, *, blind_masked: bool, limit: int = 3) -> list[str]:
    snippets: list[str] = []
    for line in (raw_text or "").splitlines():
        clean = re.sub(r"^[\-\*\•\·\d\.\)\s]+", "", line.strip()).strip()
        if len(clean) < 20:
            continue
        if blind_masked:
            clean = redact_pii_text(clean)
        if clean and clean not in snippets:
            snippets.append(clean[:260])
        if len(snippets) >= limit:
            break
    return snippets


def _safe_text(val: str, *, blind_masked: bool) -> str:
    cleaned = (val or "").strip()
    return redact_pii_text(cleaned) if blind_masked else cleaned


def _strip_known_name_hint(text: str, raw_filename: str, blind_masked: bool) -> str:
    if not blind_masked or not text:
        return text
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
    return out


def render_one_pager_markdown(report: dict[str, Any]) -> str:
    is_zh = report.get("locale") == "zh"
    audience = str(report.get("audience") or "hiring_manager")
    audience_labels_zh = {
        "hiring_manager": "用人经理视角",
        "executive": "高管决策视角",
        "client": "客户推荐视角",
    }
    audience_labels_en = {
        "hiring_manager": "Hiring Manager View",
        "executive": "Executive Brief",
        "client": "Client Submittal",
    }
    verdict_labels_zh = {
        "STRONG_RECOMMEND": "强烈推荐推进",
        "RECOMMEND": "建议推进面试",
        "CONDITIONAL": "有条件推进（需核验）",
        "HOLD": "暂缓推荐",
    }
    verdict_labels_en = {
        "STRONG_RECOMMEND": "Strong Recommend",
        "RECOMMEND": "Recommend",
        "CONDITIONAL": "Conditional (Verify)",
        "HOLD": "Hold",
    }

    score_val = report.get("overall_score")
    score_str = f"{float(score_val):.1f}/100" if score_val is not None else "-"
    tier = report.get("tier", "C")
    verdict = str(report.get("fit_verdict") or "CONDITIONAL")
    aud_label = (audience_labels_zh if is_zh else audience_labels_en).get(audience, audience)
    ver_label = (verdict_labels_zh if is_zh else verdict_labels_en).get(verdict, verdict)

    lines: list[str] = []
    if is_zh:
        lines.append(f"# {report['candidate_label']} — 候选人推荐一页纸（{aud_label}）")
        lines.append("")
        lines.append(
            f"- **目标岗位**：{report['job_title']}  |  **综合评分**：{score_str}（{tier} 档）  |  **推荐结论**：{ver_label}"
        )
        if report.get("blind_masked"):
            lines.append("- **隐私保护**：当前为匿名盲审脱敏版本，已隐藏姓名、电话、邮箱等敏感信息。")
        lines.append("")
        lines.append("## 一句话结论")
        lines.append(str(report.get("headline") or ""))
        lines.append("")
        lines.append("## 核心亮点与原文证据")
        for idx, h in enumerate(report.get("highlights") or [], start=1):
            badge = "已原文核验" if h.get("verified") else "待核验"
            lines.append(f"{idx}. **{h['point']}**（{badge}）")
            if h.get("evidence_quote"):
                lines.append(f"   > \"{h['evidence_quote']}\"")
        lines.append("")
        lines.append("## 风险点与待核验问题")
        for idx, r in enumerate(report.get("risks_and_checks") or [], start=1):
            sev = "高风险" if r.get("severity") == "high" else "中风险"
            lines.append(f"{idx}. **[{sev}]** {r['point']}")
            if r.get("verification_question"):
                lines.append(f"   - 建议追问：{r['verification_question']}")
        focus = report.get("interview_focus") or []
        if focus:
            lines.append("")
            lines.append("## 建议面试重点")
            for idx, q in enumerate(focus, start=1):
                lines.append(f"{idx}. {q}")
    else:
        lines.append(f"# {report['candidate_label']} — Executive Recommendation One-Pager ({aud_label})")
        lines.append("")
        lines.append(
            f"- **Role**: {report['job_title']}  |  **Score**: {score_str} (Tier {tier})  |  **Verdict**: {ver_label}"
        )
        if report.get("blind_masked"):
            lines.append("- **Privacy**: Blind-mode redacted view — candidate PII has been masked.")
        lines.append("")
        lines.append("## Executive Summary")
        lines.append(str(report.get("headline") or ""))
        lines.append("")
        lines.append("## Core Highlights & Verbatim Evidence")
        for idx, h in enumerate(report.get("highlights") or [], start=1):
            badge = "Verified" if h.get("verified") else "Unverified"
            lines.append(f"{idx}. **{h['point']}** ({badge})")
            if h.get("evidence_quote"):
                lines.append(f"   > \"{h['evidence_quote']}\"")
        lines.append("")
        lines.append("## Risks & Verification Checks")
        for idx, r in enumerate(report.get("risks_and_checks") or [], start=1):
            sev = "HIGH" if r.get("severity") == "high" else "MEDIUM"
            lines.append(f"{idx}. **[{sev}]** {r['point']}")
            if r.get("verification_question"):
                lines.append(f"   - Verification Prompt: {r['verification_question']}")
        focus = report.get("interview_focus") or []
        if focus:
            lines.append("")
            lines.append("## Recommended Interview Focus")
            for idx, q in enumerate(focus, start=1):
                lines.append(f"{idx}. {q}")

    return "\n".join(lines).strip()


def build_deterministic_recommendation_report(
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
    scorecards: list[InterviewScorecard],
    locale: LocaleType,
    audience: AudienceType,
    include_interview_guide: bool,
    blind_masked: bool,
    candidate_label: str,
    include_reviewer_notes: bool = True,
) -> dict[str, Any]:
    is_zh = locale == "zh"
    job_family = normalize_job_family(
        getattr(batch, "job_family", None),
        job_title=batch.job_title,
        jd_text=batch.jd_text,
    )
    profile = get_role_profile(job_family)
    dim_labels = profile.dimension_labels_zh if is_zh else profile.dimension_labels_en

    score = round(float(task.final_score), 1) if task.final_score is not None else None
    tier = score_to_tier(score)
    raw_flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
    submitted_scs = [sc for sc in scorecards if sc.status == "SUBMITTED"]
    verdict = _compute_fit_verdict(score, raw_flags, submitted_scs)

    sub_scores = task.sub_scores if isinstance(task.sub_scores, dict) else {}
    sorted_dims = sorted(
        [(str(k), float(v or 0.0)) for k, v in sub_scores.items()],
        key=lambda kv: kv[1],
        reverse=True,
    )
    top_dim_label = (
        dim_labels.get(sorted_dims[0][0], sorted_dims[0][0])
        if sorted_dims
        else (dim_labels["project_depth"])
    )
    top_dim_score = sorted_dims[0][1] if sorted_dims else (score or 0.0)
    weak_dim_key = sorted_dims[-1][0] if sorted_dims else "impact"
    weak_dim_label = dim_labels.get(weak_dim_key, weak_dim_key)
    weak_dim_score = sorted_dims[-1][1] if sorted_dims else 0.0

    # Audience-tailored headline
    score_txt = f"{score:.1f}" if score is not None else "-"
    if is_zh:
        flag_note = f"，存在 {len(raw_flags)} 项待核验风险" if raw_flags else "，未检出明显灌水信号"
        sc_note = (
            f"；已收集 {len(submitted_scs)} 轮面试反馈"
            if submitted_scs
            else ""
        )
        if audience == "executive":
            headline = (
                f"{candidate_label} 在「{batch.job_title}」评估中获 {score_txt} 分（{tier} 档），"
                f"核心优势在{top_dim_label}（{top_dim_score:.1f}）{flag_note}{sc_note}。"
            )
        elif audience == "client":
            headline = (
                f"推荐候选人 {candidate_label}（{tier} 档 · {score_txt} 分）："
                f"在{top_dim_label}具备清晰证据支撑，整体契合「{batch.job_title}」核心目标{sc_note}。"
            )
        else:
            headline = (
                f"{candidate_label}（{score_txt} 分 / {tier} 档）突出表现为{top_dim_label}（{top_dim_score:.1f}）"
                f"{flag_note}，建议重点复核{weak_dim_label}{sc_note}。"
            )
    else:
        flag_note = (
            f" with {len(raw_flags)} flag(s) to verify"
            if raw_flags
            else " with no major inflation flags"
        )
        sc_note = (
            f"; {len(submitted_scs)} interview scorecard(s) recorded"
            if submitted_scs
            else ""
        )
        if audience == "executive":
            headline = (
                f"{candidate_label} scored {score_str if (score_str := score_txt) else '-'} (Tier {tier}) for {batch.job_title}, "
                f"led by {top_dim_label} ({top_dim_score:.1f}){flag_note}{sc_note}."
            )
        elif audience == "client":
            headline = (
                f"Recommended profile {candidate_label} (Tier {tier}, {score_txt}/100): "
                f"evidence-backed strength in {top_dim_label} aligned with {batch.job_title}{sc_note}."
            )
        else:
            headline = (
                f"{candidate_label} ({score_txt}/100, Tier {tier}) stands out on {top_dim_label} "
                f"({top_dim_score:.1f}){flag_note}; probe {weak_dim_label} in the interview{sc_note}."
            )

    if include_reviewer_notes and getattr(task, "reviewer_notes", None) and str(task.reviewer_notes).strip():
        note_clean = _strip_known_name_hint(
            str(task.reviewer_notes).strip()[:160], task.filename, blind_masked
        )
        headline = f"{headline} {'内部备注：' if is_zh else 'Note: '}{note_clean}"

    # Highlights strictly grounded in evidence_quotes (or raw_text sentences as fallback)
    raw_quotes = task.evidence_quotes if isinstance(task.evidence_quotes, list) else []
    highlights: list[dict[str, Any]] = []
    seen_quotes: set[str] = set()
    for eq in raw_quotes:
        if not isinstance(eq, dict):
            continue
        q_text = str(eq.get("quote") or "").strip()
        if not q_text:
            continue
        q_clean = _strip_known_name_hint(q_text, task.filename, blind_masked)
        norm = _normalize_for_match(q_clean)
        if norm in seen_quotes:
            continue
        seen_quotes.add(norm)
        dim_key = str(eq.get("dimension") or "project_depth").strip()
        dim_lbl = dim_labels.get(dim_key, dim_key)
        verified = bool(eq.get("verified_in_resume", True))
        point = (
            f"在{dim_lbl}维度具备可追溯的原文实证支撑"
            if is_zh
            else f"Evidence-backed strength in {dim_lbl}"
        )
        highlights.append(
            {
                "point": _strip_known_name_hint(point, task.filename, blind_masked),
                "evidence_quote": q_clean[:280],
                "verified": verified,
                "dimension": dim_key,
            }
        )
        if len(highlights) >= 3:
            break

    if len(highlights) < 3:
        raw_snippets = _extract_raw_snippets(
            str(getattr(task, "raw_text", None) or ""),
            blind_masked=blind_masked or (not include_reviewer_notes),
            limit=5,
        )
        for idx, snip in enumerate(raw_snippets):
            norm = _normalize_for_match(snip)
            if norm in seen_quotes:
                continue
            seen_quotes.add(norm)
            dim_key = sorted_dims[min(idx, len(sorted_dims) - 1)][0] if sorted_dims else "project_depth"
            dim_lbl = dim_labels.get(dim_key, dim_key)
            point = (
                f"简历原文体现{dim_lbl}相关实践"
                if is_zh
                else f"Relevant {dim_lbl} experience captured in resume"
            )
            highlights.append(
                {
                    "point": point,
                    "evidence_quote": _strip_known_name_hint(snip, task.filename, blind_masked),
                    "verified": True,
                    "dimension": dim_key,
                }
            )
            if len(highlights) >= 3:
                break

    if not highlights:
        highlights.append(
            {
                "point": (
                    f"{top_dim_label}为当前相对优势项（{top_dim_score:.1f} 分）"
                    if is_zh
                    else f"{top_dim_label} is the strongest scored dimension ({top_dim_score:.1f})"
                ),
                "evidence_quote": "",
                "verified": False,
                "dimension": sorted_dims[0][0] if sorted_dims else "project_depth",
            }
        )

    # Risks & verification checks (up to 2)
    risks: list[dict[str, Any]] = []
    for fl in raw_flags[:2]:
        reason = _format_flag_reason(fl)
        if not reason:
            continue
        sev = (
            "high"
            if isinstance(fl, dict) and str(fl.get("severity") or "").lower() == "high"
            else "medium"
        )
        risk_text = _strip_known_name_hint(reason, task.filename, blind_masked)
        verify_q = (
            f"请结合具体业务规模、个人职责边界和可复现数据，拆解说明：{risk_text[:120]}"
            if is_zh
            else f"Walk through concrete metrics, scope of ownership, and verification details behind: {risk_text[:120]}"
        )
        risks.append(
            {
                "point": risk_text,
                "severity": sev,
                "verification_question": verify_q,
            }
        )

    if len(risks) < 2 and isinstance(task.github_verification, dict):
        gh_status = str(task.github_verification.get("status") or "")
        gh_repos = task.github_verification.get("repos")
        low_auth = False
        if isinstance(gh_repos, list):
            low_auth = any(
                isinstance(r, dict)
                and str(r.get("authorship_risk") or "").lower() in {"high", "medium"}
                for r in gh_repos
            )
        if low_auth:
            risks.append(
                {
                    "point": (
                        "部分 GitHub 仓库的本人提交占比偏低，需确认核心模块原创度"
                        if is_zh
                        else "Low personal commit ratio detected on linked GitHub repo(s)"
                    ),
                    "severity": "high",
                    "verification_question": (
                        "请现场讲解该仓库中最关键的一个 PR/模块的设计权衡与独立实现过程。"
                        if is_zh
                        else "Walk through one key PR or module you personally designed and implemented."
                    ),
                }
            )
        elif gh_status == "unverified" and profile.use_github_verifier:
            risks.append(
                {
                    "point": (
                        "外部代码仓库暂未完成实时核验，建议面试中现场查验工程细节"
                        if is_zh
                        else "Linked code repository could not be live-verified"
                    ),
                    "severity": "medium",
                    "verification_question": (
                        "请现场展示一段近期主导的代码或架构图，并说明线上排障经验。"
                        if is_zh
                        else "Walk through a recent production change, trade-offs, and debugging approach."
                    ),
                }
            )

    if len(risks) < 2:
        risks.append(
            {
                "point": (
                    f"相对薄弱维度为{weak_dim_label}（{weak_dim_score:.1f} 分），需进一步确认上限与深度"
                    if is_zh
                    else f"Comparatively lighter on {weak_dim_label} ({weak_dim_score:.1f}); validate depth"
                ),
                "severity": "medium",
                "verification_question": (
                    f"请举一个体现{weak_dim_label}能力的代表案例，说明目标设定、关键取舍与最终结果。"
                    if is_zh
                    else f"Share your strongest example demonstrating {weak_dim_label}, including trade-offs and measurable outcomes."
                ),
            }
        )

    risks = risks[:2]

    # Interview focus
    interview_focus: list[str] = []
    if include_interview_guide:
        raw_qs = task.interview_questions if isinstance(task.interview_questions, list) else []
        for q in raw_qs[:4]:
            q_str = q.get("question", "") if isinstance(q, dict) else str(q or "")
            q_clean = _strip_known_name_hint(q_str.strip(), task.filename, blind_masked)
            if q_clean:
                interview_focus.append(q_clean)
        if not interview_focus:
            for r in risks:
                interview_focus.append(r["verification_question"])

    result: dict[str, Any] = {
        "task_id": str(task.id),
        "candidate_label": candidate_label,
        "job_title": batch.job_title,
        "job_family": job_family,
        "overall_score": score,
        "tier": tier,
        "audience": audience,
        "locale": locale,
        "headline": _strip_known_name_hint(headline, task.filename, blind_masked),
        "fit_verdict": verdict,
        "highlights": highlights,
        "risks_and_checks": risks,
        "interview_focus": interview_focus,
        "blind_masked": blind_masked,
        "model_used": "deterministic-grounded",
        "degraded": False,
    }
    result["markdown_report"] = render_one_pager_markdown(result)
    return result


def verify_and_ground_highlights(
    candidate_highlights: Any,
    fallback_highlights: list[dict[str, Any]],
    *,
    allowed_quotes: list[str],
    raw_text: str,
    blind_masked: bool,
    raw_filename: str,
) -> list[dict[str, Any]]:
    """Enforce zero hallucinated quotes: every highlight quote must appear in evidence_quotes or raw_text."""
    norm_allowed = [_normalize_for_match(q) for q in allowed_quotes if q and q.strip()]
    norm_raw = _normalize_for_match(raw_text)

    def _is_grounded(quote: str) -> bool:
        nq = _normalize_for_match(quote)
        if len(nq) < 8:
            return False
        if any(nq in aq or aq in nq for aq in norm_allowed):
            return True
        return bool(norm_raw and nq in norm_raw)

    out: list[dict[str, Any]] = []
    if isinstance(candidate_highlights, list):
        for idx, item in enumerate(candidate_highlights[:3]):
            if not isinstance(item, dict):
                continue
            fb = fallback_highlights[min(idx, len(fallback_highlights) - 1)]
            point = str(item.get("point") or fb["point"]).strip() or fb["point"]
            dim = str(item.get("dimension") or fb["dimension"]).strip() or fb["dimension"]
            proposed_quote = str(item.get("evidence_quote") or "").strip()

            if _is_grounded(proposed_quote):
                final_quote = _strip_known_name_hint(proposed_quote, raw_filename, blind_masked)[:280]
                verified = True
            else:
                # Never allow an ungrounded / fabricated quote from the LLM
                final_quote = str(fb.get("evidence_quote") or "")
                verified = bool(fb.get("verified", False))

            out.append(
                {
                    "point": _strip_known_name_hint(point, raw_filename, blind_masked),
                    "evidence_quote": final_quote,
                    "verified": verified,
                    "dimension": dim,
                }
            )
    return out if out else fallback_highlights


async def generate_recommendation_report_with_llm(
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
    scorecards: list[InterviewScorecard],
    locale: LocaleType,
    audience: AudienceType,
    include_interview_guide: bool,
    blind_masked: bool,
    candidate_label: str,
    byok_override: dict[str, Any] | None = None,
    include_reviewer_notes: bool = True,
) -> RecommendationReportResponse:
    det = build_deterministic_recommendation_report(
        task=task,
        batch=batch,
        scorecards=scorecards,
        locale=locale,
        audience=audience,
        include_interview_guide=include_interview_guide,
        blind_masked=blind_masked,
        candidate_label=candidate_label,
        include_reviewer_notes=include_reviewer_notes,
    )

    allowed_quotes: list[str] = []
    if isinstance(task.evidence_quotes, list):
        for eq in task.evidence_quotes:
            if isinstance(eq, dict) and eq.get("quote"):
                allowed_quotes.append(str(eq["quote"]))

    lang_hint = "Simplified Chinese" if locale == "zh" else "English"
    audience_hint = {
        "hiring_manager": "Direct hiring manager (emphasize hands-on depth, execution evidence, and interview checks)",
        "executive": "Executive / VP sponsor (concise business impact, risk summary, and decision framing)",
        "client": "External client submittal (polished candidate positioning, grounded strengths, balanced checks)",
    }[audience]

    digest = {
        "candidate_label": candidate_label,
        "job_title": batch.job_title,
        "job_family": det["job_family"],
        "overall_score": det["overall_score"],
        "tier": det["tier"],
        "sub_scores": task.sub_scores or {},
        "verified_evidence_quotes": allowed_quotes[:6],
        "inflation_flags": [
            _format_flag_reason(f) for f in (task.inflation_flags or []) if _format_flag_reason(f)
        ][:4],
        "interview_questions": [
            str(q) for q in (task.interview_questions or []) if str(q).strip()
        ][:4],
        "blind_masked": blind_masked,
        "submitted_scorecards": [
            {
                "round": sc.round_name,
                "verdict": sc.overall_verdict,
                "score": float(sc.overall_score) if sc.overall_score is not None else None,
            }
            for sc in scorecards
            if sc.status == "SUBMITTED"
        ],
    }
    if include_reviewer_notes and task.reviewer_notes:
        digest["reviewer_notes"] = _strip_known_name_hint(
            str(task.reviewer_notes)[:400], task.filename, blind_masked
        )

    safe_digest = escape_resume_delimiters(json.dumps(digest, ensure_ascii=False))
    system_prompt = (
        "You are an executive recruiting advisor producing a single-candidate Recommendation One-Pager. "
        f"Target audience: {audience_hint}. Output language: {lang_hint}. "
        "STRICT GROUNDING RULE: Use ONLY facts and verbatim quotes from the provided JSON. "
        "NEVER invent metrics, projects, or quotes. Every highlights[].evidence_quote must be copied verbatim "
        "from verified_evidence_quotes. If blind_masked is true, NEVER include names, emails, phones, or schools. "
        f"{PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"headline": str, "highlights": [{"point": str, "evidence_quote": str, "dimension": str}], '
        '"risks_and_checks": [{"point": str, "severity": "medium"|"high", "verification_question": str}], '
        '"interview_focus": [str]}.'
    )
    user_prompt = (
        f"Audience: {audience}\n"
        f"Include Interview Guide: {include_interview_guide}\n"
        f"<resume_text>\n{safe_digest}\n</resume_text>"
    )

    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload={
                "headline": det["headline"],
                "highlights": det["highlights"],
                "risks_and_checks": det["risks_and_checks"],
                "interview_focus": det["interview_focus"],
            },
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    headline = _strip_known_name_hint(
        str(parsed.get("headline") or det["headline"]).strip() or det["headline"],
        task.filename,
        blind_masked,
    )
    highlights = verify_and_ground_highlights(
        parsed.get("highlights"),
        det["highlights"],
        allowed_quotes=allowed_quotes,
        raw_text=task.raw_text or "",
        blind_masked=blind_masked,
        raw_filename=task.filename,
    )

    raw_risks = parsed.get("risks_and_checks")
    risks: list[dict[str, Any]] = []
    if isinstance(raw_risks, list):
        for r in raw_risks[:2]:
            if not isinstance(r, dict):
                continue
            pt = str(r.get("point") or "").strip()
            vq = str(r.get("verification_question") or "").strip()
            if not pt:
                continue
            sev = "high" if str(r.get("severity") or "").lower() == "high" else "medium"
            risks.append(
                {
                    "point": _strip_known_name_hint(pt, task.filename, blind_masked),
                    "severity": sev,
                    "verification_question": _strip_known_name_hint(
                        vq or det["risks_and_checks"][0]["verification_question"],
                        task.filename,
                        blind_masked,
                    ),
                }
            )
    if not risks:
        risks = det["risks_and_checks"]

    interview_focus: list[str] = []
    if include_interview_guide:
        raw_focus = parsed.get("interview_focus")
        if isinstance(raw_focus, list):
            for item in raw_focus[:4]:
                clean_q = _strip_known_name_hint(str(item or "").strip(), task.filename, blind_masked)
                if clean_q:
                    interview_focus.append(clean_q)
        if not interview_focus:
            interview_focus = det["interview_focus"]

    merged = {
        **det,
        "headline": headline,
        "highlights": highlights,
        "risks_and_checks": risks,
        "interview_focus": interview_focus,
        "model_used": res.model_used,
        "degraded": bool(res.degraded),
    }
    merged["markdown_report"] = render_one_pager_markdown(merged)

    return RecommendationReportResponse(
        task_id=task.id,
        candidate_label=merged["candidate_label"],
        job_title=merged["job_title"],
        job_family=merged["job_family"],
        overall_score=merged["overall_score"],
        tier=merged["tier"],
        audience=audience,
        locale=locale,
        headline=merged["headline"],
        fit_verdict=merged["fit_verdict"],
        highlights=[RecommendationHighlightItem(**h) for h in merged["highlights"]],
        risks_and_checks=[RecommendationRiskItem(**r) for r in merged["risks_and_checks"]],
        interview_focus=merged["interview_focus"],
        markdown_report=merged["markdown_report"],
        blind_masked=blind_masked,
        model_used=merged["model_used"],
        degraded=merged["degraded"],
    )
