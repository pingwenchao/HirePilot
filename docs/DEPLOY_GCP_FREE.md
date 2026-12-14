# HirePilot — GCP Always Free (`e2-micro`) 严格 $0.00/月 部署指南

> 架构：**Vercel（免费托管 Next.js 15 前端） + Cloudflare Tunnel（免费 HTTPS 隧道） + GCP `e2-micro`（仅后端 Postgres + Redis + FastAPI + Worker，无外部 IPv4 + 免费 IPv6）**
>
> 配套低内存编排文件：[`../docker-compose.e2-micro.yml`](../docker-compose.e2-micro.yml)

---

## 核心原则（为什么这样最稳、且严格 $0/月）

1. **`e2-micro` 只有 1 GB 物理内存**：若在机器上直接运行 `next build` 会轻易吃光 1.5 GB 内存卡死；把前端放到 **Vercel 免费托管**，服务器只保留后端 4 个容器（`postgres` 限制 `256m`、`redis` 限制 `96m`、`backend` 限制 `256m`、`worker` 限制 `256m`）+ **2 GB Swap**，即可稳定常驻。
2. **安全隔离**：`docker-compose.e2-micro.yml` 中 `postgres` 和 `redis` 不对外映射宿主端口，`backend` 仅绑定 `127.0.0.1:8000:8000`，仅由本机 `cloudflared` 隧道转发对外提供 HTTPS。
3. **先建好、再关 IPv4**：Docker Hub 与 GitHub 许多下载节点依赖 IPv4，而你正处于 GCP 90 天免费试用期内（只会耗几分钱赠金，不扣银行卡）。因此**先用现有临时 IPv4 拉镜像、构建并跑通全部服务，最后再给子网开免费 IPv6 并关闭外部 IPv4**。

---

## 阶段一：趁临时 IPv4 还在，先部署后端栈（在 GCP 浏览器 SSH 内执行）

### 1. 创建 2 GB Swap 虚拟内存（防内存溢出）

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
sudo sysctl vm.swappiness=20
echo 'vm.swappiness=20' | sudo tee -a /etc/sysctl.conf
free -h
```

### 2. 安装 Docker Engine 与 Compose 插件（Debian / Ubuntu 通用）

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version && docker compose version
```

### 3. 拉取 HirePilot 并启动低内存后端栈

```bash
git clone https://github.com/pingwenchao/HirePilot.git
cd HirePilot
cp .env.example .env
```

编辑 `.env`（至少修改数据库密码、设置并发数与跨域白名单）：

```bash
nano .env
```

建议重点检查以下几项：
- `POSTGRES_PASSWORD=` 改为你自己的随机强密码（不要用默认 `hirepilot_dev_pass`）。
- `LLM_MOCK_MODE=true`（0 API 费用公开演示最稳；面试演示前可改为 `false` 并填入 Google AI Studio / 硅基流动 Key）。
- `WORKER_CONCURRENCY=3`（1 GB 小鸡建议控制在 3）。
- `CORS_ORIGINS=http://localhost:3000`（等阶段三拿到 Vercel 域名后再补入并用逗号分隔，例如 `http://localhost:3000,https://your-app.vercel.app`）。

构建并启动后端 4 个容器（`postgres` + `redis` + `backend` + `worker`）：

```bash
docker compose -f docker-compose.e2-micro.yml up -d --build
```

等待约 30 秒后验证健康检查与内存占用：

```bash
curl -s http://127.0.0.1:8000/health
docker stats --no-stream
```

看到 `"status":"ok"` 即表示 Postgres (`pgvector`)、Redis、FastAPI 与 Worker 全部就绪。

---

## 阶段二：安装 Cloudflare Tunnel（免费 HTTPS 隧道，免开放防火墙端口）

在 `free-vm` 的 SSH 终端安装官方 `cloudflared`：

```bash
# Debian / Ubuntu 安装最新 cloudflared
curl -L --output cloudflared.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
sudo dpkg -i cloudflared.deb
rm -f cloudflared.deb
cloudflared --version
```

接下来根据需求二选一：

### 方式 A：免域名快速临时链接（面试前演示最快、无需买域名）

> 说明：每次重启命令域名会变化，适合面试演示或临时测试。加上 `--edge-ip-version auto`（关掉 IPv4 后改为 `--edge-ip-version 6`）。

```bash
# 后台运行临时隧道，日志写入 ~/tunnel.log
nohup cloudflared tunnel --no-autoupdate --edge-ip-version auto --url http://127.0.0.1:8000 > ~/tunnel.log 2>&1 &
sleep 5
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' ~/tunnel.log | head -n 1
```

输出形如 `https://xxxx-xxxx.trycloudflare.com`，这就是你的后端公网 HTTPS 基地址。

### 方式 B：永久固定自定义域名（推荐长期在线）

1. 注册免费 Cloudflare 账号并托管一个域名（`Zero Trust -> Networks -> Tunnels -> Create a tunnel`），选择 `Cloudflared`。
2. 添加一条 **Public Hostname**：比如 `api.yourdomain.com`，Service Type 选 `HTTP`，URL 填 `127.0.0.1:8000`。
3. 按页面提示执行 `sudo cloudflared service install <你的TOKEN>`。
4. 为兼容后续纯 IPv6 环境，编辑 `/etc/systemd/system/cloudflared.service`，在 `ExecStart=` 命令行末尾加上 `--edge-ip-version 6`（关掉 IPv4 前可先用 `auto`，关掉后切为 `6`），然后重载重启：

