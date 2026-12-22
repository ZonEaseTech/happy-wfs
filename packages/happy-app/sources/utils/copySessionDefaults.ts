import { currentClaudeModelMode, MODEL_MODE_DEFAULT } from 'happy-wire';
import type { ModelMode } from 'happy-wire';
import type { Session } from '@/sync/storageTypes';

export type CopyTargetAgent = 'claude' | 'codex' | 'gemini' | 'cursor';

export const CODEX_COPY_SESSION_MODEL_MODE = 'gpt-6.1-sol-high' satisfies ModelMode;
// Same model a new Claude session starts on (CLAUDE_NEW_SESSION_DEFAULT_MODEL).
export const CLAUDE_COPY_SESSION_MODEL_MODE = 'claude-opus-5-6[1m]' satisfies ModelMode;

/**
 * Skip-all-permissions mode for an agent: Claude calls it `bypassPermissions`,
 * Codex, Gemini and Cursor call it `yolo`. Copied and resumed sessions start
 * here, and so does any session until you pick a mode yourself.
 */
export function getYoloPermissionMode(agent: string | null | undefined): NonNullable<Session['permissionMode']> {
    return !agent || agent === 'claude' ? 'bypassPermissions' : 'yolo';
}

/**
 * The only permission modes the app offers. Claude (and Cursor) get Privileged
 * (`bypassPermissions`) and YOLO; Codex and Gemini have no `bypassPermissions`,
 * so they get Safe YOLO and YOLO.
 */
export function getSelectablePermissionModes(agent: string | null | undefined): NonNullable<Session['permissionMode']>[] {
    return agent === 'codex' || agent === 'gemini' ? ['safe-yolo', 'yolo'] : ['bypassPermissions', 'yolo'];
}

/**
 * The permission mode a session shows and its messages go out with. Anything
 * outside the selectable modes (unset, or an old Default / Accept Edits / Plan /
 * Read Only choice) falls back to the agent's skip-all-permissions mode.
 */
export function getSessionPermissionMode(session: Pick<Session, 'permissionMode' | 'metadata'>): NonNullable<Session['permissionMode']> {
    const flavor = session.metadata?.flavor;
    const mode = session.permissionMode;
    return mode && getSelectablePermissionModes(flavor).includes(mode) ? mode : getYoloPermissionMode(flavor);
}

export function getCopyToAgentModelMode(targetAgent: CopyTargetAgent): ModelMode {
    if (targetAgent === 'codex') return CODEX_COPY_SESSION_MODEL_MODE;
    if (targetAgent === 'claude') return CLAUDE_COPY_SESSION_MODEL_MODE;
    return MODEL_MODE_DEFAULT;
}

export function getCopiedSessionModelMode(
    agentType: CopyTargetAgent,
    originalModelMode: string | null | undefined,
): ModelMode | string {
    if (!originalModelMode || originalModelMode === MODEL_MODE_DEFAULT) {
        if (agentType === 'codex') return CODEX_COPY_SESSION_MODEL_MODE;
        if (agentType === 'claude') return CLAUDE_COPY_SESSION_MODEL_MODE;
    }
    if (agentType === 'claude' && originalModelMode) return currentClaudeModelMode(originalModelMode);
    return originalModelMode || MODEL_MODE_DEFAULT;
}
