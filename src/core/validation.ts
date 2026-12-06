const DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const CERT_NAME_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_PATH_RE = /^\/[-A-Za-z0-9._/]+$/;
const SITE_NAME_RE = /^[A-Za-z0-9._-]+\.conf$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeDomain(input: string): string {
  const domain = input.trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN_RE.test(domain)) {
    throw new Error(`域名格式不合法: ${input}`);
  }
  return domain;
}

export function normalizeDomains(inputs: string[], includeWww: boolean): string[] {
  if (inputs.length === 0) {
    throw new Error('请至少指定一个域名');
  }
  const seen = new Set<string>();
  const domains: string[] = [];

  for (const raw of inputs) {
    const domain = normalizeDomain(raw);
    if (!seen.has(domain)) {
      seen.add(domain);
      domains.push(domain);
    }
  }

  if (includeWww) {
    const primary = domains[0]!;
    if (!primary.startsWith('www.')) {
      const www = normalizeDomain(`www.${primary}`);
      if (!seen.has(www)) {
        seen.add(www);
        domains.push(www);
      }
    }
  }

  return domains;
}

export function validateCertName(input: string): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes('..') || !CERT_NAME_RE.test(trimmed)) {
    throw new Error(`证书名称不合法: ${input}`);
  }
  return trimmed;
}

export function validateAbsolutePath(input: string, label: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/') || trimmed.includes('..') || !SAFE_PATH_RE.test(trimmed)) {
    throw new Error(`${label} 必须是安全的绝对路径: ${input}`);
  }
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
}

export function validateSiteName(input: string): string {
  const trimmed = input.trim();
  if (!SITE_NAME_RE.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Nginx 站点文件名不合法（需以 .conf 结尾且不含路径分隔符）: ${input}`);
  }
  return trimmed;
}

export function validateEmail(input: string): string {
  const trimmed = input.trim();
  if (!EMAIL_RE.test(trimmed)) {
    throw new Error(`邮箱格式不合法: ${input}`);
  }
  return trimmed;
}

export function normalizeUpstream(input: string): string {
  const trimmed = input.trim();
  if (/^\d{1,5}$/.test(trimmed)) {
    const port = Number(trimmed);
    if (port < 1 || port > 65535) {
      throw new Error(`代理端口超出范围 (1-65535): ${input}`);
    }
    return `http://127.0.0.1:${port}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`代理上游地址不合法（示例: 3000 或 http://127.0.0.1:3000）: ${input}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`代理上游协议仅支持 http 或 https: ${input}`);
  }

  return trimmed.replace(/\/+$/, '');
}

export function domainToSiteName(primaryDomain: string): string {
  return `${primaryDomain.replace(/\./g, '-')}.conf`;
}
