import * as React from 'react';
import { storage, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';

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
                const result = await sync.fetchOlderMessages(sessionId);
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
