import fs from 'node:fs';
import path from 'node:path';
import {
  assertCommandSuccess,
  type CommandRunner,
  SystemCommandRunner,
} from '../core/command.js';
import { validateAbsolutePath, validateSiteName } from '../core/validation.js';
import { renderBootstrapConfig } from '../templates/bootstrap.js';
import type { ProxyAdapter, ProxyEnvironment, SiteApplyResult, SiteRemoveResult } from './types.js';

const DEFAULT_CANDIDATE_CONF_DIRS = [
  '/etc/nginx/conf.d',
  '/etc/nginx/sites-enabled',
  '/usr/local/nginx/conf/conf.d',
  '/usr/local/nginx/conf/vhost',
  '/www/server/nginx/conf/vhost',
];

const BOOTSTRAP_FILENAME = '00-certup-acme-bootstrap.conf';

export interface NginxAdapterOptions {
  runner?: CommandRunner;
  nginxBin?: string;
  nginxConfDir?: string;
  candidateConfDirs?: string[];
  now?: () => Date;
}

export class NginxAdapter implements ProxyAdapter {
  readonly name = 'nginx';
  private readonly runner: CommandRunner;
  private readonly explicitBin?: string;
  private readonly explicitConfDir?: string;
  private readonly candidateConfDirs: string[];
  private readonly now: () => Date;
  private cachedEnv?: ProxyEnvironment;

  constructor(options: NginxAdapterOptions = {}) {
    this.runner = options.runner ?? new SystemCommandRunner();
    this.explicitBin = options.nginxBin ?? process.env.NGINX_BIN;
    this.explicitConfDir = options.nginxConfDir ?? process.env.NGINX_CONF_DIR;
    this.candidateConfDirs = options.candidateConfDirs ?? DEFAULT_CANDIDATE_CONF_DIRS;
    this.now = options.now ?? (() => new Date());
  }

  detect(): ProxyEnvironment {
    if (this.cachedEnv) {
      return this.cachedEnv;
    }

    const binaryPath = this.detectBinary();
    const configDir = this.detectConfigDir(binaryPath);

    this.cachedEnv = {
      name: this.name,
      binaryPath,
      configDir,
    };
    return this.cachedEnv;
  }

  siteConfigPath(siteName: string): string {
    const safeName = validateSiteName(siteName);
    const { configDir } = this.detect();
    return path.join(configDir, safeName);
  }

  siteExists(siteName: string): boolean {
    const target = this.siteConfigPath(siteName);
    return existsIncludingBrokenSymlink(target);
  }

  isManagedSite(siteName: string): boolean {
    const target = this.siteConfigPath(siteName);
    if (!fs.existsSync(target)) {
      return false;
    }
    try {
      const firstLine = fs.readFileSync(target, 'utf8').split('\n')[0] ?? '';
      return firstLine.startsWith('# Managed by certup');
    } catch {
      return false;
    }
  }

  async withAcmeBootstrap<T>(
    domains: string[],
    acmeRoot: string,
    task: () => Promise<T> | T,
  ): Promise<T> {
    const { configDir } = this.detect();
    const safeAcmeRoot = validateAbsolutePath(acmeRoot, 'ACME Webroot');

    fs.mkdirSync(path.join(safeAcmeRoot, '.well-known', 'acme-challenge'), {
      recursive: true,
      mode: 0o755,
    });
    fs.mkdirSync(configDir, { recursive: true, mode: 0o755 });

    const bootstrapPath = path.join(configDir, BOOTSTRAP_FILENAME);
    const backupPath = this.backupIfPresent(bootstrapPath);

    try {
      fs.writeFileSync(bootstrapPath, renderBootstrapConfig(domains, safeAcmeRoot), {
        mode: 0o644,
      });
      this.testConfig();
      this.reload();
      return await task();
    } finally {
      this.restoreOrRemove(bootstrapPath, backupPath);
      try {
        if (this.testConfigSilent()) {
          this.reload();
        }
      } catch {
        // Best-effort cleanup reload; do not mask original error.
      }
    }
  }

  applySite(siteName: string, content: string): SiteApplyResult {
    const safeName = validateSiteName(siteName);
    const { configDir } = this.detect();
    fs.mkdirSync(configDir, { recursive: true, mode: 0o755 });

    const targetPath = path.join(configDir, safeName);
    const backupPath = this.backupIfPresent(targetPath);

    try {
      fs.writeFileSync(targetPath, content, { mode: 0o644 });
      this.testConfig();
      this.reload();
      return { targetPath, backupPath };
    } catch (error) {
      this.restoreOrRemove(targetPath, backupPath);
      this.testConfigSilent();
      throw error;
    }
  }

