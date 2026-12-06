export interface VerificationCheck {
  url: string;
  ok: boolean;
  status?: number;
  location?: string;
  error?: string;
}

export interface VerifierOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function verifyHttpsSite(
  primaryDomain: string,
  domains: string[],
  options: VerifierOptions = {},
): Promise<VerificationCheck[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const checks: VerificationCheck[] = [];

  const targets: Array<{ url: string; expectRedirectToPrimary: boolean }> = [
    { url: `https://${primaryDomain}/`, expectRedirectToPrimary: false },
    { url: `http://${primaryDomain}/`, expectRedirectToPrimary: true },
  ];

  for (const domain of domains) {
    if (domain !== primaryDomain) {
      targets.push({ url: `https://${domain}/`, expectRedirectToPrimary: true });
    }
  }

  for (const target of targets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(target.url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      const location = response.headers.get('location') ?? undefined;
      const ok = target.expectRedirectToPrimary
        ? response.status >= 300 &&
          response.status < 400 &&
          Boolean(location?.startsWith(`https://${primaryDomain}`))
        : response.status >= 200 && response.status < 400;

      checks.push({
        url: target.url,
        ok,
        status: response.status,
        location,
      });
    } catch (error) {
      checks.push({
        url: target.url,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return checks;
}
