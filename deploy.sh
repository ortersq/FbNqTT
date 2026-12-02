#!/usr/bin/env bash
# ==============================================================================
# 币安 XAUUSDT 5分钟斐波那契自适应量化系统 - OpenCloudOS 9 一键自动化部署脚本
# 适用系统: OpenCloudOS 9 (兼容 RHEL 9 / CentOS Stream 9 / Rocky 9 / Ubuntu / Debian)
# 部署节点: 新加坡服务器 (Binance API 极速直连)
# GitHub 仓库: https://github.com/ortersq/FbNqTT.git
# ==============================================================================

set -e

REPO_URL="https://github.com/ortersq/FbNqTT.git"
DEFAULT_INSTALL_DIR="/opt/FbNqTT"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

echo -e "${CYAN}${BOLD}"
echo "======================================================================"
echo "    币安 XAUUSDT 5分钟斐波那契自适应量化系统 - 一键部署程序"
echo "    目标系统: OpenCloudOS 9 | 守护引擎: PM2 | Python 3.10+"
echo "======================================================================"
echo -e "${NC}"

# 1. 检查 Root 权限
if [ "$EUID" -ne 0 ]; then
  echo -e "${RED}[错误] 请使用 root 权限执行: sudo bash deploy.sh${NC}"
  exit 1
fi

# 2. 检测系统与包管理器
echo -e "${GREEN}[1/9] 检测操作系统与包管理器...${NC}"
PKG_MANAGER=""
if command -v dnf &>/dev/null; then
  PKG_MANAGER="dnf"
  echo -e "${CYAN}检测到 OpenCloudOS / RHEL 9 系列，包管理器: dnf${NC}"
elif command -v yum &>/dev/null; then
  PKG_MANAGER="yum"
  echo -e "${CYAN}检测到 yum 包管理器${NC}"
elif command -v apt-get &>/dev/null; then
  PKG_MANAGER="apt"
  echo -e "${CYAN}检测到 Debian / Ubuntu，包管理器: apt-get${NC}"
else
  echo -e "${RED}[错误] 未支持的包管理器${NC}"
  exit 1
fi

# 3. 安装基础系统工具与编译链
echo -e "${GREEN}[2/9] 安装基础系统工具与编译环境...${NC}"
if [ "$PKG_MANAGER" = "dnf" ] || [ "$PKG_MANAGER" = "yum" ]; then
  $PKG_MANAGER install -y -q git curl wget tar gcc gcc-c++ make openssl-devel bzip2-devel libffi-devel zlib-devel procps-ng firewalld || true
