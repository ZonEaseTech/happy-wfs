import * as React from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, View } from 'react-native';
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
import { useLoadAllSessionMessages } from '@/hooks/useLoadAllSessionMessages';
import { useSession, useSessionMessages } from '@/sync/storage';
import { t } from '@/text';
import { collectSessionOutputs, type SessionOutput, type SessionOutputKind } from './collectSessionOutputs';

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
    const { messages } = useSessionMessages(sessionId);
    const loadingOlder = useLoadAllSessionMessages(sessionId);
    const cwd = session?.metadata?.path ?? null;
    const machineId = session?.metadata?.machineId ?? null;
    const outputs = React.useMemo(
        () => collectSessionOutputs(messages, { cwd, homeDir: session?.metadata?.homeDir ?? null }),
        [messages, cwd, session?.metadata?.homeDir],
    );
    const titles = useSessionOutputTitles(machineId, outputs);
    const [filter, setFilter] = React.useState<Filter>('all');

    const counts = React.useMemo(() => ({
        all: outputs.length,
        prototype: outputs.filter((o) => o.kind === 'prototype').length,
        file: outputs.filter((o) => o.kind === 'file').length,
        link: outputs.filter((o) => o.kind === 'link').length,
    }), [outputs]);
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
        if (output.toolMessageId && !openToolInPanel(output.toolMessageId)) {
            router.push(`/session/${sessionId}/message/${output.toolMessageId}` as any);
        }
    }, [router, sessionId, machineId]);

    const locate = React.useCallback((output: SessionOutput) => {
        if (embedded) {
            requestChatJump(sessionId, output.firstMessageId);
            return;
        }
        router.back();
        // Let the chat screen come back into view before scrolling it.
        setTimeout(() => requestChatJump(sessionId, output.firstMessageId), 350);
    }, [embedded, router, sessionId]);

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
                const title = output.label ?? titles.get(output.key) ?? fallbackTitle(output);
                const badge = output.count >= 2
                    ? (output.kind === 'file' ? t('sessionOutputs.edits', { count: output.count }) : t('sessionOutputs.versions', { count: output.count }))
                    : null;
                return (
                    <Pressable
                        key={output.key}
                        onPress={() => open(output)}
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

            {loadingOlder ? (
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
