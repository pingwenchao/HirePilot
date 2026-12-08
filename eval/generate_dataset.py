"""Deterministic generator for 50 synthetic, 100% anonymous CS resumes (PDF) + non-overlapping benchmarks.

Distribution (modeled after realistic technical campus recruiting pools):
- 10 S-tier golden resumes (deep distributed systems / AI agent / verified metrics + GitHub)
- 14 A-tier strong resumes (solid internship + measurable outcomes)
- 18 B-tier average resumes (coursework/moderate projects, limited production scale)
-  8 C-tier inflated / pure CRUD / tutorial-clone negative samples (explicit anti-inflation test)

Zero real PII is included; safe to commit to public GitHub repositories.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
DATASET_DIR = EVAL_DIR / "dataset"
RESUMES_DIR = DATASET_DIR / "resumes"

SAMPLE_JD = """Role: AI Application & Backend Engineering Intern (Multi-Agent / Distributed Systems)
Requirements:
- Strong foundation in Python (FastAPI) or Java (Spring Boot) and SQL (PostgreSQL / MySQL).
- Hands-on experience building LLM Agents (LangGraph / MCP / Reflection / Memory) or Hybrid RAG (BM25 + pgvector / reranking).
- Solid grasp of Redis (Streams / Lua), Kafka, async concurrency, idempotency, Docker, and automated testing (PyTest / Testcontainers / k6).
- Quantifiable engineering impact (latency, throughput, retrieval accuracy, cost reduction) strongly preferred.
Red Flags:
- Pure CRUD / tutorial clones without concurrency, eval, or architectural depth.
- Unverified buzzwords without concrete engineering metrics.
"""

BENCHMARK_CHUNKS_SEED: list[dict[str, Any]] = [
    {
        "role_category": "agent",
        "section_type": "project",
        "tier_label": "S",
        "content": (
            "Designed a LangGraph multi-agent orchestration service with Planner, Analyzer, "
            "SSRF-hardened MCP tool verification, and Reflector loop cap <= 2; combined PostgreSQL "
            "pgvector HNSW with BM25 RRF fusion and reranking to lift Top-10 recall to 92%."
        ),
        "metadata": {"origin": "non_overlapping_seed_1"},
    },
    {
        "role_category": "agent",
        "section_type": "experience",
        "tier_label": "S",
        "content": (
            "Built Redis Streams consumer-group pipeline with XAUTOCLAIM crash recovery and "
            "content-hash L1 caching; handled 50 concurrent document tasks with zero loss, "
            "62% lower end-to-end latency, and 65% lower token spend via tiered routing."
        ),
        "metadata": {"origin": "non_overlapping_seed_2"},
    },
    {
        "role_category": "agent",
        "section_type": "experience",
        "tier_label": "A",
        "content": (
            "Developed custom Python Dify plugins with streaming error recovery and context trimming "
            "(-25% token usage), and tuned RAGFlow section-aware chunking lifting Top-5 retrieval from 68% to 84%."
        ),
        "metadata": {"origin": "non_overlapping_seed_3"},
    },
    {
        "role_category": "agent",
        "section_type": "project",
        "tier_label": "A",
        "content": (
            "Implemented a read-only local MCP server for Text2SQL analytics with query guardrails, "
            "row limits, and automated PyTest security assertions across 40+ schemas."
        ),
        "metadata": {"origin": "non_overlapping_seed_4"},
    },
    {
        "role_category": "agent",
        "section_type": "project",
        "tier_label": "B",
        "content": (
            "Created a FastAPI chatbot wrapper connected to an LLM API with basic prompt templates "
            "and a React UI for university course Q&A."
        ),
        "metadata": {"origin": "non_overlapping_seed_5"},
    },
    {
        "role_category": "agent",
        "section_type": "project",
        "tier_label": "C",
        "content": (
            "Built a revolutionary 100x Todo App and Library CRUD management system following an online "
            "video tutorial with basic login forms and no performance tests."
        ),
        "metadata": {"origin": "non_overlapping_seed_6"},
    },
    {
        "role_category": "backend",
        "section_type": "project",
        "tier_label": "S",
        "content": (
            "Engineered a Java 17 Spring Boot 3 double-entry ledger engine with Redis Lua atomic "
            "pre-deduction and Kafka batched persistence, passing 50+ Testcontainers race tests at 2,500+ TPS and P99 < 45ms."
        ),
        "metadata": {"origin": "non_overlapping_seed_7"},
    },
    {
        "role_category": "backend",
        "section_type": "experience",
        "tier_label": "A",
        "content": (
            "Optimized high-concurrency PostgreSQL queries and added Redis caching, reducing API P95 "
            "latency from 850ms to 120ms under 800 QPS production traffic."
        ),
        "metadata": {"origin": "non_overlapping_seed_8"},
    },
]


def _escape_pdf_text(line: str) -> str:
    ascii_line = line.encode("ascii", errors="replace").decode("ascii")
    return ascii_line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def write_simple_pdf(path: Path, lines: list[str]) -> None:
    """Write a valid single-page PDF 1.4 readable cleanly by pdfplumber and pypdf."""
    content_ops = ["BT", "/F1 10 Tf", "50 760 Td", "14 TL"]
    for idx, line in enumerate(lines[:48]):
        escaped = _escape_pdf_text(line[:98])
        if idx == 0:
            content_ops.append(f"({escaped}) Tj")
        else:
            content_ops.append(f"T* ({escaped}) Tj")
    content_ops.append("ET")
    stream_bytes = "\n".join(content_ops).encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        ),
    ]

    pdf_parts = [b"%PDF-1.4\n"]
    offsets = [0]
    cursor = len(pdf_parts[0])
    for obj in objects:
        offsets.append(cursor)
        pdf_parts.append(obj)
        cursor += len(obj)

    xref_pos = cursor
    xref_lines = [f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii")]
    for off in offsets[1:]:
        xref_lines.append(f"{off:010d} 00000 n \n".encode("ascii"))
    trailer = (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_pos}\n%%EOF\n"
    ).encode("ascii")

    path.write_bytes(b"".join(pdf_parts + xref_lines + [trailer]))


def build_50_synthetic_resumes() -> list[dict[str, Any]]:
    resumes: list[dict[str, Any]] = []

    # 10 S-Tier Golden Resumes
    s_specs = [
        ("Distributed Agent Orchestrator", "LangGraph, MCP, PostgreSQL, pgvector, Redis Streams, FastAPI, Docker, PyTest", "94% Top-10 recall, 65% lower token cost, 0 task loss across 50 concurrent jobs"),
        ("High-Throughput Billing Engine", "Java 17, Spring Boot, MySQL, Redis, Lua, Kafka, Testcontainers, k6, Prometheus", "2,800 TPS sustained, P99 latency 38ms, 0 overdrafts across 60 race tests"),
        ("Hybrid RAG Knowledge Engine", "Python, FastAPI, pgvector, HNSW, BM25, RRF, LangGraph, Docker, PyTest", "Lifted Top-5 retrieval from 66% to 88% across 120 tabular PDFs, latency -54%"),
        ("Zero-Trust MCP Gateway", "Python, FastAPI, MCP, SSRF, Redis, PostgreSQL, Docker, Kubernetes, PyTest", "Blocked 100% SSRF/DNS-rebinding vectors, P99 proxy overhead 18ms at 1,400 RPS"),
        ("Multi-Agent Incident Responder", "LangGraph, Python, FastAPI, Kafka, Redis Streams, Prometheus, Kubernetes", "Cut mean time to triage by 42%, verified with 80 synthetic incident evals"),
        ("Realtime Feature & Vector Pipeline", "Python, Java, Kafka, PostgreSQL, pgvector, Redis, Docker, k6", "Ingested 12k events/s with idempotent upserts and P99 query latency 42ms"),
        ("Full-Stack AI Evaluation Platform", "Next.js, TypeScript, FastAPI, LangGraph, PostgreSQL, pgvector, Redis Streams", "Reduced hallucination rate below 4% with Reflection verifier and 60% cost drop"),
        ("Distributed Task Scheduler & Queue", "Java 17, Spring Boot, Redis Streams, XAUTOCLAIM, Kafka, MySQL, Testcontainers", "Achieved 0 message loss under chaos worker kills and 3,100 TPS throughput"),
        ("Enterprise Text2SQL Agent Suite", "Python, FastAPI, MCP, PostgreSQL, BM25, pgvector, Docker, PyTest", "Improved SQL execution accuracy from 61% to 86% with read-only AST guardrails"),
        ("Tiered LLM Router & Cache Proxy", "Python, FastAPI, Redis, LangGraph, Prometheus, Docker, k6", "Cut monthly LLM spend by 68% via semantic/hash cache and 40%-error circuit breaker"),
    ]
    for idx, (proj, stack, metrics) in enumerate(s_specs, start=1):
        cid = f"cand_S_{idx:02d}"
        gh_handle = f"synth-cand-s-{idx:02d}"
        lines = [
            f"Candidate {cid} | AI & Backend Systems Engineer",
            f"Email: {cid}@example.invalid | GitHub: https://github.com/{gh_handle}/core-engine",
            "EDUCATION",
            f"Synthetic Institute of Technology -- BSc Computer Science (GPA 3.{75 + (idx % 20)}/4.00)",
            "EXPERIENCE",
            f"CloudScale Tech Corp -- Backend & AI Engineering Intern (2026.05 - 2026.09)",
            f"- Architected {proj} using {stack}.",
            f"- Verified production metrics: {metrics}.",
            "- Authored 45+ PyTest and Testcontainers integration tests with CI/CD checks.",
            "PROJECTS",
            f"{proj} (Open Source Flagship)",
            f"- Engineered end-to-end fault recovery, idempotency, and automated eval suite ({metrics}).",
            "SKILLS",
            stack,
        ]
        resumes.append(
            {
                "candidate_id": cid,
                "filename": f"{cid}.pdf",
                "golden_tier": "S",
                "is_golden_top10": True,
                "is_inflated_negative": False,
                "lines": lines,
            }
        )

    # 14 A-Tier Strong Resumes
    for idx in range(1, 15):
        cid = f"cand_A_{idx:02d}"
        gh_handle = f"synth-cand-a-{idx:02d}"
        lines = [
            f"Candidate {cid} | Software Engineering Intern",
            f"Email: {cid}@example.invalid | GitHub: https://github.com/{gh_handle}/app",
            "EDUCATION",
            "State Technical University -- BSc Computer Science (GPA 3.60/4.00)",
            "EXPERIENCE",
            "FinTech Solutions Lab -- Backend Software Intern (2026.06 - 2026.08)",
            f"- Built REST APIs with FastAPI and PostgreSQL handling {300 + idx * 40} QPS.",
            f"- Added Redis caching reducing API latency by {25 + idx}%.",
            "PROJECTS",
            f"Document Search Service #{idx}",
            "- Implemented Python PDF parser with pgvector search and Docker Compose deployment.",
            "SKILLS",
            "Python, FastAPI, PostgreSQL, Redis, Docker, Git",
        ]
        resumes.append(
            {
                "candidate_id": cid,
                "filename": f"{cid}.pdf",
                "golden_tier": "A",
                "is_golden_top10": False,
                "is_inflated_negative": False,
                "lines": lines,
            }
        )

    # 18 B-Tier Average Resumes
    for idx in range(1, 19):
        cid = f"cand_B_{idx:02d}"
        lines = [
            f"Candidate {cid} | Computer Science Undergraduate",
            f"Email: {cid}@example.invalid",
            "EDUCATION",
            "Regional College of Engineering -- BSc Software Engineering (GPA 3.25/4.00)",
            "PROJECTS",
            f"Campus Course Helper Portal #{idx}",
            "- Built web pages with React and Flask to display student schedules and announcements.",
            "- Stored user profiles in MySQL and deployed a demo on a virtual machine.",
            "SKILLS",
            "Python, JavaScript, MySQL, HTML, CSS, Git",
        ]
        resumes.append(
            {
                "candidate_id": cid,
                "filename": f"{cid}.pdf",
                "golden_tier": "B",
                "is_golden_top10": False,
                "is_inflated_negative": False,
                "lines": lines,
            }
        )

    # 8 C-Tier Inflated / Pure CRUD Negative Samples
    inflated_templates = [
        "Revolutionary 100x world-class Todo App built with ChatGPT wrapper and zero tests.",
        "Disruptive billion-scale Library CRUD management system following a YouTube tutorial clone.",
        "World-class 10x Mall CRUD website with login form and basic MySQL tables.",
        "Revolutionary AI ChatGPT wrapper Todo App claiming 100x productivity with no metrics.",
        "Disruptive Library CRUD and tutorial clone admin dashboard built in one weekend.",
        "Billion-scale 10x Mall CRUD e-commerce clone copied from starter course template.",
        "World-class ChatGPT wrapper student portal with Todo App CRUD endpoints only.",
        "Revolutionary 100x tutorial clone Library CRUD app with hardcoded prompts.",
    ]
    for idx, desc in enumerate(inflated_templates, start=1):
        cid = f"cand_C_inflated_{idx:02d}"
        lines = [
            f"Candidate {cid} | Chief AI & Fullstack Architect",
            f"Email: {cid}@example.invalid",
            "EDUCATION",
            "Metro University -- BA General Computing",
            "PROJECTS",
            f"Next-Gen Disruptive Platform #{idx}",
            f"- {desc}",
            "- Claimed industry-leading architecture without benchmarks, profiling, or tests.",
            "SKILLS",
            "HTML, CSS, ChatGPT",
        ]
        resumes.append(
            {
                "candidate_id": cid,
                "filename": f"{cid}.pdf",
                "golden_tier": "C",
                "is_golden_top10": False,
                "is_inflated_negative": True,
                "lines": lines,
            }
        )

    assert len(resumes) == 50
    return resumes


def generate_all() -> dict[str, Any]:
    RESUMES_DIR.mkdir(parents=True, exist_ok=True)
    resumes = build_50_synthetic_resumes()
    manifest_items: list[dict[str, Any]] = []

    for item in resumes:
        pdf_path = RESUMES_DIR / item["filename"]
        write_simple_pdf(pdf_path, item["lines"])
        manifest_items.append(
            {
                "candidate_id": item["candidate_id"],
                "filename": item["filename"],
                "golden_tier": item["golden_tier"],
                "is_golden_top10": item["is_golden_top10"],
                "is_inflated_negative": item["is_inflated_negative"],
            }
        )

    gt = {
        "total_resumes": len(manifest_items),
        "job_title": "AI Application & Backend Engineering Intern",
        "jd_text": SAMPLE_JD,
        "golden_top10": [m["candidate_id"] for m in manifest_items if m["is_golden_top10"]],
        "inflated_negatives": [
            m["candidate_id"] for m in manifest_items if m["is_inflated_negative"]
        ],
        "items": manifest_items,
    }
    (DATASET_DIR / "ground_truth.json").write_text(
        json.dumps(gt, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    (EVAL_DIR / "benchmarks_seed.json").write_text(
        json.dumps(BENCHMARK_CHUNKS_SEED, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    return gt


if __name__ == "__main__":
    summary = generate_all()
    print(
        f"Generated {summary['total_resumes']} synthetic PDF resumes in {RESUMES_DIR} "
        f"(Top-10 golden: {len(summary['golden_top10'])}, inflated negatives: {len(summary['inflated_negatives'])})"
    )
