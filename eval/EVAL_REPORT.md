# HirePilot Evaluation Report

## Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`)

- **Mode**: Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`) against PostgreSQL 16 `pgvector` HNSW + `tsvector` GIN
- **Dataset**: 50 synthetic anonymized technical PDF resumes (10 S-tier golden, 14 A-tier, 18 B-tier, 8 C-tier inflated/CRUD negative samples)
- **Data Leakage Prevention**: Non-overlapping benchmark corpus (`benchmarks_seed.json`) stored in PostgreSQL `pgvector` HNSW + `tsvector` GIN (`role_category=eval_agent_ffbd4fdb`)
- **Role Category Inferred**: `agent`

| Metric | Baseline (Serial Single-LLM Simulation) | HirePilot Full (Async + Hybrid RAG + LangGraph + Tiered Router) | Improvement |
| :--- | :---: | :---: | :---: |
| **Top-10 Golden Recall** | 100.0% (10/10) | **100.0% (10/10)** | **+0.0 pp** |
| **Unsupported Hallucination Rate** | 30.0% | **0.0%** | **-30.0 pp** |
| **Inflated CRUD Negatives in Top-10** | 0 / 8 | **0 / 8** (Flagged: 8/8) | **100% Blocked** |
| **50-Resume Batch Latency** | 3.74s | **1.76s** | **-52.9%** |
| **Total Tokens (50 Resumes)** | 107,500 | **49,489** | **-54.0%** |
| **Estimated Batch Cost (USD)** | $0.2281 | **$0.0433** | **-81.0%** |

### Tiered Routing Breakdown (Deterministic Offline Harness)
- **Tier-1 Light Only**: 26 / 50 resumes
- **Tier-2 Frontier Escalated (Score >= 65 or Contested)**: 24 / 50 resumes

---

## Live Cloud LLM Comparison (10-Resume Stratified Sample, `LLM_MOCK_MODE=false`)

- **Models**: Tier-1 `gemini-3.5-flash-lite` · Tier-2 `gemini-3-flash-preview` · Fallback `Qwen/Qwen2.5-7B-Instruct`
- **Stratified Sample**: 3 S-tier golden, 4 mid-tier (A/B), 3 inflated CRUD negatives
- **RAG Retrieval Mode**: In-memory benchmark lexical rerank (PostgreSQL offline)

| Metric | Live Serial Baseline (Tier-1 Single Prompt) | Live HirePilot Full (Hybrid RAG + LangGraph + Tiered Routing) | Delta |
| :--- | :---: | :---: | :---: |
| **Top-3 Golden Recall** | 66.7% (2/3) | **66.7% (2/3)** | **+0.0 pp** |
| **Unsupported Hallucination Rate** | 0.0% (0/25) | **0.0% (0/33)** | **+0.0 pp** |
| **Inflated Negatives in Top-3** | 0 / 3 | **0 / 3** (Flagged: 3/3) | **Guardrails Active** |
| **Mean Score on Inflated Negatives** | 0.0 | **0.0** | **+0.0 pts** |
| **Wall-Clock Latency (10 Resumes)** | 12.49s | **50.65s** | **+305.6%** |
| **Total Tokens** | 6,016 | **30,355** | — |
| **Estimated Cost (USD)** | $0.00166 | **$0.02713** | — |
| **Degraded Fallback Calls** | 0 | **0** | — |

### Live Tiered Routing Breakdown
- **Tier-1 Light Only**: 6 / 10
- **Tier-2 Frontier Escalated**: 2 / 10
- **Fallback Provider Used**: 2 / 10
