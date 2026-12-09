import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake server: dense or gapped seqs, every 100th message carries a link,
// and seqs ≡ 125 (mod 250) are large records (a reply bundled with a big
// command) that also carry a link.
const server = vi.hoisted(() => ({
    seqs: [] as number[],
    kv: null as { value: string; version: number } | null,
    calls: [] as Array<{ fromSeq?: number; toSeq?: number; limit?: number; pass?: 'small' | 'large' }>,
    signals: [] as AbortSignal[],
    hold: false,
}));

const isLarge = (seq: number) => seq % 250 === 125;

function message(seq: number) {
    return {
        seq,
        message: {
            role: 'agent',
            id: `m${seq}`,
            localId: null,
            createdAt: seq * 1000,
            isSidechain: false,
            content: isLarge(seq)
                ? [{ type: 'text', text: `big https://x.test/big${seq}` }]
                : seq % 100 === 0 ? [{ type: 'text', text: `see https://x.test/p${seq}` }] : [{ type: 'text', text: 'plain' }],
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
        fetchMessagesScanRange: async (_sessionId: string, range: { fromSeq: number; toSeq: number; maxBytes?: number; minBytes?: number }, signal?: AbortSignal) => {
            const pass = range.minBytes !== undefined ? 'large' : 'small';
            server.calls.push({ fromSeq: range.fromSeq, toSeq: range.toSeq, pass });
            if (signal) server.signals.push(signal);
            if (server.hold) {
                // A slow download: resolves only when aborted.
                await new Promise((resolve) => signal?.addEventListener('abort', resolve));
                return null;
            }
            return server.seqs
                .filter((s) => s >= range.fromSeq && s < range.toSeq)
                .filter((s) => (pass === 'large') === isLarge(s))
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

    const smallLinks = (seqs: number[]) => seqs.filter((s) => s % 100 === 0 && !isLarge(s)).length;
    // large records that are also turn-end records (seq % 7 === 0, e.g. 875) carry nothing
    const largeLinks = (seqs: number[]) => seqs.filter((s) => isLarge(s) && s % 7 !== 0).length;
    const ranges = (pass: 'small' | 'large') => server.calls.filter((c) => c.pass === pass).map(({ fromSeq, toSeq }) => ({ fromSeq, toSeq }));

    it('scans small records first, then the large ones, and saves both ranges', async () => {
        server.seqs = Array.from({ length: 2300 }, (_, i) => i + 1);
        const state = await scanToEnd('s1');
        // the large records' links are found too (125, 375, … 2125, minus 875)
        expect(state.entries).toHaveLength(smallLinks(server.seqs) + largeLinks(server.seqs));
        expect(largeLinks(server.seqs)).toBe(8);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ v: 2, small: { low: 1, high: 2300 }, large: { low: 1, high: 2300 } });
        // ranges tile exactly; the small pass runs to the start before the large one begins
        expect(ranges('small')).toEqual([{ fromSeq: 1301, toSeq: 2301 }, { fromSeq: 301, toSeq: 1301 }, { fromSeq: 1, toSeq: 301 }]);
        // the large pass walks down one short range at a time, saving after each
        expect(ranges('large')).toEqual([2001, 1701, 1401, 1101, 801, 501, 201, 1].map((from, i, all) => ({ fromSeq: from, toSeq: i === 0 ? 2301 : all[i - 1] })));
        const firstLarge = server.calls.findIndex((c) => c.pass === 'large');
        expect(server.calls.slice(firstLarge).some((c) => c.pass === 'small')).toBe(false);
    });

    it('never leaves a hole when seqs have gaps', async () => {
        server.seqs = Array.from({ length: 3000 }, (_, i) => i + 1).filter((s) => s % 3 !== 0);
        const state = await scanToEnd('s2');
        expect(state.entries).toHaveLength(smallLinks(server.seqs) + largeLinks(server.seqs));
        expect(JSON.parse(server.kv!.value)).toMatchObject({ small: { low: 1 }, large: { low: 1 } });
    });

    it('reopening with a saved index only reads the newer messages', async () => {
        server.seqs = Array.from({ length: 2300 }, (_, i) => i + 1);
        await scanToEnd('s3');
        vi.resetModules();
        server.calls = [];
        server.seqs.push(...Array.from({ length: 100 }, (_, i) => 2301 + i)); // adds p2400 and big2375
        const state = await scanToEnd('s3');
        expect(state.entries).toHaveLength(smallLinks(server.seqs) + largeLinks(server.seqs));
        expect(ranges('small')).toEqual([{ fromSeq: 2301, toSeq: 2401 }]);
        expect(ranges('large')).toEqual([{ fromSeq: 2301, toSeq: 2401 }]);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ small: { low: 1, high: 2400 }, large: { low: 1, high: 2400 } });
    });

    it('still scans when the newest messages normalize to nothing', async () => {
        // 2303 and the run of turn-end records above the last real message
        server.seqs = Array.from({ length: 2303 }, (_, i) => i + 1);
        const state = await scanToEnd('s5');
        expect(state.entries).toHaveLength(smallLinks(server.seqs) + largeLinks(server.seqs));
        expect(JSON.parse(server.kv!.value)).toMatchObject({ small: { low: 1, high: 2303 }, large: { low: 1, high: 2303 } });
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

    it('keeps a v1 index (1.3.75/1.3.76) and only redoes the large records', async () => {
        server.seqs = Array.from({ length: 600 }, (_, i) => i + 1);
        // A small-records-only scan saved by 1.3.76: complete range, no large links.
        server.kv = {
            version: 3,
            value: JSON.stringify({
                v: 1, lowSeq: 1, highSeq: 600,
                entries: [{ key: 'https://x.test/p100', kind: 'link', url: 'https://x.test/p100', urlAt: 100000, label: null, labelAt: -1, firstSeq: 100, firstAt: 100000, lastAt: 100000, versions: ['https://x.test/p100'] }],
            }),
        };
        const state = await scanToEnd('s7');
        expect(ranges('small')).toEqual([]);
        expect(ranges('large')).toEqual([{ fromSeq: 301, toSeq: 601 }, { fromSeq: 1, toSeq: 301 }]);
        expect(state.entries.map((e) => e.key).sort()).toEqual(['https://x.test/big125', 'https://x.test/big375', 'https://x.test/p100']);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ v: 2, small: { low: 1, high: 600 }, large: { low: 1, high: 600 } });
    });

    it('on computers, finishes a session left half-scanned in the background', async () => {
        server.seqs = Array.from({ length: 1200 }, (_, i) => i + 1);
        const mod = await import('./sessionOutputsScan');
        mod.enableSessionOutputsBackground();
        // Open s8 and leave while the first downloads are still in flight.
        server.hold = true;
        const leave = mod.subscribeSessionOutputs('s8', () => {});
        for (let i = 0; i < 100 && server.signals.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
        leave();
        server.hold = false;
        // Nobody is looking at s8 any more, yet it gets finished.
        for (let i = 0; i < 200; i++) {
            const state = mod.getSessionOutputsState('s8');
            if (!state.scanning && server.kv && JSON.parse(server.kv.value).large?.low === 1) break;
            await new Promise((r) => setTimeout(r, 5));
        }
        expect(JSON.parse(server.kv!.value)).toMatchObject({ small: { low: 1, high: 1200 }, large: { low: 1, high: 1200 } });
        expect(mod.getSessionOutputsState('s8').entries).toHaveLength(smallLinks(server.seqs) + largeLinks(server.seqs));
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
            'https://x.test/big125', 'https://x.test/big375',
            'https://x.test/p100', 'https://x.test/p200', 'https://x.test/p300',
        ]);
        expect(JSON.parse(server.kv!.value)).toMatchObject({ small: { low: 1, high: 600 }, large: { low: 1, high: 600 } });
    });
});