  removeSite(siteName: string): SiteRemoveResult {
    const targetPath = this.siteConfigPath(siteName);
    if (!existsIncludingBrokenSymlink(targetPath)) {
      return {};
    }

    const originalContent = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
    try {
      fs.rmSync(targetPath, { force: true });
      this.testConfig();
      this.reload();
      return { removedPath: targetPath };
    } catch (error) {
      if (originalContent !== null) {
        fs.writeFileSync(targetPath, originalContent, { mode: 0o644 });
        this.testConfigSilent();
      }
      throw error;
    }
  }

  reload(): void {
    const { binaryPath } = this.detect();
    if (this.isSystemdNginxActive()) {
      assertCommandSuccess(this.runner.run('systemctl', ['reload', 'nginx']), '重载 Nginx');
      return;
    }
    assertCommandSuccess(this.runner.run(binaryPath, ['-s', 'reload']), '重载 Nginx');
  }

  getReloadHookScript(): string {
    const { binaryPath } = this.detect();
    validateAbsolutePath(binaryPath, 'Nginx 可执行文件路径');
    return [
      '#!/usr/bin/env bash',
      'set -Eeuo pipefail',
      'if command -v systemctl >/dev/null 2>&1 && systemctl is-active nginx >/dev/null 2>&1; then',
      '  systemctl reload nginx',
      'else',
      `  ${binaryPath} -s reload`,
      'fi',
      '',
    ].join('\n');
  }

  private detectBinary(): string {
    if (this.explicitBin) {
      return validateAbsolutePath(this.explicitBin, 'NGINX_BIN');
    }

    const fromPath = this.runner.which('nginx');
    if (fromPath) {
      return fromPath;
    }

    const fallbacks = ['/usr/sbin/nginx', '/usr/local/nginx/sbin/nginx'];
    for (const candidate of fallbacks) {
      if (isExecutable(candidate)) {
        return candidate;
      }
    }

    throw new Error('未检测到 Nginx，请先安装 Nginx，或通过 --nginx-bin / NGINX_BIN 显式指定');
  }

  private detectConfigDir(binaryPath: string): string {
    if (this.explicitConfDir) {
      return validateAbsolutePath(this.explicitConfDir, 'NGINX_CONF_DIR');
    }

    const dumpResult = this.runner.run(binaryPath, ['-T']);
    if (dumpResult.status === 0) {
      const combined = `${dumpResult.stdout}\n${dumpResult.stderr}`;
      for (const candidate of this.candidateConfDirs) {
        if (combined.includes(`${candidate}/`)) {
          return candidate;
        }
      }
    }

    for (const candidate of this.candidateConfDirs) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    }

    throw new Error(
      '无法自动识别 Nginx 站点配置目录，请通过 --nginx-conf-dir 或 NGINX_CONF_DIR 显式指定',
    );
  }

  private testConfig(): void {
    const { binaryPath } = this.detect();
    assertCommandSuccess(this.runner.run(binaryPath, ['-t']), 'Nginx 配置校验 (nginx -t)');
  }

  private testConfigSilent(): boolean {
    try {
      const { binaryPath } = this.detect();
      return this.runner.run(binaryPath, ['-t']).status === 0;
    } catch {
      return false;
    }
  }

  private isSystemdNginxActive(): boolean {
    if (!this.runner.which('systemctl')) {
      return false;
    }
    const res = this.runner.run('systemctl', ['is-active', 'nginx']);
    return res.status === 0;
  }

  private backupIfPresent(targetPath: string): string | undefined {
    if (!existsIncludingBrokenSymlink(targetPath)) {
      return undefined;
    }
    const backupPath = `${targetPath}.bak.${formatTimestamp(this.now())}`;
    fs.renameSync(targetPath, backupPath);
    return backupPath;
  }

  private restoreOrRemove(targetPath: string, backupPath?: string): void {
    if (existsIncludingBrokenSymlink(targetPath)) {
      fs.rmSync(targetPath, { force: true });
    }
    if (backupPath && existsIncludingBrokenSymlink(backupPath)) {
      fs.renameSync(backupPath, targetPath);
    }
  }
}

function existsIncludingBrokenSymlink(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}
