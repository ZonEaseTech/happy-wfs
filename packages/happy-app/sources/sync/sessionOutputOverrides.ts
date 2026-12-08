import { getSession, storage } from '@/sync/storage';
import { sessionUpdateMetadataFields } from '@/sync/ops';
import type { Metadata } from '@/sync/storageTypes';

type OutputOverrides = NonNullable<Metadata['outputOverrides']>;
type OutputOverride = OutputOverrides[string];

/**
 * Saves a rename / removal from the session outputs panel into the session's
 * metadata, so it follows the session to every device. Like sidebarOrder,
 * the server's answer is applied right away instead of waiting for the
 * broadcast. Throws when the save fails.
 */
export async function saveSessionOutputOverride(sessionId: string, key: string, change: OutputOverride): Promise<void> {
    const session = getSession(sessionId);
    if (!session?.metadata) throw new Error('metadata not loaded');
    const current = session.metadata.outputOverrides ?? {};
    const merged: OutputOverride = { ...current[key], ...change };
    if (!merged.title) delete merged.title;
    if (!merged.hidden) delete merged.hidden;
    const next: OutputOverrides = { ...current };
    if (Object.keys(merged).length === 0) {
        delete next[key];
    } else {
        next[key] = merged;
    }
    const saved = await sessionUpdateMetadataFields(sessionId, session.metadata, { outputOverrides: next }, session.metadataVersion);
    const latest = getSession(sessionId);
    if (latest && latest.metadataVersion < saved.version) {
        storage.getState().applySessions([{ ...latest, metadata: saved.metadata, metadataVersion: saved.version }]);
    }
}
