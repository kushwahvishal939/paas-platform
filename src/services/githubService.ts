import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { logger } from '../utils/logger';

const execAsync = promisify(exec);

export interface CloneOptions {
  repoUrl: string;
  branch?: string;
  /** GitHub personal access token for private repos */
  token?: string;
  /** Subdirectory within the repo to use as source (monorepo support) */
  subdir?: string;
}

export interface CloneResult {
  /** Absolute path to the cloned source directory */
  sourceDir: string;
  /** Temp directory to clean up after build */
  cleanupDir: string;
  commit: string;
  branch: string;
}

/**
 * Clone a GitHub repository to a temporary directory.
 * Supports public repos, private repos (via token), branches, tags, and subdirectories.
 */
export async function cloneRepo(options: CloneOptions): Promise<CloneResult> {
  const { repoUrl, branch, token, subdir } = options;

  // Validate URL format
  if (!isValidGitUrl(repoUrl)) {
    throw new Error(`Invalid repository URL: ${repoUrl}`);
  }

  // Create temp directory
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'paas-clone-'));

  try {
    // Build the clone URL — inject token for private repos
    const cloneUrl = token ? injectToken(repoUrl, token) : repoUrl;

    const branchArgs = branch ? `--branch ${branch}` : '';

    logger.info('Cloning repository', {
      repo: repoUrl,
      branch: branch || 'default',
      target: tmpDir,
    });

    // Shallow clone (depth=1) for speed — we only need the latest commit
    await execAsync(
      `git clone --depth 1 ${branchArgs} -- "${cloneUrl}" "${tmpDir}/repo"`,
      {
        timeout: 120_000, // 2 min timeout
        maxBuffer: 50 * 1024 * 1024,
        env: {
          ...process.env,
          // Prevent git from prompting for credentials
          GIT_TERMINAL_PROMPT: '0',
        },
      }
    );

    // Get commit hash
    const { stdout: commitHash } = await execAsync('git rev-parse HEAD', {
      cwd: `${tmpDir}/repo`,
    });

    // Get branch name
    const { stdout: branchName } = await execAsync(
      'git rev-parse --abbrev-ref HEAD',
      { cwd: `${tmpDir}/repo` }
    );

    // Determine source directory
    let sourceDir = `${tmpDir}/repo`;
    if (subdir) {
      sourceDir = path.join(sourceDir, subdir);
      if (!fs.existsSync(sourceDir)) {
        throw new Error(`Subdirectory '${subdir}' not found in repository`);
      }
    }

    // Remove .git directory to reduce build context size
    await fs.promises.rm(`${tmpDir}/repo/.git`, { recursive: true, force: true });

    logger.info('Repository cloned', {
      repo: repoUrl,
      commit: commitHash.trim().substring(0, 8),
      sourceDir,
    });

    return {
      sourceDir,
      cleanupDir: tmpDir,
      commit: commitHash.trim(),
      branch: branchName.trim(),
    };
  } catch (error: any) {
    // Clean up on failure
    await cleanup(tmpDir);

    // Sanitize error message to avoid leaking tokens
    const sanitized = error.message.replace(/https:\/\/[^@]+@/g, 'https://***@');
    throw new Error(`Failed to clone repository: ${sanitized}`);
  }
}

/**
 * Remove the temporary clone directory after the build is complete.
 */
export async function cleanup(dir: string): Promise<void> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
    logger.debug('Cleaned up temp directory', { dir });
  } catch {
    logger.warn('Failed to clean up temp directory', { dir });
  }
}

/**
 * Validate that a URL looks like a git repository.
 */
function isValidGitUrl(url: string): boolean {
  // HTTPS format: https://github.com/owner/repo.git or https://github.com/owner/repo
  const httpsPattern = /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[\w.-]+\/[\w.-]+(\.git)?$/;
  // Also allow generic HTTPS git URLs
  const genericHttps = /^https:\/\/[\w.-]+\/[\w./-]+(\.git)?$/;
  return httpsPattern.test(url) || genericHttps.test(url);
}

/**
 * Inject a personal access token into an HTTPS git URL for private repo access.
 * https://github.com/owner/repo → https://<token>@github.com/owner/repo
 */
function injectToken(url: string, token: string): string {
  return url.replace('https://', `https://${token}@`);
}
