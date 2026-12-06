import type { CertProvider } from '../providers/types.js';
import type { ProxyAdapter } from '../proxies/types.js';
import { renderProxySiteConfig } from '../templates/proxy.js';
import { renderStaticSiteConfig } from '../templates/static.js';
import {
  domainToSiteName,
  normalizeDomain,
  normalizeDomains,
  normalizeUpstream,
  validateAbsolutePath,
  validateCertName,
  validateEmail,
  validateSiteName,
} from './validation.js';
import { type VerificationCheck, verifyHttpsSite } from './verifier.js';

export type SiteMode = 'cert-only' | 'static' | 'proxy';

export interface AddDomainRequest {
  domains: string[];
  includeWww?: boolean;
  root?: string;
  proxy?: string;
  certName?: string;
  email?: string;
  acmeRoot?: string;
  siteName?: string;
  dryRun?: boolean;
  yes?: boolean;
  verify?: boolean;
  autoInstall?: boolean;
}

export interface AddDomainPlan {
  mode: SiteMode;
  primaryDomain: string;
  domains: string[];
  certName: string;
  email?: string;
  acmeRoot: string;
  rootDir?: string;
  upstream?: string;
  siteName?: string;
  siteConfigPath?: string;
  siteExists: boolean;
  certExists: boolean;
  certbotInstalled: boolean;
  proxyBinary: string;
  proxyConfigDir: string;
  timerKind: string;
  deployHookPresent: boolean;
}

export interface AddDomainResult {
  plan: AddDomainPlan;
  applied: boolean;
  certificateIssued: boolean;
  siteBackupPath?: string;
  hookPath?: string;
  timerKind?: string;
  verifications: VerificationCheck[];
}

export interface WorkflowDeps {
  proxy: ProxyAdapter;
  provider: CertProvider;
  log?: (message: string) => void;
  confirm?: (plan: AddDomainPlan) => Promise<boolean>;
  verifyFn?: typeof verifyHttpsSite;
  isRoot?: () => boolean;
}

export const DEFAULT_ACME_ROOT = '/var/www/certbot';

export function resolveAddMode(request: Pick<AddDomainRequest, 'root' | 'proxy'>): SiteMode {
  if (request.root && request.proxy) {
    throw new Error('--root 与 --proxy 不能同时指定，请二选一');
  }
  if (request.root) {
    return 'static';
  }
  if (request.proxy) {
    return 'proxy';
  }
  return 'cert-only';
}

export function buildAddPlan(request: AddDomainRequest, deps: Pick<WorkflowDeps, 'proxy' | 'provider'>): AddDomainPlan {
  const mode = resolveAddMode(request);
  const domains = normalizeDomains(request.domains, Boolean(request.includeWww));
  const primaryDomain = domains[0]!;
  const certName = validateCertName(request.certName ?? primaryDomain);
  const acmeRoot = validateAbsolutePath(request.acmeRoot ?? DEFAULT_ACME_ROOT, 'ACME Webroot');
  const email = request.email ? validateEmail(request.email) : undefined;
  const rootDir = request.root ? validateAbsolutePath(request.root, '静态站点目录 (--root)') : undefined;
  const upstream = request.proxy ? normalizeUpstream(request.proxy) : undefined;

  const proxyEnv = deps.proxy.detect();
  const siteName = mode === 'cert-only' ? undefined : validateSiteName(request.siteName ?? domainToSiteName(primaryDomain));
  const siteConfigPath = siteName ? deps.proxy.siteConfigPath(siteName) : undefined;
  const siteExists = siteName ? deps.proxy.siteExists(siteName) : false;

  const certbotInstalled = deps.provider.isInstalled();
  const certExists = deps.provider.certificateExists(certName);
  const autoRenew = deps.provider.getAutoRenewStatus();

  return {
    mode,
    primaryDomain,
    domains,
    certName,
    email,
    acmeRoot,
    rootDir,
    upstream,
    siteName,
    siteConfigPath,
    siteExists,
    certExists,
    certbotInstalled,
    proxyBinary: proxyEnv.binaryPath,
    proxyConfigDir: proxyEnv.configDir,
    timerKind: autoRenew.timerKind,
    deployHookPresent: autoRenew.deployHookPresent,
  };
}

