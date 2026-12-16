import Constants from 'expo-constants';
import { apiSocket, FOCUSED_UPDATES } from '@/sync/apiSocket';
import { AuthCredentials } from '@/auth/tokenStorage';
import { Encryption } from '@/sync/encryption/encryption';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { storage, getSession } from './storage';
import {
    ApiEphemeralUpdateSchema,
    ApiMessage,
    ApiPendingMessage,
    ApiPendingMessageSchema,
    ApiPendingMessagesResponseSchema,
    ApiSendOrQueueResponseSchema,
    ApiUpdateContainerSchema
} from './apiTypes';
import type { ApiEphemeralActivityUpdate, ApiUpdateContainer } from './apiTypes';
import { Session, Machine, PendingMessage } from './storageTypes';
import { InvalidateSync } from '@/utils/sync';
import { ActivityUpdateAccumulator } from './reducer/activityUpdateAccumulator';
import { randomUUID, getRandomBytes } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import { registerPushToken } from './apiPush';
import { Platform, AppState } from 'react-native';
import { isRunningOnMac } from '@/utils/platform';
import { NormalizedMessage, normalizeRawMessage, RawRecord, RawRecordSchema, ImageContent } from './typesRaw';
import type { MessageMeta } from './typesMessageMeta';
import { uploadChatImage } from './uploadChatImage';
import { LocalImage } from '@/components/ImagePreview';
import { applySettings, mergeSettings, Settings, settingsDefaults, settingsParse, SUPPORTED_SCHEMA_VERSION } from './settings';
import { Profile, profileParse } from './profile';
import { loadPendingSettings, savePendingSettings, loadSessionLastViewedAt, saveSessionLastViewedAt, loadSessionMessagesCache, saveSessionMessagesCache, clearSessionMessagesCache, SESSION_MESSAGES_CACHE_MAX_BYTES, loadContextNotesSent, saveContextNotesSent } from './persistence';
import { initializeTracking, tracking } from '@/track';
import { parseToken } from '@/utils/parseToken';
import { getServerUrl } from './serverConfig';
import { log } from '@/log';
import { signContentPublicKey } from './directShareEncryption';
import { uploadContentPublicKey, fetchSharedSessions as apiFetchSharedSessions } from './apiSharing';
import { gitStatusSync } from './gitStatusSync';
import { projectManager } from './projectManager';
import { AsyncLock } from '@/utils/lock';
import { getSessionPermissionMode } from '@/utils/copySessionDefaults';
import { voiceHooks } from '@/realtime/hooks/voiceHooks';
import { Message } from './typesMessage';
import { EncryptionCache } from './encryption/encryptionCache';
import { systemPrompt } from './prompt/systemPrompt';
import { fetchArtifact, fetchArtifacts, createArtifact, updateArtifact } from './apiArtifacts';
import { DecryptedArtifact, Artifact, ArtifactCreateRequest, ArtifactUpdateRequest } from './artifactTypes';
import { ArtifactEncryption } from './encryption/artifactEncryption';
import { getFriendsList, getUserProfile } from './apiFriends';
import { fetchFeed } from './apiFeed';
import { FeedItem } from './feedTypes';
import { showWebMentionNotification } from './webNotifications';
import { t } from '@/text';
import { UserProfile } from './friendTypes';
import {
    createOpenClawMachine,
    updateOpenClawMachine,
    deleteOpenClawMachine,
    processNewOpenClawMachineEvent,
    processUpdateOpenClawMachineEvent,
} from '../openclaw/storage';
import { resolveModelSelectionForFlavor } from 'happy-wire';
import { getOrchestratorActivity, getOrchestratorActivityBatch } from './apiOrchestrator';
import { sessionUpdateMetadataFields } from './ops';
import { getVaultState, refreshVault } from './vault';
import { buildVaultPromptSection } from './vaultPrompt';
import { shouldInvalidateGitStatusOnActivityTransition } from './gitStatusRefreshPolicy';
import { kvGet, kvMutate } from './apiKv';
import { sessionListCache, type CachedSessionRow } from './sessionListCache';
import { createMessageFocus } from './messageFocus';
import {
    SESSION_MODE_CONFIG_KV_KEY,
    applySessionModeConfigPatches,
    createEmptySessionModeConfig,
    decodeSessionModeConfigValue,
    encodeSessionModeConfigValue,
    normalizeSessionModeConfig,
    type SessionModeAgentType,
    type SessionModeConfigPatch,
} from './sessionModeConfig';

type PermissionMode = NonNullable<Session['permissionMode']>;

type SessionMessageDispatchTask = {
    reason: string;
    generation: number;
    run: () => Promise<void> | void;
    resolve: () => void;
};

type PreparedNewMessageUpdate = {
    updateData: ApiUpdateContainer;
    lastMessage: NormalizedMessage | null;
    isTaskComplete: boolean;
    isTaskStarted: boolean;
};

type SendMessageResult = {
    success: boolean;
    error?: string;
    localId: string;
};

type SendOrQueueResult = (
    { success: true; mode: 'sent'; localId: string; }
    | { success: true; mode: 'queued'; localId: string; pendingId: string; }
    | { success: false; localId: string; error?: string; }
);

/** Short, stable fingerprint of a text (djb2); only used to notice that it changed. */
function hashText(text: string): string {
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    return (hash >>> 0).toString(36);
}

type PreparedOutgoingMessage = {
    localId: string;
    encryptedRawRecord: string;
    normalizedMessage: NormalizedMessage | null;
    /** Fingerprint of the instructions riding along, remembered once the message is accepted. */
    contextNote?: string;
};

/**
 * Tracks when the user last viewed each session (in-memory only).
 * Used by useSessionStatus to decide if taskCompleted should show a blue dot:
 * blue dot shows only when taskCompleted > lastViewedAt.
 */
export const sessionLastViewedAt = loadSessionLastViewedAt();

function markSessionViewed(sessionId: string) {
    const session = storage.getState().sessions[sessionId];
    // Use max(now, taskCompleted) to handle clock skew between CLI and app
    const taskCompleted = session?.agentState?.taskCompleted ?? 0;
    const now = Math.max(Date.now(), taskCompleted);

    // Instant local update (no network latency)
    sessionLastViewedAt.set(sessionId, now);
    saveSessionLastViewedAt(sessionLastViewedAt);

    // Sync to other devices via metadata (throttled to avoid feedback loops).
    // Skip for inactive sessions: the server-side metadata update triggers
    // Prisma @updatedAt which would re-sort the session to the top of the
    // inactive list. Local-only update is sufficient for blue dot dismissal.
    // A sparse local copy (no path/machineId) means this client only holds
    // clobbered metadata; writing it back would keep the session "未知".
    const hasIdentity = !!(session?.metadata?.path || session?.metadata?.machineId);
    if (session?.metadata && session.active && hasIdentity) {
        const existing = session.metadata.completionDismissedAt ?? 0;
        if (now - existing > 5000) {
            sessionUpdateMetadataFields(
                sessionId,
                session.metadata,
                { completionDismissedAt: now },
                session.metadataVersion
            ).catch(() => {
                // Silently ignore - local state already updated, will retry on next view
            });
        }
    }
}

class Sync {
    // Spawned agents (especially in spawn mode) can take noticeable time to connect.
    // Per-session pacing for all message-list updates to avoid autoscroll races across websocket and fetch paths.
    private static readonly MESSAGE_LIST_DISPATCH_INTERVAL_MS = 400;
    // Page size for both the first load and each "scroll up for more" page.
    // Older history is only fetched on demand — nothing pulls it in the
    // background, so opening a long session stays cheap.
    private static readonly INITIAL_MESSAGES_LIMIT = 50;
    // Beyond this many messages missed while away, catching up from the held
    // messages costs more than starting over from the latest page
    private static readonly MAX_CATCH_UP_MESSAGES = 300;
    // On-device message cache: how much backfilled history is kept, and how
    // long a save may be deferred while pages keep arriving.
    private static readonly MESSAGE_CACHE_MAX_MESSAGES = 3000;
    private static readonly MESSAGE_CACHE_MAX_SESSIONS_IN_MEMORY = 5;
    private static readonly MESSAGE_CACHE_SAVE_DEBOUNCE_MS = 1500;
    private static readonly MESSAGE_CACHE_SAVE_MAX_DELAY_MS = 10000;

    encryption!: Encryption;
    serverID!: string;
    anonID!: string;
    private credentials!: AuthCredentials;
    public encryptionCache = new EncryptionCache();
    private sessionsSync: InvalidateSync;
    private messagesSync = new Map<string, InvalidateSync>();
    private pendingMessagesSync = new Map<string, InvalidateSync>();
    // Newest message seq a hint announced for a session not on screen
    private hintedMessageSeq = new Map<string, number>();
    private messageFocus = createMessageFocus((state) => {
        if (FOCUSED_UPDATES) {
            apiSocket.sendIfReady('message-focus', state);
        }
    });
    private sessionReceivedMessages = new Map<string, Set<string>>();
    private messageSyncTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
    private sessionMessageUpdateQueues = new Map<string, ApiUpdateContainer[]>();
    private sessionMessageQueueRunning = new Set<string>();
    private sessionMessageDispatchQueues = new Map<string, SessionMessageDispatchTask[]>();
    private sessionMessageDispatchRunning = new Set<string>();
    private sessionMessageDispatchTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private sessionMessageDispatchLastRunAt = new Map<string, number>();
    private sessionMessageDispatchGeneration = new Map<string, number>();
    private sessionDataKeys = new Map<string, Uint8Array>(); // Store session data encryption keys internally
    /** Per-session last-known seq for v3 incremental fetch */
    private sessionLastSeq = new Map<string, number>();
    /** Newest decrypted messages per session, mirrored to mmkv so a reopened
     *  session renders instantly instead of waiting on the network. */
    private cachedNormalizedMessages = new Map<string, NormalizedMessage[]>();
    private messageCacheSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private messageCacheLastSavedAt = new Map<string, number>();
    /** Sessions whose cached range reaches the start of the conversation */
    private completeMessageCaches = new Set<string>();
    private hydratedMessageSessions = new Set<string>();
    /** Pagination cursor recovered from the cache, held until the bootstrap
     *  page confirms the cached range is contiguous with it. */
    private cachedPaginationHints = new Map<string, { oldestSeq: number; newestSeq: number; hasMore: boolean }>();
    /** Callbacks to run before applying a sent message (keyed by localId).
     *  Ensures input is cleared before message appears, regardless of whether
     *  the HTTP response or WebSocket echo arrives first. */
    private pendingSendCallbacks = new Map<string, () => void>();
    private contextNotesSent = loadContextNotesSent();
    /** Defer showing no_cli_connection so CLI cold-start has a chance to attach
     *  and clear via message-delivery-cleared before the user sees the badge. */
    private deliveryErrorTimers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Per-session lock to serialize fetchMessagesV3 and websocket message application */
    private sessionMessageLocks = new Map<string, AsyncLock>();
    /** In-flight older-history page per session, so scrolling can't double-fetch */
    private olderMessageFetches = new Map<string, Promise<{ hasMore: boolean; loaded: number } | null>>();
    private machineDataKeys = new Map<string, Uint8Array>(); // Store machine data encryption keys internally
    /**
     * A CLI process only holds the account's content *public* key, so it can
     * never open a machine's key envelope itself. When the user targets a
     * device for a session we hand the key over inside the session metadata,
     * which is already end-to-end encrypted between app and CLI.
     */
    getMachineDataKey(machineId: string): Uint8Array | null {
        return this.machineDataKeys.get(machineId) ?? null;
    }

    /**
     * Key material a CLI needs to talk to a machine. Machines enrolled by a
     * legacy-mode CLI have no data-key envelope; for those the account master
     * secret is the key, which is why the variant travels with it.
     */
    getMachineKeyMaterial(machineId: string): { key: Uint8Array; variant: 'legacy' | 'dataKey' } | null {
        const dataKey = this.machineDataKeys.get(machineId);
        if (dataKey) return { key: dataKey, variant: 'dataKey' };
        const master = this.encryption?.getLegacyMasterSecret();
        return master ? { key: master, variant: 'legacy' } : null;
    }
    private artifactDataKeys = new Map<string, Uint8Array>(); // Store artifact data encryption keys internally
    private settingsSync: InvalidateSync;
    private sessionModeConfigSync: InvalidateSync;
    private profileSync: InvalidateSync;
    private machinesSync: InvalidateSync;
    private pushTokenSync: InvalidateSync;
    private nativeUpdateSync: InvalidateSync;
    private artifactsSync: InvalidateSync;
    private friendsSync: InvalidateSync;
    private friendRequestsSync: InvalidateSync;
    private feedSync: InvalidateSync;
    private feedFullRefresh = false;
    private sharedSessionsSync: InvalidateSync;
    private openClawMachinesSync: InvalidateSync;
    private openClawMachineDataKeys = new Map<string, Uint8Array>(); // Store OpenClaw machine data encryption keys
    private activityAccumulator: ActivityUpdateAccumulator;
    private pendingSettings: Partial<Settings> = loadPendingSettings();
    private pendingSessionModePatches: SessionModeConfigPatch[] = [];

    // Track which session the user is currently viewing
    private viewingSessionId: string | null = null;

    // Generic locking mechanism
    private recalculationLockCount = 0;
    private lastRecalculationTime = 0;
    private lastSessionsCursorMs = 0;
    // Session ids restored from the kept list, until checked against the server
    private sessionsRestoredFromCache: Set<string> | null = null;

    constructor() {
        this.sessionsSync = new InvalidateSync(this.fetchSessions);
        this.settingsSync = new InvalidateSync(this.syncSettings);
        this.sessionModeConfigSync = new InvalidateSync(this.syncSessionModeConfig);
        this.profileSync = new InvalidateSync(this.fetchProfile);
        this.machinesSync = new InvalidateSync(this.fetchMachines);
        this.nativeUpdateSync = new InvalidateSync(this.fetchNativeUpdate);
        this.artifactsSync = new InvalidateSync(this.fetchArtifactsList);
        this.friendsSync = new InvalidateSync(this.fetchFriends);
        this.friendRequestsSync = new InvalidateSync(this.fetchFriendRequests);
        this.feedSync = new InvalidateSync(this.fetchFeed);
        this.sharedSessionsSync = new InvalidateSync(this.fetchSharedSessions);
        this.openClawMachinesSync = new InvalidateSync(this.fetchOpenClawMachines);

        // A voice conversation announces other sessions finishing, which it
        // reads from their messages: follow all of them while it runs.
        let releaseVoiceFocus: (() => void) | null = null;
        storage.subscribe((state) => {
            const voiceOn = state.realtimeStatus === 'connecting' || state.realtimeStatus === 'connected';
            if (voiceOn && !releaseVoiceFocus) {
                releaseVoiceFocus = this.focusAllSessionMessages();
            } else if (!voiceOn && releaseVoiceFocus) {
                releaseVoiceFocus();
                releaseVoiceFocus = null;
            }
        });

        const registerPushToken = async () => {
            // Keep push token registration enabled in dev builds too:
            // Android contributors often validate notifications on dev clients.
            await this.registerPushToken();
        }
        this.pushTokenSync = new InvalidateSync(registerPushToken);
        this.activityAccumulator = new ActivityUpdateAccumulator(this.flushActivityUpdates.bind(this), 2000);

        // Refresh data when app becomes active
        AppState.addEventListener('change', (nextAppState) => {
            if (nextAppState === 'active') {
                log.log('📱 App became active');
                // Refresh lastViewedAt so blue dot won't flash for the session user is viewing
                if (this.viewingSessionId) {
                    markSessionViewed(this.viewingSessionId);
                }
                this.profileSync.invalidate();
                this.machinesSync.invalidate();
                this.openClawMachinesSync.invalidate();
                this.pushTokenSync.invalidate();
                this.sessionsSync.invalidate();
                this.nativeUpdateSync.invalidate();
                log.log('📱 App became active: Invalidating artifacts sync');
                this.artifactsSync.invalidate();
                this.friendsSync.invalidate();
                this.friendRequestsSync.invalidate();
                this.feedSync.invalidate();
                this.sharedSessionsSync.invalidate();
                gitStatusSync.invalidateForSessions([...Object.keys(storage.getState().sessions), ...Object.keys(storage.getState().sharedSessions)]);
                if (this.viewingSessionId) {
                    this.fetchOrchestratorActivity(this.viewingSessionId);
                }

            } else {
                log.log(`📱 App state changed to: ${nextAppState}`);
            }
        });
    }

    async create(credentials: AuthCredentials, encryption: Encryption) {
        this.credentials = credentials;
        this.encryption = encryption;
        this.anonID = encryption.anonID;
        this.serverID = parseToken(credentials.token);
        await this.#init();

        // Await settings sync to have fresh settings
        await this.settingsSync.awaitQueue();
        await this.sessionModeConfigSync.awaitQueue();

        // Await profile sync to have fresh profile
        await this.profileSync.awaitQueue();

        // Upload content public key for direct sharing (fire-and-forget)
        this.#uploadContentPublicKey().catch(() => {});
    }

    async restore(credentials: AuthCredentials, encryption: Encryption) {
        // NOTE: No awaiting anything here, we're restoring from a disk (ie app restarted)
        // Purchases sync is invalidated in #init() and will complete asynchronously
        this.credentials = credentials;
        this.encryption = encryption;
        this.anonID = encryption.anonID;
        this.serverID = parseToken(credentials.token);
        await this.#init();

        // Upload content public key for direct sharing (fire-and-forget)
        this.#uploadContentPublicKey().catch(() => {});
    }

