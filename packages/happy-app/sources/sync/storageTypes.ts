import { z } from "zod";

//
// Agent states
//

export const MetadataSchema = z.object({
    path: z.string(),
    host: z.string(),
    version: z.string().optional(),
    name: z.string().optional(),
    os: z.string().optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().optional(),
    // ACP session configuration metadata
    models: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullable().optional(),
    })).optional(),
    currentModelCode: z.string().optional(),
    operatingModes: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullable().optional(),
    })).optional(),
    currentOperatingModeCode: z.string().optional(),
    thoughtLevels: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullable().optional(),
    })).optional(),
    currentThoughtLevelCode: z.string().optional(),
    summary: z.object({
        text: z.string(),
        updatedAt: z.number()
    }).optional(),
    summaryPinned: z.boolean().optional(),
    // Device this session's AI runs commands on by default. Carries the
    // machine's data key because a CLI process cannot open the key envelope
    // itself; session metadata is already end-to-end encrypted.
    targetDevice: z.object({
        id: z.string(),
        name: z.string(),
        key: z.string().nullable(),
    }).nullish(),
    // Multi-device targeting. targetDevice stays in sync with the first entry
    // so CLI builds that predate this field keep working.
    targetDevices: z.array(z.object({
        id: z.string(),
        name: z.string(),
        key: z.string().nullable(),
    })).nullish(),
    // User-driven "awaiting closure" mark — the agent's work is verified
    // and the user wants the session pinned to the top of the "待完结" tab
    // until they explicitly close it out. Stored as a stamped record so
    // multiple closures sort against each other by recency of marking,
    // not by createdAt. Persisted on the encrypted session metadata so it
    // syncs across devices via the standard sessionUpdateMetadataFields
    // path. Undefined / missing = not marked.
    awaitingClosure: z.object({
        markedAt: z.number(),
    }).optional(),
    // User-driven "pending review" mark — the agent reported done but the
    // user still wants to verify the result. Same storage shape and sync
    // path as awaitingClosure (server-persisted, multi-device). Independent
    // from awaitingClosure: a session can be marked for review, then
    // re-marked for closure once the verification passes.
    reviewPending: z.object({
        markedAt: z.number(),
    }).optional(),
    // Position the user dragged this session to inside its sidebar group;
    // larger sorts first. Unset means never dragged, which falls back to
    // createdAt — see utils/sidebarOrder.ts. Same sync path as the marks above.
    sidebarOrder: z.number().optional(),
    // "Session outputs" panel edits, keyed by output key: a title the user
    // typed, or hidden from the list. Synced like sidebarOrder.
    outputOverrides: z.record(z.string(), z.object({
        title: z.string().optional(),
        hidden: z.boolean().optional(),
    })).optional(),
    autoReviewGuard: z.object({
        enabled: z.boolean(),
        status: z.enum(['idle', 'waiting', 'reviewing', 'needs_follow_up', 'passed', 'uncertain']).optional(),
        updatedAt: z.number().optional(),
        lastTriggeredMessageId: z.string().optional(),
        lastReviewFingerprint: z.string().optional(),
        lastSummary: z.string().optional(),
        simplifyPending: z.boolean().optional(),
        lastSimplifySourceMessageId: z.string().optional(),
        delayMs: z.number().optional(),
        triggerPhrases: z.array(z.string()).optional(),
        reviewPrompt: z.string().optional(),
        followUpTemplate: z.string().optional(),
        sendSimplifyOnPass: z.boolean().optional(),
    }).optional(),
    machineId: z.string().optional(),
    claudeSessionId: z.string().optional(), // Claude Code session ID
    codexSessionId: z.string().optional(), // Codex CLI conversation ID
    cursorSessionId: z.string().optional(), // Cursor CLI chat ID
    tools: z.array(z.string()).optional(),
    slashCommands: z.array(z.string()).optional(),
    skills: z.array(z.object({
        name: z.string(),
        description: z.string().optional(),
        source: z.string().optional(),
    })).optional(),
    homeDir: z.string().optional(), // User's home directory on the machine
    happyHomeDir: z.string().optional(), // Happy configuration directory 
    hostPid: z.number().optional(), // Process ID of the session
    flavor: z.string().nullish(), // Session flavor/variant identifier
    isWorktree: z.boolean().optional(), // Whether this session uses a git worktree
    worktreeBasePath: z.string().optional(), // Original repository path before worktree
    worktreeBranchName: z.string().optional(), // Branch name created for the worktree
    worktreePrUrl: z.string().optional(), // GitHub PR URL for this worktree
    reviewOfSessionId: z.string().optional(), // Links review session to the session being reviewed
    workspaceRepos: z.array(z.object({
        repoId: z.string().optional(),
        path: z.string(),
        basePath: z.string(),
        branchName: z.string(),
        targetBranch: z.string().optional(),
        prUrl: z.string().optional(),
        displayName: z.string().optional(),
    })).optional(),
    workspacePath: z.string().optional(),
    // IDs of user memories that the CLI injected into the system prompt at
    // session start. Surfaced in session info as a "N memories injected" chip.
    injectedMemoryIds: z.array(z.string()).optional(),
    externalContext: z.object({
        source: z.string(),
        sourceUrl: z.string().optional(),
        resourceType: z.string(),
        resourceId: z.string(),
        title: z.string().optional(),
        deepLink: z.string().optional(),
        extra: z.record(z.unknown()).optional(),
    }).optional(),
    sessionIcon: z.string().optional(),
    completionDismissedAt: z.number().nullish(),
    // User-pinned messages kept visible at the top of the chat ("会话目标").
    // Stored on the encrypted session metadata so pins follow the user
    // across devices, same sync path as awaitingClosure / reviewPending.
    goalPins: z.array(z.object({
        messageId: z.string(),
        text: z.string(),
        pinnedAt: z.number(),
    })).optional(),
});

