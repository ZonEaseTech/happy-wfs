import { describe, expect, it } from 'vitest';
import {
    currentClaudeModelMode,
    currentCursorModelMode,
    buildClaudeModelMode,
    buildCodexModelMode,
    CODEX_MODEL_FAMILY_OPTIONS,
    CLAUDE_MODEL_OPTIONS,
    CLAUDE_MODEL_FAMILY_OPTIONS,
    CODEX_MODEL_MODES,
    CODEX_MODEL_OPTIONS,
    formatModelDisplay,
    getClaudeReasoningOptions,
    getCodexReasoningOptions,
    getMaxContextSize,
    isModelMode,
    isModelModeForAgent,
    MODEL_MODE_DEFAULT,
    parseClaudeModelMode,
    parseCodexModelMode,
    resolveModelSelectionForFlavor,
    resolveLocalModelDisplay,
    CURSOR_MODEL_MODES,
    CURSOR_MODEL_OPTIONS,
    getValidModelModesForAgent,
} from './modelCatalog';

describe('modelCatalog', () => {
    it('validates model mode and flavor-specific mode', () => {
        expect(isModelMode('gpt-5.3-codex-xhigh')).toBe(true);
        expect(isModelMode('unknown-model')).toBe(false);

        expect(isModelModeForAgent('codex', 'gpt-5.3-codex-xhigh')).toBe(true);
        expect(isModelModeForAgent('gemini', 'gpt-5.3-codex-xhigh')).toBe(false);
        expect(isModelModeForAgent('claude', 'claude-opus-4-6')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-opus-4-8[1m]')).toBe(true);
    });


    it('hides lower-tier Claude families from the picker while preserving mode compatibility', () => {
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-sonnet-4-6');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-sonnet-4-6[1m]');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-haiku-4-5');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-opus-4-6');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-opus-4-6[1m]');
        expect(isModelModeForAgent('claude', 'claude-opus-4-6')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-opus-4-6[1m]')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-sonnet-4-6')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-haiku-4-5')).toBe(true);
    });

    it('supports Claude Opus 4.8 1M model modes', () => {
        expect(isModelMode('claude-opus-4-8[1m]-max')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-opus-4-8[1m]-max')).toBe(true);
        expect(getValidModelModesForAgent('claude')).toContain('claude-opus-4-8[1m]');
        expect(parseClaudeModelMode('claude-opus-4-8[1m]-max')).toEqual({
            family: 'claude-opus-4-8[1m]',
            effort: 'max',
        });
        expect(buildClaudeModelMode('claude-opus-4-8[1m]', 'high')).toBe('claude-opus-4-8[1m]-high');
        expect(getClaudeReasoningOptions('claude-opus-4-8[1m]')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(resolveModelSelectionForFlavor('claude', 'claude-opus-4-8[1m]-max')).toEqual({
            model: 'claude-opus-4-8[1m]',
            reasoningEffort: 'max',
        });
        expect(getMaxContextSize('claude-opus-4-8[1m]', 'claude')).toBe(1_000_000);
        expect(getMaxContextSize('claude-opus-4-8[1m]-high', 'claude')).toBe(1_000_000);
    });

    it('supports Claude Fable 5.2 and 1M model modes in Claude pickers', () => {
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value).slice(1, 3)).toEqual([
            'claude-fable-5-2',
            'claude-fable-5-2[1m]',
        ]);
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value).slice(1, 3)).toEqual([
            'claude-fable-5-2[1m]',
            'claude-fable-5-2',
        ]);
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.find(option => option.value === 'claude-fable-5-2')?.label).toBe('Claude Fable 5.2');
        expect(isModelMode('claude-fable-5-2-max')).toBe(true);
        expect(isModelMode('claude-fable-5-2[1m]-max')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-fable-5-2[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-fable-5-2[1m]-max')).toEqual({
            family: 'claude-fable-5-2[1m]',
            effort: 'max',
        });
        expect(buildClaudeModelMode('claude-fable-5-2[1m]', 'xhigh')).toBe('claude-fable-5-2[1m]-xhigh');
        expect(getClaudeReasoningOptions('claude-fable-5-2[1m]')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(resolveModelSelectionForFlavor('claude', 'claude-fable-5-2[1m]-max')).toEqual({
            model: 'claude-fable-5-2[1m]',
            reasoningEffort: 'max',
        });
        expect(getMaxContextSize('claude-fable-5-2[1m]', 'claude')).toBe(1_000_000);
        expect(getMaxContextSize('claude-fable-5-2[1m]-high', 'claude')).toBe(1_000_000);
    });

    it('hides Claude Fable 5.1 from the picker while preserving mode compatibility', () => {
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5-1');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5-1[1m]');
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5-1');
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5-1[1m]');
        expect(isModelModeForAgent('claude', 'claude-fable-5-1')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-fable-5-1[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-fable-5-1[1m]-max')).toEqual({
            family: 'claude-fable-5-1[1m]',
            effort: 'max',
        });
        expect(getClaudeReasoningOptions('claude-fable-5-1[1m]')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(getMaxContextSize('claude-fable-5-1[1m]-high', 'claude')).toBe(1_000_000);
    });

    it('hides Claude Fable 5 from the picker while preserving mode compatibility', () => {
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5[1m]');
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5');
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value)).not.toContain('claude-fable-5[1m]');
        expect(isModelModeForAgent('claude', 'claude-fable-5')).toBe(true);
        expect(isModelModeForAgent('claude', 'claude-fable-5[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-fable-5[1m]-max')).toEqual({
            family: 'claude-fable-5[1m]',
            effort: 'max',
        });
        expect(getMaxContextSize('claude-fable-5[1m]-high', 'claude')).toBe(1_000_000);
    });

    it('supports Claude Opus 5.5 and keeps Opus 5 modes valid after dropping it from the pickers', () => {
        // Opus 5.5 已被 5.6 从选择器里替换(见下方 5.6 用例), mode 仍然有效。
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(o => o.value)).not.toContain('claude-opus-5-5');
        expect(CLAUDE_MODEL_OPTIONS.map(o => o.value)).not.toContain('claude-opus-5-5[1m]');
        expect(isModelModeForAgent('claude', 'claude-opus-5-5[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-opus-5-5[1m]-max')).toEqual({
            family: 'claude-opus-5-5[1m]',
            effort: 'max',
        });
        expect(buildClaudeModelMode('claude-opus-5-5', 'xhigh')).toBe('claude-opus-5-5-xhigh');
        expect(getClaudeReasoningOptions('claude-opus-5-5')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(getMaxContextSize('claude-opus-5-5[1m]-high', 'claude')).toBe(1_000_000);
        expect(formatModelDisplay('claude-opus-5-5', 'max')).toBe('Claude Opus 5.5 (Max)');

        // Opus 5 只从两个 picker 列表移除, 已固定该模型的会话仍然可用。
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(o => o.value)).not.toContain('claude-opus-5');
        expect(CLAUDE_MODEL_OPTIONS.map(o => o.value)).not.toContain('claude-opus-5[1m]');
        expect(isModelMode('claude-opus-5-max')).toBe(true);
        expect(parseClaudeModelMode('claude-opus-5[1m]-max')).toEqual({
            family: 'claude-opus-5[1m]',
            effort: 'max',
        });
    });

    it('replaces Opus 5.5 and Sonnet 5 with Claude Opus 5.6 and Sonnet 5.6 in the pickers', () => {
        // 顺序: Fable 5.2 x2、Opus 5.6 x2、Sonnet 5.6 x2。
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(option => option.value).slice(3, 7)).toEqual([
            'claude-opus-5-6',
            'claude-opus-5-6[1m]',
            'claude-sonnet-5-6',
            'claude-sonnet-5-6[1m]',
        ]);
        expect(CLAUDE_MODEL_OPTIONS.map(option => option.value).slice(3, 7)).toEqual([
            'claude-opus-5-6[1m]',
            'claude-opus-5-6',
            'claude-sonnet-5-6[1m]',
            'claude-sonnet-5-6',
        ]);
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.find(o => o.value === 'claude-opus-5-6')?.label).toBe('Claude Opus 5.6');
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.find(o => o.value === 'claude-sonnet-5-6')?.label).toBe('Claude Sonnet 5.6');
        for (const family of ['claude-opus-5-6', 'claude-sonnet-5-6'] as const) {
            expect(getClaudeReasoningOptions(family)).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
            expect(isModelModeForAgent('claude', `${family}[1m]-max`)).toBe(true);
            expect(parseClaudeModelMode(`${family}[1m]-xhigh`)).toEqual({ family: `${family}[1m]`, effort: 'xhigh' });
            expect(buildClaudeModelMode(family, 'max')).toBe(`${family}-max`);
            expect(resolveModelSelectionForFlavor('claude', `${family}-medium`)).toEqual({ model: family, reasoningEffort: 'medium' });
            expect(getMaxContextSize(`${family}[1m]-high`, 'claude')).toBe(1_000_000);
        }
        expect(formatModelDisplay('claude-opus-5-6', 'max')).toBe('Claude Opus 5.6 (Max)');
        expect(formatModelDisplay('claude-sonnet-5-6', 'high')).toBe('Claude Sonnet 5.6 (High)');
    });

    it('runs Claude sessions still on Opus 5.5 or Sonnet 5 as 5.6, with the same context size and effort', () => {
        const successors = {
            'claude-opus-5-5': 'claude-opus-5-6',
            'claude-opus-5-5[1m]': 'claude-opus-5-6[1m]',
            'claude-sonnet-5': 'claude-sonnet-5-6',
            'claude-sonnet-5[1m]': 'claude-sonnet-5-6[1m]',
        } as const;
        for (const [from, to] of Object.entries(successors)) {
            expect(currentClaudeModelMode(from)).toBe(to);
            expect(resolveModelSelectionForFlavor('claude', from)).toEqual({ model: to, reasoningEffort: null });
            for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
                expect(currentClaudeModelMode(`${from}-${effort}`)).toBe(`${to}-${effort}`);
                expect(resolveModelSelectionForFlavor('claude', `${from}-${effort}`)).toEqual({ model: to, reasoningEffort: effort });
            }
            // 接替的型号必须在选择器里, 否则按钮和单选列表都对不上。
            expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(o => o.value)).toContain(to);
        }

        // 其他型号、CLI 默认、自定义型号原样返回。
        for (const mode of ['claude-opus-5-6[1m]-max', 'claude-fable-5-2-high', 'claude-opus-5[1m]-max', 'claude-sonnet-4-6-low', MODEL_MODE_DEFAULT, 'my-custom-model']) {
            expect(currentClaudeModelMode(mode)).toBe(mode);
        }

        // Cursor 有同名型号, 不能跟着换(Cursor 那边没有 5.6)。
        expect(resolveModelSelectionForFlavor('cursor', 'claude-opus-5-5-high').model).toBe('claude-opus-5-5-high');
        expect(resolveModelSelectionForFlavor('cursor', 'claude-sonnet-5-high').model).toBe('claude-sonnet-5-high');
    });

    it('supports Claude Sonnet 5 and keeps Opus 4.8 modes valid after dropping it from the pickers', () => {
        // Sonnet 5 已被 Sonnet 5.6 从选择器里替换, mode 仍然有效。
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(o => o.value)).not.toContain('claude-sonnet-5');
        expect(CLAUDE_MODEL_OPTIONS.map(o => o.value)).not.toContain('claude-sonnet-5[1m]');
        // 官方 effort 文档确认 Sonnet 5 五档全支持(含 max 与 xhigh)。
        expect(getClaudeReasoningOptions('claude-sonnet-5')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(isModelModeForAgent('claude', 'claude-sonnet-5[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-sonnet-5[1m]-xhigh')).toEqual({
            family: 'claude-sonnet-5[1m]',
            effort: 'xhigh',
        });
        expect(buildClaudeModelMode('claude-sonnet-5', 'max')).toBe('claude-sonnet-5-max');
        expect(getMaxContextSize('claude-sonnet-5[1m]-high', 'claude')).toBe(1_000_000);
        expect(formatModelDisplay('claude-sonnet-5', 'high')).toBe('Claude Sonnet 5 (High)');

        // Opus 4.8 只从两个 picker 列表移除, 已固定该模型的会话仍然可用。
        expect(CLAUDE_MODEL_FAMILY_OPTIONS.map(o => o.value)).not.toContain('claude-opus-4-8');
        expect(CLAUDE_MODEL_OPTIONS.map(o => o.value)).not.toContain('claude-opus-4-8[1m]');
        expect(isModelMode('claude-opus-4-8[1m]-max')).toBe(true);
        expect(parseClaudeModelMode('claude-opus-4-8-xhigh')).toEqual({
            family: 'claude-opus-4-8',
            effort: 'xhigh',
        });

        // 'claude-sonnet-5-high' 同时是 Cursor 的一个模型 id, 两边按 flavor 各自解析, 互不干扰。
        expect(isModelModeForAgent('cursor', 'claude-sonnet-5-high')).toBe(true);
        expect(resolveModelSelectionForFlavor('cursor', 'claude-sonnet-5-high')).toEqual({
            model: 'claude-sonnet-5-high',
            reasoningEffort: null,
        });
    });

    it('supports GPT-6.1 Sol and keeps GPT-5.6 Sol modes valid after dropping it from the pickers', () => {
        // 6.1 Sol 接替 5.6 Sol 的位置, 排在 Astra 之后。
        expect(CODEX_MODEL_FAMILY_OPTIONS[2].value).toBe('gpt-6.1-sol');
        expect(CODEX_MODEL_FAMILY_OPTIONS[2].label).toBe('GPT-6.1 Sol');
        // 官方文档: low / medium(默认) / high / xhigh / max 五档, 不支持 none 与 minimal。
        expect(getCodexReasoningOptions('gpt-6.1-sol')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(buildCodexModelMode('gpt-6.1-sol', 'max')).toBe('gpt-6.1-sol-max');
        expect(isModelModeForAgent('codex', 'gpt-6.1-sol-max')).toBe(true);
        expect(parseCodexModelMode('gpt-6.1-sol-xhigh')).toEqual({ family: 'gpt-6.1-sol', effort: 'xhigh' });
        expect(resolveModelSelectionForFlavor('codex', 'gpt-6.1-sol-medium')).toEqual({
            model: 'gpt-6.1-sol',
            reasoningEffort: 'medium',
        });
        expect(getMaxContextSize('gpt-6.1-sol-high', 'codex')).toBe(1_050_000);
        expect(formatModelDisplay('gpt-6.1-sol', 'max')).toBe('GPT-6.1 Sol (Max)');

        // 5.6 Sol 只从两个 picker 列表移除, 已固定该模型的会话仍然可用。
        expect(CODEX_MODEL_FAMILY_OPTIONS.map(o => o.value)).not.toContain('gpt-5.6-sol');
        expect(CODEX_MODEL_OPTIONS.map(o => o.value)).not.toContain('gpt-5.6-sol-high');
        expect(isModelModeForAgent('codex', 'gpt-5.6-sol-max')).toBe(true);
        expect(buildCodexModelMode('gpt-5.6-sol', 'max')).toBe('gpt-5.6-sol-max');
    });

    it('supports GPT-6.1 Terra and GPT-6 Luna and keeps the 5.6 Terra and Luna modes valid after dropping them from the pickers', () => {
        // 6.1 Terra(10-26 发布)与 6 Luna 接替 5.6 Terra / Luna 的位置。
        const familyValues = CODEX_MODEL_FAMILY_OPTIONS.map(o => o.value);
        expect(CODEX_MODEL_FAMILY_OPTIONS[3]).toMatchObject({ value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' });
        expect(CODEX_MODEL_FAMILY_OPTIONS[4]).toMatchObject({ value: 'gpt-6-luna', label: 'GPT-6 Luna' });
        // Codex 0.166 的模型目录: 两者都到 max(Terra 另有 ultra, Happy 尚未提供)。
        for (const family of ['gpt-6.1-terra', 'gpt-6-luna'] as const) {
            expect(getCodexReasoningOptions(family)).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
            expect(buildCodexModelMode(family, 'max')).toBe(`${family}-max`);
            expect(isModelModeForAgent('codex', `${family}-max`)).toBe(true);
            expect(parseCodexModelMode(`${family}-low`)).toEqual({ family, effort: 'low' });
        }
        expect(resolveModelSelectionForFlavor('codex', 'gpt-6.1-terra-high')).toEqual({
            model: 'gpt-6.1-terra',
            reasoningEffort: 'high',
        });
        expect(resolveModelSelectionForFlavor('codex', 'gpt-6-luna-medium')).toEqual({
            model: 'gpt-6-luna',
            reasoningEffort: 'medium',
        });
        expect(getMaxContextSize('gpt-6.1-terra-high', 'codex')).toBe(500_000);
        expect(getMaxContextSize('gpt-6-luna-high', 'codex')).toBe(272_000);
        expect(formatModelDisplay('gpt-6.1-terra', 'max')).toBe('GPT-6.1 Terra (Max)');
        expect(formatModelDisplay('gpt-6-luna', 'low')).toBe('GPT-6 Luna (Low)');

        // 5.6 Terra / Luna 只从两个 picker 列表移除, 已固定该模型的会话仍然可用, 档位上限不变。
        expect(familyValues).not.toContain('gpt-5.6-terra');
        expect(familyValues).not.toContain('gpt-5.6-luna');
        expect(CODEX_MODEL_OPTIONS.map(o => o.value)).not.toContain('gpt-5.6-terra-high');
        expect(isModelModeForAgent('codex', 'gpt-5.6-terra-xhigh')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.6-luna-low')).toBe(true);
        expect(buildCodexModelMode('gpt-5.6-terra', 'max')).toBe('gpt-5.6-terra-xhigh');
    });

    it('parses codex model mode into family and effort', () => {
        expect(parseCodexModelMode('gpt-5.2-medium')).toEqual({
            family: 'gpt-5.2',
            effort: 'medium',
        });
        expect(parseCodexModelMode('claude-opus-4-6')).toEqual({
            family: MODEL_MODE_DEFAULT,
            effort: 'medium',
        });
    });

    it('builds codex model mode with mini fallback and default', () => {
        expect(buildCodexModelMode('gpt-5.1-codex-mini', 'low')).toBe('gpt-5.1-codex-mini-medium');
        expect(buildCodexModelMode('gpt-5.3-codex', 'xhigh')).toBe('gpt-5.3-codex-xhigh');
        expect(buildCodexModelMode(MODEL_MODE_DEFAULT, 'high')).toBe(MODEL_MODE_DEFAULT);
    });

    it('returns valid reasoning options per codex family', () => {
        expect(getCodexReasoningOptions('gpt-5.1-codex-mini')).toEqual(['high', 'medium']);
        expect(getCodexReasoningOptions('gpt-5.3-codex')).toEqual(['xhigh', 'high', 'medium', 'low']);
        expect(getCodexReasoningOptions(MODEL_MODE_DEFAULT)).toEqual(['high', 'medium', 'low']);
    });

    it('resolves session model selection payload for each flavor', () => {
        expect(resolveModelSelectionForFlavor('codex', 'gpt-5.2-codex-high')).toEqual({
            model: 'gpt-5.2-codex',
            reasoningEffort: 'high',
        });
        expect(resolveModelSelectionForFlavor('claude', 'claude-opus-4-5')).toEqual({
            model: 'claude-opus-4-5',
            reasoningEffort: null,
        });
        expect(resolveModelSelectionForFlavor('gemini', 'gemini-2.5-pro')).toEqual({
            model: 'gemini-2.5-pro',
            reasoningEffort: null,
        });
        expect(resolveModelSelectionForFlavor('codex', MODEL_MODE_DEFAULT)).toEqual({
            model: null,
            reasoningEffort: null,
        });
        expect(resolveModelSelectionForFlavor('codex', 'custom-model-id')).toEqual({
            model: 'custom-model-id',
            reasoningEffort: null,
        });
    });

    it('hides older Codex families from the picker while preserving mode compatibility', () => {
        const values = CODEX_MODEL_FAMILY_OPTIONS.map(option => option.value);
        expect(values).toEqual([MODEL_MODE_DEFAULT, 'gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
        expect(isModelModeForAgent('codex', 'gpt-5.5-high')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.4-high')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.3-codex-xhigh')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.2-high')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.1-codex-mini-high')).toBe(true);
    });

    it('keeps GPT-6 Astra and GPT-5.5 sessions compatible without silently upgrading them', () => {
        expect(CODEX_MODEL_FAMILY_OPTIONS.map(option => option.value)).not.toContain('gpt-6-astra');
        expect(CODEX_MODEL_OPTIONS.map(option => option.value)).not.toContain('gpt-6-astra-high');
        expect(isModelModeForAgent('codex', 'gpt-6-astra-max')).toBe(true);
        expect(parseCodexModelMode('gpt-6-astra-max')).toEqual({ family: 'gpt-6-astra', effort: 'max' });
        expect(buildCodexModelMode('gpt-6-astra', 'max')).toBe('gpt-6-astra-max');
        expect(getCodexReasoningOptions('gpt-6-astra')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(resolveModelSelectionForFlavor('codex', 'gpt-6-astra-xhigh')).toEqual({
            model: 'gpt-6-astra',
            reasoningEffort: 'xhigh',
        });
        expect(getMaxContextSize('gpt-6-astra-high', 'codex')).toBe(1_050_000);
        expect(formatModelDisplay('gpt-6-astra', 'max')).toBe('GPT-6 Astra (Max)');

        // GPT-5.5 只从两个 picker 列表移除，已固定该模型的会话仍然可用。
        const familyValues = CODEX_MODEL_FAMILY_OPTIONS.map(option => option.value);
        expect(familyValues).not.toContain('gpt-5.5');
        expect(CODEX_MODEL_OPTIONS.map(option => option.value)).not.toContain('gpt-5.5-high');
        expect(isModelMode('gpt-5.5-xhigh')).toBe(true);
        expect(parseCodexModelMode('gpt-5.5-xhigh')).toEqual({ family: 'gpt-5.5', effort: 'xhigh' });
    });

    it('offers only GPT-6.3 Astra as the new Astra picker entry', () => {
        expect(CODEX_MODEL_FAMILY_OPTIONS[1]).toMatchObject({
            value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', shortLabel: 'Astra',
        });
        expect(CODEX_MODEL_OPTIONS.filter(option => option.value.includes('astra')).map(option => option.value)).toEqual([
            'gpt-6.3-astra-low', 'gpt-6.3-astra-medium', 'gpt-6.3-astra-high',
            'gpt-6.3-astra-xhigh', 'gpt-6.3-astra-max',
        ]);
        expect(getCodexReasoningOptions('gpt-6.3-astra')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
    });

    it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)('passes GPT-6.3 Astra %s to Codex without the composite suffix', (effort) => {
        const mode = buildCodexModelMode('gpt-6.3-astra', effort);
        expect(mode).toBe(`gpt-6.3-astra-${effort}`);
        expect(isModelMode(mode)).toBe(true);
        expect(isModelModeForAgent('codex', mode)).toBe(true);
        expect(isModelModeForAgent('claude', mode)).toBe(false);
        expect(CODEX_MODEL_MODES).toContain(mode);
        expect(parseCodexModelMode(mode)).toEqual({ family: 'gpt-6.3-astra', effort });
        expect(resolveModelSelectionForFlavor('codex', mode)).toEqual({ model: 'gpt-6.3-astra', reasoningEffort: effort });
        expect(resolveLocalModelDisplay(mode)).toEqual({ model: 'gpt-6.3-astra', reasoningEffort: effort });
        expect(getMaxContextSize(mode, 'codex')).toBe(272_000);
    });

    it('labels GPT-6.3 Astra and uses its Codex default context, not the API maximum', () => {
        expect(formatModelDisplay('gpt-6.3-astra', 'max')).toBe('GPT-6.3 Astra (Max)');
        expect(resolveModelSelectionForFlavor('codex', 'gpt-6.3-astra')).toEqual({ model: 'gpt-6.3-astra', reasoningEffort: null });
        expect(getMaxContextSize('gpt-6.3-astra', 'codex')).toBe(272_000);
        expect(getMaxContextSize('default', 'codex', 'gpt-6.3-astra')).toBe(272_000);
        expect(getMaxContextSize('default', 'codex', 'gpt-6.3-astra-fast')).toBe(272_000);
    });

    it('supports the gpt-5.6 sol/terra/luna families end to end', () => {
        expect(isModelModeForAgent('codex', 'gpt-5.6-sol-max')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.6-terra-high')).toBe(true);
        expect(isModelModeForAgent('codex', 'gpt-5.6-luna-medium')).toBe(true);
        expect(parseCodexModelMode('gpt-5.6-sol-max')).toEqual({ family: 'gpt-5.6-sol', effort: 'max' });
        expect(parseCodexModelMode('gpt-5.6-terra-high')).toEqual({ family: 'gpt-5.6-terra', effort: 'high' });
        expect(buildCodexModelMode('gpt-5.6-sol', 'max')).toBe('gpt-5.6-sol-max');
        expect(resolveModelSelectionForFlavor('codex', 'gpt-5.6-luna-medium')).toEqual({
            model: 'gpt-5.6-luna',
            reasoningEffort: 'medium',
        });
    });

    it('restricts the max reasoning effort to Sol', () => {
        expect(getCodexReasoningOptions('gpt-5.6-sol')).toEqual(['max', 'xhigh', 'high', 'medium', 'low']);
        expect(getCodexReasoningOptions('gpt-5.6-terra')).toEqual(['xhigh', 'high', 'medium', 'low']);
        expect(getCodexReasoningOptions('gpt-5.6-luna')).toEqual(['xhigh', 'high', 'medium', 'low']);
        expect(buildCodexModelMode('gpt-5.6-terra', 'max')).toBe('gpt-5.6-terra-xhigh');
    });

    it('keeps codex model list in catalog shape', () => {
        expect(CODEX_MODEL_MODES[0]).toBe(MODEL_MODE_DEFAULT);
        expect(CODEX_MODEL_MODES).toContain('gpt-5.1-codex-mini-high');
    });

    it('resolves context windows for claude composite and fast model modes', () => {
        expect(getMaxContextSize('claude-opus-4-6-high', 'claude')).toBe(200_000);
        expect(getMaxContextSize('claude-opus-4-6-fast', 'claude')).toBe(200_000);
        expect(getMaxContextSize('claude-opus-4-6', 'claude')).toBe(200_000);
        // 1M context variants
        expect(getMaxContextSize('claude-opus-4-6[1m]', 'claude')).toBe(1_000_000);
        expect(getMaxContextSize('claude-opus-4-6[1m]-high', 'claude')).toBe(1_000_000);
        expect(getMaxContextSize('claude-sonnet-4-6[1m]', 'claude')).toBe(1_000_000);
    });

    it('resolves context window from actualModel when modelMode is default', () => {
        // Exact match
        expect(getMaxContextSize('default', 'claude', 'claude-sonnet-4-6')).toBe(200_000);
        // SDK date-stamped model ID (prefix match)
        expect(getMaxContextSize('default', 'claude', 'claude-opus-4-20250514')).toBe(200_000);
        expect(getMaxContextSize('default', 'claude', 'claude-sonnet-4-1-20250805')).toBe(200_000);
        // -fast suffix
        expect(getMaxContextSize('default', 'claude', 'claude-sonnet-4-6-fast')).toBe(200_000);
        // Codex actual model
        expect(getMaxContextSize('default', 'codex', 'gpt-5.2-codex')).toBe(258_400);
        // Gemini actual model
        expect(getMaxContextSize('default', 'gemini', 'gemini-2.5-pro')).toBe(1_000_000);
        // Unknown model falls back to agent default
        expect(getMaxContextSize('default', 'claude', 'some-unknown-model')).toBe(200_000);
        // No actualModel falls back to agent default
        expect(getMaxContextSize('default', 'claude')).toBe(200_000);
        expect(getMaxContextSize('default', 'gemini')).toBe(1_000_000);
    });
});

describe('cursor flavor', () => {
    it('accepts only its own curated modes', () => {
        expect(isModelModeForAgent('cursor', 'composer-2.5')).toBe(true);
        expect(isModelModeForAgent('cursor', 'auto')).toBe(true);
        expect(isModelModeForAgent('cursor', 'gpt-5.6-sol-high')).toBe(true);
        // A valid Claude Code mode is not a valid Cursor mode.
        expect(isModelModeForAgent('cursor', 'claude-opus-5[1m]-max')).toBe(false);
        expect(isModelModeForAgent('cursor', 'not-a-model')).toBe(false);
    });

    it('offers the curated list, not all of Cursor\'s ids', () => {
        expect(getValidModelModesForAgent('cursor')).toBe(CURSOR_MODEL_MODES);
        expect(CURSOR_MODEL_MODES.length).toBeLessThan(20);
        // Every picker option must be a mode the validator accepts.
        for (const option of CURSOR_MODEL_OPTIONS) {
            expect(isModelModeForAgent('cursor', option.value)).toBe(true);
        }
    });

    it('offers the newest rung of each vendor and no Sonnet', () => {
        expect(CURSOR_MODEL_OPTIONS.map(o => o.value)).toEqual([
            'default',
            'auto',
            'composer-2.5',
            'composer-2.5-fast',
            'claude-fable-5-2-high',
            'claude-opus-5-5-high',
            'gpt-5.6-sol-high',
            'grok-4.7-high',
            'gemini-4-carbon-high',
            'gemini-4-hydrogen-high',
        ]);
    });

    it('runs a session pinned to a replaced id on its successor', () => {
        expect(currentCursorModelMode('claude-opus-5-thinking-high')).toBe('claude-opus-5-5-high');
        expect(currentCursorModelMode('cursor-grok-4.6-high')).toBe('grok-4.7-high');
        // Cursor refuses this id by now: sending it on would fail the turn.
        expect(resolveModelSelectionForFlavor('cursor', 'gemini-3.7-flash-high')).toEqual({
            model: 'gemini-4-hydrogen-high',
            reasoningEffort: null,
        });
        expect(currentCursorModelMode('gemini-3.8-flash-high')).toBe('gemini-4-hydrogen-high');
        // Still valid, so a stored session mode is not thrown away on the way in.
        for (const retired of ['claude-opus-5-thinking-high', 'cursor-grok-4.6-high', 'gemini-3.8-flash-high', 'gemini-3.7-flash-high', 'claude-sonnet-5-high']) {
            expect(isModelModeForAgent('cursor', retired)).toBe(true);
        }
        // Dropped from the picker without a successor: it stays what it was.
        expect(currentCursorModelMode('claude-sonnet-5-high')).toBe('claude-sonnet-5-high');
        expect(currentCursorModelMode('grok-4.7-high')).toBe('grok-4.7-high');
        expect(currentCursorModelMode('default')).toBe('default');
        // An id typed by hand (`happy cursor --model …`) is not Happy's to rewrite.
        expect(currentCursorModelMode('kimi-k3-high')).toBe('kimi-k3-high');
    });

    it('passes the id straight through, since Cursor ids already carry effort', () => {
        expect(resolveModelSelectionForFlavor('cursor', 'composer-2.5')).toEqual({
            model: 'composer-2.5',
            reasoningEffort: null,
        });
        expect(resolveModelSelectionForFlavor('cursor', 'claude-opus-5-5-high')).toEqual({
            model: 'claude-opus-5-5-high',
            reasoningEffort: null,
        });
        expect(resolveModelSelectionForFlavor('cursor', 'default')).toEqual({
            model: null,
            reasoningEffort: null,
        });
    });

    it('uses the conservative context floor, since the routed model is unknown', () => {
        expect(getMaxContextSize('default', 'cursor')).toBe(200_000);
        expect(getMaxContextSize('auto', 'cursor')).toBe(200_000);
    });
});