    async #uploadContentPublicKey() {
        if (!this.credentials || !this.encryption) return;
        const seed = decodeBase64(this.credentials.secret, 'base64url');
        const publicKey = this.encryption.contentDataKey; // X25519 public key
        const sig = await signContentPublicKey(publicKey, seed);
        await uploadContentPublicKey(
            this.credentials,
            encodeBase64(publicKey, 'base64'),
            encodeBase64(sig, 'base64')
        );
    }

    async #init() {

        // Subscribe to updates
        this.subscribeToUpdates();

        // Sync initial PostHog opt-out state with stored settings
        if (tracking) {
            const currentSettings = storage.getState().settings;
            if (currentSettings.analyticsOptOut) {
                tracking.optOut();
            } else {
                tracking.optIn();
            }
        }

        // Invalidate sync
        log.log('🔄 #init: Invalidating all syncs');
        this.lastSessionsCursorMs = 0;
        await this.restoreSessionsFromCache();
        this.sessionsSync.invalidate();
        this.settingsSync.invalidate();
        this.sessionModeConfigSync.invalidate();
        this.profileSync.invalidate();
        this.machinesSync.invalidate();
        this.openClawMachinesSync.invalidate();
        this.pushTokenSync.invalidate();
        this.nativeUpdateSync.invalidate();
        this.friendsSync.invalidate();
        this.friendRequestsSync.invalidate();
        this.artifactsSync.invalidate();
        this.feedSync.invalidate();
        this.sharedSessionsSync.invalidate();
        log.log('🔄 #init: All syncs invalidated, including artifacts');

        // Wait for both sessions and machines to load, then mark as ready
        Promise.all([
            this.sessionsSync.awaitQueue(),
            this.machinesSync.awaitQueue()
        ]).then(() => {
            gitStatusSync.invalidateForSessions([...Object.keys(storage.getState().sessions), ...Object.keys(storage.getState().sharedSessions)]);
            storage.getState().applyReady();

        }).catch((error) => {
            console.error('Failed to load initial data:', error);
        });
    }


    /**
     * Receive this session's messages in full until the returned function is
     * called. With focused updates (web) the server sends other sessions'
     * messages as hints only; call this from whatever shows a session.
     */
    focusSessionMessages = (sessionId: string): (() => void) => this.messageFocus.focus(sessionId);

    /** Receive every session's messages in full, e.g. while a voice conversation follows them */
    focusAllSessionMessages = (): (() => void) => this.messageFocus.focusAll();

    /** Whether new messages of this session arrive in full rather than as hints */
    private followsMessagesOf = (sessionId: string) => !FOCUSED_UPDATES || this.messageFocus.isFocused(sessionId);

    /** Forget the messages held for a session so showing it again starts from the latest page */
    private dropHeldMessages = (sessionId: string) => {
        this.resetSessionMessageDispatch(sessionId);
        this.sessionMessageUpdateQueues.delete(sessionId);
        storage.getState().clearSessionMessages(sessionId);
        this.sessionReceivedMessages.delete(sessionId);
        this.sessionLastSeq.delete(sessionId);
    }

    onSessionVisible = (sessionId: string, userInitiated: boolean = false) => {
        // When user navigates into a session, clear the cursor so
        // fetchMessagesV3 runs a fresh bootstrap (latest 100 messages)
        // instead of incrementally catching up from a potentially stale cursor.
        // Except when hints said messages arrived while it was off screen:
        // then the cursor is exactly where the held messages stop, and catching
        // up from it keeps them on screen meanwhile and leaves no gap.
        const heldSeq = this.sessionLastSeq.get(sessionId);
        const hintedSeq = this.hintedMessageSeq.get(sessionId);
        this.hintedMessageSeq.delete(sessionId);
        const behind = heldSeq !== undefined && hintedSeq !== undefined && hintedSeq > heldSeq;
        if (behind && hintedSeq - heldSeq > Sync.MAX_CATCH_UP_MESSAGES) {
            // Too far behind: start over from the cached copy and the latest page
            this.dropHeldMessages(sessionId);
            this.hydratedMessageSessions.delete(sessionId);
        } else if (userInitiated && !behind) {
            this.sessionLastSeq.delete(sessionId);
        }

        let ex = this.messagesSync.get(sessionId);
        if (!ex) {
            ex = new InvalidateSync(() => this.fetchMessagesV3(sessionId));
            this.messagesSync.set(sessionId, ex);
        }
        ex.invalidate();
        this.invalidatePendingMessagesSync(sessionId);

        // Invalidate git status only on user-initiated navigation (not on every
        // websocket message batch) to avoid flooding the shell with git commands.
        if (userInitiated) {
            gitStatusSync.invalidate(sessionId);
            this.sessionModeConfigSync.invalidate();
            this.fetchOrchestratorActivity(sessionId);
        }

        // Track which session user is viewing
        if (userInitiated) {
            this.viewingSessionId = sessionId;
        }

        // Notify voice assistant about session visibility (only for user-initiated navigation)
        const session = storage.getState().sessions[sessionId];
        if (session) {
            if (userInitiated) {
                voiceHooks.onSessionFocus(sessionId, session.metadata || undefined);
            }
        }

        // Record view time for blue dot (taskCompleted) comparison
        if (userInitiated) {
            markSessionViewed(sessionId);
            // Trigger re-render so blue dot disappears on tablet sidebar
            const s = storage.getState().sessions[sessionId];
            if (s) {
                this.applySessions([{ ...s }]);
            }
        }
    }

    onSessionHidden = () => {
        this.viewingSessionId = null;
        voiceHooks.onSessionBlur();
    }

    private fetchOrchestratorActivity = (sessionId: string) => {
        if (!this.credentials) return;
        getOrchestratorActivity(this.credentials, sessionId)
            .then((data) => {
                storage.getState().setOrchestratorActivity(sessionId, data.activity, data.totalRunCount);
            })
            .catch(() => { /* ignore — badge is best-effort */ });
    }

    private fetchOrchestratorActivityBatch = () => {
        if (!this.credentials) return;
        getOrchestratorActivityBatch(this.credentials)
            .then((data) => {
                storage.getState().setOrchestratorActivityBatch(data.activity, data.totalRunCounts);
            })
            .catch(() => { /* ignore — badge is best-effort */ });
    }

    private invalidateMessagesSync = (sessionId: string) => {
        let ex = this.messagesSync.get(sessionId);
        if (!ex) {
            ex = new InvalidateSync(() => this.fetchMessagesV3(sessionId));
            this.messagesSync.set(sessionId, ex);
        }
        ex.invalidate();
    }

    private invalidatePendingMessagesSync = (sessionId: string) => {
        let ex = this.pendingMessagesSync.get(sessionId);
        if (!ex) {
            ex = new InvalidateSync(() => this.fetchPendingMessages(sessionId));
            this.pendingMessagesSync.set(sessionId, ex);
        }
        ex.invalidate();
    }


    private buildSystemPrompt(sessionId: string): string {
        const vaultSection = this.buildVaultSection(sessionId);
        return vaultSection ? `${this.buildDevicesSystemPrompt(sessionId)}\n\n${vaultSection}` : this.buildDevicesSystemPrompt(sessionId);
    }

    /** Resource center keys this session's machine may use with `happy run`. */
    private buildVaultSection(sessionId: string): string | null {
        // Until the keys have loaded, "no keys" would be a wrong answer rather than no answer.
        if (!getVaultState().loaded) return null;
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        const machine = metadata?.machineId ? storage.getState().machines[metadata.machineId] : undefined;
        return buildVaultPromptSection(getVaultState().keys, metadata?.machineId, machine?.metadata?.happyCliVersion, metadata?.version);
    }

    /**
     * Claude Code keeps the system prompt a conversation started with, even across restarts, so a
     * long-running session never sees later changes to what Happy tells it: devices it was pointed
     * at, keys added in the resource center. When the instructions this session would get differ
     * from the ones its agent last got, the current version rides along with the next message
     * (the chat still shows only what the user typed). A conversation that has not started yet
     * gets them in its system prompt and needs no note. Codex and Gemini sessions need it as much:
     * the CLI hands them the instructions of their first message only.
     */
    private contextNoteFor(sessionId: string, text: string): { note: string | null; fingerprint: string } | null {
        const messages = storage.getState().sessionMessages[sessionId];
        // Wait for the keys (they decide part of the text); keep slash commands first in the
        // message; image-only messages have no text to keep on screen.
        if (!getVaultState().loaded || !messages?.isLoaded || text.startsWith('/') || !text.trim()) return null;
        const prompt = this.buildSystemPrompt(sessionId);
        const fingerprint = `${prompt.length}:${hashText(prompt)}`;
        if (this.contextNotesSent[sessionId] === fingerprint) return null;
        if (messages.messages.length === 0) {
            this.rememberContextNote(sessionId, fingerprint);
            return null;
        }
        return {
            fingerprint,
            note: '<happy-context>\nHappy, the app the user writes from, attached this note; the user did not type it. '
                + 'What Happy tells this session (its devices, its credentials) has changed since the conversation started; '
                + 'the version below replaces the one in your instructions.\n\n'
                + `${prompt}\n</happy-context>`,
        };
    }

    private rememberContextNote(sessionId: string, fingerprint: string | undefined) {
        if (!fingerprint) return;
        this.contextNotesSent = { ...this.contextNotesSent, [sessionId]: fingerprint };
        saveContextNotesSent(this.contextNotesSent);
    }

    private buildDevicesSystemPrompt(sessionId: string): string {
        // A target device is only useful if the agent knows to prefer it —
        // otherwise it just reaches for local Bash and answers about the
        // machine hosting the session.
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        const devices = metadata?.targetDevices?.length
            ? metadata.targetDevices
            : (metadata?.targetDevice ? [metadata.targetDevice] : []);
        if (devices.length === 0) {
            return systemPrompt;
        }
        // One device means the user redirected the session at it, so "this
        // machine" should follow. Several means they only granted reach — new
        // sessions target the whole fleet by default, and reading that as "you
        // are running on the first one" would answer every question about the
        // wrong host.
        if (devices.length === 1) {
            return [
                systemPrompt,
                `# Target device

This session targets the enrolled device "${devices[0].name}" (id: ${devices[0].id}).`
                + ` Run shell commands there with \`happy ssh "${devices[0].name}" -- '<command>'\` in Bash instead of running them locally,`
                + ` and read "this machine" / "the current machine" as that device unless the user says otherwise.`
                + ` Run commands without happy ssh only for work that must happen on the session's own machine (e.g. editing this repo).`,
            ].join('\n\n');
        }
        return [
            systemPrompt,
            `# Reachable devices

This session can run commands on these enrolled devices with \`happy ssh "<device>" -- '<command>'\` in Bash:
${devices.map((device) => `- "${device.name}" (id: ${device.id})`).join('\n')}

"This machine" still means the session's own machine — use local Bash for that.`
            + ` Reach for happy ssh when the user names one of the devices above, or when the work belongs on it.`
            + ` Run \`happy ssh\` with no arguments to list every device with its online state.`
            + ` Add --stream for long jobs and --timeout <seconds> past the 300-second default;`
            + ` copy files with \`happy device push "<device>" <local> <remote>\`.`,
        ].join('\n\n');
    }

    private buildPendingPreview(rawContent: unknown): { previewText: string; imageCount: number } {
        const parsed = RawRecordSchema.safeParse(rawContent);
        if (!parsed.success) {
            return { previewText: '', imageCount: 0 };
        }

        const raw = parsed.data;
        if (raw.role !== 'user') {
            return { previewText: '', imageCount: 0 };
        }

        if (raw.meta?.displayText) {
            return { previewText: raw.meta.displayText, imageCount: 0 };
        }

        if (raw.content.type === 'text') {
            return { previewText: raw.content.text, imageCount: 0 };
        }

        if (raw.content.type === 'mixed') {
            return { previewText: raw.content.text, imageCount: raw.content.images.length };
        }

        return { previewText: '', imageCount: 0 };
    }

    private async decryptPendingMessage(sessionId: string, pending: ApiPendingMessage): Promise<PendingMessage | null> {
        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) {
            return null;
        }

        const content = await encryption.decryptRaw(pending.content.c);
        const preview = this.buildPendingPreview(content);
        return {
            id: pending.id,
            localId: pending.localId,
            content,
            previewText: preview.previewText,
            imageCount: preview.imageCount,
            sentBy: pending.sentBy ?? null,
            sentByName: pending.sentByName ?? null,
            trackCliDelivery: pending.trackCliDelivery,
            pinnedAt: pending.pinnedAt,
            createdAt: pending.createdAt,
            updatedAt: pending.updatedAt,
        };
    }

    fetchPendingMessages = async (sessionId: string) => {
        if (!this.credentials) {
            return;
        }

        if (!this.encryption.getSessionEncryption(sessionId)) {
            throw new Error(`Session encryption not ready for ${sessionId}`);
        }

        const API_ENDPOINT = getServerUrl();
        const response = await fetch(
            `${API_ENDPOINT}/v3/sessions/${sessionId}/pending-messages`,
            {
                headers: {
                    'Authorization': `Bearer ${this.credentials.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        if (!response.ok) {
            throw new Error(`Failed to fetch pending messages: ${response.status}`);
        }

        const data = ApiPendingMessagesResponseSchema.parse(await response.json());
        const decrypted = await Promise.all(data.messages.map((pending) => this.decryptPendingMessage(sessionId, pending)));
        storage.getState().applyPendingMessages(sessionId, decrypted.filter((item): item is PendingMessage => item !== null));
    }

    async pinPendingMessage(sessionId: string, pendingId: string): Promise<boolean> {
        if (!this.credentials) {
            return false;
        }

        try {
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${sessionId}/pending-messages/${pendingId}/pin`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            if (!response.ok) {
                if (response.status === 404) {
                    storage.getState().removePendingMessage(sessionId, pendingId);
                    return true;
                }
                return false;
            }

            const body = await response.json();
            const pending = ApiPendingMessageSchema.safeParse(body?.message);
            if (!pending.success) {
                return false;
            }

            const decrypted = await this.decryptPendingMessage(sessionId, pending.data);
            if (decrypted) {
                storage.getState().upsertPendingMessage(sessionId, decrypted);
            }
            return true;
        } catch (error) {
            return false;
        }
    }

    async deletePendingMessage(sessionId: string, pendingId: string): Promise<boolean> {
        if (!this.credentials) {
            return false;
        }

        try {
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${sessionId}/pending-messages/${pendingId}`,
                {
                    method: 'DELETE',
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            if (!response.ok) {
                if (response.status === 404) {
                    storage.getState().removePendingMessage(sessionId, pendingId);
                    return true;
                }
                return false;
            }

            storage.getState().removePendingMessage(sessionId, pendingId);
            return true;
        } catch (error) {
            return false;
        }
    }



    private async prepareOutgoingMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        images?: LocalImage[],
        existingLocalId?: string,
        uploadedImages?: ImageContent[],
        metaOverrides?: Partial<MessageMeta>
    ): Promise<PreparedOutgoingMessage | { error: string; localId: string }> {
        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) {
            return { error: 'Session encryption not found', localId: '' };
        }

        const session = getSession(sessionId);
        if (!session) {
            return { error: 'Session not found', localId: '' };
        }

        const permissionMode = getSessionPermissionMode(session);
        const flavor = session.metadata?.flavor;
        const modelMode = session.modelMode || 'default';
        const fastMode = session.fastMode ?? false;
        const localId = existingLocalId || randomUUID();

        let sentFrom: string;
        if (Platform.OS === 'web') {
            sentFrom = 'web';
        } else if (Platform.OS === 'android') {
            sentFrom = 'android';
        } else if (Platform.OS === 'ios') {
            sentFrom = isRunningOnMac() ? 'mac' : 'ios';
        } else {
            sentFrom = 'web';
        }

        const { model: resolvedModel, reasoningEffort } = resolveModelSelectionForFlavor(flavor, modelMode);
        const model = (resolvedModel && fastMode) ? `${resolvedModel}-fast` : resolvedModel;
        const fallbackModel: string | null = null;

        const contextNote = this.contextNoteFor(sessionId, text);
        if (contextNote?.note) {
            displayText = displayText ?? text;
            text = `${text}\n\n${contextNote.note}`;
        }

        let messageContent: { type: 'text'; text: string } | { type: 'mixed'; text: string; images: ImageContent[] };
        if (uploadedImages && uploadedImages.length > 0) {
            messageContent = {
                type: 'mixed',
                text,
                images: uploadedImages,
            };
        } else if (images && images.length > 0) {
            const newlyUploadedImages: ImageContent[] = [];
            const apiUrl = getServerUrl();
            const token = this.credentials.token;

            for (const img of images) {
                const uploaded = await uploadChatImage(sessionId, img, token, apiUrl);
                newlyUploadedImages.push(uploaded);
            }

            messageContent = {
                type: 'mixed',
                text,
                images: newlyUploadedImages,
            };
        } else {
            messageContent = {
                type: 'text',
                text,
            };
        }

        const content: RawRecord = {
            role: 'user',
            content: messageContent,
            meta: {
                sentFrom,
                permissionMode: permissionMode || 'default',
                model,
                reasoningEffort,
                fallbackModel,
                appendSystemPrompt: this.buildSystemPrompt(sessionId),
                ...(displayText && { displayText }),
                ...metaOverrides,
            }
        };

        const encryptedRawRecord = await encryption.encryptRawRecord(content);
        const createdAt = Date.now();
        const normalizedMessage = normalizeRawMessage(localId, localId, createdAt, content);
        if (normalizedMessage) {
            const profile = storage.getState().profile;
            normalizedMessage.sentBy = this.serverID;
            normalizedMessage.sentByName = profile.firstName || null;
        }

        return {
            localId,
            encryptedRawRecord,
            normalizedMessage,
            contextNote: contextNote?.note ? contextNote.fingerprint : undefined,
        };
    }

    async sendMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        images?: LocalImage[],
        existingLocalId?: string,
        onBeforeApply?: () => void
    ): Promise<SendMessageResult> {
        const prepared = await this.prepareOutgoingMessage(sessionId, text, displayText, images, existingLocalId);
        if ('error' in prepared) {
            return { success: false, error: prepared.error, localId: prepared.localId };
        }

        const { localId, encryptedRawRecord, normalizedMessage, contextNote } = prepared;
        const sendStartedAt = Date.now();
        log.log(`[SEND_DEBUG][SYNC] start sid=${sessionId} localId=${localId} textLen=${text.length} images=${images?.length || 0} existingLocalId=${existingLocalId ? 'yes' : 'no'}`);

        if (onBeforeApply) {
            this.pendingSendCallbacks.set(localId, onBeforeApply);
        }

        try {
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${sessionId}/messages`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        messages: [{
                            content: encryptedRawRecord,
                            localId,
                            trackCliDelivery: true
                        }]
                    })
                }
            );

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                log.log(`[SEND_DEBUG][SYNC] fail sid=${sessionId} localId=${localId} via=v3-http status=${response.status} error=${errorText}`);
                this.pendingSendCallbacks.delete(localId);
                return { success: false, error: `Send failed: ${response.status}`, localId };
            }

            const pending = this.pendingSendCallbacks.get(localId);
            if (pending) {
                this.pendingSendCallbacks.delete(localId);
                pending();
            }

            if (normalizedMessage) {
                const msg = normalizedMessage;
                void this.enqueueSessionMessageDispatch(sessionId, 'sendMessage:local-ack', async () => {
                    this.applyMessages(sessionId, [msg]);
                });
            }

            try {
                const responseData = await response.json();
                if (responseData.messages?.length > 0) {
                    const maxSeq = Math.max(...responseData.messages.map((m: any) => m.seq));
                    const currentSeq = this.sessionLastSeq.get(sessionId) ?? 0;
                    if (maxSeq > currentSeq) {
                        this.sessionLastSeq.set(sessionId, maxSeq);
                    }
                }
            } catch {
                // no-op
            }

            log.log(`[SEND_DEBUG][SYNC] success sid=${sessionId} localId=${localId} via=v3-http elapsedMs=${Date.now() - sendStartedAt}`);
            this.rememberContextNote(sessionId, contextNote);
            return { success: true, localId };
        } catch (error) {
            log.log(`[SEND_DEBUG][SYNC] fail sid=${sessionId} localId=${localId} via=v3-exception error=${error instanceof Error ? error.message : 'Unknown error'}`);
            this.pendingSendCallbacks.delete(localId);
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error', localId };
        }
    }

    async sendCollaborationMentionMessage(input: {
        sessionId: string;
        text: string;
        targetUserIds: string[];
        targetUsernames: string[];
        images?: LocalImage[];
        existingLocalId?: string;
        onBeforeApply?: () => void;
    }): Promise<SendMessageResult> {
        if (!this.credentials) {
            return { success: false, error: 'Not authenticated', localId: '' };
        }

        const prepared = await this.prepareOutgoingMessage(
            input.sessionId,
            input.text,
            undefined,
            input.images,
            input.existingLocalId,
            undefined,
            {
                humanOnly: true,
                skipAiContext: true,
                collaboration: {
                    kind: 'mention',
                    targetUserIds: input.targetUserIds,
                    targetUsernames: input.targetUsernames,
                },
            },
        );
        if ('error' in prepared) {
            return { success: false, error: prepared.error, localId: prepared.localId };
        }

        const { localId, encryptedRawRecord, normalizedMessage } = prepared;
        if (input.onBeforeApply) {
            this.pendingSendCallbacks.set(localId, input.onBeforeApply);
        }

        // Session metadata is E2E encrypted, so the display title must be
        // decrypted client-side and shipped alongside the (already plaintext)
        // mention preview for notification rendering.
        const mentionSession = storage.getState().sessions[input.sessionId];
        let mentionSessionTitle: string | null = null;
        if (mentionSession?.metadata?.summary?.text) {
            mentionSessionTitle = mentionSession.metadata.summary.text;
        } else if (mentionSession?.metadata?.path) {
            mentionSessionTitle = mentionSession.metadata.path.split('/').filter(Boolean).pop() ?? null;
        }

        try {
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${input.sessionId}/messages`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        messages: [{
                            content: encryptedRawRecord,
                            localId,
                            trackCliDelivery: false,
                            mentionTargetUserIds: input.targetUserIds,
                            mentionTargetUsernames: input.targetUsernames,
                            mentionPreview: input.text.slice(0, 1000),
                            mentionSessionTitle: mentionSessionTitle ? mentionSessionTitle.slice(0, 200) : undefined,
                        }]
                    })
                }
            );

            if (!response.ok) {
                this.pendingSendCallbacks.delete(localId);
                return { success: false, error: `Send failed: ${response.status}`, localId };
            }

            const pending = this.pendingSendCallbacks.get(localId);
            if (pending) {
                this.pendingSendCallbacks.delete(localId);
                pending();
            }

            if (normalizedMessage) {
                const msg = normalizedMessage;
                void this.enqueueSessionMessageDispatch(input.sessionId, 'sendCollaborationMentionMessage:local-ack', async () => {
                    this.applyMessages(input.sessionId, [msg]);
                });
            }

            try {
                const responseData = await response.json();
                if (responseData.messages?.length > 0) {
                    const maxSeq = Math.max(...responseData.messages.map((m: any) => m.seq));
                    const currentSeq = this.sessionLastSeq.get(input.sessionId) ?? 0;
                    if (maxSeq > currentSeq) {
                        this.sessionLastSeq.set(input.sessionId, maxSeq);
                    }
                }
            } catch {
                // no-op
            }

            return { success: true, localId };
        } catch (error) {
            this.pendingSendCallbacks.delete(localId);
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error', localId };
        }
    }

    async sendOrQueueMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        images?: LocalImage[],
        existingLocalId?: string,
        onBeforeApply?: () => void,
        uploadedImages?: ImageContent[]
    ): Promise<SendOrQueueResult> {
        const prepared = await this.prepareOutgoingMessage(sessionId, text, displayText, images, existingLocalId, uploadedImages);
        if ('error' in prepared) {
            return { success: false, error: prepared.error, localId: prepared.localId };
        }

        const { localId, encryptedRawRecord, normalizedMessage, contextNote } = prepared;
        if (!this.credentials) {
            return { success: false, localId, error: 'Not authenticated' };
        }
        if (onBeforeApply) {
            this.pendingSendCallbacks.set(localId, onBeforeApply);
        }

        try {
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${sessionId}/send`,
                {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        content: encryptedRawRecord,
                        localId,
                        trackCliDelivery: true
                    })
                }
            );

            if (!response.ok) {
                this.pendingSendCallbacks.delete(localId);
                return { success: false, localId, error: `Send failed: ${response.status}` };
            }

            const parsed = ApiSendOrQueueResponseSchema.safeParse(await response.json());
            if (!parsed.success) {
                this.pendingSendCallbacks.delete(localId);
                return { success: false, localId, error: 'Invalid send response' };
            }

            const responseData = parsed.data;
            if (responseData.mode === 'queued') {
                const pending = this.pendingSendCallbacks.get(localId);
                if (pending) {
                    this.pendingSendCallbacks.delete(localId);
                    pending();
                }

                const decryptedPending = await this.decryptPendingMessage(sessionId, responseData.pending);
                if (decryptedPending) {
                    storage.getState().upsertPendingMessage(sessionId, decryptedPending);
                }
                this.rememberContextNote(sessionId, contextNote);
                return { success: true, mode: 'queued', localId, pendingId: responseData.pending.id };
            }

            const pending = this.pendingSendCallbacks.get(localId);
            if (pending) {
                this.pendingSendCallbacks.delete(localId);
                pending();
            }

            if (normalizedMessage) {
                const msg = normalizedMessage;
                void this.enqueueSessionMessageDispatch(sessionId, 'sendOrQueueMessage:sent-local-ack', async () => {
                    this.applyMessages(sessionId, [msg]);
                });
            }

            const currentSeq = this.sessionLastSeq.get(sessionId) ?? 0;
            if (responseData.message.seq > currentSeq) {
                this.sessionLastSeq.set(sessionId, responseData.message.seq);
            }

            this.rememberContextNote(sessionId, contextNote);
            return { success: true, mode: 'sent', localId };
        } catch (error) {
            this.pendingSendCallbacks.delete(localId);
            return { success: false, localId, error: error instanceof Error ? error.message : 'Unknown error' };
        }
    }

    async changePermissionMode(sessionId: string, mode: PermissionMode): Promise<boolean> {
        try {
            await apiSocket.sessionRPC<boolean, { mode: PermissionMode }>(
                sessionId,
                'permission-mode-changed',
                { mode }
            );
            return true;
        } catch (error) {
            log.log(`Failed to change permission mode for ${sessionId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
            return false;
        }
    }

    applySettings = (delta: Partial<Settings>) => {
        storage.getState().applySettingsLocal(delta);

        // Save pending settings
        this.pendingSettings = { ...this.pendingSettings, ...delta };
        savePendingSettings(this.pendingSettings);

        // Sync PostHog opt-out state if it was changed
        if (tracking && 'analyticsOptOut' in delta) {
            const currentSettings = storage.getState().settings;
            if (currentSettings.analyticsOptOut) {
                tracking.optOut();
            } else {
                tracking.optIn();
            }
        }

        // Invalidate settings sync
        this.settingsSync.invalidate();
    }

    queueSessionModeConfigUpdate = (params: {
        sessionId?: string;
        permissionMode: PermissionMode;
        modelMode: string;
        fastMode?: boolean;
        agentType: SessionModeAgentType;
        includeSessionEntry: boolean;
        includeLastUsed: boolean;
        updatedAt?: number;
        applyLocalPatch?: boolean;
    }) => {
        const patch: SessionModeConfigPatch = {
            sessionId: params.sessionId,
            permissionMode: params.permissionMode,
            modelMode: params.modelMode || 'default',
            ...(typeof params.fastMode === 'boolean' ? { fastMode: params.fastMode } : {}),
            agentType: params.agentType,
            includeSessionEntry: params.includeSessionEntry,
            includeLastUsed: params.includeLastUsed,
            updatedAt: params.updatedAt ?? Date.now(),
        };

        if (params.applyLocalPatch !== false) {
            storage.getState().applySessionModeConfigPatchLocal(patch);
        }

        this.pendingSessionModePatches.push(patch);
        this.sessionModeConfigSync.invalidate();
    }

    refreshProfile = async () => {
        await this.profileSync.invalidateAndAwait();
    }

    async assumeUsers(userIds: string[]): Promise<void> {
        if (!this.credentials || userIds.length === 0) return;
        
        const state = storage.getState();
        // Filter out users we already have in cache (including null for 404s)
        const missingIds = userIds.filter(id => !(id in state.users));
        
        if (missingIds.length === 0) return;
        
        log.log(`👤 Fetching ${missingIds.length} missing users...`);
        
        // Fetch missing users in parallel
        const results = await Promise.all(
            missingIds.map(async (id) => {
                try {
                    const profile = await getUserProfile(this.credentials!, id);
                    return { id, profile };  // profile is null if 404
                } catch (error) {
                    console.error(`Failed to fetch user ${id}:`, error);
                    return { id, profile: null };  // Treat errors as 404
                }
            })
        );
        
        // Convert to Record<string, UserProfile | null>
        const usersMap: Record<string, UserProfile | null> = {};
        results.forEach(({ id, profile }) => {
            usersMap[id] = profile;
        });
        
        storage.getState().applyUsers(usersMap);
        log.log(`👤 Applied ${results.length} users to cache (${results.filter(r => r.profile).length} found, ${results.filter(r => !r.profile).length} not found)`);
    }

    //
    // Private
    //

    private fetchSessions = async () => {
        if (!this.credentials) return;

        const API_ENDPOINT = getServerUrl();
        const cursor = this.lastSessionsCursorMs;
        const url = cursor > 0
            ? `${API_ENDPOINT}/v1/sessions?since=${cursor}`
            : `${API_ENDPOINT}/v1/sessions`;
        const response = await fetch(url, {
            headers: {
                'Authorization': `Bearer ${this.credentials.token}`,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Failed to fetch sessions: ${response.status}`);
        }

        const data = await response.json();
        const sessions = data.sessions as CachedSessionRow[];

        if (sessions.length === 0) {
            // Keep orchestrator activity fresh even when no session rows changed —
            // this batch is not keyed to the session list.
            this.fetchOrchestratorActivityBatch();
            await this.pruneSessionsRestoredFromCache();
            log.log(`📥 fetchSessions: no changes since cursor=${cursor}`);
            return;
        }

        const maxUpdatedAt = await this.applySessionRows(sessions, cursor);

        // Advance cursor to max updatedAt observed. Note: applySessions merges,
        // so sessions not in this response are preserved in local storage.
        this.lastSessionsCursorMs = maxUpdatedAt;
        void sessionListCache.save(this.serverID, sessions, maxUpdatedAt);

        this.fetchOrchestratorActivityBatch();
        await this.pruneSessionsRestoredFromCache();
        log.log(`📥 fetchSessions completed - processed ${sessions.length} sessions, cursor=${maxUpdatedAt}`);
    }

    /**
     * Decrypt session rows as GET /v1/sessions returns them and merge them
     * into storage. Shared by a fetch and by restoring the list kept from the
     * last visit. Returns the highest updatedAt seen, at least `cursor`.
     */
    private applySessionRows = async (sessions: CachedSessionRow[], cursor: number): Promise<number> => {
        // Initialize all session encryptions first
        const sessionKeys = new Map<string, Uint8Array | null>();
        for (const session of sessions) {
            if (session.dataEncryptionKey) {
                let decrypted = await this.encryption.decryptEncryptionKey(session.dataEncryptionKey);
                if (!decrypted) {
                    console.error(`Failed to decrypt data encryption key for session ${session.id}`);
                    continue;
                }
                sessionKeys.set(session.id, decrypted);
                this.sessionDataKeys.set(session.id, decrypted);
            } else {
                sessionKeys.set(session.id, null);
            }
        }
        await this.encryption.initializeSessions(sessionKeys);

        // Decrypt sessions
        let decryptedSessions: (Omit<Session, 'presence'> & { presence?: "online" | number })[] = [];
        let maxUpdatedAt = cursor;
        for (const session of sessions) {
            const sessionEncryption = this.encryption.getSessionEncryption(session.id);
            if (!sessionEncryption) {
                console.error(`Session encryption not found for ${session.id} - this should never happen`);
                continue;
            }

            let metadata = await sessionEncryption.decryptMetadata(session.metadataVersion, session.metadata);
            let agentState = await sessionEncryption.decryptAgentState(session.agentStateVersion, session.agentState);

            const existingSession = storage.getState().sessions[session.id];

            // Keep local thinking state during refresh to avoid online<->thinking flicker.
            const processedSession = {
                ...session,
                lastMessage: (session.lastMessage ?? null) as ApiMessage | null,
                thinking: existingSession?.thinking ?? false,
                thinkingAt: existingSession?.thinkingAt ?? 0,
                metadata,
                agentState
            };
            decryptedSessions.push(processedSession);

            if (session.updatedAt > maxUpdatedAt) {
                maxUpdatedAt = session.updatedAt;
            }
        }

        this.applySessions(decryptedSessions);
        return maxUpdatedAt;
    }

    /**
     * Show the session list kept from the last visit before the network
     * answers, and start the next fetch from its cursor so only changes come
     * down. Returns false when nothing was kept.
     */
    private restoreSessionsFromCache = async (): Promise<boolean> => {
        const cached = await sessionListCache.load(this.serverID);
        if (!cached) return false;
        try {
            const cursor = await this.applySessionRows(cached.rows, 0);
            this.lastSessionsCursorMs = Math.min(cursor, cached.cursor);
            this.sessionsRestoredFromCache = new Set(cached.rows.map(row => row.id));
            log.log(`📦 Restored ${cached.rows.length} sessions from cache, cursor=${this.lastSessionsCursorMs}`);
            return true;
        } catch (error) {
            console.warn('Failed to restore sessions from cache', error);
            this.lastSessionsCursorMs = 0;
            return false;
        }
    }

    /**
     * ?since= only returns rows that changed, so a session deleted while the
     * app was closed (the server removes long-archived ones) would linger from
     * the cache. Once per restore, drop the restored ones the server no longer
     * lists. Shared sessions are not in the cache, so they are never touched.
     */
    private pruneSessionsRestoredFromCache = async () => {
        const restored = this.sessionsRestoredFromCache;
        if (!restored || !this.credentials) return;
        this.sessionsRestoredFromCache = null;
        try {
            const response = await fetch(`${getServerUrl()}/v1/sessions/ids`, {
                headers: { 'Authorization': `Bearer ${this.credentials.token}` }
            });
            if (!response.ok) return;
            const data = await response.json() as { sessions: Array<{ id: string }> };
            const existing = new Set(data.sessions.map(session => session.id));
            const gone = [...restored].filter(id => !existing.has(id));
            for (const sessionId of gone) {
                this.forgetSession(sessionId);
            }
            if (gone.length > 0) {
                void sessionListCache.remove(this.serverID, gone);
                log.log(`🗑️ Dropped ${gone.length} cached sessions the server no longer has`);
            }
        } catch (error) {
            console.warn('Failed to prune cached sessions', error);
        }
    }

    /** Drop everything this client holds for a session that no longer exists */
    private forgetSession(sessionId: string) {
        // Remove session from storage
        storage.getState().deleteSession(sessionId);

        // Remove encryption keys from memory
        this.encryption.removeSessionEncryption(sessionId);
        this.sessionDataKeys.delete(sessionId);

        // Drop the plaintext message cache for the deleted session
        const pendingCacheTimer = this.messageCacheSaveTimers.get(sessionId);
        if (pendingCacheTimer) clearTimeout(pendingCacheTimer);
        this.messageCacheSaveTimers.delete(sessionId);
        this.messageCacheLastSavedAt.delete(sessionId);
        this.cachedNormalizedMessages.delete(sessionId);
        this.hydratedMessageSessions.delete(sessionId);
        this.cachedPaginationHints.delete(sessionId);
        clearSessionMessagesCache(sessionId);

        // Remove from project manager
        projectManager.removeSession(sessionId);

        // Clear any cached git status
        gitStatusSync.clearForSession(sessionId);

        // Clear message sync state
        this.messagesSync.delete(sessionId);
        this.pendingMessagesSync.delete(sessionId);
        this.sessionLastSeq.delete(sessionId);
        this.hintedMessageSeq.delete(sessionId);
        this.sessionMessageLocks.delete(sessionId);
        this.sessionMessageUpdateQueues.delete(sessionId);
        this.sessionMessageQueueRunning.delete(sessionId);
        this.resetSessionMessageDispatch(sessionId);
    }

    private fetchSharedSessions = async () => {
        if (!this.credentials || !this.encryption) return;

        const sharedSessions = await apiFetchSharedSessions(this.credentials);
        log.log(`📥 fetchSharedSessions: received ${sharedSessions.length} shared sessions`);

        // Decrypt data keys and initialize session encryptions
        const sessionKeys = new Map<string, Uint8Array | null>();
        for (const ss of sharedSessions) {
            if (ss.encryptedDataKey) {
                try {
                    const decrypted = await this.encryption.decryptEncryptionKey(ss.encryptedDataKey);
                    if (decrypted) {
                        sessionKeys.set(ss.sessionId, decrypted);
                        this.sessionDataKeys.set(ss.sessionId, decrypted);
                    } else {
                        console.error(`Failed to decrypt data key for shared session ${ss.sessionId}`);
                    }
                } catch (error) {
                    console.error(`Error decrypting data key for shared session ${ss.sessionId}:`, error);
                }
            }
        }
        await this.encryption.initializeSessions(sessionKeys);

        // Decrypt metadata for each shared session
        const decryptedSessions: Session[] = [];
        for (const ss of sharedSessions) {
            const sessionEncryption = this.encryption.getSessionEncryption(ss.sessionId);
            if (!sessionEncryption) {
                console.error(`Session encryption not found for shared session ${ss.sessionId}`);
                continue;
            }

            const metadata = ss.metadata
                ? await sessionEncryption.decryptMetadata(ss.metadataVersion, ss.metadata)
                : null;

            const agentState = ss.agentState
                ? await sessionEncryption.decryptAgentState(ss.agentStateVersion, ss.agentState)
                : null;

            decryptedSessions.push({
                id: ss.sessionId,
                seq: ss.seq,
                createdAt: ss.createdAt,
                updatedAt: ss.updatedAt,
                active: ss.active,
                activeAt: ss.activeAt,
                metadata,
                metadataVersion: ss.metadataVersion,
                agentState,
                agentStateVersion: ss.agentStateVersion,
                thinking: false,
                thinkingAt: 0,
                presence: ss.active ? "online" : ss.activeAt,
                owner: ss.sharedBy.id,
                ownerProfile: {
                    id: ss.sharedBy.id,
                    username: ss.sharedBy.username ?? '',
                    firstName: ss.sharedBy.firstName ?? '',
                    lastName: ss.sharedBy.lastName,
                    avatar: ss.sharedBy.avatar,
                },
                accessLevel: ss.accessLevel,
            });
        }

        storage.getState().applySharedSessions(decryptedSessions);
        log.log(`📥 fetchSharedSessions completed - processed ${decryptedSessions.length} shared sessions`);
    }

    public refreshMachines = async () => {
        return this.fetchMachines();
    }

    public refreshSessions = async () => {
        return this.sessionsSync.invalidateAndAwait();
    }

    public refreshFriends = () => {
        this.friendsSync.invalidate();
        this.friendRequestsSync.invalidate();
        this.feedSync.invalidate();
    }

    public refreshInbox = async () => {
        this.feedFullRefresh = true;
        await Promise.all([
            this.feedSync.invalidateAndAwait(),
            this.friendsSync.invalidateAndAwait(),
            this.friendRequestsSync.invalidateAndAwait(),
        ]);
    }

    public getCredentials() {
        return this.credentials;
    }

    /**
     * Get the decrypted data encryption key for a session.
     * Returns null if the key hasn't been fetched/decrypted yet.
     */
    public getSessionDataKey(sessionId: string): Uint8Array | null {
        const key = this.sessionDataKeys.get(sessionId);
        if (!key) return null;
        return new Uint8Array(key);
    }

    // Artifact methods
    public fetchArtifactsList = async (): Promise<void> => {
        log.log('📦 fetchArtifactsList: Starting artifact sync');
        if (!this.credentials) {
            log.log('📦 fetchArtifactsList: No credentials, skipping');
            return;
        }

        try {
            log.log('📦 fetchArtifactsList: Fetching artifacts from server');
            const artifacts = await fetchArtifacts(this.credentials);
            log.log(`📦 fetchArtifactsList: Received ${artifacts.length} artifacts from server`);
            const decryptedArtifacts: DecryptedArtifact[] = [];

            for (const artifact of artifacts) {
                try {
                    // Decrypt the data encryption key
                    const decryptedKey = await this.encryption.decryptEncryptionKey(artifact.dataEncryptionKey);
                    if (!decryptedKey) {
                        console.error(`Failed to decrypt key for artifact ${artifact.id}`);
                        continue;
                    }

                    // Store the decrypted key in memory
                    this.artifactDataKeys.set(artifact.id, decryptedKey);

                    // Create artifact encryption instance
                    const artifactEncryption = new ArtifactEncryption(decryptedKey);

                    // Decrypt header
                    const header = await artifactEncryption.decryptHeader(artifact.header);
                    
                    decryptedArtifacts.push({
                        id: artifact.id,
                        title: header?.title || null,
                        sessions: header?.sessions,  // Include sessions from header
                        draft: header?.draft,        // Include draft flag from header
                        body: undefined, // Body not loaded in list
                        headerVersion: artifact.headerVersion,
                        bodyVersion: artifact.bodyVersion,
                        seq: artifact.seq,
                        createdAt: artifact.createdAt,
                        updatedAt: artifact.updatedAt,
                        isDecrypted: !!header,
                    });
                } catch (err) {
                    console.error(`Failed to decrypt artifact ${artifact.id}:`, err);
                    // Add with decryption failed flag
                    decryptedArtifacts.push({
                        id: artifact.id,
                        title: null,
                        body: undefined,
                        headerVersion: artifact.headerVersion,
                        seq: artifact.seq,
                        createdAt: artifact.createdAt,
                        updatedAt: artifact.updatedAt,
                        isDecrypted: false,
                    });
                }
            }

            log.log(`📦 fetchArtifactsList: Successfully decrypted ${decryptedArtifacts.length} artifacts`);
            storage.getState().applyArtifacts(decryptedArtifacts);
            log.log('📦 fetchArtifactsList: Artifacts applied to storage');
        } catch (error) {
            log.log(`📦 fetchArtifactsList: Error fetching artifacts: ${error}`);
            console.error('Failed to fetch artifacts:', error);
            throw error;
        }
    }

    public async fetchArtifactWithBody(artifactId: string): Promise<DecryptedArtifact | null> {
        if (!this.credentials) return null;

        try {
            const artifact = await fetchArtifact(this.credentials, artifactId);

            // Decrypt the data encryption key
            const decryptedKey = await this.encryption.decryptEncryptionKey(artifact.dataEncryptionKey);
            if (!decryptedKey) {
                console.error(`Failed to decrypt key for artifact ${artifactId}`);
                return null;
            }

            // Store the decrypted key in memory
            this.artifactDataKeys.set(artifact.id, decryptedKey);

            // Create artifact encryption instance
            const artifactEncryption = new ArtifactEncryption(decryptedKey);

            // Decrypt header and body
            const header = await artifactEncryption.decryptHeader(artifact.header);
            const body = artifact.body ? await artifactEncryption.decryptBody(artifact.body) : null;

            return {
                id: artifact.id,
                title: header?.title || null,
                sessions: header?.sessions,  // Include sessions from header
                draft: header?.draft,        // Include draft flag from header
                body: body?.body || null,
                headerVersion: artifact.headerVersion,
                bodyVersion: artifact.bodyVersion,
                seq: artifact.seq,
                createdAt: artifact.createdAt,
                updatedAt: artifact.updatedAt,
                isDecrypted: !!header,
            };
        } catch (error) {
            console.error(`Failed to fetch artifact ${artifactId}:`, error);
            return null;
        }
    }

    public async createArtifact(
        title: string | null, 
        body: string | null,
        sessions?: string[],
        draft?: boolean
    ): Promise<string> {
        if (!this.credentials) {
            throw new Error('Not authenticated');
        }

        try {
            // Generate unique artifact ID
            const artifactId = this.encryption.generateId();

            // Generate data encryption key
            const dataEncryptionKey = ArtifactEncryption.generateDataEncryptionKey();
            
            // Store the decrypted key in memory
            this.artifactDataKeys.set(artifactId, dataEncryptionKey);
            
            // Encrypt the data encryption key with user's key
            const encryptedKey = await this.encryption.encryptEncryptionKey(dataEncryptionKey);
            
            // Create artifact encryption instance
            const artifactEncryption = new ArtifactEncryption(dataEncryptionKey);
            
            // Encrypt header and body
            const encryptedHeader = await artifactEncryption.encryptHeader({ title, sessions, draft });
            const encryptedBody = await artifactEncryption.encryptBody({ body });
            
            // Create the request
            const request: ArtifactCreateRequest = {
                id: artifactId,
                header: encryptedHeader,
                body: encryptedBody,
                dataEncryptionKey: encodeBase64(encryptedKey, 'base64'),
            };
            
            // Send to server
            const artifact = await createArtifact(this.credentials, request);
            
            // Add to local storage
            const decryptedArtifact: DecryptedArtifact = {
                id: artifact.id,
                title,
                sessions,
                draft,
                body,
                headerVersion: artifact.headerVersion,
                bodyVersion: artifact.bodyVersion,
                seq: artifact.seq,
                createdAt: artifact.createdAt,
                updatedAt: artifact.updatedAt,
                isDecrypted: true,
            };
            
            storage.getState().addArtifact(decryptedArtifact);
            
            return artifactId;
        } catch (error) {
            console.error('Failed to create artifact:', error);
            throw error;
        }
    }

    public async updateArtifact(
        artifactId: string, 
        title: string | null, 
        body: string | null,
        sessions?: string[],
        draft?: boolean
    ): Promise<void> {
        if (!this.credentials) {
            throw new Error('Not authenticated');
        }

        try {
            // Get current artifact to get versions and encryption key
            const currentArtifact = storage.getState().artifacts[artifactId];
            if (!currentArtifact) {
                throw new Error('Artifact not found');
            }

            // Get the data encryption key from memory or fetch it
            let dataEncryptionKey = this.artifactDataKeys.get(artifactId);
            
            // Fetch full artifact if we don't have version info or encryption key
            let headerVersion = currentArtifact.headerVersion;
            let bodyVersion = currentArtifact.bodyVersion;
            
            if (headerVersion === undefined || bodyVersion === undefined || !dataEncryptionKey) {
                const fullArtifact = await fetchArtifact(this.credentials, artifactId);
                headerVersion = fullArtifact.headerVersion;
                bodyVersion = fullArtifact.bodyVersion;
                
                // Decrypt and store the data encryption key if we don't have it
                if (!dataEncryptionKey) {
                    const decryptedKey = await this.encryption.decryptEncryptionKey(fullArtifact.dataEncryptionKey);
                    if (!decryptedKey) {
                        throw new Error('Failed to decrypt encryption key');
                    }
                    this.artifactDataKeys.set(artifactId, decryptedKey);
                    dataEncryptionKey = decryptedKey;
                }
            }

            // Create artifact encryption instance
            const artifactEncryption = new ArtifactEncryption(dataEncryptionKey);

            // Prepare update request
            const updateRequest: ArtifactUpdateRequest = {};
            
            // Check if header needs updating (title, sessions, or draft changed)
            if (title !== currentArtifact.title || 
                JSON.stringify(sessions) !== JSON.stringify(currentArtifact.sessions) ||
                draft !== currentArtifact.draft) {
                const encryptedHeader = await artifactEncryption.encryptHeader({ 
                    title, 
                    sessions, 
                    draft 
                });
                updateRequest.header = encryptedHeader;
                updateRequest.expectedHeaderVersion = headerVersion;
            }

            // Only update body if it changed
            if (body !== currentArtifact.body) {
                const encryptedBody = await artifactEncryption.encryptBody({ body });
                updateRequest.body = encryptedBody;
                updateRequest.expectedBodyVersion = bodyVersion;
            }

            // Skip if no changes
            if (Object.keys(updateRequest).length === 0) {
                return;
            }

            // Send update to server
            const response = await updateArtifact(this.credentials, artifactId, updateRequest);
            
            if (!response.success) {
                // Handle version mismatch
                if (response.error === 'version-mismatch') {
                    throw new Error('Artifact was modified by another client. Please refresh and try again.');
                }
                throw new Error('Failed to update artifact');
            }

            // Update local storage
            const updatedArtifact: DecryptedArtifact = {
                ...currentArtifact,
                title,
                sessions,
                draft,
                body,
                headerVersion: response.headerVersion !== undefined ? response.headerVersion : headerVersion,
                bodyVersion: response.bodyVersion !== undefined ? response.bodyVersion : bodyVersion,
                updatedAt: Date.now(),
            };
            
            storage.getState().updateArtifact(updatedArtifact);
        } catch (error) {
            console.error('Failed to update artifact:', error);
            throw error;
        }
    }

    private fetchMachines = async () => {
        if (!this.credentials) return;

        console.log('📊 Sync: Fetching machines...');
        const API_ENDPOINT = getServerUrl();
        const response = await fetch(`${API_ENDPOINT}/v1/machines`, {
            headers: {
                'Authorization': `Bearer ${this.credentials.token}`,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            console.error(`Failed to fetch machines: ${response.status}`);
            return;
        }

        const data = await response.json();
        console.log(`📊 Sync: Fetched ${Array.isArray(data) ? data.length : 0} machines from server`);
        const machines = data as Array<{
            id: string;
            metadata: string;
            metadataVersion: number;
            daemonState?: string | null;
            daemonStateVersion?: number;
            dataEncryptionKey?: string | null; // Add support for per-machine encryption keys
            isDevice?: boolean; // Plaintext: enrolled devices never host sessions
            displayName?: string | null; // Plaintext label, readable without the machine key
            description?: string | null; // Plaintext operator note about what the machine is for
            seq: number;
            active: boolean;
            activeAt: number;  // Changed from lastActiveAt
            createdAt: number;
            updatedAt: number;
        }>;

        // First, collect and decrypt encryption keys for all machines
        const machineKeysMap = new Map<string, Uint8Array | null>();
        for (const machine of machines) {
            if (machine.dataEncryptionKey) {
                const decryptedKey = await this.encryption.decryptEncryptionKey(machine.dataEncryptionKey);
                if (!decryptedKey) {
                    console.error(`Failed to decrypt data encryption key for machine ${machine.id}`);
                    continue;
                }
                machineKeysMap.set(machine.id, decryptedKey);
                this.machineDataKeys.set(machine.id, decryptedKey);
            } else {
                machineKeysMap.set(machine.id, null);
            }
        }

        // Initialize machine encryptions
        await this.encryption.initializeMachines(machineKeysMap);

        // Process all machines first, then update state once
        const decryptedMachines: Machine[] = [];

        for (const machine of machines) {
            // Get machine-specific encryption (might exist from previous initialization)
            const machineEncryption = this.encryption.getMachineEncryption(machine.id);
            if (!machineEncryption) {
                console.error(`Machine encryption not found for ${machine.id} - this should never happen`);
                continue;
            }

            try {

                // Use machine-specific encryption (which handles fallback internally)
                const metadata = machine.metadata
                    ? await machineEncryption.decryptMetadata(machine.metadataVersion, machine.metadata)
                    : null;

                const daemonState = machine.daemonState
                    ? await machineEncryption.decryptDaemonState(machine.daemonStateVersion || 0, machine.daemonState)
                    : null;

                decryptedMachines.push({
                    id: machine.id,
                    seq: machine.seq,
                    createdAt: machine.createdAt,
                    updatedAt: machine.updatedAt,
                    active: machine.active,
                    activeAt: machine.activeAt,
                    isDevice: machine.isDevice === true,
                    displayName: machine.displayName ?? null,
                    description: machine.description ?? null,
                    metadata,
                    metadataVersion: machine.metadataVersion,
                    daemonState,
                    daemonStateVersion: machine.daemonStateVersion || 0
                });
            } catch (error) {
                console.error(`Failed to decrypt machine ${machine.id}:`, error);
                // Still add the machine with null metadata
                decryptedMachines.push({
                    id: machine.id,
                    seq: machine.seq,
                    createdAt: machine.createdAt,
                    updatedAt: machine.updatedAt,
                    active: machine.active,
                    activeAt: machine.activeAt,
                    isDevice: machine.isDevice === true,
                    displayName: machine.displayName ?? null,
                    description: machine.description ?? null,
                    metadata: null,
                    metadataVersion: machine.metadataVersion,
                    daemonState: null,
                    daemonStateVersion: 0
                });
            }
        }

        // Replace entire machine state with fetched machines
        storage.getState().applyMachines(decryptedMachines, true);
        log.log(`🖥️ fetchMachines completed - processed ${decryptedMachines.length} machines`);
        // Resource center keys feed every session's system prompt; load them once up front.
        if (!getVaultState().loaded) refreshVault().catch((error) => log.log(`vault load failed: ${error}`));
    }

    private fetchFriends = async () => {
        if (!this.credentials) return;
        
        try {
            log.log('👥 Fetching friends list...');
            const friendsList = await getFriendsList(this.credentials);
            storage.getState().applyFriends(friendsList);
            log.log(`👥 fetchFriends completed - processed ${friendsList.length} friends`);
        } catch (error) {
            console.error('Failed to fetch friends:', error);
            // Silently handle error - UI will show appropriate state
        }
    }

    private fetchFriendRequests = async () => {
        // Friend requests are now included in the friends list with status='pending'
        // This method is kept for backward compatibility but does nothing
        log.log('👥 fetchFriendRequests called - now handled by fetchFriends');
    }

    private fetchOpenClawMachines = async () => {
        if (!this.credentials) return;

        console.log('🤖 Sync: Fetching OpenClaw machines...');
        const API_ENDPOINT = getServerUrl();
        const response = await fetch(`${API_ENDPOINT}/v1/openclaw/machines`, {
            headers: {
                'Authorization': `Bearer ${this.credentials.token}`,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            console.error(`Failed to fetch OpenClaw machines: ${response.status}`);
            return;
        }

        const rawMachines = await response.json() as Array<{
            id: string;
            type: string;
            happyMachineId: string | null;
            directConfig: string | null;
            metadata: string;
            metadataVersion: number;
            pairingData: string | null;
            dataEncryptionKey: string | null;
            seq: number;
            createdAt: number;
            updatedAt: number;
        }>;
        console.log(`🤖 Sync: Fetched ${rawMachines.length} OpenClaw machines from server`);

        // Decrypt and process machines
        const decryptedMachines: Array<{
            id: string;
            type: 'happy' | 'direct';
            happyMachineId: string | null;
            gatewayToken: string | null;
            directConfig: any | null;
            metadata: any | null;
            metadataVersion: number;
            pairingData: any | null;
            seq: number;
            createdAt: number;
            updatedAt: number;
        }> = [];

        for (const raw of rawMachines) {
            try {
                // Decrypt the data encryption key if present
                let dataKey: Uint8Array | null = null;
                if (raw.dataEncryptionKey) {
                    dataKey = await this.encryption.decryptEncryptionKey(raw.dataEncryptionKey);
                    if (dataKey) {
                        this.openClawMachineDataKeys.set(raw.id, dataKey);
                    }
                }

                if (!dataKey) {
                    console.error(`No data encryption key for OpenClaw machine ${raw.id}`);
                    continue;
                }

                // Create encryptor for decrypting fields
                const encryptor = await this.encryption.openEncryption(dataKey);

                // Decrypt fields
                let metadata: any | null = null;
                if (raw.metadata) {
                    const decoded = decodeBase64(raw.metadata);
                    const results = await encryptor.decrypt([decoded]);
                    metadata = results[0];
                }

                let directConfig: any | null = null;
                if (raw.directConfig) {
                    const decoded = decodeBase64(raw.directConfig);
                    const results = await encryptor.decrypt([decoded]);
                    directConfig = results[0];
                }

                let pairingData: any | null = null;
                if (raw.pairingData) {
                    const decoded = decodeBase64(raw.pairingData);
                    const results = await encryptor.decrypt([decoded]);
                    pairingData = results[0];
                }

                decryptedMachines.push({
                    id: raw.id,
                    type: raw.type as 'happy' | 'direct',
                    happyMachineId: raw.happyMachineId,
                    gatewayToken: null, // Stored locally only, not synced
                    directConfig,
                    metadata,
                    metadataVersion: raw.metadataVersion,
                    pairingData,
                    seq: raw.seq,
                    createdAt: raw.createdAt,
                    updatedAt: raw.updatedAt,
                });
            } catch (error) {
                console.error(`Failed to decrypt OpenClaw machine ${raw.id}:`, error);
            }
        }

        storage.getState().applyOpenClawMachines(decryptedMachines, true);
        log.log(`🤖 fetchOpenClawMachines completed - processed ${decryptedMachines.length} machines`);
    }

    /**
     * Create a new OpenClaw machine
     */
    public async createOpenClawMachine(params: {
        type: 'happy' | 'direct';
        happyMachineId?: string;
        directConfig?: { url: string; token?: string };
        metadata: { name: string; gatewayToken?: string };
        pairingData?: { deviceId: string; publicKey: string; privateKey: string };
    }): Promise<string> {
        if (!this.credentials || !this.encryption) {
            throw new Error('Not authenticated');
        }

        const encryptionAdapter = {
            decryptWithKey: async (encryptedData: string, key: Uint8Array): Promise<unknown> => {
                const encryptor = await this.encryption.openEncryption(key);
                const decoded = decodeBase64(encryptedData);
                const results = await encryptor.decrypt([decoded]);
                return results[0];
            },
            encryptWithKey: async (data: unknown, key: Uint8Array): Promise<string> => {
                const encryptor = await this.encryption.openEncryption(key);
                const results = await encryptor.encrypt([data]);
                return encodeBase64(results[0]);
            },
            decryptEncryptionKey: async (encryptedKey: string): Promise<Uint8Array | null> => {
                return this.encryption.decryptEncryptionKey(encryptedKey);
            },
            generateDataKey: async () => {
                // Generate 256-bit key for AES-256
                const key = getRandomBytes(32);
                const encryptedKey = await this.encryption.encryptEncryptionKey(key);
                return { key, encryptedKey: encodeBase64(encryptedKey, 'base64') };
            },
        };

        const machine = await createOpenClawMachine(
            this.credentials,
            encryptionAdapter,
            {
                type: params.type,
                happyMachineId: params.happyMachineId,
                directConfig: params.directConfig,
                metadata: params.metadata,
                pairingData: params.pairingData,
            }
        );

        if (machine) {
            storage.getState().applyOpenClawMachines([machine]);
            log.log(`🤖 Created OpenClaw machine ${machine.id}`);
            return machine.id;
        }

        throw new Error('Failed to create OpenClaw machine');
    }

    /**
     * Update a OpenClaw machine's metadata and/or direct config
     */
    public async updateOpenClawMachine(
        machineId: string,
        updates: {
            name?: string;
            gatewayToken?: string;
            directConfig?: { url: string; password?: string };
        }
    ): Promise<void> {
        if (!this.credentials || !this.encryption) {
            throw new Error('Not authenticated');
        }

        // Get current machine from storage
        const currentMachine = storage.getState().openClawMachines[machineId];
        if (!currentMachine) {
            throw new Error('Machine not found');
        }

        // Get data encryption key
        const dataKey = this.openClawMachineDataKeys.get(machineId);
        if (!dataKey) {
            throw new Error('Encryption key not found for machine');
        }

        const encryptionAdapter = {
            decryptWithKey: async (encryptedData: string, key: Uint8Array): Promise<unknown> => {
                const encryptor = await this.encryption.openEncryption(key);
                const decoded = decodeBase64(encryptedData);
                const results = await encryptor.decrypt([decoded]);
                return results[0];
            },
            encryptWithKey: async (data: unknown, key: Uint8Array): Promise<string> => {
                const encryptor = await this.encryption.openEncryption(key);
                const results = await encryptor.encrypt([data]);
                return encodeBase64(results[0]);
            },
            decryptEncryptionKey: async (encryptedKey: string): Promise<Uint8Array | null> => {
                return this.encryption.decryptEncryptionKey(encryptedKey);
            },
            generateDataKey: async () => {
                const key = getRandomBytes(32);
                const encryptedKey = await this.encryption.encryptEncryptionKey(key);
                return { key, encryptedKey: encodeBase64(encryptedKey, 'base64') };
            },
        };

        // Build updated metadata if name or gatewayToken is provided
        const updatedMetadata = (updates.name !== undefined || updates.gatewayToken !== undefined) ? {
            ...currentMachine.metadata,
            name: updates.name ?? currentMachine.metadata?.name ?? '',
            gatewayToken: updates.gatewayToken !== undefined ? (updates.gatewayToken || undefined) : currentMachine.metadata?.gatewayToken,
        } : undefined;

        // Build updated directConfig if provided
        const updatedDirectConfig = updates.directConfig !== undefined ? {
            url: updates.directConfig.url,
            password: updates.directConfig.password,
        } : undefined;

        const updatedMachine = await updateOpenClawMachine(
            this.credentials,
            encryptionAdapter,
            machineId,
            dataKey,
            currentMachine.metadataVersion,
            {
                metadata: updatedMetadata,
                directConfig: updatedDirectConfig,
            }
        );

        if (updatedMachine) {
            storage.getState().applyOpenClawMachines([updatedMachine]);
            log.log(`🤖 Updated OpenClaw machine ${machineId}`);
        } else {
            throw new Error('Failed to update OpenClaw machine');
        }
    }

    /**
     * Delete a OpenClaw machine
     */
    public async deleteOpenClawMachine(machineId: string): Promise<void> {
        if (!this.credentials) {
            throw new Error('Not authenticated');
        }

        const success = await deleteOpenClawMachine(this.credentials, machineId);

        if (success) {
            storage.getState().removeOpenClawMachine(machineId);
            this.openClawMachineDataKeys.delete(machineId);
            log.log(`🤖 Deleted OpenClaw machine ${machineId}`);
        } else {
            throw new Error('Failed to delete OpenClaw machine');
        }
    }

    private fetchFeed = async () => {
        if (!this.credentials) return;

        try {
            // Full refresh mode: treat as fresh load (ignore existing cursors)
            const isFullRefresh = this.feedFullRefresh;
            this.feedFullRefresh = false;

            log.log('📰 Fetching feed...' + (isFullRefresh ? ' (full refresh)' : ''));
            const state = storage.getState();
            const existingItems = state.feedItems;
            const head = isFullRefresh ? null : state.feedHead;

            // Load feed items - if we have a head, load newer items
            let allItems: FeedItem[] = [];
            let hasMore = true;
            let cursor = head ? { after: head } : undefined;
            let loadedCount = 0;
            const maxItems = 500;

            // Keep loading until we reach known items or hit max limit
            while (hasMore && loadedCount < maxItems) {
                const response = await fetchFeed(this.credentials, {
                    limit: 100,
                    ...cursor
                });

                // Check if we reached known items
                const foundKnown = response.items.some(item =>
                    existingItems.some(existing => existing.id === item.id)
                );

                allItems.push(...response.items);
                loadedCount += response.items.length;
                hasMore = response.hasMore && !foundKnown;

                // Update cursor for next page
                if (response.items.length > 0) {
                    const lastItem = response.items[response.items.length - 1];
                    cursor = { after: lastItem.cursor };
                }
            }

            // If this is initial load (no head), also load older items
            if (!head && allItems.length < 100) {
                const response = await fetchFeed(this.credentials, {
                    limit: 100
                });
                const existingIds = new Set(allItems.map(i => i.id));
                response.items.forEach(item => {
                    if (!existingIds.has(item.id)) {
                        allItems.push(item);
                    }
                });
            }
            
            // Collect user IDs from friend-related feed items
            const userIds = new Set<string>();
            allItems.forEach(item => {
                if (item.body && (item.body.kind === 'friend_request' || item.body.kind === 'friend_accepted')) {
                    userIds.add(item.body.uid);
                }
            });
            
            // Fetch missing users
            if (userIds.size > 0) {
                await this.assumeUsers(Array.from(userIds));
            }
            
            // Filter out items where user is not found (404)
            const users = storage.getState().users;
            const compatibleItems = allItems.filter(item => {
                // Keep text items
                if (item.body.kind === 'text') return true;
                
                // For friend-related items, check if user exists and is not null (404)
                if (item.body.kind === 'friend_request' || item.body.kind === 'friend_accepted') {
                    const userProfile = users[item.body.uid];
                    // Keep item only if user exists and is not null
                    return userProfile !== null && userProfile !== undefined;
                }
                
                return true;
            });
            
            // Browser notifications for freshly arrived mentions (web only,
            // incremental fetches only - initial load would spam history)
            if (head) {
                const newMentions = compatibleItems.filter(item =>
                    item.body.kind === 'session_mention'
                    && item.badge
                    && !existingItems.some(existing => existing.id === item.id)
                );
                for (const item of newMentions.slice(0, 3)) {
                    const body = item.body as Extract<FeedItem['body'], { kind: 'session_mention' }>;
                    showWebMentionNotification({
                        title: body.actorName
                            ? t('feed.sessionMentionTitle', { name: body.actorName })
                            : t('feed.sessionMentionFallback'),
                        body: body.sessionTitle ?? body.preview ?? undefined,
                        sessionId: body.sessionId,
                        tag: `session-mention-${item.id}`,
                    });
                }
            }

            // Full refresh replaces all items; incremental merges new ones
            if (isFullRefresh) {
                storage.getState().replaceFeedItems(compatibleItems);
            } else {
                storage.getState().applyFeedItems(compatibleItems);
            }
            log.log(`📰 fetchFeed completed - loaded ${compatibleItems.length} compatible items (${allItems.length - compatibleItems.length} filtered)${isFullRefresh ? ' (replaced)' : ''}`);
        } catch (error) {
            console.error('Failed to fetch feed:', error);
        }
    }

    private syncSessionModeConfig = async () => {
        if (!this.credentials) return;

        let pending = this.pendingSessionModePatches.splice(0);
        const maxRetries = 3;
        let retryCount = 0;
        let didWriteSuccessfully = false;

        if (pending.length > 0) {
            let baseVersion = storage.getState().sessionModeConfigVersion;
            let baseDoc = normalizeSessionModeConfig(storage.getState().sessionModeConfig);

            while (retryCount < maxRetries) {
                const mergedDoc = applySessionModeConfigPatches(baseDoc, pending);
                const value = encodeSessionModeConfigValue(mergedDoc);

                const result = await kvMutate(this.credentials, [{
                    key: SESSION_MODE_CONFIG_KV_KEY,
                    value,
                    version: baseVersion,
                }]);

                if (result.success) {
                    const nextVersion = result.results[0]?.version ?? baseVersion;
                    storage.getState().applySessionModeConfigFromCloud(mergedDoc, nextVersion);
                    pending = [];
                    didWriteSuccessfully = true;
                    break;
                }

                const mismatch = result.errors.find(e => e.key === SESSION_MODE_CONFIG_KV_KEY);
                if (!mismatch) {
                    this.pendingSessionModePatches = [...pending, ...this.pendingSessionModePatches];
                    throw new Error('Failed to update session mode config: missing mismatch payload');
                }

                baseVersion = mismatch.version;
                baseDoc = mismatch.value
                    ? decodeSessionModeConfigValue(mismatch.value)
                    : createEmptySessionModeConfig();

                storage.getState().applySessionModeConfigFromCloud(baseDoc, baseVersion);
                retryCount += 1;
            }

            if (pending.length > 0) {
                this.pendingSessionModePatches = [...pending, ...this.pendingSessionModePatches];
                throw new Error(`Session mode config sync failed after ${maxRetries} retries due to version conflicts`);
            }
        }

        if (didWriteSuccessfully) {
            return;
        }

        const latest = await kvGet(this.credentials, SESSION_MODE_CONFIG_KV_KEY);
        if (!latest) {
            storage.getState().applySessionModeConfigFromCloud(createEmptySessionModeConfig(), -1);
            return;
        }
        const doc = decodeSessionModeConfigValue(latest.value);
        storage.getState().applySessionModeConfigFromCloud(doc, latest.version);
    }

    private syncSettings = async () => {
        if (!this.credentials) return;

        const API_ENDPOINT = getServerUrl();
        const maxRetries = 3;
        let retryCount = 0;

        // Apply pending settings
        if (Object.keys(this.pendingSettings).length > 0) {

            // Track the expected server version and the payload to write across
            // retries in locals. IMPORTANT: we never adopt the server's version
            // into local storage until our write actually succeeds. Previously a
            // failed merge left local storage at the server's version with
            // different content, and the `settingsVersion < version` guard in
            // applySettings then permanently blocked us from pulling the server's
            // real settings — that's the root cause of stuck, non-converging
            // clients. Keeping local version untouched lets the GET below (and
            // realtime updates) re-apply the authoritative server state.
            let expectedVersion = storage.getState().settingsVersion ?? 0;
            let outgoing = applySettings(storage.getState().settings, this.pendingSettings);

            while (retryCount < maxRetries) {
                const response = await fetch(`${API_ENDPOINT}/v1/account/settings`, {
                    method: 'POST',
                    body: JSON.stringify({
                        settings: await this.encryption.encryptRaw(outgoing),
                        expectedVersion
                    }),
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`,
                        'Content-Type': 'application/json'
                    }
                });
                const data = await response.json() as {
                    success: false,
                    error: string,
                    currentVersion: number,
                    currentSettings: string | null
                } | {
                    success: true
                };
                if (data.success) {
                    this.pendingSettings = {};
                    savePendingSettings({});
                    break;
                }
                if (data.error === 'version-mismatch') {
                    // Parse server settings
                    const serverSettings = data.currentSettings
                        ? settingsParse(await this.encryption.decryptRaw(data.currentSettings))
                        : { ...settingsDefaults };

                    // Rebase our pending changes on top of the server's current
                    // state. Collection settings (terminalQuickCommands) merge
                    // per-item so neither client's additions are clobbered.
                    outgoing = mergeSettings(serverSettings, this.pendingSettings);
                    expectedVersion = data.currentVersion;

                    // Sync tracking state with the rebased settings
                    if (tracking) {
                        outgoing.analyticsOptOut ? tracking.optOut() : tracking.optIn();
                    }

                    // Log and retry
                    console.log('settings version-mismatch, retrying', {
                        serverVersion: data.currentVersion,
                        retry: retryCount + 1,
                        pendingKeys: Object.keys(this.pendingSettings)
                    });
                    retryCount++;
                    continue;
                } else {
                    throw new Error(`Failed to sync settings: ${data.error}`);
                }
            }
        }

        // If exhausted retries, throw to trigger outer backoff delay
        if (retryCount >= maxRetries) {
            throw new Error(`Settings sync failed after ${maxRetries} retries due to version conflicts`);
        }

        // Run request
        const response = await fetch(`${API_ENDPOINT}/v1/account/settings`, {
            headers: {
                'Authorization': `Bearer ${this.credentials.token}`,
                'Content-Type': 'application/json'
            }
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch settings: ${response.status}`);
        }
        const data = await response.json() as {
            settings: string | null,
            settingsVersion: number
        };

        // Parse response
        let parsedSettings: Settings;
        if (data.settings) {
            parsedSettings = settingsParse(await this.encryption.decryptRaw(data.settings));
        } else {
            parsedSettings = { ...settingsDefaults };
        }

        // Log
        console.log('settings', JSON.stringify({
            settings: parsedSettings,
            version: data.settingsVersion
        }));

        // Apply settings to storage
        storage.getState().applySettings(parsedSettings, data.settingsVersion);

        // Sync PostHog opt-out state with settings
        if (tracking) {
            if (parsedSettings.analyticsOptOut) {
                tracking.optOut();
            } else {
                tracking.optIn();
            }
        }
    }

    private fetchProfile = async () => {
        if (!this.credentials) return;

        const API_ENDPOINT = getServerUrl();
        const response = await fetch(`${API_ENDPOINT}/v1/account/profile`, {
            headers: {
                'Authorization': `Bearer ${this.credentials.token}`,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Failed to fetch profile: ${response.status}`);
        }

        const data = await response.json();
        const parsedProfile = profileParse(data);

        // Log profile data for debugging
        console.log('profile', JSON.stringify({
            id: parsedProfile.id,
            timestamp: parsedProfile.timestamp,
            firstName: parsedProfile.firstName,
            lastName: parsedProfile.lastName,
            hasAvatar: !!parsedProfile.avatar,
            hasGitHub: !!parsedProfile.github
        }));

        // Apply profile to storage
        storage.getState().applyProfile(parsedProfile);
    }

    private fetchNativeUpdate = async () => {
        try {
            // Skip in development
            if ((Platform.OS !== 'android' && Platform.OS !== 'ios') || !Constants.expoConfig?.version) {
                return;
            }
            if (Platform.OS === 'ios' && !Constants.expoConfig?.ios?.bundleIdentifier) {
                return;
            }
            if (Platform.OS === 'android' && !Constants.expoConfig?.android?.package) {
                return;
            }

            const serverUrl = getServerUrl();

            // Get platform and app identifiers
            const platform = Platform.OS;
            const version = Constants.expoConfig?.version!;
            const appId = (Platform.OS === 'ios' ? Constants.expoConfig?.ios?.bundleIdentifier! : Constants.expoConfig?.android?.package!);

            const response = await fetch(`${serverUrl}/v1/version`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    platform,
                    version,
                    app_id: appId,
                }),
            });

            if (!response.ok) {
                console.log(`[fetchNativeUpdate] Request failed: ${response.status}`);
                return;
            }

            const data = await response.json();
            console.log('[fetchNativeUpdate] Data:', data);

            // Apply update status to storage
            if (data.update_required && data.update_url) {
                storage.getState().applyNativeUpdateStatus({
                    available: true,
                    updateUrl: data.update_url
                });
            } else {
                storage.getState().applyNativeUpdateStatus({
                    available: false
                });
            }
        } catch (error) {
            console.log('[fetchNativeUpdate] Error:', error);
            storage.getState().applyNativeUpdateStatus(null);
        }
    }

    private decryptAndNormalizeMessages = async (
        sessionId: string,
        apiMessages: ApiMessage[],
        encryption: { decryptMessages: (messages: ApiMessage[]) => Promise<any[]> },
    ): Promise<NormalizedMessage[]> => {
        // Collect existing messages for dedup
        let existingMessages = this.sessionReceivedMessages.get(sessionId);
        if (!existingMessages) {
            existingMessages = new Set<string>();
            this.sessionReceivedMessages.set(sessionId, existingMessages);
        }

        // Filter out existing messages and prepare for batch decryption
        const messagesToDecrypt: ApiMessage[] = [];
        for (const msg of [...apiMessages].reverse()) {
            if (!existingMessages.has(msg.id)) {
                messagesToDecrypt.push(msg);
            }
        }

        // Batch decrypt all messages at once
        const start = Date.now();
        const decryptedMessages = await encryption.decryptMessages(messagesToDecrypt);

        // Process decrypted messages
        const normalizedMessages: NormalizedMessage[] = [];
        for (let i = 0; i < decryptedMessages.length; i++) {
            const decrypted = decryptedMessages[i];
            if (decrypted) {
                existingMessages.add(decrypted.id);
                const normalized = normalizeRawMessage(decrypted.id, decrypted.localId, decrypted.createdAt, decrypted.content);
                if (normalized) {
                    normalized.seq = decrypted.seq;
                    normalized.sentBy = decrypted.sentBy;
                    normalized.sentByName = decrypted.sentByName;
                    const deliveryIssue = messagesToDecrypt[i]?.deliveryIssue;
                    if (deliveryIssue?.status === 'error') {
                        normalized.deliveryError = deliveryIssue.reason || 'unknown_error';
                    }
                    normalizedMessages.push(normalized);
                }
            }
        }
        console.log('Batch decrypted and normalized messages in', Date.now() - start, 'ms');

        return normalizedMessages;
    }

    private getSessionMessageLock(sessionId: string): AsyncLock {
        let lock = this.sessionMessageLocks.get(sessionId);
        if (!lock) {
            lock = new AsyncLock();
            this.sessionMessageLocks.set(sessionId, lock);
        }
        return lock;
    }

    private fetchMessagesV3 = async (sessionId: string) => {
        if (!this.credentials) return;

        // Cached messages are already plaintext — render them before waiting on
        // session encryption or the network.
        if (this.sessionLastSeq.get(sessionId) === undefined) {
            this.hydrateMessagesFromCache(sessionId);
        }

        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) {
            log.log(`💬 fetchMessagesV3: Session encryption not ready for ${sessionId}, will retry`);
            throw new Error(`Session encryption not ready for ${sessionId}`);
        }

        const lock = this.getSessionMessageLock(sessionId);
        await lock.inLock(async () => {
            const currentCursor = this.sessionLastSeq.get(sessionId);
            if (currentCursor === undefined) {

                // Bootstrap with latest page only to avoid loading very large histories at once.
                // v3 with no after_seq/before_seq returns latest messages in desc order.
                const API_ENDPOINT = getServerUrl();
                const response = await fetch(
                    `${API_ENDPOINT}/v3/sessions/${sessionId}/messages?limit=${Sync.INITIAL_MESSAGES_LIMIT}`,
                    {
                        headers: {
                            'Authorization': `Bearer ${this.credentials.token}`
                        }
                    }
                );

                if (!response.ok) {
                    throw new Error(`Failed to fetch initial messages: ${response.status}`);
                }

                const data = await response.json();
                const apiMessages = data.messages as ApiMessage[];
                const hasMoreOlder: boolean = data.hasMore ?? false;
                const normalizedMessages = apiMessages.length > 0
                    ? await this.decryptAndNormalizeMessages(sessionId, apiMessages, encryption)
                    : [];

                if (apiMessages.length > 0) {
                    const maxSeq = Math.max(...apiMessages.map((m) => m.seq));
                    this.sessionLastSeq.set(sessionId, Math.max(this.sessionLastSeq.get(sessionId) ?? 0, maxSeq));
                } else if (!this.sessionLastSeq.has(sessionId)) {
                    this.sessionLastSeq.set(sessionId, 0);
                }

                const minSeq = apiMessages.length > 0
                    ? Math.min(...apiMessages.map((m) => m.seq))
                    : null;

                // A cache that reaches up to this page carries a valid older
                // cursor, so history already pulled in a previous run is not
                // fetched again. A gap between the two (session was open
                // elsewhere in the meantime) invalidates it — pagination then
                // restarts from this page and re-covers the missing range.
                const paginationHint = this.cachedPaginationHints.get(sessionId);
                this.cachedPaginationHints.delete(sessionId);
                const hintIsContiguous = !!paginationHint
                    && minSeq !== null
                    && paginationHint.newestSeq + 1 >= minSeq;

                await this.enqueueSessionMessageDispatch(sessionId, 'fetchMessagesV3:bootstrap', async () => {
                    if (normalizedMessages.length > 0) {
                        this.applyMessages(sessionId, normalizedMessages);
                    }
                    storage.getState().applyMessagesLoaded(sessionId);
                    if (hintIsContiguous && paginationHint) {
                        // Applied first: setSessionPagination only ever moves the
                        // cursor backwards, so the bootstrap page below cannot
                        // undo it.
                        storage.getState().setSessionPagination(sessionId, paginationHint.oldestSeq, paginationHint.hasMore);
                    }
                    storage.getState().setSessionPagination(sessionId, minSeq, hasMoreOlder);
                });

                log.log(`💬 fetchMessagesV3 bootstrap completed for session ${sessionId}, lastSeq=${this.sessionLastSeq.get(sessionId) ?? 0}`);
                return;
            }

            let afterSeq = currentCursor;
            let hasMore = true;
            const pendingNormalizedMessages: NormalizedMessage[] = [];

            while (hasMore) {
                const API_ENDPOINT = getServerUrl();
                const response = await fetch(
                    `${API_ENDPOINT}/v3/sessions/${sessionId}/messages?after_seq=${afterSeq}&limit=100`,
                    {
                        headers: {
                            'Authorization': `Bearer ${this.credentials.token}`
                        }
                    }
                );

                if (!response.ok) {
                    throw new Error(`Failed to fetch v3 messages: ${response.status}`);
                }

                const data = await response.json();
                const messages = data.messages as ApiMessage[];
                hasMore = data.hasMore ?? false;

                if (messages.length > 0) {
                    const normalizedMessages = await this.decryptAndNormalizeMessages(sessionId, messages, encryption);
                    pendingNormalizedMessages.push(...normalizedMessages);

                    const maxSeq = Math.max(...messages.map((m: any) => m.seq));
                    this.sessionLastSeq.set(sessionId, Math.max(this.sessionLastSeq.get(sessionId) ?? 0, maxSeq));
                    afterSeq = maxSeq;
                } else {
                    hasMore = false;
                }
            }

            await this.enqueueSessionMessageDispatch(sessionId, 'fetchMessagesV3:incremental', async () => {
                for (const msg of pendingNormalizedMessages) {
                    if (msg.localId) {
                        const pending = this.pendingSendCallbacks.get(msg.localId);
                        if (pending) {
                            this.pendingSendCallbacks.delete(msg.localId);
                            pending();
                        }
                    }
                }

                if (pendingNormalizedMessages.length > 0) {
                    this.applyMessages(sessionId, pendingNormalizedMessages);
                }

                storage.getState().applyMessagesLoaded(sessionId);

                // If we got here, cursor-based incremental sync is active and older pagination
                // state should already be established by the initial bootstrap load.
                const sessionState = storage.getState().sessionMessages[sessionId];
                if (sessionState && sessionState.oldestSeq === null) {
                    storage.getState().setSessionPagination(sessionId, 1, false);
                }
            });

            log.log(`💬 fetchMessagesV3 completed for session ${sessionId}, lastSeq=${this.sessionLastSeq.get(sessionId) ?? 0}`);
        });
    }

    /** Loads one page of older history. Returns null when nothing could be
     *  loaded (already at the start, encryption not ready, request failed) so
     *  the background backfill can tell "done" from "retry later".
     *  Scrolling to the top and the background backfill both land here, so
     *  concurrent calls share one request instead of fetching the same page. */
    fetchOlderMessages = (sessionId: string, limit: number = Sync.INITIAL_MESSAGES_LIMIT): Promise<{ hasMore: boolean; loaded: number } | null> => {
        const inFlight = this.olderMessageFetches.get(sessionId);
        if (inFlight) {
            return inFlight;
        }
        const request = this.fetchOlderMessagesPage(sessionId, limit).finally(() => {
            this.olderMessageFetches.delete(sessionId);
        });
        this.olderMessageFetches.set(sessionId, request);
        return request;
    }

    /**
     * One page of a session's history for a background scan (session
     * outputs). Decrypts and normalizes, but leaves the chat store, the
     * on-device message cache and the shared decrypt cache alone.
     * Without seq bounds it returns the newest page. Returns null when the
     * page could not be loaded.
     */
    fetchMessagesForScan = async (
        sessionId: string,
        query: { beforeSeq?: number; afterSeq?: number; limit: number },
    ): Promise<{ messages: Array<{ seq: number; message: NormalizedMessage }>; hasMore: boolean; minSeq: number | null; maxSeq: number | null } | null> => {
        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) return null;
        const params = new URLSearchParams({ limit: String(query.limit) });
        if (query.beforeSeq !== undefined) params.set('before_seq', String(query.beforeSeq));
        if (query.afterSeq !== undefined) params.set('after_seq', String(query.afterSeq));
        try {
            const response = await fetch(`${getServerUrl()}/v3/sessions/${sessionId}/messages?${params}`, {
                headers: { 'Authorization': `Bearer ${this.credentials.token}` },
            });
            if (!response.ok) throw new Error(`Failed to fetch messages: ${response.status}`);
            const data = await response.json();
            const apiMessages = data.messages as ApiMessage[];
            const contents = await encryption.decryptContentsUncached(apiMessages);
            const messages: Array<{ seq: number; message: NormalizedMessage }> = [];
            for (let i = 0; i < apiMessages.length; i++) {
                const content = contents[i];
                if (!content) continue;
                const normalized = normalizeRawMessage(apiMessages[i].id, apiMessages[i].localId ?? null, apiMessages[i].createdAt, content as any);
                if (normalized) messages.push({ seq: apiMessages[i].seq, message: normalized });
            }
            // Seq bounds come from the raw page: records that normalize to
            // nothing (turn-end events, system records) still occupy seqs.
            const seqs = apiMessages.map((m) => m.seq);
            return {
                messages,
                hasMore: data.hasMore ?? false,
                minSeq: seqs.length > 0 ? Math.min(...seqs) : null,
                maxSeq: seqs.length > 0 ? Math.max(...seqs) : null,
            };
        } catch (error) {
            console.error(`fetchMessagesForScan failed for session ${sessionId}:`, error);
            return null;
        }
    }

    /**
     * Messages in seq range [fromSeq, toSeq) whose stored size is within
     * (minBytes, maxBytes], for the session outputs scan: a quick pass over
     * the small records first, then the large ones. Leaves the chat store
     * and caches alone.
     * Returns null when the range could not be loaded (or was aborted).
     */
    fetchMessagesScanRange = async (
        sessionId: string,
        range: { fromSeq: number; toSeq: number; maxBytes?: number; minBytes?: number },
        signal?: AbortSignal,
    ): Promise<Array<{ seq: number; message: NormalizedMessage }> | null> => {
        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) return null;
        const params = new URLSearchParams({
            from_seq: String(range.fromSeq),
            to_seq: String(range.toSeq),
        });
        if (range.maxBytes !== undefined) params.set('max_bytes', String(range.maxBytes));
        if (range.minBytes !== undefined) params.set('min_bytes', String(range.minBytes));
        try {
            const response = await fetch(`${getServerUrl()}/v3/sessions/${sessionId}/messages/scan?${params}`, {
                headers: { 'Authorization': `Bearer ${this.credentials.token}` },
                signal,
            });
            if (!response.ok) throw new Error(`Failed to scan messages: ${response.status}`);
            const data = await response.json();
            const apiMessages = data.messages as ApiMessage[];
            const contents = await encryption.decryptContentsUncached(apiMessages);
            const messages: Array<{ seq: number; message: NormalizedMessage }> = [];
            for (let i = 0; i < apiMessages.length; i++) {
                const content = contents[i];
                if (!content) continue;
                const normalized = normalizeRawMessage(apiMessages[i].id, apiMessages[i].localId ?? null, apiMessages[i].createdAt, content as any);
                if (normalized) messages.push({ seq: apiMessages[i].seq, message: normalized });
            }
            return messages;
        } catch (error) {
            if (!signal?.aborted) console.error(`fetchMessagesScanRange failed for session ${sessionId}:`, error);
            return null;
        }
    }

    private fetchOlderMessagesPage = async (sessionId: string, limit: number): Promise<{ hasMore: boolean; loaded: number } | null> => {
        const sessionState = storage.getState().sessionMessages[sessionId];
        if (!sessionState || !sessionState.hasMore || sessionState.oldestSeq === null) {
            return null;
        }

        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) {
            return null;
        }

        try {
            const before = sessionState.oldestSeq;
            const API_ENDPOINT = getServerUrl();
            const response = await fetch(
                `${API_ENDPOINT}/v3/sessions/${sessionId}/messages?before_seq=${before}&limit=${limit}`,
                {
                    headers: {
                        'Authorization': `Bearer ${this.credentials.token}`
                    }
                }
            );

            if (!response.ok) {
                throw new Error(`Failed to fetch older messages: ${response.status}`);
            }

            const data = await response.json();
            const apiMessages = data.messages as ApiMessage[];
            const hasMore: boolean = data.hasMore ?? false;

            // Decrypt and normalize
            const normalizedMessages = await this.decryptAndNormalizeMessages(sessionId, apiMessages, encryption);

            // Update pagination together with the queued list update
            const minSeq = apiMessages.length > 0
                ? Math.min(...apiMessages.map(m => m.seq))
                : sessionState.oldestSeq;
            await this.enqueueSessionMessageDispatch(sessionId, 'fetchOlderMessages', async () => {
                if (normalizedMessages.length > 0) {
                    this.applyMessages(sessionId, normalizedMessages);
                }
                storage.getState().setSessionPagination(sessionId, minSeq, hasMore);
            });

            log.log(`💬 fetchOlderMessages completed for session ${sessionId} - loaded ${normalizedMessages.length} older messages, hasMore=${hasMore}`);
            return { hasMore, loaded: normalizedMessages.length };
        } catch (error) {
            console.error(`Failed to fetch older messages for session ${sessionId}:`, error);
            return null;
        }
    }


    private registerPushToken = async () => {
        log.log('registerPushToken');
        // Only register on mobile platforms
        if (Platform.OS === 'web') {
            return;
        }

        // Request permission
        const { status: existingStatus } = await Notifications.getPermissionsAsync();
        let finalStatus = existingStatus;
        log.log('existingStatus: ' + JSON.stringify(existingStatus));

        if (existingStatus !== 'granted') {
            const { status } = await Notifications.requestPermissionsAsync();
            finalStatus = status;
        }
        log.log('finalStatus: ' + JSON.stringify(finalStatus));

        if (finalStatus !== 'granted') {
            console.log('Failed to get push token for push notification!');
            return;
        }

        // Get push token
        const projectId = Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;

        const tokenData = await Notifications.getExpoPushTokenAsync({ projectId });
        log.log('tokenData: ' + JSON.stringify(tokenData));

        // Register with server
        try {
            await registerPushToken(this.credentials, tokenData.data);
            log.log('Push token registered successfully');
        } catch (error) {
            log.log('Failed to register push token: ' + JSON.stringify(error));
        }
    }

    private subscribeToUpdates = () => {
        // Subscribe to message updates
        apiSocket.onMessage('update', this.handleUpdate.bind(this));
        apiSocket.onMessage('ephemeral', this.handleEphemeralUpdate.bind(this));

        // Subscribe to connection state changes
        apiSocket.onReconnected(() => {
            log.log('🔌 Socket reconnected');
            // Catch up from the cursor rather than refetching the whole list:
            // every change missed while disconnected moves the session's
            // updatedAt, so ?since= returns it. This also fires on the first
            // connect of every page load, where a full fetch would throw away
            // the list just restored from the cache — megabytes each time.
            this.sessionsSync.invalidate();
            this.machinesSync.invalidate();
            log.log('🔌 Socket reconnected: Invalidating artifacts sync');
            this.artifactsSync.invalidate();
            this.friendsSync.invalidate();
            this.friendRequestsSync.invalidate();
            this.feedSync.invalidate();
            if (this.viewingSessionId) {
                this.fetchOrchestratorActivity(this.viewingSessionId);
            }
            // A new connection knows nothing of what this client shows
            this.messageFocus.resend();
            // Only sessions that have been opened hold messages or pending
            // messages to refresh; asking for every session in the list sent a
            // request (plus its CORS preflight) per session on each connect.
            // With focused updates, only the ones still on screen.
            for (const [sessionId, sync] of this.messagesSync) {
                if (this.followsMessagesOf(sessionId)) sync.invalidate();
            }
            for (const [sessionId, sync] of this.pendingMessagesSync) {
                if (this.followsMessagesOf(sessionId)) sync.invalidate();
            }
        });

        // Always refresh git status on ANY socket connect (including recovered connections).
        // onReconnected skips recovered connections (socket.recovered=true), but git status
        // local sync state (InvalidateSync, retry counters) may be stuck and needs resetting.
        apiSocket.onStatusChange((status) => {
            if (status === 'connected') {
                gitStatusSync.invalidateForSessions([...Object.keys(storage.getState().sessions), ...Object.keys(storage.getState().sharedSessions)]);
            }
        });
    }

    private handleUpdate = async (update: unknown) => {
        console.log('🔄 Sync: handleUpdate called with:', JSON.stringify(update).substring(0, 300));
        const validatedUpdate = ApiUpdateContainerSchema.safeParse(update);
        if (!validatedUpdate.success) {
            console.log('❌ Sync: Invalid update received:', validatedUpdate.error);
            console.error('❌ Sync: Invalid update data:', update);
            return;
        }
        const updateData = validatedUpdate.data;
        console.log(`🔄 Sync: Validated update type: ${updateData.body.t}`);

        if (updateData.body.t === 'new-message') {
            const sid = updateData.body.sid;
            const incomingSeq = updateData.body.message?.seq;
            const currentLastSeq = this.sessionLastSeq.get(sid);

            if (currentLastSeq !== undefined && incomingSeq !== undefined) {
                if (incomingSeq <= currentLastSeq) {
                    // Already seen this seq (e.g. echo of our own send), just apply for dedup
                    this.enqueueSessionMessageUpdate(updateData);
                } else if (incomingSeq === currentLastSeq + 1) {
                    // Fast path: seq is contiguous, apply directly and bump seq
                    this.sessionLastSeq.set(sid, incomingSeq);
                    this.enqueueSessionMessageUpdate(updateData);
                } else {
                    // Gap detected: do NOT bump sessionLastSeq — keep the old
                    // cursor so fetchMessagesV3 starts from the last known seq
                    // and fills the gap (current+1..incoming-1).
                    this.enqueueSessionMessageUpdate(updateData);
                    this.invalidateMessagesSync(sid);
                }
            } else {
                // First message or no seq tracking yet — keep cursor unset so
                // fetchMessagesV3 can run bounded bootstrap (latest page only).
                this.enqueueSessionMessageUpdate(updateData);
                this.invalidateMessagesSync(sid);
            }

        } else if (updateData.body.t === 'new-message-hint') {
            // A message in a session this client does not show: the server sent
            // only that it exists. Keep the session's place in the list moving.
            const sid = updateData.body.sid;
            const session = storage.getState().sessions[sid];
            if (session) {
                this.applySessions([{ ...session, updatedAt: updateData.createdAt, seq: updateData.seq }]);
            } else if (!storage.getState().sharedSessions[sid]) {
                this.sessionsSync.invalidate();
            }
            if (this.messageFocus.isFocused(sid)) {
                // On screen, but the server had not heard yet: fetch it
                this.invalidateMessagesSync(sid);
            } else if (this.sessionLastSeq.has(sid) && typeof updateData.body.messageSeq === 'number') {
                // Messages held from an earlier visit now stop short. Keep them
                // (they show at once when the session is opened again) and note
                // how far behind they are; opening it catches up from them.
                this.hintedMessageSeq.set(sid, Math.max(this.hintedMessageSeq.get(sid) ?? 0, updateData.body.messageSeq));
            }
        } else if (updateData.body.t === 'new-session') {
            log.log('🆕 New session update received');
            this.sessionsSync.invalidate();
        } else if (updateData.body.t === 'delete-session') {
            log.log('🗑️ Delete session update received');
            const sessionId = updateData.body.sid;
            this.forgetSession(sessionId);
            void sessionListCache.remove(this.serverID, [sessionId]);
            log.log(`🗑️ Session ${sessionId} deleted from local storage`);
        } else if (updateData.body.t === 'update-session') {
            const sessionId = updateData.body.id;
            const isShared = !!storage.getState().sharedSessions[sessionId];
            const session = storage.getState().sessions[sessionId]
                ?? storage.getState().sharedSessions[sessionId];
            if (session) {
                // Get session encryption
                const sessionEncryption = this.encryption.getSessionEncryption(sessionId);
                if (!sessionEncryption) {
                    console.error(`Session encryption not found for ${sessionId} - this should never happen`);
                    return;
                }

                const agentState = updateData.body.agentState && sessionEncryption
                    ? await sessionEncryption.decryptAgentState(updateData.body.agentState.version, updateData.body.agentState.value)
                    : session.agentState;
                const metadata = updateData.body.metadata && sessionEncryption
                    ? await sessionEncryption.decryptMetadata(updateData.body.metadata.version, updateData.body.metadata.value)
                    : session.metadata;

                const updatedSession = {
                    ...session,
                    agentState,
                    agentStateVersion: updateData.body.agentState
                        ? updateData.body.agentState.version
                        : session.agentStateVersion,
                    metadata,
                    metadataVersion: updateData.body.metadata
                        ? updateData.body.metadata.version
                        : session.metadataVersion,
                    updatedAt: updateData.createdAt,
                    seq: updateData.seq
                };

                if (isShared) {
                    storage.getState().addSharedSession(updatedSession);
                    // Re-process messages when agentState changes so permission buttons appear
                    if (updateData.body.agentState && storage.getState().sessionMessages[sessionId]?.isLoaded) {
                        void this.enqueueSessionMessageDispatch(sessionId, 'update-session:shared-agent-state', async () => {
                            storage.getState().applyMessages(sessionId, []);
                        });
                    }
                } else {
                    this.applySessions([updatedSession]);
                }

                // If user is viewing this session, keep lastViewedAt fresh
                // so incoming taskCompleted doesn't show a blue dot
                if (this.viewingSessionId === updateData.body.id) {
                    markSessionViewed(updateData.body.id);
                }

                // Invalidate git status when agent state changes (files may have been modified)
                if (updateData.body.agentState) {
                    gitStatusSync.invalidate(updateData.body.id);

                    // Check for new permission requests and notify voice assistant
                    if (agentState?.requests && Object.keys(agentState.requests).length > 0) {
                        const requestIds = Object.keys(agentState.requests);
                        const firstRequest = agentState.requests[requestIds[0]];
                        const toolName = firstRequest?.tool;
                        voiceHooks.onPermissionRequested(updateData.body.id, requestIds[0], toolName, firstRequest?.arguments);
                    }

                    // Re-fetch messages when control returns to mobile (local -> remote mode switch)
                    // This catches up on any messages that were exchanged while desktop had control
                    const wasControlledByUser = session.agentState?.controlledByUser;
                    const isNowControlledByUser = agentState?.controlledByUser;
                    if (!wasControlledByUser && isNowControlledByUser) {
                        log.log(`🔄 Control returned to mobile for session ${updateData.body.id}, re-fetching messages`);
                        this.onSessionVisible(updateData.body.id);
                    }
                }
            }
        } else if (updateData.body.t === 'update-account') {
            const accountUpdate = updateData.body;
            const currentProfile = storage.getState().profile;

            // Build updated profile with new data
            const updatedProfile: Profile = {
                ...currentProfile,
                firstName: accountUpdate.firstName !== undefined ? accountUpdate.firstName : currentProfile.firstName,
                lastName: accountUpdate.lastName !== undefined ? accountUpdate.lastName : currentProfile.lastName,
                avatar: accountUpdate.avatar !== undefined ? accountUpdate.avatar : currentProfile.avatar,
                github: accountUpdate.github !== undefined ? accountUpdate.github : currentProfile.github,
                timestamp: updateData.createdAt // Update timestamp to latest
            };

            // Apply the updated profile to storage
            storage.getState().applyProfile(updatedProfile);

            // Handle settings updates (new for profile sync)
            if (accountUpdate.settings?.value) {
                try {
                    const decryptedSettings = await this.encryption.decryptRaw(accountUpdate.settings.value);
                    const parsedSettings = settingsParse(decryptedSettings);

                    // Version compatibility check
                    const settingsSchemaVersion = parsedSettings.schemaVersion ?? 1;
                    if (settingsSchemaVersion > SUPPORTED_SCHEMA_VERSION) {
                        console.warn(
                            `⚠️ Received settings schema v${settingsSchemaVersion}, ` +
                            `we support v${SUPPORTED_SCHEMA_VERSION}. Update app for full functionality.`
                        );
                    }

                    storage.getState().applySettings(parsedSettings, accountUpdate.settings.version);
                    log.log(`📋 Settings synced from server (schema v${settingsSchemaVersion}, version ${accountUpdate.settings.version})`);
                } catch (error) {
                    console.error('❌ Failed to process settings update:', error);
                    // Don't crash on settings sync errors, just log
                }
            }
        } else if (updateData.body.t === 'kv-batch-update') {
            if (updateData.body.changes.some((item) => item.key.startsWith('vault:key:') || item.key.startsWith('vault:log:'))) {
                refreshVault().catch((error) => log.log(`vault refresh failed: ${error}`));
            }
            const change = updateData.body.changes.find((item) => item.key === SESSION_MODE_CONFIG_KV_KEY);
            if (change) {
                const doc = change.value
                    ? decodeSessionModeConfigValue(change.value)
                    : createEmptySessionModeConfig();
                storage.getState().applySessionModeConfigFromCloud(doc, change.version);
            }
        } else if (updateData.body.t === 'new-machine') {
            // Re-fetch all machines to pick up the newly registered device
            this.machinesSync.invalidate();
        } else if (updateData.body.t === 'update-machine') {
            const machineUpdate = updateData.body;
            const machineId = machineUpdate.machineId;  // Changed from .id to .machineId
            const machine = storage.getState().machines[machineId];

            // Create or update machine with all required fields
            const updatedMachine: Machine = {
                id: machineId,
                seq: updateData.seq,
                createdAt: machine?.createdAt ?? updateData.createdAt,
                updatedAt: updateData.createdAt,
                active: machineUpdate.active ?? true,
                activeAt: machineUpdate.activeAt ?? updateData.createdAt,
                metadata: machine?.metadata ?? null,
                metadataVersion: machine?.metadataVersion ?? 0,
                daemonState: machine?.daemonState ?? null,
                daemonStateVersion: machine?.daemonStateVersion ?? 0
            };

            // Get machine-specific encryption (might not exist if machine wasn't initialized)
            const machineEncryption = this.encryption.getMachineEncryption(machineId);
            if (!machineEncryption) {
                // Machine encryption not initialized yet (e.g. machine just registered,
                // fetchMachines still in progress). Re-fetch to pick up the full state.
                this.machinesSync.invalidate();
                return;
            }

            // If metadata is provided, decrypt and update it
            const metadataUpdate = machineUpdate.metadata;
            if (metadataUpdate) {
                try {
                    const metadata = await machineEncryption.decryptMetadata(metadataUpdate.version, metadataUpdate.value);
                    updatedMachine.metadata = metadata;
                    updatedMachine.metadataVersion = metadataUpdate.version;
                } catch (error) {
                    console.error(`Failed to decrypt machine metadata for ${machineId}:`, error);
                }
            }

            // If daemonState is provided, decrypt and update it
            const daemonStateUpdate = machineUpdate.daemonState;
            if (daemonStateUpdate) {
                try {
                    const daemonState = await machineEncryption.decryptDaemonState(daemonStateUpdate.version, daemonStateUpdate.value);
                    updatedMachine.daemonState = daemonState;
                    updatedMachine.daemonStateVersion = daemonStateUpdate.version;
                } catch (error) {
                    console.error(`Failed to decrypt machine daemonState for ${machineId}:`, error);
                }
            }

            // Update storage using applyMachines which rebuilds sessionListViewData
            storage.getState().applyMachines([updatedMachine]);
        } else if (updateData.body.t === 'relationship-updated') {
            log.log('👥 Received relationship-updated update');
            this.friendsSync.invalidate();
            this.friendRequestsSync.invalidate();

            // When relationship is cleared (rejected/cancelled), remove stale feed items locally
            if (updateData.body.status === 'none') {
                const uid = updateData.body.uid;
                const feedItems = storage.getState().feedItems;
                const itemToRemove = feedItems.find(item =>
                    (item.body.kind === 'friend_request' || item.body.kind === 'friend_accepted')
                    && item.body.uid === uid
                );
                if (itemToRemove) {
                    storage.getState().removeFeedItem(itemToRemove.id);
                }
            }

            this.feedSync.invalidate();
        } else if (updateData.body.t === 'session-shared') {
            log.log('Received session-shared update');
            const { sessionId, sharedBy, accessLevel, encryptedDataKey, createdAt } = updateData.body;

            // Decrypt the shared session's data encryption key
            let decryptedDataKey: Uint8Array | null = null;
            if (encryptedDataKey) {
                try {
                    decryptedDataKey = await this.encryption.decryptEncryptionKey(encryptedDataKey);
                    if (!decryptedDataKey) {
                        console.error(`Failed to decrypt data key for shared session ${sessionId}`);
                    }
                } catch (error) {
                    console.error(`Error decrypting data key for shared session ${sessionId}:`, error);
                }
            }

            // Initialize session encryption if we have the key
            if (decryptedDataKey) {
                this.sessionDataKeys.set(sessionId, decryptedDataKey);
                await this.encryption.initializeSessions(new Map([[sessionId, decryptedDataKey]]));
            }

            // Add to shared sessions in storage
            storage.getState().addSharedSession({
                id: sessionId,
                seq: 0,
                createdAt,
                updatedAt: createdAt,
                active: false,
                activeAt: createdAt,
                metadata: null,
                metadataVersion: 0,
                agentState: null,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: createdAt,
                owner: sharedBy.id,
                ownerProfile: {
                    id: sharedBy.id,
                    username: sharedBy.username ?? '',
                    firstName: sharedBy.firstName ?? '',
                    lastName: sharedBy.lastName,
                    avatar: typeof sharedBy.avatar === 'string' ? sharedBy.avatar : null,
                },
                accessLevel,
            });

            // Refresh shared sessions to get metadata from server
            this.sharedSessionsSync.invalidate();

        } else if (updateData.body.t === 'session-share-updated') {
            log.log('Received session-share-updated');
            const { sessionId, accessLevel } = updateData.body;
            storage.getState().updateSharedSessionAccessLevel(sessionId, accessLevel);

        } else if (updateData.body.t === 'session-share-revoked') {
            log.log('Received session-share-revoked');
            const { sessionId } = updateData.body;
            storage.getState().removeSharedSession(sessionId);

        } else if (updateData.body.t === 'public-share-created') {
            log.log('Received public-share-created');
            const { sessionId } = updateData.body;
            // Optimistically mark session as shared
            const session = storage.getState().sessions[sessionId];
            if (session) {
                storage.getState().applySessions([{ ...session, isShared: true }]);
            }

        } else if (updateData.body.t === 'public-share-updated') {
            log.log('Received public-share-updated');

        } else if (updateData.body.t === 'public-share-deleted') {
            log.log('Received public-share-deleted');
            // Re-fetch sessions to determine accurate isShared state
            this.sessionsSync.invalidate();

        } else if (updateData.body.t === 'new-artifact') {
            log.log('📦 Received new-artifact update');
            const artifactUpdate = updateData.body;
            const artifactId = artifactUpdate.artifactId;
            
            try {
                // Decrypt the data encryption key
                const decryptedKey = await this.encryption.decryptEncryptionKey(artifactUpdate.dataEncryptionKey);
                if (!decryptedKey) {
                    console.error(`Failed to decrypt key for new artifact ${artifactId}`);
                    return;
                }
                
                // Store the decrypted key in memory
                this.artifactDataKeys.set(artifactId, decryptedKey);
                
                // Create artifact encryption instance
                const artifactEncryption = new ArtifactEncryption(decryptedKey);
                
                // Decrypt header
                const header = await artifactEncryption.decryptHeader(artifactUpdate.header);
                
                // Decrypt body if provided
                let decryptedBody: string | null | undefined = undefined;
                if (artifactUpdate.body && artifactUpdate.bodyVersion !== undefined) {
                    const body = await artifactEncryption.decryptBody(artifactUpdate.body);
                    decryptedBody = body?.body || null;
                }
                
                // Add to storage
                const decryptedArtifact: DecryptedArtifact = {
                    id: artifactId,
                    title: header?.title || null,
                    body: decryptedBody,
                    headerVersion: artifactUpdate.headerVersion,
                    bodyVersion: artifactUpdate.bodyVersion,
                    seq: artifactUpdate.seq,
                    createdAt: artifactUpdate.createdAt,
                    updatedAt: artifactUpdate.updatedAt,
                    isDecrypted: !!header,
                };
                
                storage.getState().addArtifact(decryptedArtifact);
                log.log(`📦 Added new artifact ${artifactId} to storage`);
            } catch (error) {
                console.error(`Failed to process new artifact ${artifactId}:`, error);
            }
        } else if (updateData.body.t === 'update-artifact') {
            log.log('📦 Received update-artifact update');
            const artifactUpdate = updateData.body;
            const artifactId = artifactUpdate.artifactId;
            
            // Get existing artifact
            const existingArtifact = storage.getState().artifacts[artifactId];
            if (!existingArtifact) {
                console.error(`Artifact ${artifactId} not found in storage`);
                // Fetch all artifacts to sync
                this.artifactsSync.invalidate();
                return;
            }
            
            try {
                // Get the data encryption key from memory
                let dataEncryptionKey = this.artifactDataKeys.get(artifactId);
                if (!dataEncryptionKey) {
                    console.error(`Encryption key not found for artifact ${artifactId}, fetching artifacts`);
                    this.artifactsSync.invalidate();
                    return;
                }
                
                // Create artifact encryption instance
                const artifactEncryption = new ArtifactEncryption(dataEncryptionKey);
                
                // Update artifact with new data  
                const updatedArtifact: DecryptedArtifact = {
                    ...existingArtifact,
                    seq: updateData.seq,
                    updatedAt: updateData.createdAt,
                };
                
                // Decrypt and update header if provided
                if (artifactUpdate.header) {
                    const header = await artifactEncryption.decryptHeader(artifactUpdate.header.value);
                    updatedArtifact.title = header?.title || null;
                    updatedArtifact.sessions = header?.sessions;
                    updatedArtifact.draft = header?.draft;
                    updatedArtifact.headerVersion = artifactUpdate.header.version;
                }
                
                // Decrypt and update body if provided
                if (artifactUpdate.body) {
                    const body = await artifactEncryption.decryptBody(artifactUpdate.body.value);
                    updatedArtifact.body = body?.body || null;
                    updatedArtifact.bodyVersion = artifactUpdate.body.version;
                }
                
                storage.getState().updateArtifact(updatedArtifact);
                log.log(`📦 Updated artifact ${artifactId} in storage`);
            } catch (error) {
                console.error(`Failed to process artifact update ${artifactId}:`, error);
            }
        } else if (updateData.body.t === 'delete-artifact') {
            log.log('📦 Received delete-artifact update');
            const artifactUpdate = updateData.body;
            const artifactId = artifactUpdate.artifactId;
            
            // Remove from storage
            storage.getState().deleteArtifact(artifactId);
            
            // Remove encryption key from memory
            this.artifactDataKeys.delete(artifactId);
        } else if (updateData.body.t === 'new-feed-post') {
            log.log('📰 Received new-feed-post update');
            const feedUpdate = updateData.body;
            
            // Convert to FeedItem with counter from cursor
            const feedItem: FeedItem = {
                id: feedUpdate.id,
                body: feedUpdate.body,
                cursor: feedUpdate.cursor,
                createdAt: feedUpdate.createdAt,
                repeatKey: feedUpdate.repeatKey ?? null,
                badge: feedUpdate.badge ?? false,
                meta: feedUpdate.meta ?? null,
                counter: parseInt(feedUpdate.cursor.substring(2), 10)
            };
            
            // Check if we need to fetch user for friend-related items
            if (feedItem.body && (feedItem.body.kind === 'friend_request' || feedItem.body.kind === 'friend_accepted')) {
                await this.assumeUsers([feedItem.body.uid]);
                
                // Check if user fetch failed (404) - don't store item if user not found
                const users = storage.getState().users;
                const userProfile = users[feedItem.body.uid];
                if (userProfile === null || userProfile === undefined) {
                    // User was not found or 404, don't store this item
                    log.log(`📰 Skipping feed item ${feedItem.id} - user ${feedItem.body.uid} not found`);
                    return;
                }
            }
            
            // Apply to storage (will handle repeatKey replacement)
            storage.getState().applyFeedItems([feedItem]);
        } else if (updateData.body.t === 'new-openclaw-machine') {
            log.log('🤖 Received new-openclaw-machine update');
            const openClawUpdate = updateData.body;

            try {
                // Create encryption adapter for processing using openEncryption
                const createEncryptionAdapter = async (key: Uint8Array) => {
                    const encryptor = await this.encryption.openEncryption(key);
                    return {
                        decryptWithKey: async (encryptedData: string, _key: Uint8Array): Promise<unknown> => {
                            const decoded = decodeBase64(encryptedData);
                            const results = await encryptor.decrypt([decoded]);
                            return results[0];
                        },
                        encryptWithKey: async (data: unknown, _key: Uint8Array): Promise<string> => {
                            const results = await encryptor.encrypt([data]);
                            return encodeBase64(results[0]);
                        },
                        decryptEncryptionKey: async (encryptedKey: string): Promise<Uint8Array | null> => {
                            return this.encryption.decryptEncryptionKey(encryptedKey);
                        },
                        generateDataKey: async () => {
                            throw new Error('Not needed for receiving events');
                        },
                    };
                };

                // First decrypt the data encryption key
                if (!openClawUpdate.dataEncryptionKey) {
                    console.error('No data encryption key for new OpenClaw machine');
                    return;
                }

                const dataKey = await this.encryption.decryptEncryptionKey(openClawUpdate.dataEncryptionKey);
                if (!dataKey) {
                    console.error('Failed to decrypt data encryption key for new OpenClaw machine');
                    return;
                }

                const encryptionAdapter = await createEncryptionAdapter(dataKey);
                const machine = await processNewOpenClawMachineEvent(openClawUpdate, encryptionAdapter);
                if (machine) {
                    // Store the data encryption key
                    this.openClawMachineDataKeys.set(machine.id, dataKey);

                    storage.getState().applyOpenClawMachines([machine]);
                    log.log(`🤖 Added new OpenClaw machine ${machine.id} to storage`);
                }
            } catch (error) {
                console.error('Failed to process new OpenClaw machine:', error);
            }
        } else if (updateData.body.t === 'update-openclaw-machine') {
            log.log('🤖 Received update-openclaw-machine update');
            const openClawUpdate = updateData.body;
            const machineId = openClawUpdate.machineId;

            // Get existing machine
            const existingMachine = storage.getState().openClawMachines[machineId];
            if (!existingMachine) {
                console.error(`OpenClaw machine ${machineId} not found in storage`);
                // Fetch all machines to sync
                this.openClawMachinesSync.invalidate();
                return;
            }

            // Get the data encryption key from memory
            const dataKey = this.openClawMachineDataKeys.get(machineId);
            if (!dataKey) {
                console.error(`Encryption key not found for OpenClaw machine ${machineId}, fetching machines`);
                this.openClawMachinesSync.invalidate();
                return;
            }

            try {
                // Create encryption adapter using openEncryption
                const encryptor = await this.encryption.openEncryption(dataKey);
                const encryptionAdapter = {
                    decryptWithKey: async (encryptedData: string, _key: Uint8Array): Promise<unknown> => {
                        const decoded = decodeBase64(encryptedData);
                        const results = await encryptor.decrypt([decoded]);
                        return results[0];
                    },
                    encryptWithKey: async (data: unknown, _key: Uint8Array): Promise<string> => {
                        const results = await encryptor.encrypt([data]);
                        return encodeBase64(results[0]);
                    },
                    decryptEncryptionKey: async (encryptedKey: string): Promise<Uint8Array | null> => {
                        return this.encryption.decryptEncryptionKey(encryptedKey);
                    },
                    generateDataKey: async () => {
                        throw new Error('Not needed for receiving events');
                    },
                };

                const updatedMachine = await processUpdateOpenClawMachineEvent(
                    openClawUpdate,
                    existingMachine,
                    encryptionAdapter,
                    dataKey
                );

                storage.getState().applyOpenClawMachines([updatedMachine]);
                log.log(`🤖 Updated OpenClaw machine ${machineId} in storage`);
            } catch (error) {
                console.error(`Failed to process OpenClaw machine update ${machineId}:`, error);
            }
        } else if (updateData.body.t === 'delete-openclaw-machine') {
            log.log('🤖 Received delete-openclaw-machine update');
            const openClawUpdate = updateData.body;
            const machineId = openClawUpdate.machineId;

            // Remove from storage
            storage.getState().removeOpenClawMachine(machineId);

            // Remove encryption key from memory
            this.openClawMachineDataKeys.delete(machineId);

            log.log(`🤖 Deleted OpenClaw machine ${machineId} from storage`);
        }
    }

    private enqueueSessionMessageUpdate = (updateData: ApiUpdateContainer) => {
        if (updateData.body.t !== 'new-message') {
            return;
        }
        const sid = updateData.body.sid;
        const queue = this.sessionMessageUpdateQueues.get(sid);
        if (queue) {
            queue.push(updateData);
        } else {
            this.sessionMessageUpdateQueues.set(sid, [updateData]);
        }
        if (!this.sessionMessageQueueRunning.has(sid)) {
            void this.processSessionMessageQueue(sid);
        }
    }

    private processSessionMessageQueue = async (sessionId: string) => {
        if (this.sessionMessageQueueRunning.has(sessionId)) {
            return;
        }
        this.sessionMessageQueueRunning.add(sessionId);
        try {
            while (true) {
                const queue = this.sessionMessageUpdateQueues.get(sessionId);
                if (!queue || queue.length === 0) {
                    this.sessionMessageUpdateQueues.delete(sessionId);
                    break;
                }

                const batch = queue.splice(0, queue.length);
                await this.applyNewMessageUpdates(sessionId, batch);
            }
        } finally {
            this.sessionMessageQueueRunning.delete(sessionId);
            if ((this.sessionMessageUpdateQueues.get(sessionId)?.length ?? 0) > 0) {
                void this.processSessionMessageQueue(sessionId);
            }
        }
    }

    private resetSessionMessageDispatch = (sessionId: string) => {
        const queue = this.sessionMessageDispatchQueues.get(sessionId);
        if (queue) {
            for (const task of queue) {
                task.resolve();
            }
            this.sessionMessageDispatchQueues.delete(sessionId);
        }

        // Don't clear an in-flight delay timer here: processSessionMessageDispatchQueue may
        // already be awaiting it. Let the timer resolve naturally, then generation-check skip
        // any stale work and continue with the fresh queue state.
        this.sessionMessageDispatchGeneration.set(sessionId, (this.sessionMessageDispatchGeneration.get(sessionId) ?? 0) + 1);

        // Clear last-run timestamp so the first message after reset executes immediately.
        this.sessionMessageDispatchLastRunAt.delete(sessionId);
    }

    private enqueueSessionMessageDispatch = (
        sessionId: string,
        reason: string,
        run: () => Promise<void> | void,
    ): Promise<void> => {
        const generation = this.sessionMessageDispatchGeneration.get(sessionId) ?? 0;

        return new Promise<void>((resolve) => {
            const queue = this.sessionMessageDispatchQueues.get(sessionId);
            const task: SessionMessageDispatchTask = {
                reason,
                generation,
                run,
                resolve,
            };

            if (queue) {
                queue.push(task);
            } else {
                this.sessionMessageDispatchQueues.set(sessionId, [task]);
            }

            if (!this.sessionMessageDispatchRunning.has(sessionId)) {
                void this.processSessionMessageDispatchQueue(sessionId);
            }
        });
    }

    private waitForSessionMessageDispatchInterval = (sessionId: string) => {
        return new Promise<void>((resolve) => {
            const existingTimer = this.sessionMessageDispatchTimers.get(sessionId);
            if (existingTimer) {
                clearTimeout(existingTimer);
            }

            const timer = setTimeout(() => {
                this.sessionMessageDispatchTimers.delete(sessionId);
                resolve();
            }, Sync.MESSAGE_LIST_DISPATCH_INTERVAL_MS);

            this.sessionMessageDispatchTimers.set(sessionId, timer);
        });
    }

    private processSessionMessageDispatchQueue = async (sessionId: string) => {
        if (this.sessionMessageDispatchRunning.has(sessionId)) {
            return;
        }

        this.sessionMessageDispatchRunning.add(sessionId);

        try {
            while (true) {
                const queue = this.sessionMessageDispatchQueues.get(sessionId);
                const next = queue?.shift();
                if (!next) {
                    this.sessionMessageDispatchQueues.delete(sessionId);
                    break;
                }

                // Enforce minimum interval since the last dispatch, even across
                // queue cycles.  Without this, each cycle's first task would
                // execute immediately, allowing back-to-back store updates that
                // break maintainVisibleContentPosition auto-scroll.
                const lastRunAt = this.sessionMessageDispatchLastRunAt.get(sessionId) ?? 0;
                const elapsed = performance.now() - lastRunAt;
                if (lastRunAt > 0 && elapsed < Sync.MESSAGE_LIST_DISPATCH_INTERVAL_MS) {
                    const remaining = Sync.MESSAGE_LIST_DISPATCH_INTERVAL_MS - elapsed;
                    await new Promise<void>(r => setTimeout(r, remaining));
                }

                const currentGeneration = this.sessionMessageDispatchGeneration.get(sessionId) ?? 0;
                if (next.generation !== currentGeneration) {
                    next.resolve();
                    continue;
                }

                try {
                    await next.run();
                } catch (error) {
                    console.error(`Failed to run session message dispatch (${next.reason}) for ${sessionId}:`, error);
                } finally {
                    this.sessionMessageDispatchLastRunAt.set(sessionId, performance.now());
                    next.resolve();
                }
            }
        } finally {
            this.sessionMessageDispatchRunning.delete(sessionId);
            const timer = this.sessionMessageDispatchTimers.get(sessionId);
            if (timer) {
                clearTimeout(timer);
                this.sessionMessageDispatchTimers.delete(sessionId);
            }
            if ((this.sessionMessageDispatchQueues.get(sessionId)?.length ?? 0) > 0) {
                void this.processSessionMessageDispatchQueue(sessionId);
            }
        }
    }

    private applyNewMessageUpdates = async (sessionId: string, updates: ApiUpdateContainer[]) => {
        if (updates.length === 0) {
            return;
        }

        // Get encryption
        const encryption = this.encryption.getSessionEncryption(sessionId);
        if (!encryption) { // Should never happen
            console.error(`Session ${sessionId} not found`);
            // Coalesced: a burst of batches for the session must not become a
            // burst of list fetches
            this.sessionsSync.invalidate();
            return;
        }

        const preparedUpdates: PreparedNewMessageUpdate[] = [];

        for (const updateData of updates) {
            if (updateData.body.t !== 'new-message' || updateData.body.sid !== sessionId) {
                continue;
            }

            // Decrypt message (outside lock — idempotent and potentially slow)
            let lastMessage: NormalizedMessage | null = null;
            let isTaskComplete = false;
            let isTaskStarted = false;
            if (updateData.body.message) {
                const decrypted = await encryption.decryptMessage(updateData.body.message);
                if (decrypted) {
                    lastMessage = normalizeRawMessage(decrypted.id, decrypted.localId, decrypted.createdAt, decrypted.content);
                    if (lastMessage) {
                        lastMessage.seq = decrypted.seq;
                        lastMessage.sentBy = decrypted.sentBy;
                        lastMessage.sentByName = decrypted.sentByName;
                        if (updateData.body.message.deliveryIssue?.status === 'error') {
                            lastMessage.deliveryError = updateData.body.message.deliveryIssue.reason || 'unknown_error';
                        }
                    }

                    // Check for task lifecycle events to update thinking state
                    // This ensures UI updates even if volatile activity updates are lost
                    const rawContent = decrypted.content as { role?: string; content?: { type?: string; data?: { type?: string } } } | null;
                    const contentType = rawContent?.content?.type;
                    const dataType = rawContent?.content?.data?.type;

                    // Debug logging to trace lifecycle events
                    if (dataType === 'task_complete' || dataType === 'turn_aborted' || dataType === 'task_started') {
                        console.log(`🔄 [Sync] Lifecycle event detected: contentType=${contentType}, dataType=${dataType}`);
                    }

                    isTaskComplete =
                        ((contentType === 'acp' || contentType === 'codex') &&
                            (dataType === 'task_complete' || dataType === 'turn_aborted'));

                    isTaskStarted =
                        ((contentType === 'acp' || contentType === 'codex') && dataType === 'task_started');

                    if (isTaskComplete || isTaskStarted) {
                        console.log(`🔄 [Sync] Updating thinking state: isTaskComplete=${isTaskComplete}, isTaskStarted=${isTaskStarted}`);
                    }
                }
            }

            if (lastMessage !== null || isTaskComplete || isTaskStarted) {
                preparedUpdates.push({
                    updateData,
                    lastMessage,
                    isTaskComplete,
                    isTaskStarted,
                });
            }
        }

        // Enqueue message-list updates through the unified dispatcher (serialized with fetchMessagesV3)
        if (preparedUpdates.length > 0) {
            const lock = this.getSessionMessageLock(sessionId);
            await lock.inLock(async () => {
                await this.enqueueSessionMessageDispatch(sessionId, `websocket:new-message-batch:${preparedUpdates.length}`, async () => {
                    const latestUpdate = preparedUpdates[preparedUpdates.length - 1].updateData;
                    let thinkingUpdate: boolean | null = null;
                    for (const prepared of preparedUpdates) {
                        if (prepared.isTaskStarted) {
                            thinkingUpdate = true;
                        }
                        if (prepared.isTaskComplete) {
                            thinkingUpdate = false;
                        }
                    }

                    // Update session metadata (updatedAt, seq, thinking state)
                    const session = storage.getState().sessions[sessionId];
                    if (session) {
                        this.applySessions([{
                            ...session,
                            updatedAt: latestUpdate.createdAt,
                            seq: latestUpdate.seq,
                            ...(thinkingUpdate === false ? { thinking: false } : {}),
                            ...(thinkingUpdate === true ? { thinking: true } : {})
                        }]);
                    } else if (!storage.getState().sharedSessions[sessionId]) {
                        // An own session the list has not seen yet: its new
                        // messages moved its updatedAt, so ?since= brings it in.
                        // Sessions shared with us are never in that list —
                        // refetching for them returned nothing, on every batch.
                        this.sessionsSync.invalidate();
                    }

                    const messagesToApply = preparedUpdates
                        .map((prepared) => prepared.lastMessage)
                        .filter((message): message is NormalizedMessage => message !== null);

                    for (const message of messagesToApply) {
                        // If this is an echo of our own send, invoke the pending callback
                        // (e.g. clear input) before the message appears in the list.
                        if (message.localId) {
                            const pending = this.pendingSendCallbacks.get(message.localId);
                            if (pending) {
                                this.pendingSendCallbacks.delete(message.localId);
                                pending();
                            }
                        }
                    }

                    if (messagesToApply.length > 0) {
                        console.log(`🔄 Sync: Applying websocket batch (${messagesToApply.length} messages) for session ${sessionId}`);
                        this.applyMessages(sessionId, messagesToApply);

                        let hasMutableTool = false;
                        for (const message of messagesToApply) {
                            if (message.role === 'agent' && message.content[0] && message.content[0].type === 'tool-result') {
                                hasMutableTool = storage.getState().isMutableToolCall(sessionId, message.content[0].tool_use_id);
                                if (hasMutableTool) {
                                    break;
                                }
                            }
                        }
                        if (hasMutableTool) {
                            gitStatusSync.invalidate(sessionId);
                        }
                    }
                });
            });
        }

        // No catch-up fetch per batch: the batch itself carried the messages, a
        // gap in seq already schedules one (handleUpdate), and the pending
        // queue changes arrive as pending-message-upsert/delete. Calling
        // onSessionVisible here sent a messages and a pending-messages request
        // for every batch of every busy session, nearly all of them empty.
    }

    private flushActivityUpdates =(updates: Map<string, ApiEphemeralActivityUpdate>) => {
        // log.log(`🔄 Flushing activity updates for ${updates.size} sessions - acquiring lock`);

        const sessions: Session[] = [];
        const recoveredSessionIds: string[] = [];
        const state = storage.getState();

        for (const [sessionId, update] of updates) {
            const session = state.sessions[sessionId];
            if (session) {
                if (shouldInvalidateGitStatusOnActivityTransition(session.active, update.active)) {
                    recoveredSessionIds.push(sessionId);
                }
                sessions.push({
                    ...session,
                    active: update.active,
                    activeAt: update.activeAt,
                    thinking: update.thinking ?? false,
                    thinkingAt: update.activeAt // Always use activeAt for consistency
                });
            } else if (state.sharedSessions[sessionId]) {
                // Update shared session activity
                state.updateSharedSessionActivity(
                    sessionId,
                    update.active,
                    update.activeAt,
                    update.thinking ?? false
                );
            }
        }

        if (sessions.length > 0) {
            // console.log('flushing activity updates ' + sessions.length);
            this.applySessions(sessions);
            for (const sessionId of recoveredSessionIds) {
                gitStatusSync.invalidate(sessionId);
            }
            // log.log(`🔄 Activity updates flushed - updated ${sessions.length} sessions`);
        }
    }

    private handleEphemeralUpdate = (update: unknown) => {
        const validatedUpdate = ApiEphemeralUpdateSchema.safeParse(update);
        if (!validatedUpdate.success) {
            console.log('Invalid ephemeral update received:', validatedUpdate.error);
            console.error('Invalid ephemeral update received:', update);
            return;
        } else {
            // console.log('Ephemeral update received:', update);
        }
        const updateData = validatedUpdate.data;

        // Process activity updates through smart debounce accumulator
        if (updateData.type === 'activity') {
            // console.log('adding activity update ' + updateData.id);
            this.activityAccumulator.addUpdate(updateData);
        }

        if (updateData.type === 'message-syncing') {
            const sessionId = updateData.id;
            const existing = this.messageSyncTimeouts.get(sessionId);
            if (existing) {
                clearTimeout(existing);
            }
            storage.getState().setSessionMessageSyncing(sessionId, true);
            // Also resets the seq cursor, so the subsequent re-fetch starts from
            // seq 0 and retrieves all messages, not just those after the old cursor.
            this.dropHeldMessages(sessionId);

            const timeout = setTimeout(() => {
                this.messageSyncTimeouts.delete(sessionId);
                storage.getState().setSessionMessageSyncing(sessionId, false);
                this.invalidateMessagesSync(sessionId);
            }, 30000);
            this.messageSyncTimeouts.set(sessionId, timeout);
        }

        if (updateData.type === 'message-synced') {
            const sessionId = updateData.id;
            const existing = this.messageSyncTimeouts.get(sessionId);
            if (existing) {
                clearTimeout(existing);
                this.messageSyncTimeouts.delete(sessionId);
            }
            storage.getState().setSessionMessageSyncing(sessionId, false);
            this.invalidateMessagesSync(sessionId);
        }

        if (updateData.type === 'message-errored') {
            const sessionId = updateData.id;
            const existing = this.messageSyncTimeouts.get(sessionId);
            if (existing) {
                clearTimeout(existing);
                this.messageSyncTimeouts.delete(sessionId);
            }
            storage.getState().setSessionMessageSyncing(sessionId, false);
            this.invalidateMessagesSync(sessionId);
        }

        if (updateData.type === 'message-delivery-error') {
            const key = `${updateData.sid}:${updateData.messageId}`;
            const existing = this.deliveryErrorTimers.get(key);
            if (existing) {
                clearTimeout(existing);
                this.deliveryErrorTimers.delete(key);
            }
            if (updateData.error === 'no_cli_connection') {
                const timer = setTimeout(() => {
                    this.deliveryErrorTimers.delete(key);
                    storage.getState().setMessageDeliveryError(
                        updateData.sid,
                        updateData.messageId,
                        updateData.localId ?? null,
                        updateData.error
                    );
                }, 10_000);
                this.deliveryErrorTimers.set(key, timer);
            } else {
                storage.getState().setMessageDeliveryError(
                    updateData.sid,
                    updateData.messageId,
                    updateData.localId ?? null,
                    updateData.error
                );
            }
        }

        if (updateData.type === 'message-delivery-cleared') {
            const key = `${updateData.sid}:${updateData.messageId}`;
            const pending = this.deliveryErrorTimers.get(key);
            if (pending) {
                clearTimeout(pending);
                this.deliveryErrorTimers.delete(key);
            }
            storage.getState().setMessageDeliveryError(
                updateData.sid,
                updateData.messageId,
                updateData.localId ?? null,
                null
            );
        }

        if (updateData.type === 'pending-message-upsert') {
            void (async () => {
                const pending = await this.decryptPendingMessage(updateData.sid, updateData.pending);
                if (pending) {
                    storage.getState().upsertPendingMessage(updateData.sid, pending);
                } else {
                    this.invalidatePendingMessagesSync(updateData.sid);
                }
            })();
        }

        if (updateData.type === 'pending-message-delete') {
            storage.getState().removePendingMessage(updateData.sid, updateData.pendingId);
        }

        // Handle machine activity updates
        if (updateData.type === 'machine-activity') {
            // Update machine's active status and lastActiveAt
            const machine = storage.getState().machines[updateData.id];
            if (machine) {
                const updatedMachine: Machine = {
                    ...machine,
                    active: updateData.active,
                    activeAt: updateData.activeAt
                };
                storage.getState().applyMachines([updatedMachine]);
            } else if (updateData.active) {
                // Machine not in store yet (e.g. just registered) — re-fetch all machines
                this.machinesSync.invalidate();
            }
        }

        if (updateData.type === 'orchestrator-activity') {
            storage.getState().setOrchestratorActivity(updateData.controllerSessionId, updateData.activity, updateData.totalRunCount);
        }

        // daemon-status ephemeral updates are deprecated, machine status is handled via machine-activity
    }

    //
    // Apply store
    //

    /** Keep the decrypted history in memory and mirror it to disk (debounced)
     *  so the next open of this session renders instantly and, when the whole
     *  conversation was already backfilled, does not have to pull it again. */
    private rememberMessagesForCache(sessionId: string, messages: NormalizedMessage[]) {
        if (messages.length === 0) return;
        const byId = new Map<string, NormalizedMessage>();
        for (const message of this.loadMessageCacheBase(sessionId)) {
            byId.set(message.id, message);
        }
        for (const message of messages) {
            byId.set(message.id, message);
        }
        const merged = Array.from(byId.values())
            .sort((a, b) => a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0))
            .slice(-Sync.MESSAGE_CACHE_MAX_MESSAGES);
        if (merged.length < byId.size) {
            // Dropped the oldest to stay within the in-memory bound, so the
            // cache no longer reaches the start of the conversation.
            this.completeMessageCaches.delete(sessionId);
        }
        this.cachedNormalizedMessages.set(sessionId, merged);
        this.trimMessageCacheMemory(sessionId);

        // A running backfill applies a page every few hundred ms, which would
        // keep pushing the debounce out; force a save once in a while so
        // leaving mid-backfill still keeps whatever was already pulled.
        const now = Date.now();
        const lastSavedAt = this.messageCacheLastSavedAt.get(sessionId);
        if (lastSavedAt === undefined) {
            this.messageCacheLastSavedAt.set(sessionId, now);
        } else if (now - lastSavedAt >= Sync.MESSAGE_CACHE_SAVE_MAX_DELAY_MS) {
            this.persistMessagesCache(sessionId);
            return;
        }

        const existingTimer = this.messageCacheSaveTimers.get(sessionId);
        if (existingTimer) clearTimeout(existingTimer);
        this.messageCacheSaveTimers.set(sessionId, setTimeout(() => {
            this.persistMessagesCache(sessionId);
        }, Sync.MESSAGE_CACHE_SAVE_DEBOUNCE_MS));
    }

    /** Merge base for a session's cache: whatever is already on disk when this
     *  run has nothing in memory. Without it a stray live update for a session
     *  that was never opened would rewrite its cache down to that one message. */
    private loadMessageCacheBase(sessionId: string): NormalizedMessage[] {
        const inMemory = this.cachedNormalizedMessages.get(sessionId);
        if (inMemory) return inMemory;
        const entry = loadSessionMessagesCache(sessionId);
        const base = (entry?.messages as NormalizedMessage[] | undefined) ?? [];
        if (entry && !entry.hasMore) {
            this.completeMessageCaches.add(sessionId);
        }
        this.cachedNormalizedMessages.set(sessionId, base);
        return base;
    }

    /** Full histories are far bigger than the single page this cache used to
     *  hold, so only the few most recently touched sessions stay in memory. */
    private trimMessageCacheMemory(activeSessionId: string) {
        for (const sessionId of Array.from(this.cachedNormalizedMessages.keys())) {
            if (this.cachedNormalizedMessages.size <= Sync.MESSAGE_CACHE_MAX_SESSIONS_IN_MEMORY) return;
            if (sessionId === activeSessionId) continue;
            if (this.messageCacheSaveTimers.has(sessionId)) {
                this.persistMessagesCache(sessionId);
            }
            this.cachedNormalizedMessages.delete(sessionId);
            this.completeMessageCaches.delete(sessionId);
        }
    }

    private persistMessagesCache(sessionId: string) {
        const existingTimer = this.messageCacheSaveTimers.get(sessionId);
        if (existingTimer) clearTimeout(existingTimer);
        this.messageCacheSaveTimers.delete(sessionId);
        this.messageCacheLastSavedAt.set(sessionId, Date.now());

        const cached = this.cachedNormalizedMessages.get(sessionId) ?? [];
        if (cached.length === 0) return;

        try {
            // Trim the oldest messages so the entry fits the storage budget
            // (tight on web, where mmkv is localStorage).
            let kept = cached;
            const bytes = JSON.stringify(kept).length;
            if (bytes > SESSION_MESSAGES_CACHE_MAX_BYTES && kept.length > 1) {
                const keepCount = Math.max(1, Math.floor(kept.length * (SESSION_MESSAGES_CACHE_MAX_BYTES / bytes) * 0.9));
                kept = kept.slice(-keepCount);
                this.completeMessageCaches.delete(sessionId);
            }

            const oldestSeq = kept.reduce<number | null>((min, message) => {
                const seq = message.seq;
                if (typeof seq !== 'number') return min;
                return min === null || seq < min ? seq : min;
            }, null);

            // "Nothing older exists" may only be recorded when the cached range
            // actually reaches back to the oldest message the store holds and
            // the store itself is at the start of the conversation. Otherwise
            // the next open has to keep backfilling from the cached edge.
            const sessionState = storage.getState().sessionMessages[sessionId];
            const storeOldestSeq = sessionState?.oldestSeq ?? null;
            const reachesStoreStart = oldestSeq !== null && storeOldestSeq !== null && oldestSeq <= storeOldestSeq;
            if (reachesStoreStart && sessionState && !sessionState.hasMore) {
                this.completeMessageCaches.add(sessionId);
            }
            const hasMore = !this.completeMessageCaches.has(sessionId);

            saveSessionMessagesCache(sessionId, { messages: kept, oldestSeq, hasMore });
        } catch (error) {
            log.log(`💬 message cache save failed for ${sessionId}: ${error}`);
        }
    }

    /** Render the cached history before the network bootstrap returns. The
     *  fetch still runs and merges by message id, so stale entries
     *  self-correct. The cached pagination cursor is only handed to the store
     *  once the bootstrap page proves the cache has no gap against it. */
    private hydrateMessagesFromCache(sessionId: string) {
        if (this.hydratedMessageSessions.has(sessionId)) return;
        this.hydratedMessageSessions.add(sessionId);
        if (storage.getState().sessionMessages[sessionId]?.messages.length) return;
        const entry = loadSessionMessagesCache(sessionId);
        if (!entry || entry.messages.length === 0) return;
        const cached = entry.messages as NormalizedMessage[];
        this.cachedNormalizedMessages.set(sessionId, cached);
        if (!entry.hasMore) {
            this.completeMessageCaches.add(sessionId);
        }
        storage.getState().applyMessages(sessionId, cached);

        const newestSeq = cached.reduce<number | null>((max, message) => {
            const seq = message.seq;
            if (typeof seq !== 'number') return max;
            return max === null || seq > max ? seq : max;
        }, null);
        if (entry.oldestSeq !== null && newestSeq !== null) {
            this.cachedPaginationHints.set(sessionId, {
                oldestSeq: entry.oldestSeq,
                newestSeq,
                hasMore: entry.hasMore,
            });
        }
        log.log(`💬 hydrated ${cached.length} cached messages for session ${sessionId} (oldestSeq=${entry.oldestSeq}, hasMore=${entry.hasMore})`);
    }

    private applyMessages = (sessionId: string, messages: NormalizedMessage[]) => {
        this.rememberMessagesForCache(sessionId, messages);
        const result = storage.getState().applyMessages(sessionId, messages);
        let m: Message[] = [];
        for (let messageId of result.changed) {
            const message = storage.getState().sessionMessages[sessionId].messagesMap[messageId];
            if (message) {
                m.push(message);
            }
        }
        if (m.length > 0) {
            voiceHooks.onMessages(sessionId, m);
        }
        if (result.hasReadyEvent) {
            voiceHooks.onReady(sessionId);
        }
    }

    private applySessions = (sessions: (Omit<Session, "presence"> & {
        presence?: "online" | number;
    })[]) => {
        const active = storage.getState().getActiveSessions();
        storage.getState().applySessions(sessions);
        const newActive = storage.getState().getActiveSessions();
        this.applySessionDiff(active, newActive);
    }

    private applySessionDiff = (active: Session[], newActive: Session[]) => {
        let wasActive = new Set(active.map(s => s.id));
        let isActive = new Set(newActive.map(s => s.id));
        for (let s of active) {
            if (!isActive.has(s.id)) {
                voiceHooks.onSessionOffline(s.id, s.metadata ?? undefined);
            }
        }
        for (let s of newActive) {
            if (!wasActive.has(s.id)) {
                voiceHooks.onSessionOnline(s.id, s.metadata ?? undefined);
            }
        }
    }

}

// Global singleton instance
export const sync = new Sync();

//
// Init sequence
//

let isInitialized = false;
export async function syncCreate(credentials: AuthCredentials) {
    if (isInitialized) {
        console.warn('Sync already initialized: ignoring');
        return;
    }
    isInitialized = true;
    await syncInit(credentials, false);
}

export async function syncRestore(credentials: AuthCredentials) {
    if (isInitialized) {
        console.warn('Sync already initialized: ignoring');
        return;
    }
    isInitialized = true;
    await syncInit(credentials, true);
}

async function syncInit(credentials: AuthCredentials, restore: boolean) {

    // Initialize sync engine
    const secretKey = decodeBase64(credentials.secret, 'base64url');
    if (secretKey.length !== 32) {
        throw new Error(`Invalid secret key length: ${secretKey.length}, expected 32`);
    }
    const encryption = await Encryption.create(secretKey);

    // Initialize tracking
    initializeTracking(encryption.anonID);

    // Initialize socket connection
    const API_ENDPOINT = getServerUrl();
    apiSocket.initialize({ endpoint: API_ENDPOINT, token: credentials.token }, encryption);

    // Wire socket status to storage
    apiSocket.onStatusChange((status) => {
        log.log(`[SEND_DEBUG][SOCKET] status=${status}`);
        storage.getState().setSocketStatus(status);
    });

    // Initialize sessions engine
    if (restore) {
        await sync.restore(credentials, encryption);
    } else {
        await sync.create(credentials, encryption);
    }
}