export type Metadata = z.infer<typeof MetadataSchema>;

export const AgentStateSchema = z.object({
    controlledByUser: z.boolean().nullish(),
    taskCompleted: z.number().nullish(),
    requests: z.record(z.string(), z.object({
        tool: z.string(),
        arguments: z.any(),
        createdAt: z.number().nullish()
    })).nullish(),
    completedRequests: z.record(z.string(), z.object({
        tool: z.string(),
        arguments: z.any(),
        createdAt: z.number().nullish(),
        completedAt: z.number().nullish(),
        status: z.enum(['canceled', 'denied', 'approved']),
        reason: z.string().nullish(),
        mode: z.string().nullish(),
        allowedTools: z.array(z.string()).nullish(),
        decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).nullish(),
        answers: z.record(z.string(), z.string()).nullish()
    })).nullish()
});

export type AgentState = z.infer<typeof AgentStateSchema>;

export interface SessionDraft {
    text: string;
    images: Array<{ uri: string; width: number; height: number; mimeType: string }>;
}

export interface Session {
    id: string,
    seq: number,
    createdAt: number,
    updatedAt: number,
    active: boolean,
    activeAt: number,
    metadata: Metadata | null,
    metadataVersion: number,
    agentState: AgentState | null,
    agentStateVersion: number,
    thinking: boolean,
    thinkingAt: number,
    messageSyncing?: boolean,
    presence: "online" | number, // "online" when active, timestamp when last seen
    todos?: Array<{
        content: string;
        status: 'pending' | 'in_progress' | 'completed';
        priority: 'high' | 'medium' | 'low';
        id: string;
    }>;
    draft?: SessionDraft | null; // Local draft message with optional images, not synced to server
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'read-only' | 'safe-yolo' | 'yolo' | null; // Session permission mode (cached locally; source of truth is UserKV)
    modelMode?: string | null; // Session model mode (cached locally; source of truth is UserKV)
    fastMode?: boolean; // Codex fast mode (service_tier: fast), local-only
    upgrading?: boolean; // True while session is being upgraded to new CLI version
    // IMPORTANT: latestUsage is extracted from reducerState.latestUsage after message processing.
    // We store it directly on Session to ensure it's available immediately on load.
    // Do NOT store reducerState itself on Session - it's mutable and should only exist in SessionMessages.
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        contextWindowSize?: number;
        timestamp: number;
    } | null;
    owner?: string;
    isShared?: boolean;
    ownerProfile?: {
        id: string;
        username: string;
        firstName: string;
        lastName: string | null;
        avatar: string | null;
    };
    accessLevel?: 'view' | 'edit' | 'admin';
}

