import * as React from 'react';
import { useSession, useSessionMessages } from '@/sync/storage';
import { getSessionOutputsState, subscribeSessionOutputs } from '@/sync/sessionOutputsScan';
import { OutputCollector, type SessionOutput } from '@/components/sessionOutputs/collectSessionOutputs';

/**
 * Outputs of a session for the outputs panel: the saved index (instant, and
 * kept current by a background scan while the panel is open) merged with the
 * messages the chat already holds, so new replies show up live and entries
 * carry chat message ids for jumping.
 *
 * @returns outputs newest first; `ready` once the saved index has been read;
 *          `scanning` while history the index doesn't cover is being read
 */
export function useSessionOutputs(sessionId: string): { outputs: SessionOutput[]; ready: boolean; scanning: boolean } {
    const session = useSession(sessionId);
    const { messages } = useSessionMessages(sessionId);
    const subscribe = React.useCallback((listener: () => void) => subscribeSessionOutputs(sessionId, listener), [sessionId]);
    const getState = React.useCallback(() => getSessionOutputsState(sessionId), [sessionId]);
    const state = React.useSyncExternalStore(subscribe, getState, getState);
    const cwd = session?.metadata?.path ?? null;
    const homeDir = session?.metadata?.homeDir ?? null;

    const outputs = React.useMemo(() => {
        const collector = new OutputCollector({ cwd, homeDir });
        collector.addEntries(state.entries);
        collector.addMessages(messages);
        return collector.toOutputs();
    }, [state.entries, messages, cwd, homeDir]);

    return { outputs, ready: state.ready, scanning: state.scanning };
}
