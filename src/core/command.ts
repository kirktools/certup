import { spawnSync } from 'node:child_process';

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  env?: NodeJS.ProcessEnv;
  stdio?: 'pipe' | 'inherit';
}

export interface CommandRunner {
  run(command: string, args: string[], options?: CommandOptions): CommandResult;
  which(binary: string): string | null;
}

export class SystemCommandRunner implements CommandRunner {
  run(command: string, args: string[], options: CommandOptions = {}): CommandResult {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      stdio: options.stdio ?? 'pipe',
      env: options.env ?? process.env,
    });

    if (result.error) {
      throw new Error(`执行命令失败 (${command}): ${result.error.message}`);
    }

    return {
      status: result.status ?? 1,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
    };
  }

  which(binary: string): string | null {
    const result = spawnSync('which', [binary], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    if (result.status !== 0 || !result.stdout) {
      return null;
    }
    const resolved = result.stdout.trim().split('\n')[0]?.trim();
    return resolved || null;
  }
}

export function assertCommandSuccess(
  result: CommandResult,
  label: string,
): CommandResult {
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(detail ? `${label}失败: ${detail}` : `${label}失败 (exit ${result.status})`);
  }
  return result;
}