export interface DecryptedMessage {
    id: string,
    seq: number | null,
    localId: string | null,
    content: any,
    createdAt: number,
    sentBy?: string | null,
    sentByName?: string | null,
}

export interface PendingMessage {
    id: string;
    localId: string;
    content: unknown | null;
    previewText: string;
    imageCount: number;
    sentBy: string | null;
    sentByName: string | null;
    trackCliDelivery: boolean;
    pinnedAt: number | null;
    createdAt: number;
    updatedAt: number;
}

//
// Machine states
//

export const MachineMetadataSchema = z.object({
    host: z.string(),
    platform: z.string(),
    happyCliVersion: z.string(),
    happyHomeDir: z.string(), // Directory for Happy auth, settings, logs (usually .happy/ or .happy-dev/)
    homeDir: z.string(), // User's home directory (matches CLI field name)
    // Optional fields that may be added in future versions
    username: z.string().optional(),
    arch: z.string().optional(),
    displayName: z.string().optional(), // Custom display name for the machine
    // Set by machines added with `happy device enroll`: they serve
    // shell/files/terminal but refuse to host agent sessions, so session
    // pickers must skip them.
    deviceMode: z.boolean().optional(),
    // Daemon status fields
    daemonLastKnownStatus: z.enum(['running', 'shutting-down']).optional(),
    daemonLastKnownPid: z.number().optional(),
    shutdownRequestedAt: z.number().optional(),
    shutdownSource: z.enum(['happy-app', 'happy-cli', 'os-signal', 'unknown']).optional()
});

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>;

export interface Machine {
    id: string;
    /** Plaintext server flag: enrolled devices never host sessions. */
    isDevice?: boolean;
    /** Plaintext label, readable without this machine's key. */
    displayName?: string | null;
    /** Operator note about what this machine is for; shown to the AI too. */
    description?: string | null;
    seq: number;
    createdAt: number;
    updatedAt: number;
    active: boolean;
    activeAt: number;  // Changed from lastActiveAt to activeAt for consistency
    metadata: MachineMetadata | null;
    metadataVersion: number;
    daemonState: any | null;  // Dynamic daemon state (runtime info)
    daemonStateVersion: number;
}

//
// Git Status
//

export interface GitStatus {
    branch: string | null;
    isDirty: boolean;
    modifiedCount: number;
    untrackedCount: number;
    stagedCount: number;
    lastUpdatedAt: number;
    // Line change statistics - separated by staged vs unstaged
    stagedLinesAdded: number;
    stagedLinesRemoved: number;
    unstagedLinesAdded: number;
    unstagedLinesRemoved: number;
    // Computed totals
    linesAdded: number;      // stagedLinesAdded + unstagedLinesAdded
    linesRemoved: number;    // stagedLinesRemoved + unstagedLinesRemoved
    linesChanged: number;    // Total lines that were modified (added + removed)
    // Branch tracking information (from porcelain v2)
    upstreamBranch?: string | null; // Name of upstream branch
    aheadCount?: number; // Commits ahead of upstream
    behindCount?: number; // Commits behind upstream
    stashCount?: number; // Number of stash entries
}
