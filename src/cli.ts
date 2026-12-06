import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  type AddDomainPlan,
  type AddDomainRequest,
  buildAddPlan,
  runAddWorkflow,
} from './core/workflow.js';
import { CertbotWebrootProvider } from './providers/certbot.js';
import type { CertProvider } from './providers/types.js';
import { NginxAdapter } from './proxies/nginx.js';
import type { ProxyAdapter } from './proxies/types.js';

function loadPackageVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          name?: string;
          version?: string;
        };
        if (parsed.name === '@kirktools/certup' && typeof parsed.version === 'string') {
          return parsed.version;
        }
      } catch {
        // Ignore and continue walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '0.0.0';
}

export const VERSION = loadPackageVersion();

export interface ParsedCliCommand {
  command: 'add' | 'status' | 'renew' | 'help' | 'version';
  provider: string;
  nginxBin?: string;
  nginxConfDir?: string;
  add?: AddDomainRequest;
  status?: { certName?: string };
  renew?: { certName?: string; dryRun: boolean };
}

export function formatHelp(): string {
  return [
    `certup v${VERSION} — 轻量、无侵入的 Nginx + HTTPS 自动化工具`,
    '',
    '用法:',
    '  certup add <domain> [more-domains...] [options]   签发证书并按需生成 Nginx HTTPS 配置',
    '  certup status [cert-name]                         查看证书状态、续期定时器与 reload hook',
    '  certup renew [cert-name] [--dry-run]              执行证书续期或续期演练',
    '',
    '最简示例:',
    '  sudo certup add example.com                       # 默认纯证书模式（不改动业务 Nginx 配置）',
    '  sudo certup add example.com --www                 # 自动附带 www.example.com',
    '  sudo certup add example.com www.example.com       # 多域名直接用空格列出',
    '  sudo certup add example.com --root /var/www/site  # 自动推断为静态站模式（HTTPS + 301）',
    '  sudo certup add api.example.com --proxy 3000      # 自动推断为反向代理模式（HTTPS + 301）',
    '  sudo certup add example.com --dry-run             # 仅预检并展示变更摘要，不改动系统',
    '',
    '常用选项:',
    '  --www                       自动附带 www.<domain>',
    '  --root <dir>                静态站点根目录（指定后自动生成静态站 HTTPS 配置）',
    '  --proxy <port|url>          反代上游地址，如 3000 或 http://127.0.0.1:3000',
    '  --email <email>             Let\'s Encrypt 联系人邮箱（首次注册账户时建议填写）',
    '  --cert-name <name>          指定证书名（默认为主域名）',
    '  --acme-root <dir>           ACME HTTP-01 验证目录（默认 /var/www/certbot）',
    '  --site-name <file.conf>     生成的 Nginx 站点文件名（默认 <domain>.conf）',
    '  --provider <name>           证书引擎（当前支持: certbot）',
    '  --nginx-bin <path>          显式指定 nginx 可执行文件路径',
    '  --nginx-conf-dir <dir>      显式指定 Nginx 站点配置目录',
    '  --dry-run                   预检模式，只输出计划，不做任何修改',
    '  -y, --yes                   跳过交互确认（适合脚本 / CI）',
    '  --no-verify                 跳过外部 HTTP/HTTPS 探活验证',
    '  --no-install                缺少 certbot 时不自动安装',
    '  -h, --help                  显示帮助信息',
    '  -v, --version               显示版本号',
    '',
  ].join('\n');
}

