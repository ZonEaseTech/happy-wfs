import * as React from 'react';
import { machineBash } from '@/sync/ops';
import { decodeHtmlEntities, type SessionOutput } from '@/components/sessionOutputs/collectSessionOutputs';

/**
 * Real titles for session outputs the conversation itself doesn't name.
 *
 * Runs one shell batch on the session's machine: web pages get their
 * <title> via curl (the machine can reach the preview servers the app often
 * can't, and cross-origin fetches from the app are blocked anyway); markdown
 * and HTML files get their first heading / <title>.
 *
 * Results are cached per machine for the app's lifetime. A failed RPC
 * (machine offline) isn't cached, so the next open retries; a page that
 * simply has no title is cached as null and falls back to its path.
 */

const MAX_PER_BATCH = 30;
const cache = new Map<string, string | null>();
const inFlight = new Set<string>();

function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function cacheKey(machineId: string, output: SessionOutput): string {
    return `${machineId}|${output.key}`;
}

function needsLookup(output: SessionOutput): boolean {
    if (output.label) return false;
    if (output.url) return true;
    return !!output.filePath && /\.(md|markdown|html?)$/i.test(output.filePath);
}

function commandFor(index: number, output: SessionOutput): string {
    const titleFilter = `tr '\\r\\n\\t' '   ' | grep -oi '<title[^>]*>[^<]*' | head -n1 | sed 's/<[^>]*>//'`;
    let probe: string;
    if (output.url) {
        probe = `curl -sL --max-time 6 -A 'Mozilla/5.0' ${shellQuote(output.url)} 2>/dev/null | head -c 131072 | ${titleFilter}`;
    } else if (/\.html?$/i.test(output.filePath!)) {
        probe = `head -c 131072 ${shellQuote(output.filePath!)} 2>/dev/null | ${titleFilter}`;
    } else {
        probe = `head -c 16384 ${shellQuote(output.filePath!)} 2>/dev/null | grep -m1 -E '^#{1,2} ' | sed -E 's/^#+ +//'`;
    }
    return `( printf '%s\\t%s\\n' ${index} "$(${probe})" ) &`;
}

export function useSessionOutputTitles(machineId: string | null | undefined, outputs: SessionOutput[]): Map<string, string | null> {
    const [version, setVersion] = React.useState(0);
    // Keys whose lookup failed (machine offline) are skipped until the panel
    // is opened again, so a dead machine isn't polled in a loop.
    const failed = React.useRef(new Set<string>()).current;
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    React.useEffect(() => {
        if (!machineId) return;
        const pending = outputs
            .filter((output) => needsLookup(output))
            .filter((output) => {
                const key = cacheKey(machineId, output);
                return !cache.has(key) && !inFlight.has(key) && !failed.has(key);
            })
            .slice(0, MAX_PER_BATCH);
        if (pending.length === 0) return;

        const keys = pending.map((output) => cacheKey(machineId, output));
        keys.forEach((key) => inFlight.add(key));
        const command = [...pending.map((output, index) => commandFor(index, output)), 'wait'].join('\n');

        void machineBash(machineId, { command, timeout: 20000 })
            .then((result) => {
                // exitCode -1 means the RPC itself failed (machine offline):
                // leave the keys uncached so the next open tries again.
                if (result.exitCode === -1 && !result.stdout) {
                    keys.forEach((key) => failed.add(key));
                    return;
                }
                const found = new Map<number, string>();
                for (const line of (result.stdout ?? '').split('\n')) {
                    const tab = line.indexOf('\t');
                    if (tab <= 0) continue;
                    const index = Number(line.slice(0, tab));
                    const title = decodeHtmlEntities(line.slice(tab + 1)).replace(/\s+/g, ' ').trim();
                    if (Number.isInteger(index) && title) found.set(index, title);
                }
                keys.forEach((key, index) => cache.set(key, found.get(index) ?? null));
            })
            .catch(() => {
                keys.forEach((key) => failed.add(key));
            })
            .finally(() => {
                keys.forEach((key) => inFlight.delete(key));
                if (mounted.current) setVersion((v) => v + 1);
            });
    }, [machineId, outputs, version, failed]);

    return React.useMemo(() => {
        const titles = new Map<string, string | null>();
        if (!machineId) return titles;
        for (const output of outputs) {
            const key = cacheKey(machineId, output);
            if (cache.has(key)) titles.set(output.key, cache.get(key) ?? null);
        }
        return titles;
        // `version` bumps when a batch lands so the cache is re-read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [machineId, outputs, version]);
}
