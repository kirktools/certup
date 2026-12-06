import fs from 'node:fs';
import path from 'node:path';
import {
  assertCommandSuccess,
  type CommandRunner,
  SystemCommandRunner,
} from '../core/command.js';
import { validateAbsolutePath, validateCertName } from '../core/validation.js';
import type {
  AutoRenewStatus,
  CertIssueOptions,
  CertProvider,
  CertificatePaths,
} from './types.js';

export interface CertbotProviderOptions {
  runner?: CommandRunner;
  letsencryptDir?: string;
  systemdDir?: string;
  cronPath?: string;
}

const DEPLOY_HOOK_FILENAME = 'certup-reload-nginx.sh';
const FALLBACK_SERVICE_NAME = 'certup-renew.service';
const FALLBACK_TIMER_NAME = 'certup-renew.timer';

export class CertbotWebrootProvider implements CertProvider {
  readonly name = 'certbot';
  private readonly runner: CommandRunner;
  private readonly letsencryptDir: string;
  private readonly systemdDir: string;
  private readonly cronPath: string;

  constructor(options: CertbotProviderOptions = {}) {
    this.runner = options.runner ?? new SystemCommandRunner();
    this.letsencryptDir = options.letsencryptDir ?? '/etc/letsencrypt';
    this.systemdDir = options.systemdDir ?? '/etc/systemd/system';
    this.cronPath = options.cronPath ?? '/etc/cron.d/certbot';
  }

  isInstalled(): boolean {
    return this.runner.which('certbot') !== null;
  }

  ensureInstalled(): void {
    if (this.isInstalled()) {
      return;
    }

    if (this.runner.which('apt-get')) {
      assertCommandSuccess(this.runner.run('apt-get', ['update'], { stdio: 'inherit' }), 'apt-get update');
      assertCommandSuccess(
        this.runner.run('apt-get', ['install', '-y', 'certbot'], {
          env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
          stdio: 'inherit',
        }),
        '安装 certbot',
      );
      return;
    }

    if (this.runner.which('dnf')) {
      assertCommandSuccess(
        this.runner.run('dnf', ['install', '-y', 'certbot'], { stdio: 'inherit' }),
        '安装 certbot',
      );
      return;
    }

    if (this.runner.which('yum')) {
      assertCommandSuccess(
        this.runner.run('yum', ['install', '-y', 'certbot'], { stdio: 'inherit' }),
        '安装 certbot',
      );
      return;
    }

    throw new Error('未检测到 certbot，且无法识别系统包管理器，请手动安装 certbot 后重试');
  }

  getCertificatePaths(certName: string): CertificatePaths {
    const safeName = validateCertName(certName);
    const liveDir = path.join(this.letsencryptDir, 'live', safeName);
    return {
      fullchainPath: path.join(liveDir, 'fullchain.pem'),
      privkeyPath: path.join(liveDir, 'privkey.pem'),
    };
  }

  certificateExists(certName: string): boolean {
    const { fullchainPath, privkeyPath } = this.getCertificatePaths(certName);
    return fs.existsSync(fullchainPath) && fs.existsSync(privkeyPath);
  }

  issue(options: CertIssueOptions): void {
    const safeName = validateCertName(options.certName);
    const safeAcmeRoot = validateAbsolutePath(options.acmeRoot, 'ACME Webroot');

    const args = [
      'certonly',
      '--webroot',
      '-w',
      safeAcmeRoot,
      '--non-interactive',
      '--agree-tos',
      '--keep-until-expiring',
      '--cert-name',
      safeName,
    ];

    if (options.email) {
      args.push('--email', options.email);
    }

    for (const domain of options.domains) {
      args.push('-d', domain);
    }

    assertCommandSuccess(
      this.runner.run('certbot', args, { stdio: 'inherit' }),
      `签发证书 (${safeName})`,
    );
  }

  deleteCertificate(certName: string): void {
    const safeName = validateCertName(certName);
    assertCommandSuccess(
      this.runner.run('certbot', ['delete', '--non-interactive', '--cert-name', safeName], {
        stdio: 'inherit',
      }),
      `删除证书 (${safeName})`,
    );
  }

  getAutoRenewStatus(): AutoRenewStatus {
    const deployHooksDir = path.join(this.letsencryptDir, 'renewal-hooks', 'deploy');
    let deployHookPresent = false;
    if (fs.existsSync(deployHooksDir)) {
      const entries = fs.readdirSync(deployHooksDir);
      deployHookPresent = entries.some((entry) => entry.endsWith('.sh'));
    }

    const timerKind = this.detectTimerKind();
    return { timerKind, deployHookPresent };
  }

