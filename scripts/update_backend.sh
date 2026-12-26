#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# HirePilot One-Click Backend Audit, Backup & Safe Update Script
# Usage: bash scripts/update_backend.sh
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

FRONTEND_ORIGIN="https://hire-pilot-coral.vercel.app"
PUBLIC_BACKEND_URL="https://35-206-226-24.sslip.io"
BACKUP_DIR="${HOME}/hirepilot-backups"
ERRORS=0
WARNINGS=0

info() { printf "\n\033[1;34m[INFO]\033[0m %s\n" "$1"; }
ok()   { printf "\033[1;32m  ✓\033[0m %s\n" "$1"; }
warn() { printf "\033[1;33m  !\033[0m %s\n" "$1"; WARNINGS=$((WARNINGS + 1)); }
err()  { printf "\033[1;31m  ✗\033[0m %s\n" "$1"; ERRORS=$((ERRORS + 1)); }

get_env_val() {
  local key="$1"
  local file=".env"
  local line
  line="$(grep -E "^[[:space:]]*${key}=" "${file}" | tail -n 1 || true)"
  if [[ -z "${line}" ]]; then
    printf ""
    return
  fi
  local val="${line#*=}"
  val="${val%$'\r'}"
  # Strip matching outer single or double quotes
  if [[ "${val}" == \"*\" && "${val}" == *\" ]]; then
    val="${val#\"}"
    val="${val%\"}"
  elif [[ "${val}" == \'*\' && "${val}" == *\' ]]; then
    val="${val#\'}"
    val="${val%\'}"
  fi
  printf "%s" "${val}"
}

# ------------------------------------------------------------------------------
# Step 1: Audit .env (never echoes secret values)
# ------------------------------------------------------------------------------
info "Step 1/7 — 审查 .env 配置（不输出密钥明文）"
if [[ ! -f ".env" ]]; then
  err "未找到 ${REPO_ROOT}/.env 文件，请先从 .env.example 复制并配置。"
  exit 1
fi
ok "已找到 .env"

APP_ENV="$(get_env_val APP_ENV)"
APP_ENV="${APP_ENV:-development}"
AUTH_SECRET_KEY="$(get_env_val AUTH_SECRET_KEY)"
BYOK_ENCRYPTION_KEY="$(get_env_val BYOK_ENCRYPTION_KEY)"
CORS_ORIGINS="$(get_env_val CORS_ORIGINS)"
LLM_MOCK_MODE="$(get_env_val LLM_MOCK_MODE)"
LLM_MOCK_MODE="${LLM_MOCK_MODE:-true}"
TIER1_API_KEY="$(get_env_val TIER1_API_KEY)"
TIER2_API_KEY="$(get_env_val TIER2_API_KEY)"
EMBEDDING_API_KEY="$(get_env_val EMBEDDING_API_KEY)"
POSTGRES_USER="$(get_env_val POSTGRES_USER)"
POSTGRES_USER="${POSTGRES_USER:-hirepilot}"
POSTGRES_DB="$(get_env_val POSTGRES_DB)"
POSTGRES_DB="${POSTGRES_DB:-hirepilot}"
POSTGRES_PASSWORD="$(get_env_val POSTGRES_PASSWORD)"
WORKER_CONCURRENCY="$(get_env_val WORKER_CONCURRENCY)"

ok "APP_ENV=${APP_ENV} | LLM_MOCK_MODE=${LLM_MOCK_MODE} | WORKER_CONCURRENCY=${WORKER_CONCURRENCY:-default}"

if [[ "${APP_ENV,,}" == "production" ]]; then
  if [[ ${#AUTH_SECRET_KEY} -lt 32 ]]; then
    err "生产模式下 AUTH_SECRET_KEY 长度必须 >= 32（当前 ${#AUTH_SECRET_KEY}）"
  else
    ok "AUTH_SECRET_KEY 长度合格（${#AUTH_SECRET_KEY} 字符）"
  fi
  if [[ "${POSTGRES_PASSWORD}" == "hirepilot_dev_pass" || -z "${POSTGRES_PASSWORD}" ]]; then
    warn "生产模式下 POSTGRES_PASSWORD 仍为默认值或未设置，建议更换强密码。"
  else
    ok "POSTGRES_PASSWORD 已自定义"
  fi
else
  if [[ ${#AUTH_SECRET_KEY} -lt 32 ]]; then
    warn "AUTH_SECRET_KEY 未配置或不足 32 位（仅开发环境允许）。"
  else
    ok "AUTH_SECRET_KEY 长度合格（${#AUTH_SECRET_KEY} 字符）"
  fi
fi

if [[ -n "${BYOK_ENCRYPTION_KEY}" ]]; then
  if [[ ${#BYOK_ENCRYPTION_KEY} -lt 32 ]]; then
    err "BYOK_ENCRYPTION_KEY 已配置但长度不足 32（当前 ${#BYOK_ENCRYPTION_KEY}）"
  else
    ok "BYOK_ENCRYPTION_KEY 长度合格（${#BYOK_ENCRYPTION_KEY} 字符）"
  fi
else
  warn "BYOK_ENCRYPTION_KEY 未单独设置，将从 AUTH_SECRET_KEY 派生。"
fi

if [[ "${CORS_ORIGINS}" == *"${FRONTEND_ORIGIN}"* || "${CORS_ORIGINS}" == "*" ]]; then
  ok "CORS_ORIGINS 已允许 ${FRONTEND_ORIGIN}"
else
  warn "CORS_ORIGINS 未包含 ${FRONTEND_ORIGIN}（当前：${CORS_ORIGINS:-未设置}）"
fi

if [[ "${LLM_MOCK_MODE,,}" == "false" ]]; then
  for kname in TIER1_API_KEY TIER2_API_KEY EMBEDDING_API_KEY; do
    kval="$(get_env_val "${kname}")"
    if [[ -z "${kval}" || "${kval}" == your_* ]]; then
      err "LLM_MOCK_MODE=false，但 ${kname} 为空或仍为占位值！"
    else
      ok "${kname} 已配置（长度 ${#kval}）"
    fi
  done
else
  ok "当前为 Mock 演示模式（LLM_MOCK_MODE=true），跳过外部 LLM Key 强校验。"
fi

if [[ ${ERRORS} -gt 0 ]]; then
  printf "\n\033[1;31m[ABORT]\033[0m .env 存在 %d 个致命配置错误，请修复后重试。\n" "${ERRORS}"
  exit 1
fi

# ------------------------------------------------------------------------------
# Step 2: Auto-detect active Docker Compose file(s) & validate syntax
# ------------------------------------------------------------------------------
info "Step 2/7 — 检测当前生效的 Docker Compose 配置并校验语法"
COMPOSE_ARGS=()
CONFIG_FILES=""
if docker inspect hirepilot-backend >/dev/null 2>&1; then
  CONFIG_FILES="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.config_files" }}' hirepilot-backend 2>/dev/null || true)"
fi

if [[ -n "${CONFIG_FILES}" ]]; then
  IFS=',' read -r -a FILE_ARR <<< "${CONFIG_FILES}"
  for f in "${FILE_ARR[@]}"; do
    f="$(printf "%s" "${f}" | xargs)"
    if [[ -f "${f}" ]]; then
      COMPOSE_ARGS+=(-f "${f}")
    fi
  done
fi

if [[ ${#COMPOSE_ARGS[@]} -eq 0 ]]; then
  MEM_MB=0
  if [[ -r /proc/meminfo ]]; then
    MEM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo || echo 0)"
    MEM_MB=$((MEM_KB / 1024))
  fi
  if [[ "${MEM_MB}" -gt 0 && "${MEM_MB}" -lt 1800 && -f "docker-compose.e2-micro.yml" ]]; then
    COMPOSE_ARGS=(-f "docker-compose.e2-micro.yml")
    ok "根据内存（${MEM_MB} MB）自动选择 docker-compose.e2-micro.yml"
  else
    COMPOSE_ARGS=(-f "docker-compose.yml")
    ok "自动选择 docker-compose.yml"
  fi
else
  ok "沿用运行中容器的 Compose 配置：${COMPOSE_ARGS[*]}"
fi

docker compose "${COMPOSE_ARGS[@]}" config -q
ok "Docker Compose 语法校验通过"

# ------------------------------------------------------------------------------
# Step 3: Pull latest origin/main (fail cleanly if working tree is dirty)
# ------------------------------------------------------------------------------
info "Step 3/7 — 检查 Git 状态并拉取最新 origin/main"
DIRTY="$(git status --porcelain || true)"
if [[ -n "${DIRTY}" ]]; then
  err "工作区存在未提交改动，已中止拉取以免覆盖线上修改："
  printf "%s\n" "${DIRTY}"
  printf "提示：请先执行 git stash 或 git diff 检查后再重新运行。\n"
  exit 1
fi

git fetch origin main
git pull --ff-only origin main
ok "当前代码版本：$(git log -1 --oneline)"

# ------------------------------------------------------------------------------
# Step 4: Backup PostgreSQL (keep latest 5 backups)
# ------------------------------------------------------------------------------
info "Step 4/7 — 备份 PostgreSQL 数据库"
if docker ps --format '{{.Names}}' | grep -qx "hirepilot-postgres"; then
  mkdir -p "${BACKUP_DIR}"
  TS="$(date +%Y%m%d_%H%M%S)"
  BACKUP_FILE="${BACKUP_DIR}/hirepilot_${TS}.sql.gz"
  docker exec hirepilot-postgres pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" | gzip > "${BACKUP_FILE}"
  ok "备份完成：${BACKUP_FILE}（$(du -h "${BACKUP_FILE}" | cut -f1)）"
  # Retain only the 5 newest backups
  mapfile -t OLD_BACKUPS < <(ls -1t "${BACKUP_DIR}"/hirepilot_*.sql.gz 2>/dev/null | tail -n +6 || true)
  if [[ ${#OLD_BACKUPS[@]} -gt 0 ]]; then
    rm -f "${OLD_BACKUPS[@]}"
    ok "已清理 ${#OLD_BACKUPS[@]} 个旧备份（保留最近 5 份）"
  fi
else
  warn "hirepilot-postgres 当前未运行，跳过备份。"
fi

# ------------------------------------------------------------------------------
# Step 5: Ensure postgres & redis are running, rebuild backend & worker only
# ------------------------------------------------------------------------------
info "Step 5/7 — 启动依赖并重建更新 backend + worker"
docker compose "${COMPOSE_ARGS[@]}" up -d postgres redis
docker compose "${COMPOSE_ARGS[@]}" up -d --build --no-deps backend worker
ok "backend 与 worker 镜像构建并已重启"

# ------------------------------------------------------------------------------
# Step 6: Wait up to 90s for healthy status on backend & worker
# ------------------------------------------------------------------------------
info "Step 6/7 — 等待 backend 与 worker 健康检查通过（最长 90s）"
check_healthy() {
  local name="$1"
  local st
  st="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${name}" 2>/dev/null || echo "missing")"
  [[ "${st}" == "healthy" ]]
}

BACKEND_OK=0
WORKER_OK=0
for i in $(seq 1 18); do
  if check_healthy hirepilot-backend; then BACKEND_OK=1; else BACKEND_OK=0; fi
  if check_healthy hirepilot-worker; then WORKER_OK=1; else WORKER_OK=0; fi
  if [[ ${BACKEND_OK} -eq 1 && ${WORKER_OK} -eq 1 ]]; then
    break
  fi
  sleep 5
done

if [[ ${BACKEND_OK} -ne 1 ]]; then
  err "hirepilot-backend 未在 90s 内变为 healthy，最近 40 行日志："
  docker logs --tail=40 hirepilot-backend || true
  exit 1
fi
ok "hirepilot-backend 状态 healthy"

if [[ ${WORKER_OK} -ne 1 ]]; then
  err "hirepilot-worker 未在 90s 内变为 healthy，最近 40 行日志："
  docker logs --tail=40 hirepilot-worker || true
  exit 1
fi
ok "hirepilot-worker 状态 healthy"

# ------------------------------------------------------------------------------
# Step 7: Post-deploy verification
# ------------------------------------------------------------------------------
info "Step 7/7 — 部署后全面验收检查"

ALEMBIC_CURRENT="$(docker exec hirepilot-backend alembic current 2>/dev/null | tr -d '\r' | grep -oE '^[0-9a-zA-Z_]+' | head -n 1 || true)"
ALEMBIC_HEAD="$(docker exec hirepilot-backend alembic heads 2>/dev/null | tr -d '\r' | grep -oE '^[0-9a-zA-Z_]+' | head -n 1 || true)"
if [[ -n "${ALEMBIC_CURRENT}" && "${ALEMBIC_CURRENT}" == "${ALEMBIC_HEAD}" ]]; then
  ok "数据库迁移已对齐最新 Head：${ALEMBIC_CURRENT}"
else
  err "数据库迁移未对齐（current=${ALEMBIC_CURRENT:-unknown}, head=${ALEMBIC_HEAD:-unknown}）"
fi

HEALTH_BODY="$(curl -fsS --max-time 8 http://127.0.0.1:8000/health || true)"
if [[ -n "${HEALTH_BODY}" && "${HEALTH_BODY}" == *'"status":"ok"'* ]]; then
  ok "本机 /health 正常：${HEALTH_BODY}"
else
  err "本机 /health 异常：${HEALTH_BODY:-无响应}"
fi

CORS_HEADER="$(curl -fsSI --max-time 8 -H "Origin: ${FRONTEND_ORIGIN}" http://127.0.0.1:8000/health 2>/dev/null | grep -i '^access-control-allow-origin:' | tr -d '\r' || true)"
if [[ "${CORS_HEADER,,}" == *"${FRONTEND_ORIGIN}"* || "${CORS_HEADER}" == *"*"* ]]; then
  ok "CORS 响应头正常：${CORS_HEADER}"
else
  warn "未检测到匹配 ${FRONTEND_ORIGIN} 的 CORS 响应头（返回：${CORS_HEADER:-无}）"
fi

HB_AGE="$(docker exec hirepilot-backend /app/.venv/bin/python -c "
import os, time, redis
r = redis.from_url(os.environ['REDIS_URL'])
val = r.get('hirepilot:worker:heartbeat')
if val is None:
    print('MISSING')
else:
    print(f'{max(0.0, time.time() - float(val)):.1f}')
" 2>/dev/null | tr -d '\r' || echo "ERR")"
if [[ "${HB_AGE}" != "MISSING" && "${HB_AGE}" != "ERR" ]]; then
  ok "Redis Worker 心跳正常（距今 ${HB_AGE}s）"
else
  warn "Redis Worker 心跳读取异常（${HB_AGE}）"
fi

for svc in caddy nginx hirepilot-tunnel; do
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "${svc}" 2>/dev/null; then
    ok "反向代理/隧道服务 ${svc} 运行中"
  fi
done

if curl -fsS --max-time 8 "${PUBLIC_BACKEND_URL}/health" >/dev/null 2>&1; then
  ok "公网 HTTPS 探活成功：${PUBLIC_BACKEND_URL}/health"
else
  warn "公网地址 ${PUBLIC_BACKEND_URL}/health 暂未连通（若域名已更换或本机无公网回环，请忽略）"
fi

printf "\n--- 容器状态 ---\n"
docker compose "${COMPOSE_ARGS[@]}" ps
printf "\n--- 资源占用 ---\n"
docker stats --no-stream hirepilot-postgres hirepilot-redis hirepilot-backend hirepilot-worker || true

printf "\n"
if [[ ${ERRORS} -gt 0 ]]; then
  printf "\033[1;31m[DONE WITH ERRORS]\033[0m 发现 %d 个错误、%d 个警告，请检查上方输出。\n" "${ERRORS}" "${WARNINGS}"
  exit 1
else
  printf "\033[1;32m[ALL CHECKS PASSED]\033[0m 后端更新与全面检查完成！（警告：%d）\n" "${WARNINGS}"
fi
