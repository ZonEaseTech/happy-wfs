/**
 * Session outputs index: the list of prototypes / files / links a session
 * produced, built once from its history and kept in the account KV so the
 * panel opens instantly on every device afterwards.
 *
 * Long sessions run to tens of thousands of messages and ~100MB encrypted,
 * most of it in a few hundred large records. The history is scanned in two
 * passes through the server's size-filtered scan endpoint:
 *   1. small records (<= SMALL_MAX_BYTES): a fraction of the download, holds
 *      almost every reply with a link, so the list fills in quickly;
 *   2. the large records only: replies bundled with a big command or a
 *      preview_html page, so nothing is missed in the end.
 * Each pass tracks the contiguous seq range it has covered; the index is
 * saved after every batch, so a later open only scans what is newer and an
 * unfinished scan resumes where it stopped. Large-record batches are small
 * (one short range) so that progress survives being interrupted on a slow
 * connection.
 *
 * On computers, sessions left with an unfinished index are queued and
 * finished one at a time in the background whenever no open session is
 * scanning, so their lists end up complete without staying on them.
 */
import { kvGet, kvMutate } from '@/sync/apiKv';
import { getSession } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { OutputCollector, type OutputEntry } from '@/components/sessionOutputs/collectSessionOutputs';

const SMALL_MAX_BYTES = 32 * 1024;
const RANGE_SIZE = { small: 1000, large: 300 } as const;
const PARALLEL_RANGES = { small: 4, large: 1 } as const;
const RETRY_DELAY_MS = 3000;

type Pass = 'small' | 'large';
/** Contiguous scanned seq range; empty when low > high. */
type Range = { low: number; high: number };

type StoredIndex = {
    v: 2;
    small: Range;
    large: Range;
    entries: OutputEntry[];
};


export type SessionOutputsScanState = {
    entries: OutputEntry[];
    /** Index (saved or in progress) has been read; false until the first KV answer. */
    ready: boolean;
    /** Still reading history the index does not cover yet. */
    scanning: boolean;
};

// v2 key: indexes under the v1 key were overwritten with partial lists by
// stale 1.3.76 tabs that couldn't read the newer format, so everything is
// rebuilt here and old tabs can no longer touch it.
const kvKey = (sessionId: string) => `session-outputs:v2:${sessionId}`;
const EMPTY: Range = { low: 1, high: 0 };

