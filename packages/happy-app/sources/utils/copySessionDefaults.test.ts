import { describe, expect, it } from 'vitest';
import { resolveModelSelectionForFlavor } from 'happy-wire';
import { getCopyToAgentModelMode, getCopiedSessionModelMode, getSessionPermissionMode, getYoloPermissionMode } from './copySessionDefaults';
import { CLAUDE_NEW_SESSION_DEFAULT_MODEL } from './newSessionDefaults';

describe('copySessionDefaults', () => {
    it('uses GPT-6.1 Sol with high effort when copying a session into Codex', () => {
        const mode = getCopyToAgentModelMode('codex');
        expect(mode).toBe('gpt-6.1-sol-high');
        expect(resolveModelSelectionForFlavor('codex', mode)).toEqual({
            model: 'gpt-6.1-sol',
            reasoningEffort: 'high',
        });
    });

    it('uses Opus 5.6 when copying a session into Claude, the same model a new Claude session starts on', () => {
        expect(getCopyToAgentModelMode('claude')).toBe('claude-opus-5-6[1m]');
        expect(getCopyToAgentModelMode('claude')).toBe(CLAUDE_NEW_SESSION_DEFAULT_MODEL);
    });

    it('keeps the CLI default for other copy targets', () => {
        expect(getCopyToAgentModelMode('gemini')).toBe('default');
        expect(getCopyToAgentModelMode('cursor')).toBe('default');
    });

    it('normalizes copied Codex session default to GPT-6.1 Sol high', () => {
        expect(getCopiedSessionModelMode('codex', undefined)).toBe('gpt-6.1-sol-high');
        expect(getCopiedSessionModelMode('codex', 'default')).toBe('gpt-6.1-sol-high');
        expect(getCopiedSessionModelMode('codex', 'gpt-5.4-high')).toBe('gpt-5.4-high');
    });

    it('starts a copied Claude session without a model on Opus 5.6, and keeps a chosen one', () => {
        expect(getCopiedSessionModelMode('claude', undefined)).toBe('claude-opus-5-6[1m]');
        expect(getCopiedSessionModelMode('claude', 'default')).toBe('claude-opus-5-6[1m]');
        expect(getCopiedSessionModelMode('claude', 'claude-fable-5-2')).toBe('claude-fable-5-2');
    });

    it('moves a copied Claude session on Opus 5.5 or Sonnet 5 to 5.6, and leaves Cursor alone', () => {
        expect(getCopiedSessionModelMode('claude', 'claude-opus-5-5[1m]-high')).toBe('claude-opus-5-6[1m]-high');
        expect(getCopiedSessionModelMode('claude', 'claude-sonnet-5')).toBe('claude-sonnet-5-6');
        expect(getCopiedSessionModelMode('cursor', 'claude-opus-5-5-high')).toBe('claude-opus-5-5-high');
    });

    it('preserves copied Gemini session defaults', () => {
        expect(getCopiedSessionModelMode('gemini', 'default')).toBe('default');
    });
});

describe('YOLO defaults for copied and shared sessions', () => {
    it('maps YOLO to bypassPermissions for Claude and to yolo for the other agents', () => {
        expect(getYoloPermissionMode('claude')).toBe('bypassPermissions');
        expect(getYoloPermissionMode(undefined)).toBe('bypassPermissions');
        expect(getYoloPermissionMode('codex')).toBe('yolo');
        expect(getYoloPermissionMode('gemini')).toBe('yolo');
        expect(getYoloPermissionMode('cursor')).toBe('yolo');
    });

    it('falls back to the skip-all mode when no mode is picked, shared or not', () => {
        const shared = { metadata: { flavor: 'codex' } as any, permissionMode: undefined };
        expect(getSessionPermissionMode(shared)).toBe('yolo');
        expect(getSessionPermissionMode({ ...shared, metadata: { flavor: 'claude' } as any })).toBe('bypassPermissions');
        expect(getSessionPermissionMode({ ...shared, metadata: null })).toBe('bypassPermissions');
    });

    it('keeps a selectable mode you picked', () => {
        expect(getSessionPermissionMode({ metadata: null, permissionMode: 'yolo' })).toBe('yolo');
        expect(getSessionPermissionMode({ metadata: { flavor: 'claude' } as any, permissionMode: 'bypassPermissions' })).toBe('bypassPermissions');
        expect(getSessionPermissionMode({ metadata: { flavor: 'codex' } as any, permissionMode: 'safe-yolo' })).toBe('safe-yolo');
    });

    it('maps removed modes (Default, Accept Edits, Plan, Read Only) to the skip-all mode', () => {
        expect(getSessionPermissionMode({ metadata: null, permissionMode: 'default' })).toBe('bypassPermissions');
        expect(getSessionPermissionMode({ metadata: null, permissionMode: 'plan' })).toBe('bypassPermissions');
        expect(getSessionPermissionMode({ metadata: { flavor: 'claude' } as any, permissionMode: 'acceptEdits' })).toBe('bypassPermissions');
        expect(getSessionPermissionMode({ metadata: { flavor: 'codex' } as any, permissionMode: 'read-only' })).toBe('yolo');
        expect(getSessionPermissionMode({ metadata: { flavor: 'codex' } as any, permissionMode: 'bypassPermissions' })).toBe('yolo');
    });
});
