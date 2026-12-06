export interface ProxyEnvironment {
  name: string;
  binaryPath: string;
  configDir: string;
}

export interface SiteApplyResult {
  targetPath: string;
  backupPath?: string;
}

export interface ProxyAdapter {
  readonly name: string;
  detect(): ProxyEnvironment;
  siteConfigPath(siteName: string): string;
  siteExists(siteName: string): boolean;
  withAcmeBootstrap<T>(
    domains: string[],
    acmeRoot: string,
    task: () => Promise<T> | T,
  ): Promise<T>;
  applySite(siteName: string, content: string): SiteApplyResult;
  reload(): void;
  getReloadHookScript(): string;
}
