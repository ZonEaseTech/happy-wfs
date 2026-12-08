import * as React from 'react';
import { storage, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';

// Server maximum for one page (v3 messages route). Scrolling keeps its small
// pages; pulling the whole history in 50-message steps meant one sequential
// round trip per 50 messages, which is what made the panel slow.
const BACKFILL_PAGE_SIZE = 500;

/**
 * Pulls the rest of a session's history while the caller is mounted.
 *
 * The chat only loads older pages when the user scrolls up, so a long
 * session's early links would be missing from the outputs panel. Opening the
 * panel loads everything once; a failed page is retried after a pause
 * instead of surfacing an error.
 *
 * @returns true while older pages are still being loaded
 */
export function useLoadAllSessionMessages(sessionId: string): boolean {
    const { isLoaded, hasMore } = useSessionMessages(sessionId);

    React.useEffect(() => {
        if (!isLoaded || !hasMore) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const step = async () => {
            while (!stopped) {
                const state = storage.getState().sessionMessages[sessionId];
                if (!state?.hasMore) return;
                const result = await sync.fetchOlderMessages(sessionId, BACKFILL_PAGE_SIZE);
                if (stopped) return;
                if (!result) {
                    timer = setTimeout(() => { void step(); }, 3000);
                    return;
                }
                if (!result.hasMore) return;
            }
        };
        void step();
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        };
    }, [sessionId, isLoaded, hasMore]);

    return isLoaded && hasMore;
}
