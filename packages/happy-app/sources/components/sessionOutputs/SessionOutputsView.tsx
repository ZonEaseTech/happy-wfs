import * as React from 'react';
import { ActivityIndicator, Linking, Platform, Modal as RNModal, Pressable, ScrollView, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { VaultChip } from '@/components/VaultSections';
import { Typography } from '@/constants/Typography';
import { layout } from '@/components/layout';
import { buildSessionFileHref } from '@/components/markdown/markdownLinkUtils';
import { openToolInPanel } from '@/components/tools/previewHtmlStore';
import { requestChatJump } from '@/components/chatJumpStore';
import { useSessionOutputTitles } from '@/hooks/useSessionOutputTitles';
import { useSessionOutputs } from '@/hooks/useSessionOutputs';
import { storage, useLocalSettingMutable, useSession } from '@/sync/storage';
import { sync } from '@/sync/sync';
import type { Message } from '@/sync/typesMessage';
import { t } from '@/text';
import { Modal } from '@/modal';
import { ActionMenuModal } from '@/components/ActionMenuModal';
import type { ActionMenuItem } from '@/components/ActionMenu';
import { showCopiedToast } from '@/components/Toast';
import { saveSessionOutputOverride } from '@/sync/sessionOutputOverrides';
import type { SessionOutput, SessionOutputKind } from './collectSessionOutputs';

type Filter = 'all' | SessionOutputKind;

function displayLocation(output: SessionOutput, cwd: string | null): string {
    if (output.url) {
        try {
            const url = new URL(output.url);
            return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
        } catch {
            return output.url;
        }
    }
    if (output.filePath) {
        if (cwd && output.filePath.startsWith(`${cwd.replace(/\/+$/, '')}/`)) {
            return output.filePath.slice(cwd.replace(/\/+$/, '').length + 1);
        }
        return output.filePath;
    }
    return 'preview_html';
}

function fallbackTitle(output: SessionOutput): string {
    if (output.filePath) return output.filePath.split('/').pop() || output.filePath;
    if (output.url) {
        try {
            const url = new URL(output.url);
            const last = url.pathname.split('/').filter(Boolean).pop();
            return last ? decodeURIComponent(last) : url.host;
        } catch {
            return output.url;
        }
    }
    return 'preview';
}

/**
 * Loads older chat pages until the message with `seq` is in the chat, so an
 * entry found by the history scan can be jumped to or reopened.
 */
async function ensureSeqLoaded(sessionId: string, seq: number): Promise<Message[]> {
    for (let attempt = 0; attempt < 200; attempt++) {
        const state = storage.getState().sessionMessages[sessionId];
        if (!state) return [];
        const oldest = state.messages.reduce((min, m) => (typeof m.seq === 'number' ? Math.min(min, m.seq) : min), Infinity);
        if (oldest <= seq || !state.hasMore) return state.messages;
        if (!await sync.fetchOlderMessages(sessionId, 500)) return state.messages;
    }
    return storage.getState().sessionMessages[sessionId]?.messages ?? [];
}

function formatTime(at: number): string {
    const date = new Date(at);
    const now = new Date();
    const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    if (date.toDateString() === now.toDateString()) return hm;
    return `${date.getMonth() + 1}/${date.getDate()} ${hm}`;
}

/**
 * Everything the session produced — preview pages, report files, other
 * links — newest first, with real titles. Shown in the desktop right panel
 * and as its own page on phones.
 */
export const SessionOutputsView = React.memo(function SessionOutputsView(props: { sessionId: string; embedded?: boolean }) {
    const { sessionId, embedded } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const session = useSession(sessionId);
    const { outputs: collected, ready, scanning } = useSessionOutputs(sessionId);
    const cwd = session?.metadata?.path ?? null;
    const machineId = session?.metadata?.machineId ?? null;
    // Renames and removals the user made (synced in session metadata).
    // `pending` shows a change right away while the save is in flight, so a
    // slow round trip doesn't look like the rename didn't take.
    const [pending, setPending] = React.useState<Record<string, { title?: string; hidden?: boolean }>>({});
    const saved = session?.metadata?.outputOverrides;
    const overrides = React.useMemo(() => {
        const merged: Record<string, { title?: string; hidden?: boolean }> = { ...saved };
        for (const [key, change] of Object.entries(pending)) merged[key] = { ...merged[key], ...change };
        return merged;
    }, [saved, pending]);
    const outputs = React.useMemo(
        () => collected.filter((output) => !overrides?.[output.key]?.hidden),
        [collected, overrides],
    );
    const titles = useSessionOutputTitles(machineId, outputs);
    const titleOf = React.useCallback((output: SessionOutput) => (
        overrides?.[output.key]?.title ?? output.label ?? titles.get(output.key) ?? fallbackTitle(output)
    ), [overrides, titles]);
    // The last tab picked is kept on this device and reused next time. Before
    // any pick, open on Prototypes — the thing usually looked for — unless
    // the session has none yet.
    const [chosenFilter, setFilter] = useLocalSettingMutable('sessionOutputsFilter');

    const counts = React.useMemo(() => ({
        all: outputs.length,
        prototype: outputs.filter((o) => o.kind === 'prototype').length,
        file: outputs.filter((o) => o.kind === 'file').length,
        link: outputs.filter((o) => o.kind === 'link').length,
    }), [outputs]);
    // A remembered tab that is empty in this session would open on a blank
    // list, so it falls back to the default here (the setting is kept).
    const filter: Filter = chosenFilter && counts[chosenFilter] > 0
        ? chosenFilter
        : (counts.prototype > 0 ? 'prototype' : 'all');
    const visible = filter === 'all' ? outputs : outputs.filter((o) => o.kind === filter);

    const open = React.useCallback((output: SessionOutput) => {
        if (output.url) {
            void Linking.openURL(output.url);
            return;
        }
        if (output.filePath) {
            router.push(buildSessionFileHref({ sessionId, filePath: output.filePath, machineId: machineId ?? undefined }) as any);
            return;
        }
        // preview_html: the page lives in the tool call, so the chat has to
        // hold that message; entries from the history scan load it first.
        void (async () => {
            let messageId = output.previewMessageId;
            if (!messageId && typeof output.previewSeq === 'number') {
                const target = output.previewSeq;
                const messages = await ensureSeqLoaded(sessionId, target);
                messageId = messages.find((m) => m.kind === 'tool-call' && m.seq === target)?.id;
            }
            if (messageId && !openToolInPanel(messageId)) {
                router.push(`/session/${sessionId}/message/${messageId}` as any);
            }
        })();
    }, [router, sessionId, machineId]);

    const locate = React.useCallback((output: SessionOutput) => {
        if (!embedded) router.back();
        void (async () => {
            // Entries from the history scan may sit far above what the chat
            // has loaded; pull older pages down to them first.
            if (!output.firstMessageId && typeof output.firstSeq === 'number') {
                await ensureSeqLoaded(sessionId, output.firstSeq);
            }
            // On phones, let the chat screen come back into view first.
            setTimeout(() => requestChatJump({ sessionId, messageId: output.firstMessageId, seq: output.firstSeq }), embedded ? 0 : 350);
        })();
    }, [embedded, router, sessionId]);

    // Right-click (web) / long-press menu for one row.
    const [menu, setMenu] = React.useState<{ output: SessionOutput; x?: number; y?: number } | null>(null);
    const closeMenu = React.useCallback(() => setMenu(null), []);
    const save = React.useCallback(async (output: SessionOutput, change: { title?: string; hidden?: boolean }) => {
        setPending((prev) => ({ ...prev, [output.key]: change }));
        try {
            await saveSessionOutputOverride(sessionId, output.key, change);
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : String(error));
        }
        setPending((prev) => {
            if (prev[output.key] !== change) return prev;
            const { [output.key]: _done, ...rest } = prev;
            return rest;
        });
    }, [sessionId]);
    const rename = React.useCallback(async (output: SessionOutput) => {
        const value = await Modal.prompt(t('common.rename'), t('sessionOutputs.renameHint'), {
            defaultValue: titleOf(output),
            confirmText: t('common.save'),
            cancelText: t('common.cancel'),
        });
        if (value === null) return;
        await save(output, { title: value.trim() || undefined });
    }, [save, titleOf]);
    const remove = React.useCallback(async (output: SessionOutput) => {
        const confirmed = await Modal.confirm(t('sessionOutputs.removeTitle'), t('sessionOutputs.removeMessage', { title: titleOf(output) }), {
            confirmText: t('sessionOutputs.remove'),
            destructive: true,
        });
        if (confirmed) await save(output, { hidden: true });
    }, [save, titleOf]);
    const menuItems = React.useMemo<ActionMenuItem[]>(() => {
        if (!menu) return [];
        const { output } = menu;
        const target = output.url ?? output.filePath;
        const items: ActionMenuItem[] = [
            { label: t('sessionOutputs.open'), onPress: () => { closeMenu(); open(output); } },
            { label: t('sessionOutputs.locate'), onPress: () => { closeMenu(); locate(output); } },
        ];
        if (target) {
            items.push({
                label: output.url ? t('sessionOutputs.copyLink') : t('sessionOutputs.copyPath'),
                onPress: () => { closeMenu(); void Clipboard.setStringAsync(target).then(showCopiedToast); },
            });
        }
        items.push(
            { label: t('common.rename'), onPress: () => { closeMenu(); void rename(output); } },
            { label: t('sessionOutputs.remove'), destructive: true, onPress: () => { closeMenu(); void remove(output); } },
        );
        return items;
    }, [menu, closeMenu, open, locate, rename, remove]);

    const filters: Array<{ key: Filter; label: string }> = [
        { key: 'all', label: `${t('sessionOutputs.all')} ${counts.all}` },
        { key: 'prototype', label: `${t('sessionOutputs.prototypes')} ${counts.prototype}` },
        { key: 'file', label: `${t('sessionOutputs.files')} ${counts.file}` },
        { key: 'link', label: `${t('sessionOutputs.links')} ${counts.link}` },
    ];

    return (
        <ScrollView style={styles.scroll} contentContainerStyle={!embedded ? styles.pageContent : undefined}>
            <View style={styles.filters}>
                {filters.map((item) => (
                    <VaultChip key={item.key} label={item.label} selected={filter === item.key} onPress={() => setFilter(item.key)} />
                ))}
            </View>

            {visible.map((output) => {
                const title = titleOf(output);
                const badge = output.count >= 2
                    ? (output.kind === 'file' ? t('sessionOutputs.edits', { count: output.count }) : t('sessionOutputs.versions', { count: output.count }))
                    : null;
                return (
                    <Pressable
                        key={output.key}
                        onPress={() => open(output)}
                        onLongPress={() => setMenu({ output })}
                        // @ts-expect-error web-only DOM prop forwarded by RN-web
                        onContextMenu={(e: any) => {
                            e?.preventDefault?.();
                            setMenu({ output, x: e?.clientX, y: e?.clientY });
                        }}
                        style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.colors.surfacePressed }]}
                        accessibilityRole="link"
                    >
                        <View style={[styles.kind, output.kind === 'prototype' ? styles.kindPrototype : output.kind === 'file' ? styles.kindFile : styles.kindLink]}>
                            <Ionicons
                                name={output.kind === 'prototype' ? 'browsers-outline' : output.kind === 'file' ? 'document-text-outline' : 'link-outline'}
                                size={16}
                                color={output.kind === 'prototype' ? '#92400E' : output.kind === 'file' ? '#3730A3' : '#475569'}
                            />
                        </View>
                        <View style={styles.main}>
                            <Text style={styles.title} numberOfLines={1}>{title}</Text>
                            <Text style={styles.location} numberOfLines={1}>{displayLocation(output, cwd)}</Text>
                        </View>
                        <View style={styles.meta}>
                            <Text style={styles.time}>
                                {badge ? <Text style={styles.badge}>{badge}  </Text> : null}
                                {formatTime(output.lastAt)}
                            </Text>
                            <Pressable onPress={() => locate(output)} hitSlop={8} accessibilityRole="button">
                                <Text style={styles.locate}>{t('sessionOutputs.locate')} ›</Text>
                            </Pressable>
                        </View>
                    </Pressable>
                );
            })}

            <ActionMenuModal
                visible={!!menu && !(Platform.OS === 'web' && typeof menu.x === 'number')}
                items={menuItems}
                onClose={closeMenu}
            />
            {menu && Platform.OS === 'web' && typeof menu.x === 'number' && typeof menu.y === 'number' ? (
                <RNModal transparent visible animationType="none" onRequestClose={closeMenu}>
                    <Pressable
                        onPress={closeMenu}
                        // @ts-expect-error web-only DOM prop forwarded by RN-web
                        onContextMenu={(e: any) => { e?.preventDefault?.(); closeMenu(); }}
                        style={{ flex: 1 }}
                    >
                        <View
                            onStartShouldSetResponder={() => true}
                            style={[styles.popover, {
                                left: Math.min(menu.x + 2, window.innerWidth - 200),
                                top: Math.min(menu.y + 2, window.innerHeight - 40 * menuItems.length - 16),
                            }]}
                        >
                            {menuItems.map((item) => (
                                <Pressable
                                    key={item.label}
                                    onPress={item.onPress}
                                    style={({ pressed, hovered }: any) => [styles.popoverItem, (hovered || pressed) && { backgroundColor: theme.colors.surfacePressed }]}
                                >
                                    <Text style={[styles.popoverText, item.destructive && { color: theme.colors.textDestructive }]}>{item.label}</Text>
                                </Pressable>
                            ))}
                        </View>
                    </Pressable>
                </RNModal>
            ) : null}

            {!ready || scanning ? (
                <View style={styles.footer}>
                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                    <Text style={styles.footerText}>{t('sessionOutputs.loadingOlder')}</Text>
                </View>
            ) : visible.length === 0 ? (
                <View style={styles.footer}>
                    <Text style={styles.footerText}>{t('sessionOutputs.empty')}</Text>
                </View>
            ) : null}
        </ScrollView>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    scroll: {
        flex: 1,
        backgroundColor: theme.colors.surface,
    },
    pageContent: {
        width: '100%',
        maxWidth: layout.maxWidth,
        alignSelf: 'center',
    },
    filters: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: 6,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.divider,
    },
    kind: {
        width: 30,
        height: 30,
        borderRadius: 7,
        alignItems: 'center',
        justifyContent: 'center',
    },
    kindPrototype: { backgroundColor: '#FEF3C7' },
    kindFile: { backgroundColor: '#E0E7FF' },
    kindLink: { backgroundColor: '#F1F5F9' },
    main: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        fontSize: 14,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    location: {
        fontSize: 12,
        marginTop: 2,
        color: theme.colors.textSecondary,
        ...Typography.mono(),
    },
    meta: {
        alignItems: 'flex-end',
        gap: 2,
    },
    time: {
        fontSize: 12,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    badge: {
        fontSize: 11,
        color: '#15803D',
        ...Typography.default('semiBold'),
    },
    locate: {
        fontSize: 12,
        color: theme.colors.textLink,
        ...Typography.default(),
    },
    popover: {
        position: 'absolute',
        minWidth: 180,
        backgroundColor: theme.colors.surface,
        borderRadius: 8,
        paddingVertical: 4,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.18,
        shadowRadius: 12,
        elevation: 12,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
    },
    popoverItem: {
        paddingHorizontal: 14,
        paddingVertical: 9,
    },
    popoverText: {
        fontSize: 13,
        color: theme.colors.text,
        ...Typography.default(),
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 20,
    },
    footerText: {
        fontSize: 13,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
}));
