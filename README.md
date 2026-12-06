# certup

轻量、无侵入、可回滚的 Linux 服务器 HTTPS 证书与 Nginx 站点自动化 CLI（第一版支持 `Certbot + Nginx`，面向扩展 `acme.sh` 等多引擎）。

[快速开始](#快速开始) · [常用命令](#常用命令) · [安全与边界](#安全与边界) · [开发与测试](#开发与测试)

---

## 为什么做 certup？

直接运行 `certbot --nginx` 会侵入式修改你手写的 Nginx 配置文件，容易破坏项目自带模板；而手工维护临时 HTTP-01 配置、续期 hook、systemd timer 和配置回滚又过于繁琐。

`certup` 将经过生产验证的安全流程固化为一条命令：
- **极简默认**：`sudo certup add example.com` 默认走最安全的纯证书模式（不改动业务 Nginx 配置）；传入 `--root` 或 `--proxy` 时自动推断为静态站或反向代理模式。
- **无侵入签发**：使用临时 HTTP-01 bootstrap + `certbot certonly --webroot`，签发结束或失败时自动清理还原。
- **原子与回滚**：修改 Nginx 站点配置前自动按时间戳备份，仅当 `nginx -t` 通过才重载，失败自动恢复原文件。
- **多发行版兼容**：自动解析 `nginx -T` 识别站点目录（兼容 `conf.d`、`sites-enabled`、手工编译与宝塔 vhost 目录），缺 `certbot` 时自动尝试包管理器安装，缺 timer 时自动补齐 systemd 定时任务。
- **零运行时依赖**：纯 Node.js（>= 22.12）标准库实现，无常驻进程、无遥测埋点。

---

## 快速开始

前置条件：
- 目标 Linux 服务器已安装 Node.js >= 22.12 与 Nginx
- 目标域名 DNS 已解析到当前服务器，且公网已开放 TCP 80 / 443

```bash
# 全局安装
npm install -g @kirktools/certup

# 或直接使用 npx
sudo npx @kirktools/certup add example.com
```

---

## 常用命令

```bash
# 1. 最简：仅签发证书并配好自动续期（不改动现有业务 Nginx 配置）
sudo certup add example.com

# 2. 多域名（直接用空格列出，或用 --www 快捷附带 www）
sudo certup add example.com www.example.com
sudo certup add example.com --www

# 3. 静态站点：签发证书 + 生成 HTTPS 与 301 跳转配置
sudo certup add example.com --www --root /var/www/my-site/current

# 4. 反向代理：签发证书 + 生成反代 HTTPS 配置（支持端口简写）
sudo certup add api.example.com --proxy 3000
sudo certup add api.example.com --proxy http://127.0.0.1:8080

# 5. 预检（只展示状态与变更摘要，不改动任何文件）
sudo certup add example.com --dry-run

# 6. 查看证书与自动续期状态
sudo certup status
sudo certup status example.com

# 7. 续期演练 / 手动续期
sudo certup renew --dry-run
sudo certup renew example.com --dry-run

# 8. 移除域名（仅移除 certup 托管的 Nginx 配置与证书，不误删自定义业务配置）
sudo certup remove example.com --dry-run
sudo certup remove example.com
sudo certup remove example.com --keep-cert   # 仅移除站点配置，保留证书
```

常用参数：
- `--email <email>`：Let's Encrypt 联系人邮箱（首次在本机注册账户时建议提供）
- `--cert-name <name>`：显式指定证书名（默认为主域名）
- `--acme-root <dir>`：ACME HTTP-01 验证目录（默认 `/var/www/certbot`）
- `--site-name <file.conf>`：Nginx 站点文件名（默认 `<domain>.conf`）
- `--nginx-bin <path>` / `--nginx-conf-dir <dir>`：覆盖自动探测（也支持环境变量 `NGINX_BIN` / `NGINX_CONF_DIR`）
- `-y, --yes`：跳过 `y/N` 交互确认（适合脚本或 SSH 远程单行调用）
- `--no-verify`：跳过完成后的外部 HTTP/HTTPS 探活验证

---

## 安全与边界

- **本地执行、无常驻服务**：`certup` 仅在调用时执行本机操作，运行结束即退出，不监听任何端口，不收集任何统计数据。
- **不改写主 `nginx.conf`**：仅操作独立站点配置及临时 bootstrap 文件。
- **无 Shell 拼接注入**：所有外部命令（`nginx`、`certbot`、`systemctl`）均通过参数数组直接调用，并对域名、路径、文件名进行严格白名单校验。

---

## 开发与测试

```bash
pnpm install
pnpm check
```

## License

[MIT](./LICENSE)
