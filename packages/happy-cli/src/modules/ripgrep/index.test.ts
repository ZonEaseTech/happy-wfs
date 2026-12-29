/**
 * Tests for low-level ripgrep wrapper
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { run } from './index'

describe('ripgrep low-level wrapper', () => {
    it('should get version', async () => {
        const result = await run(['--version'])
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('ripgrep')
    })
    
    it('should search for pattern', async () => {
        const result = await run(['describe', 'src/modules/ripgrep/index.test.ts'])
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('describe')
    })
    
    it('should return exit code 1 for no matches', async () => {
        const result = await run(['ThisPatternShouldNeverMatch999', 'package.json'])
        expect(result.exitCode).toBe(1)
        expect(result.stdout).toBe('')
    })
    
    it('should handle JSON output', async () => {
        const result = await run(['--json', 'describe', 'src/modules/ripgrep/index.test.ts'])
        expect(result.exitCode).toBe(0)
        
        // Parse first line to check it's valid JSON
        const lines = result.stdout.trim().split('\n')
        const firstLine = JSON.parse(lines[0])
        expect(firstLine).toHaveProperty('type')
    })
    
    it('should respect custom working directory', async () => {
        const result = await run(['describe', 'index.test.ts'], { cwd: 'src/modules/ripgrep' })
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('describe')
    })

    /** Output of this many lines. Three bytes per character, so counting characters would come out too low. */
    async function runOnLines(count: number) {
        const dir = mkdtempSync(join(tmpdir(), 'happy-ripgrep-'))
        try {
            const lines = Array.from({ length: count }, (_, i) => `合同/报价单/${i}.txt\n`).join('')
            writeFileSync(join(dir, 'long.txt'), lines)
            const result = await run(['', 'long.txt'], { cwd: dir })
            return { lines, result, sent: Buffer.byteLength(lines), kept: Buffer.byteLength(result.stdout) }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    }

    it('should return long output whole while a reply can carry it', async () => {
        const { lines, result, sent } = await runOnLines(460_000)
        expect(sent).toBeGreaterThan(12 * 1024 * 1024)
        expect(result.exitCode).toBe(0)
        expect(result.stdout === lines).toBe(true)
    })

    it('should cut longer output at a line end', async () => {
        const { lines, result, sent, kept } = await runOnLines(500_000)
        expect(sent).toBeGreaterThan(13 * 1024 * 1024)
        expect(result.exitCode).toBe(0)
        expect(result.stdout.endsWith('.txt\n')).toBe(true)
        expect(lines.startsWith(result.stdout)).toBe(true)
        expect(kept).toBeLessThanOrEqual(5 * 1024 * 1024)
        expect(kept).toBeGreaterThan(5 * 1024 * 1024 - 100)
    })
})