export async function runAddWorkflow(
  request: AddDomainRequest,
  deps: WorkflowDeps,
): Promise<AddDomainResult> {
  const log = deps.log ?? ((msg: string) => console.log(msg));
  const plan = buildAddPlan(request, deps);

  if (request.dryRun) {
    return {
      plan,
      applied: false,
      certificateIssued: false,
      verifications: [],
    };
  }

  const checkRoot = deps.isRoot ?? (() => typeof process.getuid === 'function' ? process.getuid() === 0 : true);
  if (!checkRoot()) {
    throw new Error('修改 Nginx 配置和签发证书需要 root 权限，请使用 sudo 运行 certup');
  }

  if (!request.yes && deps.confirm) {
    const approved = await deps.confirm(plan);
    if (!approved) {
      return {
        plan,
        applied: false,
        certificateIssued: false,
        verifications: [],
      };
    }
  }

  if (!plan.certbotInstalled) {
    if (request.autoInstall === false) {
      throw new Error(`未检测到 ${deps.provider.name}，请先手动安装或去掉 --no-install`);
    }
    log(`==> 未检测到 ${deps.provider.name}，正在自动安装...`);
    deps.provider.ensureInstalled();
  }

  let certificateIssued = false;
  if (!plan.certExists) {
    log(`==> [1/4] 写入临时 ACME HTTP-01 配置并申请证书 (${plan.certName})...`);
    await deps.proxy.withAcmeBootstrap(plan.domains, plan.acmeRoot, () => {
      deps.provider.issue({
        certName: plan.certName,
        domains: plan.domains,
        acmeRoot: plan.acmeRoot,
        email: plan.email,
      });
    });
    certificateIssued = true;
  } else {
    log(`==> [1/4] 检测到证书 ${plan.certName} 已存在，跳过重复签发。`);
  }

  const certPaths = deps.provider.getCertificatePaths(plan.certName);
  let siteBackupPath: string | undefined;

  if (plan.mode === 'static' && plan.siteName && plan.rootDir) {
    log(`==> [2/4] 写入静态站 HTTPS 配置 (${plan.siteConfigPath}) 并重载 Nginx...`);
    const content = renderStaticSiteConfig({
      primaryDomain: plan.primaryDomain,
      domains: plan.domains,
      rootDir: plan.rootDir,
      acmeRoot: plan.acmeRoot,
      certificatePath: certPaths.fullchainPath,
      certificateKeyPath: certPaths.privkeyPath,
    });
    const applied = deps.proxy.applySite(plan.siteName, content);
    siteBackupPath = applied.backupPath;
  } else if (plan.mode === 'proxy' && plan.siteName && plan.upstream) {
    log(`==> [2/4] 写入反向代理 HTTPS 配置 (${plan.siteConfigPath}) 并重载 Nginx...`);
    const content = renderProxySiteConfig({
      primaryDomain: plan.primaryDomain,
      domains: plan.domains,
      upstream: plan.upstream,
      acmeRoot: plan.acmeRoot,
      certificatePath: certPaths.fullchainPath,
      certificateKeyPath: certPaths.privkeyPath,
    });
    const applied = deps.proxy.applySite(plan.siteName, content);
    siteBackupPath = applied.backupPath;
  } else {
    log('==> [2/4] 纯证书模式，跳过修改业务 Nginx 站点配置。');
  }

  log('==> [3/4] 配置自动续期 reload hook 与定时器...');
  const renewSetup = deps.provider.ensureAutoRenew(deps.proxy.getReloadHookScript());

  if (plan.mode === 'cert-only') {
    log(
      `==> [4/4] 纯证书模式跳过 renew --dry-run（请先确保业务 Nginx 80 端口将 /.well-known/acme-challenge/ 指向 ${plan.acmeRoot}，随后执行 sudo certup renew ${plan.certName} --dry-run 验证续期）。`,
    );
  } else {
    log('==> [4/4] 执行续期演练 (renew --dry-run)...');
    deps.provider.renew({ certName: plan.certName, dryRun: true });
  }

  const shouldVerify = request.verify !== false && plan.mode !== 'cert-only';
  let verifications: VerificationCheck[] = [];
  if (shouldVerify) {
    log('==> 验证外部 HTTPS 与 301 跳转...');
    const verifyFn = deps.verifyFn ?? verifyHttpsSite;
    verifications = await verifyFn(plan.primaryDomain, plan.domains);
  }

  return {
    plan,
    applied: true,
    certificateIssued,
    siteBackupPath,
    hookPath: renewSetup.hookPath,
    timerKind: renewSetup.timerKind,
    verifications,
  };
}

