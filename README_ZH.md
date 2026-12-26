# HirePilot — 基于 LangGraph 的全栈技术简历多 Agent 评估与防灌水平台

[![HirePilot CI](https://github.com/pingwenchao/HirePilot/actions/workflows/ci.yml/badge.svg)](https://github.com/pingwenchao/HirePilot/actions/workflows/ci.yml)

**简体中文** | [English](README.md)

> 面向高吞吐异步场景的技术简历批量评估系统，集成了 **LangGraph 四节点多 Agent 状态机编排**、**代码级混合检索 RAG（BM25 + `pgvector` HNSW + RRF + 交叉编码重排）**、**Redis Streams（`XREADGROUP` / `XAUTOCLAIM` / 死信队列 DLQ）零任务丢失队列**、**IP 绑定抗 DNS 重绑定 SSRF 防护的 GitHub MCP 核验器**、**滑动窗口分级熔断路由器**、**pgvector 人工校准记忆** 与 **中英双语 (`EN / 中文`) 前端控制台**。

---

## 系统架构总览

```mermaid
flowchart LR
    UI["Next.js 15 双语前端 (EN / 中文)\n批量上传 · SSE 实时流 · 雷达对比 · 校准抽屉"] -->|"POST /api/v1/batches\nGET /api/v1/batches/{id}/events"| API["FastAPI 网关"]
    API -->|"SHA-256 查询"| RCache["Redis L1 解析缓存\nparse:v2:{owner_id}:{sha256}\nparse:v2:ws:{workspace_id}:{sha256}"]
    API -->|"XADD 投递任务"| RStream["Redis Streams\n消费组 · PEL · 死信队列 DLQ"]
    API -->|"持久化元数据与校准记忆"| PG["PostgreSQL 16\npgvector(1024) HNSW + tsvector GIN"]

    RStream -->|"XREADGROUP / XAUTOCLAIM\nasyncio.Semaphore(5)"| Worker["异步 Worker 协程池"]
    Worker --> Graph

    subgraph Graph["LangGraph 四节点多 Agent 状态机"]
        direction TB
        P["1. Planner\n单飞锁 + 批次缓存 JD 评分准则"] --> A["2. Analyzer\nTier-1 轻量模型 + 混合 RAG + 校准记忆"]
        A --> V["3. Verifier (Tool Use)\nSSRF 加固 GitHub MCP 核验"]
        V --> R["4. Reflector (Critic)\nTier-2 升级裁决 · 逐字证据链核验"]
        R -->|"无依据 / 灌水嫌疑 (loop < 2)"| A
    end

    A <-->|"BM25 + pgvector RRF(k=60) + 重排"| PG
    V -->|"域名白名单 + IP 绑定防重绑定"| MCP["SSRF 加固 GitHub 核验器\n(github_server.py · FastMCP 服务 + 共享核心)"]
    Graph -->|"Tier-1 / Tier-2 + 40% 错误率熔断器"| Router["分级大模型路由器\n主模型 -> 备选提供商 (OpenAI 兼容)"]
    Worker -->|"Redis Pub/Sub -> SSE"| UI
    Worker -->|"阶段检查点与最终报告"| PG
```

---

## 核心工程亮点

- **零任务丢失异步调度链路（`Redis Streams`）**：消费组 + `asyncio.Semaphore(5)` 持续调度（无批次队头阻塞），定期 `XAUTOCLAIM` 接管配合 Redis 任务租约锁、心跳续期与 Lua 原子释放，搭配孤儿 `PENDING` 定时补偿扫描、阶段级数据库检查点续跑（`PARSING` / `ANALYZING` / `VERIFYING`）、幂等 `SUM(resume_tasks.estimated_cost)` 聚合与 `SELECT ... FOR UPDATE` 批次统计，失败 3 次入死信队列（`hirepilot:dlq`）并支持 `POST /api/v1/batches/{id}/retry-failed` 重投。
- **SHA-256 内容哈希 L1 解析缓存**：同一个人空间或工作组内重复上传相同简历时直接复用缓存的章节解析结果（`parse:v2:{owner_id}:{sha256}` / `parse:v2:ws:{workspace_id}:{sha256}`），跳过冗余 PDF 解析，显著节省耗时与 Token。
- **代码级混合检索 RAG（`PostgreSQL 16`）**：中英文分节 PDF 解析（`pdfplumber` + `pypdf` 结合 `asyncio.to_thread`，保留内联 `Skills:` 行与中文带后缀标题不漏切）+ OR 关键词 `tsvector` GIN BM25 + `pgvector(1024)` HNSW 余弦检索，经 **倒数排序融合 (`RRF, k=60`)** 与 **交叉编码器重排 (`BAAI/bge-reranker-v2-m3`)**；云端 Embedding 写入失败立即抛错返回 HTTP 503（严禁伪向量污染索引），查询路径异常则自动降级为纯 BM25 检索，且基准导入支持 SHA-256 幂等去重。
- **LangGraph 四节点多 Agent 编排**：
  - `Planner`：通过 `asyncio.Lock` + Redis 锁 + SQL 条件更新实现单飞锁（Single-Flight），保证每批次仅生成一次 JD 权重与红线规则（`screening_batches.rubric_json`）。
  - `Analyzer`：结合混合 RAG 基准切片、最低余弦相似度过滤后的 `calibration_memory`（`>= 0.30`）、`<resume_text>` 提示词注入隔离定界符以及确定性反灌水特征并集完成打分。
  - `Verifier`：底层共享的 SSRF 防护 GitHub 核验引擎既通过官方 Python `FastMCP` 协议（`github_server.py`：`inspect_github_profile`、`inspect_github_repo`）暴露给外部 MCP 客户端，也供内部 Worker 进程内高效直调；严格限定 HTTPS 与 `github.com`/`api.github.com` 白名单，拦截私有网段、回环、链路本地、RFC 6598 CGNAT（`100.64.0.0/10`）及 IPv4 映射 IPv6，并通过自定义 Transport 将 TCP 连接绑定至已校验公网 IP（保留 TLS SNI/`Host`）彻底封堵 DNS 重绑定 TOCTOU，禁用重定向、拦截 `..` 路径穿越、5 秒超时与 1MB 响应上限。
  - `Reflector`：将高分（`>= 65`）或存疑简历自动升级至 Tier-2 旗舰模型裁决，程序化逐字核对证据引用原文（`verified_in_resume: true/false`），在云端大模型漏报时强制执行确定性反灌水上限，确定性兜底时显式透传 `degraded: true` 标记，并将反思回环上限锁定为 `loop_count <= 2`。
- **分级路由与滑动窗口单探针熔断器**：支持 OpenAI 兼容协议接入（`Tier-1` 轻量 / `Tier-2` 旗舰 / 备选提供商含硅基流动 SiliconFlow 与本地 Ollama），按 `(tier, base_url)` 彻底隔离熔断器，错误率 `>= 40%` 触发 60 秒冷却，并采用单探针 `HALF_OPEN` 互斥门控防止惊群效应。
- **多租户隔离、团队工作组（三档 RBAC）、免费额度与 BYOK 无限解锁**：零三方依赖 `scrypt` 密码哈希 + HS256 JWT + 短时资源作用域 Token（用于 `SSE` 与内嵌 PDF 预览），支持 **1 键创建独立游客沙盒**及随时绑定邮箱**无损转正**；全链路校验 `owner_id` 与 `X-Workspace-ID` 防越权（IDOR），Redis L1 缓存按个人/工作组双轨隔离（`parse:v2:{owner_id}:{sha256}` / `parse:v2:ws:{workspace_id}:{sha256}`）；提供防删库绕过的累计**免费体验额度**（游客 8 份简历 / 5 次 AI 追问对比 / 3 批次；注册用户 20 份简历 / 15 次 AI 追问对比 / 10 批次）；支持完整**团队工作组**（`owner` / `member` / `viewer` 三档权限、可配置权限与上限的 `/join/[code]` 邀请链接、候选人抽屉协作评审批注、遵循 `工作组 BYOK > 个人 BYOK > 平台免费额度` 的**团队共享 BYOK**，注册用户免费可建 `3` 个工作组、绑定 BYOK 扩容至 `20` 个，游客需先转正），以及 **JD 模板库**、有效期可控/可撤销的**只读分享链接（`/share/[token]`）**和静态加密 **BYOK 自带模型 API Key**（内置 OpenAI / Gemini / 硅基流动 / DeepSeek / OpenRouter 预设、防 SSRF 地址校验及 `/byok/test` 在线连通测试），绑定后立即解锁**无限简历与 AI 调用**并扩容至 **200 批次 / 单批 50 份**。
- **Calibration Memory（`pgvector` HNSW 人工校准记忆）**：面试官调整候选人分数与原因（`POST /api/v1/tasks/{id}/feedback`）时会保留 `ai_original_score`，并将规则按 `owner_id` 隔离写入 `calibration_memory`，在后续同类岗位评估中按相似度（`>= 0.30`）自动召回注入。
- **中英双语前端控制台（`EN / 中文` 实时切换）**：Next.js 15 前端内置轻量化 `LanguageProvider`（支持导航栏一键切换、示例 JD 智能联动以及 `localStorage` + 浏览器语言自动记忆）。
- **准商业级安全与高可用加固**：生产环境启动强校验 `AUTH_SECRET_KEY`（>= 32 字符）及可选独立 `BYOK_ENCRYPTION_KEY`（配置时 >= 32 字符；`enc2$` 向下兼容 `enc1$`）、支持 `token_version` 全端吊销会话（`POST /api/v1/auth/logout-all`）、基于 `TRUSTED_PROXY_CIDRS` 的 Lua 原子限流、BYOK 运行时 IP 固定防 SSRF 且严禁降级串用平台密钥、中文 `pg_trgm` + `tsvector` 混合召回、纯 SQL `/system/metrics` 聚合、只读分享链接严格脱敏（剥离原始简历与页眉 PII）、SSE 指数退避自动重连、防主题闪烁初始化脚本及前后端安全响应头。

## v5.x 全流程招聘闭环与企业级能力

- **同源后端代理（`#9`）**：Next.js `/api/backend/:path*` 重写代理动态 DNS 后端（`*.sslip.io`、`*.nip.io`、`*.trycloudflare.com`），避免企业防火墙拦截。
- **结构化面试评估卡与面后校准闭环（`#10`）**：一键生成基于 AI Copilot 题库的可分享 `/interview/[token]` 评估卡链接，支持面试官 1–5 分评分与录用结论，自动沉淀 `CalibrationMemory` 校准草稿，并在 `/analytics` 展示 **AI S/A 命中率**。
- **自然语言语义人才搜索与跨批次复用（`#11`）**：基于 `pgvector` HNSW `summary_embedding` 与 `tsvector` 的混合 RRF 搜索，支持跨岗位评估历史回溯（`/candidates`）及免重解析复用 `POST /api/v1/batches/from-talent-pool`（`NewBatchDrawer` 内置人才库自动召回）。
- **反灌水 2.0 与匿名盲评模式（`#12`）**：GitHub 提交归属比例采样（`/commits?per_page=20`）、单日批量倾倒检测与仓库工程卫生度评估（`Tests | CI | Docker | README`）；支持批次级**盲评模式**、PII 脱敏（`pii_redactor.py`）、`Candidate #01` 掩码、盲评期间拦截原件 PDF 及 Owner 专属揭盲。
- **AI 候选人沟通助手与高管招聘简报（`#13`）**：`CandidateDrawer` 内置仅锚定已核验证据的 Tier-1 轻量话术生成（`invite` / `follow_up` / `reject` × `email` / `recruiter_chat` / `wechat`，中英双语），`/batches/[id]` 新增一键生成可粘贴至飞书/钉钉/Slack/邮件的 Markdown **高管招聘简报**弹窗。
- **在线评测实验台与模型/权重 A/B Arena（`#14`）**：通过 Redis Streams 异步运行精标黄金集 A/B 实验（分层路由 vs 旗舰、记忆开关、权重 A/B），在 `/analytics` 的 **Eval Lab** 标签页可视化 Spearman ρ、反灌水召回率、原文核验率、成本节省比与 P95 延迟差值。
- **企业自动化：SSRF 加固 Webhook、JD Linter 与审计日志（`#15`）**：加密存储工作区 Webhook（飞书 / 钉钉 / 企微 / Slack / 通用 JSON）并启用 DNS 固定级 HTTPS SSRF 防护，Worker 异步触发 `batch_completed` 与 `s_tier_candidate_found` 通知；`NewBatchDrawer` 内置一键 **JD 体检**；`WorkspaceModal` 提供不可变、可分页筛选的 `audit_logs` 审计日志。

---

## 评测基准与实测表现

### 1. 50 份简历确定性离线回归基准（`LLM_MOCK_MODE=true`）

> **方法说明**：本 50 份基准为面向真实 PostgreSQL 16 `pgvector` HNSW + GIN 索引的 **确定性离线回归基准（Offline Deterministic Harness）**，用于在不引入云端 API 波动与计费方差的前提下稳定回归对比召回率、防幻觉护栏与分级路由的 Token/成本收益。

由 [`eval/generate_dataset.py`](eval/generate_dataset.py) 生成 50 份合成脱敏技术 PDF 简历（含 10 份 S 级黄金简历与 8 份刻意灌水 CRUD/教程套壳负样本），与基准库 `benchmark_chunks` 严格零重叠（无数据泄漏），通过 [`eval/run_eval.py`](eval/run_eval.py) 实测：

| 指标 | 基线（串行单模型仿真） | HirePilot 完整版（异步 + 混合 RAG + LangGraph + 分级路由） | 提升幅度 |
| :--- | :---: | :---: | :---: |
| **Top-10 黄金样本召回率** | 100.0% (10/10) | **100.0% (10/10)** | **稳定 100%** |
| **无原文依据幻觉打分率** | 30.0% | **0.0%** | **-30.0 个百分点** |
| **灌水 CRUD 样本进入 Top-10 数量** | 0 / 8 | **0 / 8（全量告警：8/8）** | **100% 拦截** |
| **50 份简历批处理耗时** | 3.74s | **1.76s** | **耗时降低 52.9%** |
| **总 Token 消耗（50 份）** | 107,500 | **49,489** | **节省 54.0%** |
| **估算批次成本（USD）** | $0.2281 | **$0.0433** | **降低 81.0%** |

- **分级路由分流**：26 / 50 份简历仅经 **Tier-1 轻量模型** 完成裁决；24 / 50 份高分或存疑简历自动升级至 **Tier-2 旗舰模型** 复审。

### 2. 真实云端大模型对比验证（`LLM_MOCK_MODE=false`，10 份分层抽样）

使用真实 Google AI Studio（`gemini-3.5-flash-lite` / `gemini-3-flash-preview`）+ 硅基流动 SiliconFlow 备选路由（`Qwen/Qwen2.5-7B-Instruct`）运行 `uv run python ../eval/run_eval.py --live --sample 10`（3 份 S 级黄金 + 4 份 A/B 中档 + 3 份灌水 CRUD 负样本）：

> **检索模式说明**：该次本地实测运行期间 PostgreSQL 处于离线状态，因此基准检索走内存词法重排（完整 PostgreSQL 16 `pgvector` HNSW + `tsvector` GIN 混合 RAG 链路已在上方 50 份离线基准及 CI 真容器集成测试中端到端验证）。

| 指标 | 云端串行基线（Tier-1 单次 Prompt） | 云端 HirePilot 完整版（混合 RAG + LangGraph + 分级路由） | 备注 |
| :--- | :---: | :---: | :--- |
| **Top-3 黄金样本召回率** | 66.7% (2/3) | **66.7% (2/3)** | 真实云端 API 实测评分 |
| **无原文依据幻觉打分率** | 0.0% (0/25) | **0.0% (0/33)** | 33 条引用均通过原文逐字核验 |
| **灌水样本进入 Top-3 数量** | 0 / 3 | **0 / 3（全量告警：3/3）** | 反灌水确定性护栏生效 |
| **10 份简历端到端耗时** | 12.49s | **50.65s** | 多 Agent 反思回路 + 429 自动容灾切换 |
| **本地规则降级兜底次数** | 0 | **0** | 6 次 Tier-1 · 2 次 Tier-2 · 2 次 SiliconFlow 备选切换 |

- 完整评测报告见：[`eval/EVAL_REPORT.md`](eval/EVAL_REPORT.md)。

---

## 实时 UI 界面展示（支持 EN / 中文 与 浅色/深色主题切换）

### 1. 批量上传、一键体验与 SSE 实时执行进度控制台（`/`）
支持 `.pdf` / `.docx` / `.txt` / `.md` 批量上传与纯文本粘贴、4 套岗位 JD 模板、SHA-256 L1 缓存命中检测、**一键体验 4 份示例评估**，以及基于 Redis Pub/Sub → SSE 的节点级实时状态流（`PARSING → ANALYZING → VERIFYING → REFLECTING → SUCCEEDED`）。

![HirePilot Batch Upload & Live SSE Console](docs/screenshots/01_sse_batch_console.png)

### 2. 候选人排行榜、Planner 评分准则与能力雷达图（`/batches/[id]`）
展示 `S`/`A`/`B`/`C` 梯队徽章与推荐结论、可折叠 Planner 权重与红线准则、搜索/筛选/排序工具栏、防公式注入 CSV 导出、分层路由占比与 Recharts 多候选人雷达对比图。

![HirePilot Leaderboard & Recharts Radar Comparison](docs/screenshots/02_leaderboard_radar.png)

### 3. 证据链原文高亮、GitHub MCP、面试追问 Copilot 与知识库中心（`/knowledge`）
左右分栏对比简历全文/分节结构，支持点击证据引用自动定位高亮原文、可读化 GitHub MCP 核验报告、交互式 AI 面试追问 Copilot、Markdown 简报复制/下载，并在 `/knowledge` 页面集中管理 RAG 基准切片与校准记忆。

![HirePilot Deep-Dive Evidence & Calibration Memory Drawer](docs/screenshots/03_evidence_drawer.png)

---

## 快速开始

### 1. Docker Compose 一键启动全栈

```bash
cp .env.example .env
# 可选：在 .env 填入免费的 Google AI Studio 与硅基流动 API Key，并设 LLM_MOCK_MODE=false
# （若仅体验零成本离线演示，保持 LLM_MOCK_MODE=true 即可）
docker compose up --build
```

- 前端控制台：`http://localhost:3000`（右上角支持 **EN / 中文** 实时切换）
- FastAPI Swagger 接口文档：`http://localhost:8000/docs`
- 健康检查（Postgres + pgvector + Redis）：`http://localhost:8000/health`

### 2. 本地开发与自动化测试

```bash
# 1. 启动 PostgreSQL 16 (pgvector) 与 Redis 7
docker compose up -d --wait postgres redis

# 2. 安装后端依赖（Python 3.12 / uv）并执行数据库迁移
cd backend
uv sync --no-install-project
uv run alembic upgrade head

# 3. 运行全套 PyTest 测试（183 项单元、安全、多租户、工作组 RBAC、评测实验台、企业自动化及 PostgreSQL/Redis 真容器集成测试）
uv run pytest -v

# 4. 在独立终端启动 FastAPI 网关与异步 Worker
uv run uvicorn app.main:app --reload --port 8000
uv run python -m app.worker

# 5. 启动 Next.js 15 前端（支持 EN / 中文 切换）
cd ../frontend
npm install
npm run dev
```

### 3. 复现评测基准

```bash
cd backend
uv run python ../eval/generate_dataset.py
# 50 份确定性离线回归基准 (LLM_MOCK_MODE=true)
uv run python ../eval/run_eval.py
# 可选：10 份真实云端 LLM 对比测试（需在 .env 配置 API Key）
uv run python ../eval/run_eval.py --live --sample 10
```

---

## 仓库目录结构

```text
HirePilot/
├── README.md                     # English documentation
├── README_ZH.md                  # 简体中文说明文档
├── docker-compose.yml            # PostgreSQL 16 (pgvector), Redis 7, Backend, Worker, Frontend
├── .env.example                  # 免费层级 Google AI Studio + 硅基流动 (+ Ollama) 配置模板
├── backend/
│   ├── alembic/                  # 异步 Alembic 数据库迁移（0001..0013：用户与会话吊销版本、模板、分享链接、多租户隔离、额度/计费快照、团队工作组、中文 trigram 与复合索引、工作组资产保留触发器、面试评估卡、摘要向量、匿名盲评、评测实验、Webhook 与审计日志）
│   ├── app/
│   │   ├── auth/                 # 零依赖 scrypt + HS256 JWT、资源作用域 Token、BYOK SHA-256 CTR + HMAC-SHA256 加密、工作组 RBAC 与 Redis IP 限流
│   │   ├── api/                  # auth、workspaces (+ 邀请/加入/团队 BYOK/Webhook/审计日志)、batches (+ demo/compare/bulk-stage/from-talent-pool/reveal-identities/executive-brief/lint-jd)、tasks (+ file/rerun/copilot/draft-message/comments)、candidates、scorecards、evals、templates、shares、benchmarks 与 memory
│   │   ├── agent/                # LangGraph 四节点状态机与租户隔离 pgvector 校准记忆
│   │   ├── mcp_tools/            # FastMCP GitHub 核验器（提交归属与工程卫生度）与 IP 绑定级 SSRF 防护
│   │   ├── queue/                # Redis Streams、消费组、XAUTOCLAIM、DLQ、eval_run 分发与租户隔离 L1 解析缓存
│   │   ├── rag/                  # 中英分节 PDF/DOCX 解析、bge-m3 向量化、RRF 混合检索与重排
│   │   ├── router/               # 分级大模型路由（支持 BYOK 覆盖）+ 滑动窗口单探针熔断器
│   │   ├── services/             # langgraph_processor、pii_redactor、eval_harness、webhooks、audit 与 storage
│   │   └── worker.py             # 独立异步 Redis Streams 消费进程（简历评估、评测实验与异步 Webhook）
│   └── tests/                    # 183 项 PyTest 单元、认证/IDOR 安全、工作组 RBAC、评测实验台、企业自动化与真容器集成测试
├── frontend/                     # Next.js 15 + TypeScript + Tailwind + Recharts 控制台（/、/batches/[id]、/candidates、/knowledge、/analytics、/interview/[token]、/share/[token]、/join/[code]）
└── eval/                         # 50 份合成脱敏 PDF 简历与自动化评测脚本
```