type Scan = {
    state: SessionOutputsScanState;
    listeners: Set<() => void>;
    running: boolean;
    kvVersion: number;
    ranges: Record<Pass, Range>;
    /** Aborts the downloads in flight once nobody is listening any more. */
    controller: AbortController | null;
    /** Being finished by the background queue (no one is looking at it). */
    background: boolean;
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
            ranges: { small: { ...EMPTY }, large: { ...EMPTY } },
            controller: null,
            background: false,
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

/** 'unknown' = a value this version can't read (e.g. written by a newer one). */
async function decodeIndex(value: string | null): Promise<StoredIndex | null | 'unknown'> {
    if (!value) return null;
    const decoded = await sync.encryption.decryptRaw(value) as StoredIndex | null;
    if (decoded && decoded.v === 2 && Array.isArray(decoded.entries)) return decoded;
    return 'unknown';
}

/** Two scanned ranges joined; a gap between them keeps only the newer one. */
function joinRanges(a: Range, b: Range): Range {
    if (a.low > a.high) return b;
    if (b.low > b.high) return a;
    if (a.low <= b.high + 1 && b.low <= a.high + 1) {
        return { low: Math.min(a.low, b.low), high: Math.max(a.high, b.high) };
    }
    return a.high > b.high ? a : b;
}

async function save(sessionId: string, scan: Scan, collector: OutputCollector) {
    const credentials = sync.getCredentials();
    if (!credentials) return;
    for (let attempt = 0; attempt < 3; attempt++) {
        const index: StoredIndex = { v: 2, small: scan.ranges.small, large: scan.ranges.large, entries: collector.toEntries() };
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
        // Never overwrite an index this version can't read: it would replace
        // a complete list with this tab's partial one.
        if (theirs === 'unknown') return;
        if (theirs) {
            collector.addEntries(theirs.entries);
            scan.ranges = {
                small: joinRanges(scan.ranges.small, theirs.small),
                large: joinRanges(scan.ranges.large, theirs.large),
            };
        }
    }
}

/** @returns true when both passes reached the start of the history. */
async function run(sessionId: string, scan: Scan): Promise<boolean> {
    const active = () => scan.listeners.size > 0 || scan.background;
    // Busy from the start: between reading the saved index and knowing
    // whether anything is missing, the panel shouldn't flash "nothing here".
    publish(scan, { scanning: true });
    const credentials = sync.getCredentials();
    const collector = collectorFor(sessionId);
    // Reopened in this app run: continue from what is already in memory.
    collector.addEntries(scan.state.entries);

    // 1. Saved index — shown at once. Read on every run, not only the
    // first: another device may have extended it since.
    let loaded = false;
    while (active() && !loaded) {
        try {
            const item = credentials ? await kvGet(credentials, kvKey(sessionId)) : null;
            const saved = await decodeIndex(item?.value ?? null);
            if (saved === 'unknown') {
                // Written by a newer version: show nothing from it and don't write.
                publish(scan, { ready: true, scanning: false });
                return true;
            }
            if (item) scan.kvVersion = item.version;
            if (saved) {
                collector.addEntries(saved.entries);
                scan.ranges = {
                    small: joinRanges(scan.ranges.small, saved.small),
                    large: joinRanges(scan.ranges.large, saved.large),
                };
            }
            loaded = true;
            publish(scan, { entries: collector.toEntries(), ready: true });
        } catch {
            await sleep(RETRY_DELAY_MS);
        }
    }
    if (!loaded) return false;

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
    if (newestSeq === null) return false;

    const sizes: Record<Pass, { maxBytes?: number; minBytes?: number }> = {
        small: { maxBytes: SMALL_MAX_BYTES },
        large: { minBytes: SMALL_MAX_BYTES },
    };
    const fetchRange = (pass: Pass, fromSeq: number, toSeq: number) => {
        scan.controller = scan.controller && !scan.controller.signal.aborted ? scan.controller : new AbortController();
        return sync.fetchMessagesScanRange(sessionId, { fromSeq, toSeq, ...sizes[pass] }, scan.controller.signal);
    };

    for (const pass of ['small', 'large'] as const) {
        const range = scan.ranges[pass];
        if (range.low > range.high) {
            // Nothing scanned yet in this pass: start above the newest message and walk down.
            range.low = newestSeq + 1;
            range.high = newestSeq;
        }

        // Messages newer than what this pass covers (usually one short range).
        while (active() && range.high < newestSeq) {
            const toSeq = Math.min(range.high + 1 + RANGE_SIZE[pass], newestSeq + 1);
            const messages = await fetchRange(pass, range.high + 1, toSeq);
            if (!messages) {
                if (active()) await sleep(RETRY_DELAY_MS);
                continue;
            }
            collector.addNormalized(messages);
            range.high = toSeq - 1;
            publish(scan, { entries: collector.toEntries() });
            await save(sessionId, scan, collector);
        }

        // Older history, newest first, several ranges at a time. Ranges tile
        // the seqs exactly, so nothing is read twice and nothing is skipped.
        while (active() && range.low > 1) {
            const batch: Array<{ from: number; to: number }> = [];
            for (let k = 0; k < PARALLEL_RANGES[pass]; k++) {
                const to = range.low - k * RANGE_SIZE[pass];
                if (to <= 1) break;
                batch.push({ from: Math.max(1, to - RANGE_SIZE[pass]), to });
            }
            // Each range is shown as soon as it arrives (merging is order-free).
            const results = await Promise.all(batch.map(({ from, to }) => fetchRange(pass, from, to)
                .then((messages) => {
                    if (messages && active()) {
                        collector.addNormalized(messages);
                        publish(scan, { entries: collector.toEntries() });
                    }
                    return messages;
                })));
            // Only advance through the leading run of ranges that loaded, so a
            // failed one in the middle is fetched again next round.
            for (let k = 0; k < batch.length && results[k]; k++) {
                range.low = batch[k].from;
            }
            publish(scan, { entries: collector.toEntries() });
            await save(sessionId, scan, collector);
            if (!results[0] && active()) await sleep(RETRY_DELAY_MS);
        }
    }
    publish(scan, { scanning: false });
    return active() && scan.ranges.small.low <= 1 && scan.ranges.large.low <= 1;
}

//
// Background queue (computers only)
//

let backgroundEnabled = false;
/** Sessions with an unfinished index, most recently left first. */
const pending: string[] = [];
let backgroundSession: string | null = null;

/** Called by the session screen on computers; phones never scan unasked. */
export function enableSessionOutputsBackground() {
    backgroundEnabled = true;
}

function stopBackground() {
    if (!backgroundSession) return;
    const scan = getScan(backgroundSession);
    scan.background = false;
    if (scan.listeners.size === 0) scan.controller?.abort();
    backgroundSession = null;
}

/** Start finishing the next queued session, if nothing in view is scanning. */
function pump() {
    if (!backgroundEnabled || backgroundSession) return;
    const busy = [...scans.values()].some((scan) => scan.running && scan.listeners.size > 0);
    if (busy) return;
    const next = pending.find((id) => !getScan(id).running);
    if (!next) return;
    backgroundSession = next;
    const scan = getScan(next);
    scan.background = true;
    start(next, scan);
}

function start(sessionId: string, scan: Scan) {
    scan.running = true;
    void run(sessionId, scan)
        .catch((error) => {
            console.error(`session outputs scan failed for ${sessionId}:`, error);
            return false;
        })
        .then((complete) => {
            scan.running = false;
            if (scan.state.scanning) publish(scan, { scanning: false });
            const queued = pending.indexOf(sessionId);
            if (queued >= 0) pending.splice(queued, 1);
            if (!complete && backgroundEnabled) pending.unshift(sessionId);
            if (backgroundSession === sessionId) {
                scan.background = false;
                backgroundSession = null;
            }
            pump();
        });
}

/** Subscribe to a session's outputs index; the first subscriber starts (or resumes) the scan. */
export function subscribeSessionOutputs(sessionId: string, listener: () => void): () => void {
    const scan = getScan(sessionId);
    scan.listeners.add(listener);
    // The session in view goes first: a background scan of another one
    // yields its bandwidth (and is picked up again afterwards).
    if (backgroundSession && backgroundSession !== sessionId) stopBackground();
    // A finished index stays in memory; reopening only checks for newer messages.
    if (!scan.running) start(sessionId, scan);
    return () => {
        scan.listeners.delete(listener);
        // Left the session (and closed the panel): stop its downloads now.
        // What it has scanned is saved; the queue finishes the rest later.
        if (scan.listeners.size === 0 && !scan.background) scan.controller?.abort();
    };
}

export function getSessionOutputsState(sessionId: string): SessionOutputsScanState {
    return getScan(sessionId).state;
}
