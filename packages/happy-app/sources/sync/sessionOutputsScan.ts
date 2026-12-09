/**
 * Session outputs index: the list of prototypes / files / links a session
 * produced, built once from its history and kept in the account KV so the
 * panel opens instantly on every device afterwards.
 *
 * Long sessions run to tens of thousands of messages and ~100MB encrypted,
 * so the first build scans the history directly (several pages in flight,
 * nothing pushed into the chat store) and saves after every batch. The saved
 * index records the contiguous seq range it covers; a later open only scans
 * what is newer than that range, and resumes an unfinished scan where it
 * stopped.
 */
import { kvGet, kvMutate } from '@/sync/apiKv';
import { getSession } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { OutputCollector, type OutputEntry } from '@/components/sessionOutputs/collectSessionOutputs';

// Each request covers a seq range of this size, minus the large records
// (file reads, command output) the server leaves out above MAX_BYTES.
const RANGE_SIZE = 1000;
const MAX_BYTES = 32 * 1024;
const PARALLEL_RANGES = 4;
const RETRY_DELAY_MS = 3000;

type StoredIndex = {
    v: 1;
    /** Scanned seq range, contiguous: lowSeq..highSeq. Empty when lowSeq > highSeq. */
    lowSeq: number;
    highSeq: number;
    entries: OutputEntry[];
};

export type SessionOutputsScanState = {
    entries: OutputEntry[];
    /** Index (saved or in progress) has been read; false until the first KV answer. */
    ready: boolean;
    /** Still reading history the index does not cover yet. */
    scanning: boolean;
};

const kvKey = (sessionId: string) => `session-outputs:v1:${sessionId}`;

type Scan = {
    state: SessionOutputsScanState;
    listeners: Set<() => void>;
    running: boolean;
    kvVersion: number;
    lowSeq: number;
    highSeq: number;
    /** Aborts the downloads in flight once nobody is listening any more. */
    controller: AbortController | null;
};

const scans = new Map<string, Scan>();

function getScan(sessionId: string): Scan {
    let scan = scans.get(sessionId);
    if (!scan) {
        scan = {
            state: { entries: [], ready: false, scanning: false },
            listeners: new Set(),
            running: false,
            kvVersion: -1,
            lowSeq: 1,
            highSeq: 0,
            controller: null,
        };
        scans.set(sessionId, scan);
    }
    return scan;
}

function publish(scan: Scan, patch: Partial<SessionOutputsScanState>) {
    scan.state = { ...scan.state, ...patch };
    scan.listeners.forEach((listener) => listener());
}