export function parseCliArgs(argv: string[]): ParsedCliCommand {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  if (args.length === 0) {
    return { command: 'help', provider: 'certbot' };
  }

  const first = args[0]!;
  if (first === '-h' || first === '--help' || first === 'help') {
    return { command: 'help', provider: 'certbot' };
  }
  if (first === '-v' || first === '--version' || first === 'version') {
    return { command: 'version', provider: 'certbot' };
  }

  const subcommand = first;
  const rest = args.slice(1);

  const parsed = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: true,
    options: {
      www: { type: 'boolean', default: false },
      root: { type: 'string' },
      proxy: { type: 'string' },
      email: { type: 'string' },
      'cert-name': { type: 'string' },
      'acme-root': { type: 'string' },
      'site-name': { type: 'string' },
      provider: { type: 'string', default: 'certbot' },
      'nginx-bin': { type: 'string' },
      'nginx-conf-dir': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      'no-verify': { type: 'boolean', default: false },
      'no-install': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (parsed.values.help) {
    return { command: 'help', provider: 'certbot' };
  }

  const provider = parsed.values.provider ?? 'certbot';
  if (provider !== 'certbot') {
    throw new Error(`暂不支持的证书引擎: ${provider}（当前支持: certbot）`);
  }

  const common = {
    provider,
    nginxBin: parsed.values['nginx-bin'],
    nginxConfDir: parsed.values['nginx-conf-dir'],
  };

  if (subcommand === 'add') {
    if (parsed.positionals.length === 0) {
      throw new Error('请指定至少一个域名，例如: sudo certup add example.com');
    }
    return {
      command: 'add',
      ...common,
      add: {
        domains: parsed.positionals,
        includeWww: parsed.values.www,
        root: parsed.values.root,
        proxy: parsed.values.proxy,
        certName: parsed.values['cert-name'],
        email: parsed.values.email,
        acmeRoot: parsed.values['acme-root'],
        siteName: parsed.values['site-name'],
        dryRun: parsed.values['dry-run'],
        yes: parsed.values.yes,
        verify: !parsed.values['no-verify'],
        autoInstall: !parsed.values['no-install'],
      },
    };
  }

  if (subcommand === 'status') {
    if (parsed.positionals.length > 1) {
      throw new Error('status 命令最多接受一个证书名/域名参数');
    }
    return {
      command: 'status',
      ...common,
      status: {
        certName: parsed.values['cert-name'] ?? parsed.positionals[0],
      },
    };
  }

  if (subcommand === 'renew') {
    if (parsed.positionals.length > 1) {
      throw new Error('renew 命令最多接受一个证书名/域名参数');
    }
    return {
      command: 'renew',
      ...common,
      renew: {
        certName: parsed.values['cert-name'] ?? parsed.positionals[0],
        dryRun: Boolean(parsed.values['dry-run']),
      },
    };
  }

  throw new Error(`未知子命令: ${subcommand}（可用: add, status, renew，或使用 --help 查看用法）`);
}

export function formatPlanSummary(plan: AddDomainPlan): string {
  const modeLabel =
    plan.mode === 'cert-only'
      ? 'cert-only（仅签发证书与续期保障，不改动业务站点配置）'
      : plan.mode === 'static'
        ? `static（静态站 -> ${plan.rootDir}）`
        : `proxy（反向代理 -> ${plan.upstream}）`;

  const lines = [
    '',
    '================ certup 变更摘要 ================',
    `  目标域名:   ${plan.domains.join(' ')}`,
    `  执行模式:   ${modeLabel}`,
    `  证书名称:   ${plan.certName} (${plan.certExists ? '已存在，直接复用' : '将通过 HTTP-01 新签发'})`,
    `  ACME 目录:  ${plan.acmeRoot}`,
    `  Nginx 目录: ${plan.proxyConfigDir} (${plan.proxyBinary})`,
  ];

  if (plan.siteConfigPath) {
    lines.push(
      `  站点配置:   ${plan.siteConfigPath} (${plan.siteExists ? '已存在，将先备份后更新' : '新建'})`,
    );
  }

  lines.push(
    `  Certbot:    ${plan.certbotInstalled ? '已安装' : '未安装（执行时将尝试自动安装）'}`,
    `  自动续期:   timer=${plan.timerKind}, deploy-hook=${plan.deployHookPresent ? 'present' : 'none'}`,
    '=================================================',
    '',
  );

  return lines.join('\n');
}

async function promptConfirm(plan: AddDomainPlan): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error('当前为非交互终端，已取消变更；如确认执行请传入 --yes');
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`确认为 ${plan.primaryDomain} 执行上述操作吗？[y/N] `);
    return /^[Yy]$/.test(answer.trim());
  } finally {
    rl.close();
  }
}

export interface RunCliOptions {
  proxy?: ProxyAdapter;
  provider?: CertProvider;
  stdout?: (msg: string) => void;
  stderr?: (msg: string) => void;
  confirm?: (plan: AddDomainPlan) => Promise<boolean>;
}

export async function runCli(argv: string[], options: RunCliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? ((msg: string) => console.log(msg));
  const stderr = options.stderr ?? ((msg: string) => console.error(msg));

  try {
    const parsed = parseCliArgs(argv);

    if (parsed.command === 'help') {
      stdout(formatHelp());
      return 0;
    }

    if (parsed.command === 'version') {
      stdout(VERSION);
      return 0;
    }

    const proxy =
      options.proxy ??
      new NginxAdapter({
        nginxBin: parsed.nginxBin,
        nginxConfDir: parsed.nginxConfDir,
      });
    const provider = options.provider ?? new CertbotWebrootProvider();

    if (parsed.command === 'status') {
      if (!provider.isInstalled()) {
        throw new Error('当前机器未安装 certbot');
      }
      const status = provider.inspectStatus(parsed.status?.certName);
      stdout('=== 证书列表 ===');
      stdout(status.certificatesOutput || '(无证书信息)');
      stdout('');
      stdout('=== 自动续期状态 ===');
      stdout(`  Timer:       ${status.autoRenew.timerKind}`);
      stdout(`  Deploy Hook: ${status.autoRenew.deployHookPresent ? 'present' : 'none'}`);
      return 0;
    }

    if (parsed.command === 'renew') {
      if (!provider.isInstalled()) {
        throw new Error('当前机器未安装 certbot');
      }
      const output = provider.renew(parsed.renew);
      if (output) {
        stdout(output);
      }
      stdout(parsed.renew?.dryRun ? '[OK] 续期演练通过。' : '[OK] 证书续期完成。');
      return 0;
    }

    if (parsed.command === 'add' && parsed.add) {
      const plan = buildAddPlan(parsed.add, { proxy, provider });
      stdout(formatPlanSummary(plan));

      if (parsed.add.dryRun) {
        stdout('[DRY-RUN 完成] 未对本机 Nginx 或证书做任何修改。');
        return 0;
      }

      const result = await runAddWorkflow(parsed.add, {
        proxy,
        provider,
        log: stdout,
        confirm: options.confirm ?? promptConfirm,
      });

      if (!result.applied) {
        stdout('已取消操作，系统未做任何变更。');
        return 0;
      }

      if (result.verifications.length > 0) {
        for (const item of result.verifications) {
          if (item.ok) {
            const detail = item.location ? `${item.status} -> ${item.location}` : `${item.status}`;
            stdout(`  [OK] ${item.url} (${detail})`);
          } else {
            const detail = item.error ?? `status=${item.status} location=${item.location ?? 'none'}`;
            stderr(`  [WARN] ${item.url} 验收未通过 (${detail})`);
          }
        }
      }

      stdout('');
      stdout(`[OK] ${result.plan.primaryDomain} 的 HTTPS 证书与自动续期已就绪。`);
      return 0;
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`错误: ${message}`);
    return 1;
  }
}