  ensureAutoRenew(reloadHookScript: string): {
    hookPath: string;
    timerKind: AutoRenewStatus['timerKind'];
    timerCreated: boolean;
  } {
    const deployHooksDir = path.join(this.letsencryptDir, 'renewal-hooks', 'deploy');
    fs.mkdirSync(deployHooksDir, { recursive: true, mode: 0o755 });

    const hookPath = path.join(deployHooksDir, DEPLOY_HOOK_FILENAME);
    fs.writeFileSync(hookPath, reloadHookScript, { mode: 0o755 });
    fs.chmodSync(hookPath, 0o755);

    const existingTimer = this.detectTimerKind();
    if (existingTimer === 'certbot.timer' || existingTimer === 'snap.certbot.renew.timer') {
      assertCommandSuccess(
        this.runner.run('systemctl', ['enable', '--now', existingTimer]),
        `启用 ${existingTimer}`,
      );
      return { hookPath, timerKind: existingTimer, timerCreated: false };
    }

    if (existingTimer === 'cron' || existingTimer === 'certup-renew.timer') {
      return { hookPath, timerKind: existingTimer, timerCreated: false };
    }

    if (!this.runner.which('systemctl')) {
      return { hookPath, timerKind: 'none', timerCreated: false };
    }

    const certbotBin = this.runner.which('certbot');
    if (!certbotBin) {
      throw new Error('找不到 certbot 可执行文件，无法创建自动续期 systemd timer');
    }
    validateAbsolutePath(certbotBin, 'certbot 可执行文件路径');

    fs.mkdirSync(this.systemdDir, { recursive: true, mode: 0o755 });
    const serviceContent = [
      '[Unit]',
      "Description=Renew Let's Encrypt certificates managed by certup",
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=${certbotBin} renew --quiet`,
      '',
    ].join('\n');

    const timerContent = [
      '[Unit]',
      'Description=Run Certbot renewal twice daily (certup)',
      '',
      '[Timer]',
      'OnCalendar=*-*-* 03,15:00:00',
      'RandomizedDelaySec=3600',
      'Persistent=true',
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(this.systemdDir, FALLBACK_SERVICE_NAME), serviceContent, {
      mode: 0o644,
    });
    fs.writeFileSync(path.join(this.systemdDir, FALLBACK_TIMER_NAME), timerContent, {
      mode: 0o644,
    });

    assertCommandSuccess(this.runner.run('systemctl', ['daemon-reload']), 'systemctl daemon-reload');
    assertCommandSuccess(
      this.runner.run('systemctl', ['enable', '--now', FALLBACK_TIMER_NAME]),
      `启用 ${FALLBACK_TIMER_NAME}`,
    );

    return { hookPath, timerKind: 'certup-renew.timer', timerCreated: true };
  }

  renew(options: { certName?: string; dryRun?: boolean } = {}): string {
    const args = ['renew'];
    if (options.certName) {
      args.push('--cert-name', validateCertName(options.certName));
    }
    if (options.dryRun) {
      args.push('--dry-run');
    }

    const result = assertCommandSuccess(
      this.runner.run('certbot', args),
      options.dryRun ? '续期演练 (certbot renew --dry-run)' : '续期证书 (certbot renew)',
    );
    return `${result.stdout}${result.stderr}`.trim();
  }

  inspectStatus(certName?: string): {
    certificatesOutput: string;
    autoRenew: AutoRenewStatus;
  } {
    const args = ['certificates'];
    if (certName) {
      args.push('--cert-name', validateCertName(certName));
    }
    const result = this.runner.run('certbot', args);
    const certificatesOutput = `${result.stdout}${result.stderr}`.trim();
    return {
      certificatesOutput,
      autoRenew: this.getAutoRenewStatus(),
    };
  }

  private detectTimerKind(): AutoRenewStatus['timerKind'] {
    if (this.runner.which('systemctl')) {
      for (const unit of ['certbot.timer', 'snap.certbot.renew.timer', FALLBACK_TIMER_NAME] as const) {
        if (this.runner.run('systemctl', ['cat', unit]).status === 0) {
          return unit;
        }
      }
    }

    if (fs.existsSync(this.cronPath)) {
      return 'cron';
    }

    return 'none';
  }
}
