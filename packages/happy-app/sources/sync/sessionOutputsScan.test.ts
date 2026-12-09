import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake server: dense or gapped seqs, every 100th message carries a link.
const server = vi.hoisted(() => ({
    seqs: [] as number[],
    kv: null as { value: string; version: number } | null,
    calls: [] as Array<{ fromSeq?: number; toSeq?: number; limit?: number }>,
    signals: [] as AbortSignal[],
    hold: false,
}));

function message(seq: number) {
    return {
        seq,
        message: {
            role: 'agent',
            id: `m${seq}`,
            localId: null,
            createdAt: seq * 1000,
            isSidechain: false,
            content: seq % 100 === 0 ? [{ type: 'text', text: `see https://x.test/p${seq}` }] : [{ type: 'text', text: 'plain' }],
        },
    };
}

vi.mock('@/sync/sync', () => ({
    sync: {
        getCredentials: () => ({ token: 't', secret: 's' }),
        encryption: {
            encryptRaw: async (value: unknown) => JSON.stringify(value),
            decryptRaw: async (value: string) => JSON.parse(value),
        },
        // Newest probe (the regular messages route, limit 1).
        fetchMessagesForScan: async () => {
            server.calls.push({ limit: 1 });
            const page = [...server.seqs].sort((a, b) => b - a).slice(0, 1);
            // Turn-end records (seq % 7 === 0) normalize to nothing but still hold seqs.
            return { messages: page.filter((s) => s % 7 !== 0).map(message), hasMore: server.seqs.length > 1, minSeq: page[0] ?? null, maxSeq: page[0] ?? null };
        },
        fetchMessagesScanRange: async (_sessionId: string, range: { fromSeq: number; toSeq: number }, signal?: AbortSignal) => {
            server.calls.push({ fromSeq: range.fromSeq, toSeq: range.toSeq });
            if (signal) server.signals.push(signal);
            if (server.hold) {
                // A slow download: resolves only when aborted.
                await new Promise((resolve) => signal?.addEventListener('abort', resolve));
                return null;
            }
            return server.seqs
                .filter((s) => s >= range.fromSeq && s < range.toSeq)
                .filter((s) => s % 7 !== 0 || s % 100 === 0)
                .map(message);
        },
    },
}));

vi.mock('@/sync/apiKv', () => ({
    kvGet: async () => (server.kv ? { key: 'k', ...server.kv } : null),
    kvMutate: async (_c: unknown, mutations: Array<{ value: string; version: number }>) => {
        const current = server.kv?.version ?? -1;
        if (mutations[0].version !== current) {
            return { success: false, errors: [{ key: 'k', error: 'version-mismatch', version: current, value: server.kv?.value ?? null }] };
        }
        server.kv = { value: mutations[0].value, version: current + 1 };
        return { success: true, results: [{ key: 'k', version: current + 1 }] };
    },
}));

vi.mock('@/sync/storage', () => ({
    getSession: () => ({ metadata: { path: '/w', homeDir: '/home/me' } }),
}));

async function scanToEnd(sessionId: string) {
    const { subscribeSessionOutputs, getSessionOutputsState } = await import('./sessionOutputsScan');
    const unsubscribe = subscribeSessionOutputs(sessionId, () => {});
    for (let i = 0; i < 200; i++) {
        const state = getSessionOutputsState(sessionId);
        if (state.ready && !state.scanning && server.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // let the run loop finish its last publish
    await new Promise((resolve) => setTimeout(resolve, 20));
    unsubscribe();
    return getSessionOutputsState(sessionId);
}

describe('session outputs scan', () => {
    beforeEach(() => {
        vi.resetModules();
        server.kv = null;
        server.calls = [];
        server.signals = [];
        server.hold = false;
    });

    it('scans a whole dense history in parallel windows and saves the index', async () => {
        server.seqs = Array.from({ length: 2300 }, (_, i) => i + 1);
        const state = await scanToEnd('s1');
        expect(state.entries).toHaveLength(23);
        const saved = JSON.parse(server.kv!.value);
        expect(saved).toMatchObject({ lowSeq: 1, highSeq: 2300 });
        // 2300 seqs → 3 ranges of 1000, tiling exactly
        expect(server.calls.filter((c) => c.fromSeq !== undefined)).toEqual([
            { fromSeq: 1301, toSeq: 2301 }, { fromSeq: 301, toSeq: 1301 }, { fromSeq: 1, toSeq: 301 },
        ]);
    });

    it('never leaves a hole when seqs have gaps', async () => {
        server.seqs = Array.from({ length: 3000 }, (_, i) => i + 1).filter((s) => s % 3 !== 0);
        const state = await scanToEnd('s2');
        const expected = server.seqs.filter((s) => s % 100 === 0).length;
        expect(state.entries).toHaveLength(expected);
        expect(JSON.parse(server.kv!.value).lowSeq).toBe(1);
    });

    it('reopening with a saved index only reads the newer messages', async () => {
        server.seqs = Array.from({ length: 2300 }, (_, i) => i + 1);
        await scanToEnd('s3');
        vi.resetModules();
        server.calls = [];
        server.seqs.push(...Array.from({ length: 100 }, (_, i) => 2301 + i)); // adds p2400
        const state = await scanToEnd('s3');
        expect(state.entries).toHaveLength(24);
        expect(server.calls.filter((c) => c.fromSeq !== undefined)).toEqual([{ fromSeq: 2301, toSeq: 2401 }]);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ lowSeq: 1, highSeq: 2400 });
    });

    it('still scans when the newest messages normalize to nothing', async () => {
        // 2303 and the run of turn-end records above the last real message
        server.seqs = Array.from({ length: 2303 }, (_, i) => i + 1);
        const state = await scanToEnd('s5');
        expect(state.entries).toHaveLength(23);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ lowSeq: 1, highSeq: 2303 });
    });

    it('stops downloading as soon as nobody is listening', async () => {
        server.seqs = Array.from({ length: 5000 }, (_, i) => i + 1);
        server.hold = true;
        const { subscribeSessionOutputs } = await import('./sessionOutputsScan');
        const unsubscribe = subscribeSessionOutputs('s6', () => {});
        for (let i = 0; i < 100 && server.signals.length < 4; i++) await new Promise((r) => setTimeout(r, 5));
        expect(server.signals).toHaveLength(4);
        expect(server.signals.some((sig) => sig.aborted)).toBe(false);
        unsubscribe();
        expect(server.signals.every((sig) => sig.aborted)).toBe(true);
        await new Promise((r) => setTimeout(r, 20));
        expect(server.calls.filter((c) => c.fromSeq !== undefined)).toHaveLength(4);
    });

    it('folds in an index another device saved meanwhile', async () => {
        server.seqs = Array.from({ length: 600 }, (_, i) => i + 1);
        // Another device already covered the top 300 and found an extra entry.
        server.kv = {
            version: 7,
            value: JSON.stringify({
                v: 1, lowSeq: 301, highSeq: 600,
                entries: [{ key: 'https://other.test/x', kind: 'link', url: 'https://other.test/x', urlAt: 1, label: null, labelAt: -1, firstSeq: 450, firstAt: 450000, lastAt: 450000, versions: ['https://other.test/x'] }],
            }),
        };
        const state = await scanToEnd('s4');
        expect(state.entries.map((e) => e.key).sort()).toEqual([
            'https://other.test/x',
            'https://x.test/p100', 'https://x.test/p200', 'https://x.test/p300',
        ]);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ lowSeq: 1, highSeq: 600 });
    });
});
