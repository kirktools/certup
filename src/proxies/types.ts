export interface ProxyEnvironment {
  name: string;
  binaryPath: string;
  configDir: string;
}

export interface SiteApplyResult {
  targetPath: string;
  backupPath?: string;
}

export interface SiteRemoveResult {
  removedPath?: string;
}

export interface ProxyAdapter {
  readonly name: string;
  detect(): ProxyEnvironment;
  siteConfigPath(siteName: string): string;
  siteExists(siteName: string): boolean;
  isManagedSite(siteName: string): boolean;
  withAcmeBootstrap<T>(
    domains: string[],
    acmeRoot: string,
    task: () => Promise<T> | T,
  ): Promise<T>;
  applySite(siteName: string, content: string): SiteApplyResult;
  removeSite(siteName: string): SiteRemoveResult;
  reload(): void;
  getReloadHookScript(): string;
}