elif [ "$PKG_MANAGER" = "apt" ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y -q
  apt-get install -y -q git curl wget tar build-essential libssl-dev zlib1g-dev libffi-dev procps ufw
fi

# 4. 自动从 GitHub 拉取最新代码
echo -e "${GREEN}[3/9] 同步 GitHub 仓库最新代码 (${REPO_URL})...${NC}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
if [ -d "${SCRIPT_DIR}/.git" ] && [ -f "${SCRIPT_DIR}/package.json" ]; then
  PROJECT_DIR="${SCRIPT_DIR}"
  cd "$PROJECT_DIR"
  echo -e "${CYAN}检测到当前目录已是仓库 (${PROJECT_DIR})，正在拉取最新代码...${NC}"
  git fetch origin
  git pull --ff-only origin "$(git rev-parse --abbrev-ref HEAD)" || git pull origin main || true
else
  PROJECT_DIR="${DEFAULT_INSTALL_DIR}"
  if [ -d "${PROJECT_DIR}/.git" ]; then
    cd "$PROJECT_DIR"
    echo -e "${CYAN}更新现有仓库 ${PROJECT_DIR}...${NC}"
    git fetch origin
    git pull --ff-only origin "$(git rev-parse --abbrev-ref HEAD)" || git pull origin main || true
  else
    echo -e "${CYAN}正在克隆仓库至 ${PROJECT_DIR}...${NC}"
    rm -rf "$PROJECT_DIR"
    git clone "$REPO_URL" "$PROJECT_DIR"
    cd "$PROJECT_DIR"
  fi
fi
echo -e "${CYAN}当前工作目录: ${PROJECT_DIR}${NC}"

# 5. 确保 Python 3.10+ 环境就绪
echo -e "${GREEN}[4/9] 检测并配置 Python 3.10+ 运行环境...${NC}"
PYTHON_BIN=""

find_python310_plus() {
  for cand in python3.12 python3.11 python3.10 python3; do
    if command -v "$cand" &>/dev/null; then
      local ver_ok
      ver_ok=$("$cand" -c 'import sys; print(1 if sys.version_info >= (3, 10) else 0)' 2>/dev/null || echo 0)
      if [ "$ver_ok" = "1" ]; then
        PYTHON_BIN=$(command -v "$cand")
        return 0
      fi
    fi
  done
  return 1
}

if ! find_python310_plus; then
  echo -e "${YELLOW}系统默认 Python 版本低于 3.10 或未安装，正在为 OpenCloudOS 9 安装 Python 3.11...${NC}"
  if [ "$PKG_MANAGER" = "dnf" ] || [ "$PKG_MANAGER" = "yum" ]; then
    $PKG_MANAGER install -y python3.11 python3.11-pip python3.11-devel || $PKG_MANAGER install -y python3 python3-pip python3-devel || true
  elif [ "$PKG_MANAGER" = "apt" ]; then
    apt-get install -y python3.11 python3.11-venv python3.11-dev || apt-get install -y python3 python3-venv python3-pip python3-dev
  fi
fi

# 若仍找不到 3.10+，则源码编译安装 Python 3.11.9
if ! find_python310_plus; then
  echo -e "${YELLOW}软件源未提供 Python 3.10+，正在从官方源码编译安装 Python 3.11.9...${NC}"
  cd /tmp
  curl -fsSLO https://www.python.org/ftp/python/3.11.9/Python-3.11.9.tgz
  tar -xzf Python-3.11.9.tgz
  cd Python-3.11.9
  ./configure --enable-optimizations --prefix=/usr/local
  make -j"$(nproc)"
  make altinstall
  cd "$PROJECT_DIR"
  PYTHON_BIN="/usr/local/bin/python3.11"
fi

echo -e "${CYAN}已锁定 Python 解释器: ${PYTHON_BIN} ($(${PYTHON_BIN} --version))${NC}"

# 6. 配置 Python 虚拟环境与依赖安装
echo -e "${GREEN}[5/9] 构建独立 Python venv 并安装量化算法库...${NC}"
if [ ! -d "venv" ]; then
  "$PYTHON_BIN" -m venv venv
fi
./venv/bin/python -m pip install --upgrade pip -q
./venv/bin/pip install -r requirements.txt -q
echo -e "${CYAN}Python 量化依赖安装完成 (ccxt, lightgbm, pandas, scikit-learn)${NC}"

# 7. 检测并安装 Node.js 22 LTS 与 PM2
echo -e "${GREEN}[6/9] 检测 Node.js 22 LTS 与安装 PM2 进程守护工具...${NC}"
NEED_NODE=0
if command -v node &>/dev/null; then
  NODE_MAJOR=$(node -v | tr -d 'v' | cut -d'.' -f1)
  if [ "$NODE_MAJOR" -lt 22 ]; then
    echo -e "${YELLOW}检测到 Node.js v${NODE_MAJOR}，将升级至 Node.js 22 LTS 以原生兼容 TypeScript 服务端...${NC}"
    NEED_NODE=1
  fi
else
  NEED_NODE=1
fi

if [ "$NEED_NODE" -eq 1 ]; then
  echo -e "${YELLOW}正在安装 Node.js 22 LTS...${NC}"
  if [ "$PKG_MANAGER" = "dnf" ] || [ "$PKG_MANAGER" = "yum" ]; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    $PKG_MANAGER install -y nodejs
  elif [ "$PKG_MANAGER" = "apt" ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
fi
echo -e "${CYAN}Node.js 版本: $(node -v) | npm 版本: $(npm -v)${NC}"

# 强制优先使用 IPv4 解析并限制内存上限，防止轻量服务器 IPv6 超时或内存溢出卡死
export NODE_OPTIONS="--dns-result-order=ipv4first --max-old-space-size=1536"

# 若服务器 Swap 不足 512MB，自动创建 2GB 虚拟内存防止 npm/vite 编译卡死
TOTAL_SWAP_MB=$(free -m | awk '/^Swap:/ {print $2}')
if [ "${TOTAL_SWAP_MB:-0}" -lt 512 ] && [ ! -f /swapfile ]; then
  echo -e "${YELLOW}检测到系统 Swap 较小 (${TOTAL_SWAP_MB:-0}MB)，正在创建 2GB Swap 防止编译卡死...${NC}"
  (fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none) && \
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile || true
fi

if ! command -v pm2 &>/dev/null; then
  echo -e "${YELLOW}正在全局安装 PM2...${NC}"
  npm install -g pm2 --no-audit --no-fund --fetch-timeout=30000
fi
echo -e "${CYAN}PM2 版本: $(pm2 -v)${NC}"

# 8. 安装前端依赖并编译生产产物
echo -e "${GREEN}[7/9] 安装 Node 依赖并编译 Web 前端工作台...${NC}"
echo -e "${CYAN} -> 正在拉取 npm 依赖包 (已启用 IPv4 优先、兼容依赖解析与超时保护)...${NC}"
npm install --legacy-peer-deps --no-audit --no-fund --fetch-timeout=30000 --fetch-retries=3 --loglevel=info
echo -e "${CYAN} -> 正在执行 Vite 生产构建 (npm run build)...${NC}"
npm run build
mkdir -p logs data models

# 9. 初始化 .env 与启动 PM2 进程守护
echo -e "${GREEN}[8/9] 配置 .env 与 PM2 后台守护进程...${NC}"
if [ ! -f ".env" ]; then
  cat <<EOF > .env
# 币安 API 密钥配置 (严格仅在服务端维护，绝不暴露给浏览器前台)
BINANCE_API_KEY=""
BINANCE_API_SECRET=""

# true = 币安模拟盘 (Testnet), false = 币安真实实盘
DEMO_MODE=true
PORT=3000
EOF
fi
chmod 600 .env

if [ ! -f "ecosystem.config.cjs" ]; then
  cat <<'EOF' > ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: 'xau-web',
      script: 'node',
      args: 'server.ts',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: { NODE_ENV: 'production', PORT: 3000 },
      out_file: './logs/web-out.log',
      error_file: './logs/web-error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
    {
      name: 'xau-bot',
      script: './venv/bin/python',
      args: 'step4_live_bot.py',
      cwd: __dirname,
      interpreter: 'none',
      instances: 1,
      autorestart: true,
      watch: false,
      restart_delay: 10000,
      max_restarts: 50,
      max_memory_restart: '1G',
      env: { PYTHONUNBUFFERED: '1' },
      out_file: './logs/bot-out.log',
      error_file: './logs/bot-error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
};
EOF
fi

# 自动配置 PM2 日志按大小/按天分割与压缩保留 (避免单文件无限膨胀)
echo -e "${CYAN} -> 配置 PM2 日志自动分割 (单文件上限 20MB · 按日轮转 · gzip 压缩保留 7 份)...${NC}"
pm2 install pm2-logrotate &>/dev/null || true
pm2 set pm2-logrotate:max_size 20M &>/dev/null || true
pm2 set pm2-logrotate:retain 7 &>/dev/null || true
pm2 set pm2-logrotate:compress true &>/dev/null || true
pm2 set pm2-logrotate:dateFormat YYYY-MM-DD_HH-mm-ss &>/dev/null || true
pm2 set pm2-logrotate:workerInterval 60 &>/dev/null || true
pm2 set pm2-logrotate:rotateInterval '0 0 * * *' &>/dev/null || true

# 同步写入系统级 logrotate 双保险规则
if [ -d "/etc/logrotate.d" ]; then
  cat <<EOF > /etc/logrotate.d/xau-fb-bot
${PROJECT_DIR}/logs/*.log {
    daily
    maxsize 20M
    rotate 7
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
fi

# 启动 Web 面板
pm2 delete xau-web &>/dev/null || true
pm2 start ecosystem.config.cjs --only xau-web

# 若 .env 中已配置真实 Key，则一并启动 xau-bot 实盘守护进程
if grep -q 'BINANCE_API_KEY="[a-zA-Z0-9]' .env 2>/dev/null; then
  pm2 delete xau-bot &>/dev/null || true
  pm2 start ecosystem.config.cjs --only xau-bot
  echo -e "${GREEN}检测到已配置币安 API Key，已通过 PM2 启动 xau-bot 实盘机器人！${NC}"
else
  echo -e "${YELLOW}[提示] .env 尚未填入 BINANCE_API_KEY，当前仅启动 Web 面板 (xau-web)。${NC}"
fi

# 保存 PM2 进程列表并注册开机自启动
pm2 save
pm2 startup systemd -u root --hp /root &>/dev/null || true

# 10. 自动放行防火墙 3000 端口
echo -e "${GREEN}[9/9] 检查并放行防火墙 3000 端口...${NC}"
if command -v firewall-cmd &>/dev/null; then
  systemctl enable --now firewalld &>/dev/null || true
  if systemctl is-active --quiet firewalld; then
    firewall-cmd --zone=public --add-port=3000/tcp --permanent --quiet || true
    firewall-cmd --reload --quiet || true
    echo -e "${CYAN}已通过 firewalld 永久放行 3000/tcp${NC}"
  fi
elif command -v ufw &>/dev/null && ufw status | grep -q "active"; then
  ufw allow 3000/tcp || true
fi

SERVER_IP=$(curl -s -m 5 https://api.ipify.org || hostname -I | awk '{print $1}')

echo ""
echo -e "${GREEN}${BOLD}======================================================================${NC}"
echo -e "${GREEN}${BOLD}      🎉 OpenCloudOS 9 部署成功！(PM2 守护进程已就绪)                ${NC}"
echo -e "${GREEN}${BOLD}======================================================================${NC}"
echo ""
echo -e "  🌐 ${BOLD}Web 控制台地址${NC}:   ${CYAN}http://${SERVER_IP}:3000${NC}"
echo -e "  📁 ${BOLD}项目部署目录${NC}:     ${PROJECT_DIR}"
echo -e "  🐍 ${BOLD}Python 虚拟环境${NC}:  ${PROJECT_DIR}/venv/bin/python"
echo ""
echo -e "  ${BOLD}PM2 常用运维命令${NC}:"
echo -e "    - 查看所有进程状态:   ${CYAN}pm2 status${NC}"
echo -e "    - 查看实时运行日志:   ${CYAN}pm2 logs${NC}"
echo -e "    - 查看机器人交易日志: ${CYAN}pm2 logs xau-bot${NC}"
echo -e "    - 启动/重启交易进程:  ${CYAN}pm2 start ecosystem.config.cjs --only xau-bot && pm2 save${NC}"
echo ""
echo -e "  ${BOLD}下一步安全配置操作${NC}:"
echo -e "    1. 为保证资金安全，系统严禁在前台页面输入或保存密钥，请仅在服务器后端配置:"
echo -e "       ${CYAN}nano ${PROJECT_DIR}/.env${NC}  (填入 BINANCE_API_KEY 与 BINANCE_API_SECRET)"
echo -e "    2. 配置完成后执行重启使其生效并拉起实盘机器人:"
echo -e "       ${CYAN}cd ${PROJECT_DIR} && pm2 start ecosystem.config.cjs && pm2 save${NC}"
echo ""
