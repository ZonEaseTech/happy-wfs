/**
 * Low-level ripgrep wrapper - just arguments in, string out
 */

import { spawn } from 'child_process';
import { projectPath } from '@/projectPath';
import { join, resolve } from 'path';

export interface RipgrepResult {
    exitCode: number
    stdout: string
    stderr: string
}

export interface RipgrepOptions {
    cwd?: string
}

/**
 * About as much as one reply can carry. A folder with up to about 160,000 files
 * comes whole; a home folder holds more.
 */
const MAX_STDOUT_BYTES = 13 * 1024 * 1024;

/**
 * What is kept of longer output. Not all that would fit, because the app stops
 * responding while it reads the list, and a phone needs seconds for a long one.
 */
const CUT_STDOUT_BYTES = 5 * 1024 * 1024;

/**
 * Run ripgrep with the given arguments
 * @param args - Array of command line arguments to pass to ripgrep
 * @param options - Options for ripgrep execution
 * @returns Promise with exit code, stdout and stderr
 */
export function run(args: string[], options?: RipgrepOptions): Promise<RipgrepResult> {
    const RUNNER_PATH = resolve(join(projectPath(), 'scripts', 'ripgrep_launcher.cjs'));
    return new Promise((resolve, reject) => {
        const child = spawn('node', [RUNNER_PATH, JSON.stringify(args)], {
            stdio: ['pipe', 'pipe', 'pipe'],
            cwd: options?.cwd
        });

        const stdout: Buffer[] = [];
        let stdoutBytes = 0;
        let stderr = '';

        child.stdout.on('data', (data: Buffer) => {
            stdout.push(data);
            stdoutBytes += data.length;
            if (stdoutBytes <= MAX_STDOUT_BYTES) return;

            // An rg started by the launcher does not get the signal. It stops once
            // it writes to the closed pipe, so answer without waiting for 'close'.
            child.stdout.destroy();
            child.kill();
            const output = Buffer.concat(stdout);
            const end = output.lastIndexOf('\n', CUT_STDOUT_BYTES - 1) + 1;
            resolve({ exitCode: 0, stdout: output.toString('utf8', 0, end), stderr });
        });

        child.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        child.on('close', (code) => {
            resolve({
                exitCode: code || 0,
                stdout: Buffer.concat(stdout).toString(),
                stderr
            });
        });

        child.on('error', (err) => {
            reject(err);
        });
    });
}