function collectorFor(sessionId: string): OutputCollector {
    const metadata = getSession(sessionId)?.metadata;
    return new OutputCollector({ cwd: metadata?.path ?? null, homeDir: metadata?.homeDir ?? null });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function decodeIndex(value: string | null): Promise<StoredIndex | null> {
    if (!value) return null;
    const decoded = await sync.encryption.decryptRaw(value) as StoredIndex | null;
    return decoded && decoded.v === 1 && Array.isArray(decoded.entries) ? decoded : null;
}

/** Two scanned ranges joined; a gap between them keeps only the newer one. */
function joinRanges(a: { lowSeq: number; highSeq: number }, b: { lowSeq: number; highSeq: number }) {
    if (a.lowSeq > a.highSeq) return b;
    if (b.lowSeq > b.highSeq) return a;
    if (a.lowSeq <= b.highSeq + 1 && b.lowSeq <= a.highSeq + 1) {
        return { lowSeq: Math.min(a.lowSeq, b.lowSeq), highSeq: Math.max(a.highSeq, b.highSeq) };
    }
    return a.highSeq > b.highSeq ? a : b;
}

async function save(sessionId: string, scan: Scan, collector: OutputCollector) {
    const credentials = sync.getCredentials();
    if (!credentials) return;
    for (let attempt = 0; attempt < 3; attempt++) {
        const index: StoredIndex = { v: 1, lowSeq: scan.lowSeq, highSeq: scan.highSeq, entries: collector.toEntries() };
        const result = await kvMutate(credentials, [{
            key: kvKey(sessionId),
            value: await sync.encryption.encryptRaw(index),
            version: scan.kvVersion,
        }]);
        if (result.success) {
            scan.kvVersion = result.results[0]?.version ?? scan.kvVersion;
            return;
        }
        // Another device saved meanwhile: fold its index in and try again.
        const conflict = result.errors[0];
        scan.kvVersion = conflict?.version ?? scan.kvVersion;
        const theirs = await decodeIndex(conflict?.value ?? null);
        if (theirs) {
            collector.addEntries(theirs.entries);
            const joined = joinRanges(scan, theirs);
            scan.lowSeq = joined.lowSeq;
            scan.highSeq = joined.highSeq;
        }
    }
}

async function run(sessionId: string, scan: Scan) {
    const active = () => scan.listeners.size > 0;
    // Busy from the start: between reading the saved index and knowing
    // whether anything is missing, the panel shouldn't flash "nothing here".
    publish(scan, { scanning: true });
    const credentials = sync.getCredentials();
    const collector = collectorFor(sessionId);
    // Reopened in this app run: continue from what is already in memory.
    collector.addEntries(scan.state.entries);

    // 1. Saved index — shown at once.
    while (active() && !scan.state.ready) {
        try {
            const item = credentials ? await kvGet(credentials, kvKey(sessionId)) : null;
            const saved = await decodeIndex(item?.value ?? null);
            if (item) scan.kvVersion = item.version;
            if (saved) {
                collector.addEntries(saved.entries);
                scan.lowSeq = saved.lowSeq;
                scan.highSeq = saved.highSeq;
            }
            publish(scan, { entries: collector.toEntries(), ready: true });
        } catch {
            await sleep(RETRY_DELAY_MS);
        }
    }

    // 2. Newest seq, to know what the index is missing.
    let newestSeq: number | null = null;
    while (active() && newestSeq === null) {
        const page = await sync.fetchMessagesForScan(sessionId, { limit: 1 });
        if (page) {
            newestSeq = page.maxSeq ?? 0;
        } else {
            await sleep(RETRY_DELAY_MS);
        }
    }
    if (newestSeq === null) return;
    if (scan.lowSeq > scan.highSeq) {
        // Nothing scanned yet: start just above the newest message and walk down.
        scan.lowSeq = newestSeq + 1;
        scan.highSeq = newestSeq;
    }

    const fetchRange = (fromSeq: number, toSeq: number) => {
        scan.controller = scan.controller && !scan.controller.signal.aborted ? scan.controller : new AbortController();
        return sync.fetchMessagesScanRange(sessionId, { fromSeq, toSeq, maxBytes: MAX_BYTES }, scan.controller.signal);
    };

    // 3. Messages newer than the index (usually one short range).
    while (active() && scan.highSeq < newestSeq) {
        const toSeq = Math.min(scan.highSeq + 1 + RANGE_SIZE, newestSeq + 1);
        const messages = await fetchRange(scan.highSeq + 1, toSeq);
        if (!messages) {
            if (active()) await sleep(RETRY_DELAY_MS);
            continue;
        }
        collector.addNormalized(messages);
        scan.highSeq = toSeq - 1;
        publish(scan, { entries: collector.toEntries() });
        await save(sessionId, scan, collector);
    }

    // 4. Older history, newest first, several ranges at a time. Ranges tile
    // the seqs exactly, so nothing is read twice and nothing is skipped.
    while (active() && scan.lowSeq > 1) {
        const ranges: Array<{ from: number; to: number }> = [];
        for (let k = 0; k < PARALLEL_RANGES; k++) {
            const to = scan.lowSeq - k * RANGE_SIZE;
            if (to <= 1) break;
            ranges.push({ from: Math.max(1, to - RANGE_SIZE), to });
        }
        // Each range is shown as soon as it arrives (merging is order-free),
        // so the newest one doesn't wait for the others.
        const results = await Promise.all(ranges.map(({ from, to }) => fetchRange(from, to)
            .then((messages) => {
                if (messages && active()) {
                    collector.addNormalized(messages);
                    publish(scan, { entries: collector.toEntries() });
                }
                return messages;
            })));
        // Only advance through the leading run of ranges that loaded, so a
        // failed one in the middle is fetched again next round.
        for (let k = 0; k < ranges.length && results[k]; k++) {
            scan.lowSeq = ranges[k].from;
        }
        publish(scan, { entries: collector.toEntries() });
        await save(sessionId, scan, collector);
        if (!results[0] && active()) await sleep(RETRY_DELAY_MS);
    }
    publish(scan, { scanning: false });
}

/** Subscribe to a session's outputs index; the first subscriber starts (or resumes) the scan. */
export function subscribeSessionOutputs(sessionId: string, listener: () => void): () => void {
    const scan = getScan(sessionId);
    scan.listeners.add(listener);
    if (!scan.running) {
        scan.running = true;
        // A finished index stays in memory; reopening only checks for newer messages.
        void run(sessionId, scan)
            .catch((error) => console.error(`session outputs scan failed for ${sessionId}:`, error))
            .finally(() => {
                scan.running = false;
                if (scan.state.scanning) publish(scan, { scanning: false });
            });
    }
    return () => {
        scan.listeners.delete(listener);
        // Left the session (and closed the panel): stop downloading its
        // history now instead of finishing the batch in the background.
        if (scan.listeners.size === 0) scan.controller?.abort();
    };
}

export function getSessionOutputsState(sessionId: string): SessionOutputsScanState {
    return getScan(sessionId).state;
}