```bash
sudo systemctl daemon-reload
sudo systemctl restart cloudflared
sudo systemctl status cloudflared --no-pager
```

---

## 阶段三：把前端部署到 Vercel（永久免费 + 全球 CDN）

1. 登录 [Vercel](https://vercel.com)，点击 **Add New... -> Project**，导入 GitHub 仓库 `pingwenchao/HirePilot`。
2. **Root Directory** 点击 Edit，选择 **`frontend`**（Framework Preset 会自动识别为 Next.js）。
3. 展开 **Environment Variables**，添加：
   - Name: `NEXT_PUBLIC_API_URL`
   - Value: 阶段二拿到的后端 HTTPS 地址（例如 `https://xxxx.trycloudflare.com` 或 `https://api.yourdomain.com`，**末尾不要带斜杠**）
4. 点击 **Deploy**，约 1 分钟拿到类似 `https://hire-pilot-xxx.vercel.app` 的公开地址。
5. **回到 GCP SSH 更新后端 `CORS_ORIGINS` 并重启网关**：

```bash
cd ~/HirePilot
# 把下面的 vercel 域名换成你实际拿到的域名
sed -i 's|^CORS_ORIGINS=.*|CORS_ORIGINS=http://localhost:3000,https://hire-pilot-xxx.vercel.app|' .env
docker compose -f docker-compose.e2-micro.yml up -d backend
```

现在直接打开 Vercel 链接，你就可以在右上角切换 **EN / 中文**、上传 PDF 简历、点击「一键导入示例 RAG 基准库」，实时体验 SSE 流式进度与雷达图对比了！

---

## 阶段四：关闭外部 IPv4、启用免费 IPv6（切入永久 $0.00/月）

确认上面的镜像已经全部构建好、且前端已可正常访问后，再执行本阶段把每小时 $0.005 的外部 IPv4 彻底关掉：

1. **给 `default` 子网开启外部 IPv6**：
   - GCP 控制台左侧菜单进入 **VPC 网络 → VPC 网络** → 点进 `default` → 点开区域为 **`us-central1`** 的子网 → 点 **「修改」**。
   - **IP 栈类型** 改为 **「IPv4 和 IPv6（双栈）」** → **IPv6 访问类型** 选 **「外部」** → 保存。
2. **给 `free-vm` 摘掉外部 IPv4、分配免费外部 IPv6**：
   - 回到 **Compute Engine → 虚拟机实例** → 选中 `free-vm` 点顶部 **「停止」**（改网卡必须先停机）。
   - 停机后点进 `free-vm` 详情页 → **「修改」** → 展开 **「网络接口」`default`** → 点开 **IP 栈类型** 改为 **「IPv4 和 IPv6（双栈）」**：
     - **外部 IPv4 地址**：改为 **「无」**（彻底消除 $3.65/月费用！）
     - **外部 IPv6 地址**：选择 **「临时」**（GCP 对外部 IPv6 **完全免费**）
   - 点击 **「完成」→「保存」**，再点顶部 **「启动/恢复」**。
3. **验证隧道在纯 IPv6 下连通**：
   - 通过 GCP 控制台浏览器 **SSH**（GCP IAP 隧道不依赖外部 IPv4）登录机器，查看是否拿到公网 IPv6 地址：

```bash
ip -6 addr show scope global
```

   - 若使用方式 A（临时隧道），重启进程并指定 `--edge-ip-version 6`（注意临时域名会变，记得去 Vercel 重新设 `NEXT_PUBLIC_API_URL` 并 Redeploy）：

```bash
pkill cloudflared || true
nohup cloudflared tunnel --no-autoupdate --edge-ip-version 6 --url http://127.0.0.1:8000 > ~/tunnel.log 2>&1 &
sleep 5
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' ~/tunnel.log | head -n 1
```

> **纯 IPv6 出站边界说明（非常重要）**：
> - `LLM_MOCK_MODE=true` 零外部依赖，在无 IPv4 环境下 100% 正常工作。
> - Google AI Studio（`generativelanguage.googleapis.com`）与 Cloudflare 原生支持 IPv6。
> - `docker.io`（Docker Hub）、`api.siliconflow.cn`、`api.github.com` 目前主要依赖 IPv4：因此在无外部 IPv4 后，**请勿直接跑需要外网 pull 的 `docker compose up --build`**，平时只用 `docker compose -f docker-compose.e2-micro.yml restart` 或 `up -d` 即可；如需长期在无外部 IPv4 条件下调用 IPv4-only API，需在系统 `/etc/resolv.conf` 配置公共 NAT64 DNS（注意：HirePilot 的 SSRF 防护默认会拦截非全局单播的 `64:ff9b::/96` NAT64 合成地址，因此关闭 IPv4 后如需跑通真实 GitHub MCP 核验或 SiliconFlow 路由，建议保持 `LLM_MOCK_MODE=true` 或保留临时 IPv4 至面试演示结束后再关）。

---

## 日常运维速查命令

```bash
# 查看各容器实时 CPU / 内存占用
docker stats --no-stream

# 查看宿主机物理内存与 Swap 使用情况
free -h

# 查看后端 API 与异步 Worker 日志
docker compose -f ~/HirePilot/docker-compose.e2-micro.yml logs -f --tail=100 backend worker

# 更新代码后（仅应用层 Python 修改、不换基础镜像时）本地重新构建并重启
cd ~/HirePilot && docker compose -f docker-compose.e2-micro.yml up -d --build backend worker
```
