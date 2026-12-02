# 币安 XAUUSDT 5分钟斐波那契自适应量化系统

本系统是一套专为 **币安 USDS-M 永续合约 XAUUSDT (5分钟周期)** 设计的自适应量化交易系统。通过因果双周期 ZigZag 算法自动锁定波段，动态计算斐波那契回撤网格（0.382 / 0.500 / 0.618 / 0.786），结合 K线反转探针与主动买卖盘失衡特征，采用 **Walk-Forward 滚动窗口机器学习（LightGBM）** 进行每周自动进化与正期望门槛过滤。

---

## 🚀 新加坡服务器 (OpenCloudOS 9) 一键部署命令

在您的新加坡服务器终端（需 root 权限）执行以下**单行命令**，即可自动拉取 GitHub 最新代码、配置 Python 3.10+ 虚拟环境、编译 Web 前端并由 **PM2** 接管进程守护与开机自启：

```bash
curl -fsSL https://raw.githubusercontent.com/ortersq/FbNqTT/main/deploy.sh -o deploy.sh && chmod +x deploy.sh && sudo ./deploy.sh
```

或使用 Git 克隆执行：

```bash
git clone https://github.com/ortersq/FbNqTT.git && cd FbNqTT && chmod +x deploy.sh && sudo ./deploy.sh
```

---

## 🛠️ PM2 进程守护与环境特性

1. **自动同步 GitHub 最新代码**：自动克隆或执行 `git pull` 同步 `https://github.com/ortersq/FbNqTT.git` 最新代码。
2. **Python 3.10+ 智能配置**：自动检索 `python3.12`/`3.11`/`3.10`，低于 3.10 时通过 `dnf` 自动安装 Python 3.11（若源缺失则源码编译 3.11.9），并构建独立 `venv` 安装 `ccxt`、`lightgbm`、`pandas` 等量化库。
3. **PM2 双进程守护 (`ecosystem.config.cjs`)**：
   - `xau-web`：生产模式托管前端监控工作台（默认 3000 端口），内置定时日志自动分割器。
   - `xau-bot`：托管 `step4_live_bot.py` 实盘守护进程，崩溃自动延迟 10 秒重启，内存超限自动保护，配合 `pm2 startup` 实现系统重启自拉起。
4. **日志自动分割防膨胀**：内置后端每 5 分钟巡检分割 + `pm2-logrotate` + `/etc/logrotate.d/xau-fb-bot` 多重保障，`logs/*.log` 超过 20 MB（或每日零点）自动 gzip 压缩归档并原位截断，仅保留最近 7 份历史归档。
5. **防火墙自动放行**：自动识别 `firewalld` 并永久放行 `3000/tcp`。

### 常用 PM2 运维指令
```bash
pm2 status                              # 查看 Web 与交易机器人运行状态
pm2 logs                                # 查看实时混合日志
pm2 logs xau-bot                        # 单独查看量化机器人实盘日志
pm2 restart xau-bot                     # 修改 .env 后重启机器人
pm2 start ecosystem.config.cjs --only xau-bot && pm2 save   # 首次配置密钥后启动机器人
```

---

## ⚙️ 币安 API 密钥配置（严格仅在服务端维护）

出于安全规范，**系统不在浏览器前台提供任何 API Key 输入框，也不向前端暴露或缓存密钥**。请仅在服务器后端维护：

编辑 `/opt/FbNqTT/.env`（权限受 `chmod 600` 保护）：
```env
BINANCE_API_KEY="你的币安API_KEY"
BINANCE_API_SECRET="你的币安API_SECRET"
DEMO_MODE=true   # true=合约模拟盘, false=真实实盘
```
保存后通过 PM2 启动/重启前后端进程：
```bash
cd /opt/FbNqTT && pm2 restart xau-web && pm2 start ecosystem.config.cjs --only xau-bot && pm2 save
```
重启后，Web 控制台 (`http://<服务器IP>:3000`) 将自动通过后端安全代理展示真实 5分钟 K线行情并计算信号。
