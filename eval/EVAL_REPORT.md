# HirePilot 50-Resume Evaluation Report

- **Dataset**: 50 synthetic anonymized technical PDF resumes (10 S-tier golden, 14 A-tier, 18 B-tier, 8 C-tier inflated/CRUD negative samples)
- **Data Leakage Prevention**: Non-overlapping benchmark corpus (`benchmarks_seed.json`) stored in PostgreSQL `pgvector` HNSW + `tsvector` GIN (`role_category=eval_agent_ffbd4fdb`)
- **Role Category Inferred**: `agent`

| Metric | Baseline (Serial Single-LLM) | HirePilot Full (Async + Hybrid RAG + LangGraph + Tiered Router) | Improvement |
| :--- | :---: | :---: | :---: |
| **Top-10 Golden Recall** | 100.0% (10/10) | **100.0% (10/10)** | **+0.0 pp** |
| **Unsupported Hallucination Rate** | 30.0% | **0.0%** | **-30.0 pp** |
| **Inflated CRUD Negatives in Top-10** | 0 / 8 | **0 / 8** (Flagged: 8/8) | **100% Blocked** |
| **50-Resume Batch Latency** | 3.74s | **1.76s** | **-52.9%** |
| **Total Tokens (50 Resumes)** | 107,500 | **49,489** | **-54.0%** |
| **Estimated Batch Cost (USD)** | $0.2281 | **$0.0433** | **-81.0%** |

### Tiered Routing Breakdown (HirePilot Full)
- **Tier-1 Light Only**: 26 / 50 resumes
- **Tier-2 Frontier Escalated (Score >= 65 or Contested)**: 24 / 50 resumes
