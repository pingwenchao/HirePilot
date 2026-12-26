# HirePilot — Full-Stack Multi-Agent Technical Resume Screening & Anti-Inflation Platform

[![HirePilot CI](https://github.com/pingwenchao/HirePilot/actions/workflows/ci.yml/badge.svg)](https://github.com/pingwenchao/HirePilot/actions/workflows/ci.yml)

**English** | [简体中文](README_ZH.md)

> Batch asynchronous technical resume evaluation platform featuring **LangGraph 4-Node Multi-Agent Orchestration**, **Code-Level Hybrid RAG (BM25 + `pgvector` HNSW + RRF + Cross-Encoder Rerank)**, **Redis Streams (`XREADGROUP` / `XAUTOCLAIM` / DLQ) Zero-Loss Queue**, **IP-Pinned SSRF-Hardened GitHub MCP Verifier**, **Tiered LLM Routing with Sliding-Window Circuit Breaker**, **Human Calibration Memory**, and a **Bilingual (`EN / 中文`) Next.js 15 UI**.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["Next.js 15 Frontend\nBatch Upload · Live SSE · Radar Compare · Calibration Drawer"] -->|"POST /api/v1/batches\nGET /api/v1/batches/{id}/events"| API["FastAPI Gateway"]
    API -->|"SHA-256 Lookup"| RCache["Redis L1 Parse Cache\nparse:v2:{owner_id}:{sha256}\nparse:v2:ws:{workspace_id}:{sha256}"]
    API -->|"XADD Task"| RStream["Redis Streams\nConsumer Group · PEL · DLQ"]
    API -->|"Persist Metadata & Memory"| PG["PostgreSQL 16\npgvector(1024) HNSW + tsvector GIN"]

    RStream -->|"XREADGROUP / XAUTOCLAIM\nasyncio.Semaphore(5)"| Worker["Async Worker Cluster"]
    Worker --> Graph

    subgraph Graph["LangGraph 4-Node Multi-Agent State Machine"]
        direction TB
        P["1. Planner\nBatch-Cached JD Rubric & Weights"] --> A["2. Analyzer\nTier-1 Light Model + Hybrid RAG + Memory"]
        A --> V["3. Verifier (Tool Use)\nSSRF-Hardened GitHub MCP Check"]
        V --> R["4. Reflector (Critic)\nTier-2 Escalation · Evidence Grounding"]
        R -->|"Ungrounded / Inflated (loop < 2)"| A
    end

    A <-->|"BM25 + pgvector RRF(k=60) + Rerank"| PG
    V -->|"Allowlist + IP-Pinned Anti-Rebinding"| MCP["SSRF-Hardened GitHub Verifier\n(github_server.py · FastMCP Tool + Shared Core)"]
    Graph -->|"Tier-1 / Tier-2 + 40%-Error Circuit Breaker"| Router["Tiered LLM Model Router\nPrimary -> Fallback (OpenAI-Compatible)"]
    Worker -->|"Redis Pub/Sub -> SSE"| UI
    Worker -->|"Checkpoint & Final Report"| PG
```

---

## Key Engineering Highlights

- **Zero-Task-Loss Async Pipeline (`Redis Streams`)**: Consumer Group + continuous `asyncio.Semaphore(5)` scheduling (zero head-of-line batch stalls), periodic `XAUTOCLAIM` takeover guarded by Redis task lease locks + heartbeat renewal + atomic Lua release, orphan `PENDING` task sweeper, stage-level DB checkpoint resume (`PARSING` / `ANALYZING` / `VERIFYING`), idempotent `SUM(resume_tasks.estimated_cost)` aggregation & `SELECT ... FOR UPDATE` batch stats, DLQ (`hirepilot:dlq`) after 3 failures, and `POST /api/v1/batches/{id}/retry-failed`.
- **SHA-256 L1 Parse Cache**: Identical resume uploads within the same personal or workspace scope reuse cached section-parsed JSON (`parse:v2:{owner_id}:{sha256}` / `parse:v2:ws:{workspace_id}:{sha256}`), skipping redundant PDF parsing and cutting token usage.
- **Code-Level Hybrid RAG (`PostgreSQL 16`)**: Section-aware English/Chinese PDF parsing (`pdfplumber` + `pypdf` via `asyncio.to_thread`, preserving inline `Skills:` lines and Chinese heading suffixes without mid-entry truncation) + OR-keyword `tsvector` GIN BM25 + `pgvector(1024)` HNSW cosine search fused with **Reciprocal Rank Fusion (`k=60`)** and **Cross-Encoder Reranking** (`BAAI/bge-reranker-v2-m3`) — fail-fast HTTP 503 on live embedding writes and automatic BM25-only degrade on read outages, with SHA-256 idempotent benchmark deduplication.
- **4-Node LangGraph Multi-Agent Orchestration**:
  - `Planner`: Single-flight locked (`asyncio.Lock` + Redis lock + conditional SQL update) so it runs strictly once per batch (`screening_batches.rubric_json`) to decompose JD weights & red flags.
  - `Analyzer`: Grounded scoring using Hybrid RAG benchmarks, similarity-filtered `calibration_memory` rules (`>= 0.30`), `<resume_text>` prompt-injection delimiters, and deterministic anti-inflation signal union.
  - `Verifier`: Shared SSRF-hardened GitHub verification engine exposed as an official Python `FastMCP` server (`github_server.py`: `inspect_github_profile`, `inspect_github_repo`) for external MCP clients while the internal worker invokes the shared core in-process — enforces HTTPS-only, `github.com`/`api.github.com` allowlist, rejects non-global IPs (private, loopback, link-local, RFC 6598 CGNAT `100.64.0.0/10`, IPv4-mapped IPv6), pins TCP connections to the validated IP to defeat DNS-rebinding TOCTOU while preserving TLS SNI/`Host`, blocks `..` traversal, disables redirects, 5s timeout, 1MB response cap.
  - `Reflector`: Escalates high-scoring (`>= 65`) or contested resumes to Tier-2 frontier reasoning, programmatically verifies verbatim evidence quotes (`verified_in_resume: true/false`), enforces deterministic anti-inflation caps even if a live LLM omits flags, surfaces explicit `degraded: true` when deterministic fallback occurs, and caps retries at `loop_count <= 2`.
- **Tiered Router & Sliding-Window Circuit Breaker**: OpenAI-compatible routing (`Tier-1` light / `Tier-2` frontier / `Fallback` provider including SiliconFlow or local Ollama) with per-`(tier, base_url)` isolated circuit breakers, 60s cooldown at `>= 40%` error rate, and single-probe `HALF_OPEN` gating to prevent thundering-herd retries.
- **Multi-Tenant Isolation, Team Workspaces (3-Tier RBAC), Free Quota & BYOK Unlock**: Zero-dependency `scrypt` password auth + HS256 JWT + short-lived resource-scoped tokens (`SSE` & inline PDF `<iframe>` previews), 1-click **Guest Sandbox** (`role="guest"`) with seamless in-place email upgrade preserving all data, strict DB/API/Worker/RAG `owner_id` & `X-Workspace-ID` isolation, scoped Redis L1 cache (`parse:v2:{owner_id}:{sha256}` / `parse:v2:ws:{workspace_id}:{sha256}`), cumulative tamper-proof **Free Tier Quotas** (`guest`: 8 resumes / 5 AI calls / 3 batches; `user`: 20 resumes / 15 AI calls / 10 batches), **Team Workspaces** (`owner` / `member` / `viewer`, shareable `/join/[code]` invite links, collaborative review comments on `CandidateDrawer`, shared **Team BYOK** prioritizing `Workspace BYOK > Personal BYOK > Free Quota`, free registered users up to `3` owned workspaces & BYOK-unlocked up to `20`, guests prompt-gated to upgrade), **JD Templates**, expiring/revocable **Read-Only Share Links** (`/share/[token]`), and encrypted **BYOK** (OpenAI / Gemini / SiliconFlow / DeepSeek / OpenRouter presets, SSRF-hardened Base URL check, live `/byok/test` probe) that unlocks unlimited resumes, unlimited AI Copilot/Compare calls, and up to 200 batches / 50 resumes per batch.
- **Calibration Memory (`pgvector` HNSW)**: Recruiter score adjustments & reasons (`POST /api/v1/tasks/{id}/feedback`) preserve `ai_original_score`, embed into `calibration_memory` scoped by `owner_id`, and retrieve semantically matched hints (`similarity >= 0.30`) into future evaluations.
- **Pre-Commercial Security & Reliability Hardening**: Production fail-fast `AUTH_SECRET_KEY` (>= 32 chars) & optional dedicated `BYOK_ENCRYPTION_KEY` (>= 32 chars when set; `enc2$` with `enc1$` fallback), `token_version` global session revocation (`POST /api/v1/auth/logout-all`), `TRUSTED_PROXY_CIDRS`-gated rate limiting, runtime IP-pinned BYOK SSRF defense with zero platform-key leakage, CJK `pg_trgm` + `tsvector` hybrid recall, pure-SQL `/system/metrics`, PII-stripped public share responses, SSE exponential-backoff reconnect, anti-FOUC theme bootstrap, and Next.js/FastAPI HTTP security headers.

## v5.x Full-Loop Hiring & Enterprise Capabilities

- **Same-Origin Backend Proxy (`#9`)**: Next.js `/api/backend/:path*` rewrite proxies dynamic DNS backends (`*.sslip.io`, `*.nip.io`, `*.trycloudflare.com`) on the frontend origin to avoid corporate firewall blocks.
- **Structured Interview Scorecards & Post-Interview Calibration Loop (`#10`)**: Shareable `/interview/[token]` scorecard links seeded from AI Copilot questions, interviewer 1–5 ratings & hiring verdicts, automatic `CalibrationMemory` draft creation, and **AI S/A Hit Rate** tracking in `/analytics`.
- **Natural-Language Semantic Talent Search & Cross-Batch Re-Matching (`#11`)**: `pgvector` HNSW `summary_embedding` + `tsvector` hybrid RRF search across historical batches, cross-role evaluation history (`/candidates`), and zero-reparse re-matching via `POST /api/v1/batches/from-talent-pool` (plus Talent Pool Auto-Recall in `NewBatchDrawer`).
- **Anti-Inflation 2.0 & Anonymous Blind Screening (`#12`)**: GitHub commit authorship ratio sampling (`/commits?per_page=20`), single-day commit-dump detection, repo engineering hygiene (`Tests | CI | Docker | README`), and batch-level **Blind Screening Mode** with PII redaction (`pii_redactor.py`), `Candidate #01` masking, raw PDF blocking while blind, and Owner-only identity reveal.
- **AI Candidate Comms Assistant & Executive Hiring Brief (`#13`)**: Evidence-grounded Tier-1 Light outreach drafts (`invite` / `follow_up` / `reject` × `email` / `recruiter_chat` / `wechat`, EN/ZH) in `CandidateDrawer` plus one-click Markdown **Executive Hiring Brief** modal on `/batches/[id]` ready for Feishu, DingTalk, Slack, or email.
- **Online Eval Harness & Model/Rubric A/B Arena (`#14`)**: Async Redis Streams golden-set A/B benchmarks (`Tiered vs Frontier`, `Memory ON vs OFF`, `Rubric Weight A/B`) computing Spearman rho, anti-inflation recall, verbatim grounding pass rate, cost savings %, and P95 latency delta inside the **Eval Lab** tab of `/analytics`.
- **Enterprise Automation: SSRF-Hardened Webhooks, JD Linter & Audit Log (`#15`)**: Encrypted workspace webhooks (Feishu / DingTalk / WeCom / Slack / generic) with DNS-pinned HTTPS SSRF defense and async worker triggers (`batch_completed`, `s_tier_candidate_found`), one-click **JD Linter** inside `NewBatchDrawer`, and immutable paginated `audit_logs` in `WorkspaceModal`.

---

## Evaluation Benchmarks

### 1. 50-Resume Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`)

> **Methodology Note**: This 50-resume benchmark is a **Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`)** against live PostgreSQL 16 `pgvector` HNSW + GIN indexes so recall, hallucination-guardrail, and tiered-routing token/cost deltas remain 100% reproducible without API billing variance.

Generated via [`eval/generate_dataset.py`](eval/generate_dataset.py) (50 synthetic anonymized technical PDF resumes including 10 S-tier golden resumes and 8 deliberately inflated CRUD/tutorial negative samples) with strictly non-overlapping `benchmark_chunks` (zero data leakage), executed via [`eval/run_eval.py`](eval/run_eval.py):

| Metric | Baseline (Serial Single-LLM Simulation) | HirePilot Full (Async + Hybrid RAG + LangGraph + Tiered Router) | Improvement |
| :--- | :---: | :---: | :---: |
| **Top-10 Golden Recall** | 100.0% (10/10) | **100.0% (10/10)** | **Stable 100%** |
| **Unsupported Hallucination Rate** | 30.0% | **0.0%** | **-30.0 pp** |
| **Inflated CRUD Negatives in Top-10** | 0 / 8 | **0 / 8 (Flagged: 8/8)** | **100% Flagged** |
| **50-Resume Batch Latency** | 3.74s | **1.76s** | **-52.9%** |
| **Total Tokens (50 Resumes)** | 107,500 | **49,489** | **-54.0%** |
| **Estimated Batch Cost (USD)** | $0.2281 | **$0.0433** | **-81.0%** |

- **Tiered Routing Split**: 26 / 50 resumes resolved on **Tier-1 Light Only**; 24 / 50 high-scoring or contested resumes escalated to **Tier-2 Frontier**.

### 2. Live Cloud LLM Comparison (`LLM_MOCK_MODE=false`, 10-Resume Stratified Sample)

Executed via `uv run python ../eval/run_eval.py --live --sample 10` against real Google AI Studio (`gemini-3.5-flash-lite` / `gemini-3-flash-preview`) + SiliconFlow fallback (`Qwen/Qwen2.5-7B-Instruct`) on a stratified sample (3 S-tier golden, 4 mid-tier (A/B), 3 inflated CRUD negatives):

> **Retrieval Mode Note**: Because local PostgreSQL was offline during this live cloud comparison run, benchmark retrieval used in-memory lexical reranking (while the full PostgreSQL 16 `pgvector` HNSW + `tsvector` GIN Hybrid RAG pipeline is verified end-to-end in the 50-resume offline harness and CI integration suite).

| Metric | Live Serial Baseline (Tier-1 Single Prompt) | Live HirePilot Full (Hybrid RAG + LangGraph + Tiered Routing) | Notes |
| :--- | :---: | :---: | :--- |
| **Top-3 Golden Recall** | 66.7% (2/3) | **66.7% (2/3)** | Real cloud API scoring |
| **Unsupported Hallucination Rate** | 0.0% (0/25) | **0.0% (0/33)** | 33 verbatim-verified quotes |
| **Inflated Negatives in Top-3** | 0 / 3 | **0 / 3 (Flagged: 3/3)** | Anti-inflation guardrails active |
| **Wall-Clock Latency (10 Resumes)** | 12.49s | **50.65s** | Multi-agent + Reflection + 429 failover |
| **Degraded Fallback Calls** | 0 | **0** | 6 Tier-1 · 2 Tier-2 · 2 SiliconFlow fallback |

- Full report output: [`eval/EVAL_REPORT.md`](eval/EVAL_REPORT.md).

---

## Live UI Showcase (`EN / 中文` Bilingual · Light/Dark Workbench)

### 1. Batch Upload, One-Click Demo & Real-Time SSE Progress Console (`/`)
Bulk `.pdf` / `.docx` / `.txt` / `.md` upload or paste-text input, 4 role JD templates, SHA-256 L1 parse-cache detection, 1-click **4-Resume Live Demo**, and Redis Pub/Sub → SSE stage streaming (`PARSING → ANALYZING → VERIFYING → REFLECTING → SUCCEEDED`).

![HirePilot Batch Upload & Live SSE Console](docs/screenshots/01_sse_batch_console.png)

### 2. Ranked Leaderboard, Planner Rubric & Multi-Dimensional Radar Comparison (`/batches/[id]`)
Candidate tier (`S`/`A`/`B`/`C`) & verdict badges, collapsible Planner `rubric_json` weights, search/filter/sort controls, formula-safe CSV export, tiered model routing visibility, and interactive Recharts 3-candidate radar comparison.

![HirePilot Leaderboard & Recharts Radar Comparison](docs/screenshots/02_leaderboard_radar.png)

### 3. Deep-Dive Evidence Highlighting, GitHub MCP, Interview Copilot & Knowledge Console (`/knowledge`)
Side-by-side raw/sectioned resume viewer with click-to-highlight verbatim quotes, structured GitHub MCP verification report, interactive Interview Follow-Up Copilot, Markdown brief copy/export, and `/knowledge` CRUD management for `pgvector` RAG benchmarks and calibration memory.

![HirePilot Deep-Dive Evidence & Calibration Memory Drawer](docs/screenshots/03_evidence_drawer.png)

---

## Quickstart

### 1. One-Command Docker Launch

```bash
cp .env.example .env
# Optional: paste your free Google AI Studio & SiliconFlow keys in .env and set LLM_MOCK_MODE=false
# (Keep LLM_MOCK_MODE=true for zero-key offline demo!)
docker compose up --build
```

- Frontend UI: `http://localhost:3000` (with instant top-right **EN / 中文** language switcher)
- FastAPI Swagger Docs: `http://localhost:8000/docs`
- Health Check (Postgres + pgvector + Redis): `http://localhost:8000/health`

### 2. Local Development & Automated Tests

```bash
# 1. Start PostgreSQL 16 (pgvector) & Redis 7
docker compose up -d --wait postgres redis

# 2. Install backend dependencies (Python 3.12 via uv) & run migrations
cd backend
uv sync --no-install-project
uv run alembic upgrade head

# 3. Run full PyTest suite (183 unit, security, multi-tenant, workspace RBAC, eval harness, enterprise automation & live PostgreSQL/Redis integration tests)
uv run pytest -v

# 4. Run FastAPI server & Worker in separate terminals
uv run uvicorn app.main:app --reload --port 8000
uv run python -m app.worker

# 5. Run Next.js 15 Frontend
cd ../frontend
npm install
npm run dev
```

### 3. Reproduce the Evaluation Benchmarks

```bash
cd backend
uv run python ../eval/generate_dataset.py
# 50-resume deterministic offline regression harness (LLM_MOCK_MODE=true)
uv run python ../eval/run_eval.py
# Optional: 10-resume live cloud LLM comparison (requires API keys in .env)
uv run python ../eval/run_eval.py --live --sample 10
```

---

## Repository Structure

```text
HirePilot/
├── README.md                     # English documentation
├── README_ZH.md                  # 简体中文文档
├── docker-compose.yml            # PostgreSQL 16 (pgvector), Redis 7, Backend, Worker, Frontend
├── .env.example                  # Free-tier Google AI Studio + SiliconFlow (+ Ollama tip) config
├── backend/
│   ├── alembic/                  # Async Alembic migrations (0001..0013: users/token_version, templates, share_links, isolation, quota/billing_mode, workspaces, pg_trgm & composite indexes, preserve workspace assets trigger, interview_scorecards, summary_embedding, blind_mode, eval_runs, webhook_config_json & audit_logs)
│   ├── app/
│   │   ├── auth/                 # Zero-dep scrypt + HS256 JWT, resource tokens, BYOK SHA-256 CTR + HMAC-SHA256 encryption, workspace RBAC & Redis rate limiter
│   │   ├── api/                  # auth, workspaces (+ invites/join/Team BYOK/webhooks/audit-logs), batches (+ demo/compare/bulk-stage/from-talent-pool/reveal-identities/executive-brief/lint-jd), tasks (+ file/rerun/copilot/draft-message/comments), candidates, scorecards, evals, templates, shares, benchmarks & memory
│   │   ├── agent/                # LangGraph 4-node state machine & tenant-isolated pgvector calibration memory
│   │   ├── mcp_tools/            # FastMCP GitHub verifier (authorship & repo hygiene) & IP-pinned SSRF defense
│   │   ├── queue/                # Redis Streams, Consumer Group, XAUTOCLAIM, DLQ, eval_run dispatch & tenant-scoped L1 cache
│   │   ├── rag/                  # Section-aware PDF/DOCX parser, bge-m3 embeddings, RRF SQL, reranker
│   │   ├── router/               # Tiered LLM router (+ BYOK override) & sliding-window circuit breaker
│   │   ├── services/             # langgraph_processor, pii_redactor, eval_harness, webhooks, audit & storage
│   │   └── worker.py             # Standalone async Redis Streams consumer worker (resumes, eval runs & async webhooks)
│   └── tests/                    # 183 PyTest unit, auth/IDOR security, workspace RBAC, eval harness, enterprise automation & live container integration tests
├── frontend/                     # Next.js 15 + TypeScript + Tailwind + Recharts UI (/, /batches/[id], /candidates, /knowledge, /analytics, /interview/[token], /share/[token], /join/[code])
└── eval/                         # 50 synthetic anonymized PDFs + automated Benchmark runner
```