export interface RemoveDomainRequest {
  domain: string;
  certName?: string;
  siteName?: string;
  keepCert?: boolean;
  dryRun?: boolean;
  yes?: boolean;
}

export interface RemoveDomainPlan {
  primaryDomain: string;
  certName: string;
  siteName: string;
  siteConfigPath: string;
  siteExists: boolean;
  siteManagedByCertup: boolean;
  willRemoveSite: boolean;
  certExists: boolean;
  willDeleteCert: boolean;
}

export interface RemoveDomainResult {
  plan: RemoveDomainPlan;
  applied: boolean;
  siteRemoved: boolean;
  certificateDeleted: boolean;
}

export interface RemoveWorkflowDeps {
  proxy: ProxyAdapter;
  provider: CertProvider;
  log?: (message: string) => void;
  confirm?: (plan: RemoveDomainPlan) => Promise<boolean>;
  isRoot?: () => boolean;
}

export function buildRemovePlan(
  request: RemoveDomainRequest,
  deps: Pick<RemoveWorkflowDeps, 'proxy' | 'provider'>,
): RemoveDomainPlan {
  const primaryDomain = normalizeDomain(request.domain);
  const certName = validateCertName(request.certName ?? primaryDomain);
  const siteName = validateSiteName(request.siteName ?? domainToSiteName(primaryDomain));

  const siteConfigPath = deps.proxy.siteConfigPath(siteName);
  const siteExists = deps.proxy.siteExists(siteName);
  const siteManagedByCertup = siteExists && deps.proxy.isManagedSite(siteName);
  const willRemoveSite = siteExists && siteManagedByCertup;

  const certExists = deps.provider.certificateExists(certName);
  const willDeleteCert = certExists && !request.keepCert;

  return {
    primaryDomain,
    certName,
    siteName,
    siteConfigPath,
    siteExists,
    siteManagedByCertup,
    willRemoveSite,
    certExists,
    willDeleteCert,
  };
}

export async function runRemoveWorkflow(
  request: RemoveDomainRequest,
  deps: RemoveWorkflowDeps,
): Promise<RemoveDomainResult> {
  const log = deps.log ?? ((msg: string) => console.log(msg));
  const plan = buildRemovePlan(request, deps);

  if (request.dryRun || (!plan.willRemoveSite && !plan.willDeleteCert)) {
    return {
      plan,
      applied: false,
      siteRemoved: false,
      certificateDeleted: false,
    };
  }

  const checkRoot = deps.isRoot ?? (() => (typeof process.getuid === 'function' ? process.getuid() === 0 : true));
  if (!checkRoot()) {
    throw new Error('移除 Nginx 配置或删除证书需要 root 权限，请使用 sudo 运行 certup');
  }

  if (!request.yes && deps.confirm) {
    const approved = await deps.confirm(plan);
    if (!approved) {
      return {
        plan,
        applied: false,
        siteRemoved: false,
        certificateDeleted: false,
      };
    }
  }

  let siteRemoved = false;
  if (plan.willRemoveSite) {
    log(`==> [1/2] 移除 certup 托管的 Nginx 配置 (${plan.siteConfigPath}) 并重载 Nginx...`);
    deps.proxy.removeSite(plan.siteName);
    siteRemoved = true;
  } else if (plan.siteExists && !plan.siteManagedByCertup) {
    log(`==> [1/2] 跳过非 certup 托管的 Nginx 配置 (${plan.siteConfigPath})，请按需手动清理。`);
  }

  let certificateDeleted = false;
  if (plan.willDeleteCert) {
    log(`==> [2/2] 删除 Certbot 证书 (${plan.certName})...`);
    deps.provider.deleteCertificate(plan.certName);
    certificateDeleted = true;
  }

  return {
    plan,
    applied: true,
    siteRemoved,
    certificateDeleted,
  };
}
