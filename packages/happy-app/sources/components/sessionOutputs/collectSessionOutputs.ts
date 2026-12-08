/**
 * Collects what a session produced — preview pages, report files and other
 * links — from its messages, for the "session outputs" panel.
 *
 * Only the agent's side counts: links in agent replies, documents it wrote or
 * edited, and preview_html pages. Files written through shell commands are
 * invisible here unless the agent also names the path in a reply.
 */
import type { Message } from '@/sync/typesMessage';
import { joinPosixPath } from '@/components/markdown/markdownLinkUtils';

export type SessionOutputKind = 'prototype' | 'file' | 'link';

export type SessionOutput = {
    key: string;
    kind: SessionOutputKind;
    /** Latest full URL (prototype / link). */
    url?: string;
    /** Absolute path (file). */
    filePath?: string;
    /** preview_html tool message to reopen (prototype without URL). */
    toolMessageId?: string;
    /** Title known from the conversation itself: markdown link text or preview_html title. */
    label: string | null;
    /** Top-level message where it first showed up — the "locate" target. */
    firstMessageId: string;
    firstAt: number;
    lastAt: number;
    /** Distinct URL versions (prototype / link) or write/edit calls (file). */
    count: number;
};

export const DOCUMENT_EXTENSIONS = ['md', 'markdown', 'html', 'htm', 'pdf', 'docx', 'xlsx', 'csv', 'pptx'];

const DOC_EXT = DOCUMENT_EXTENSIONS.join('|');
const MARKDOWN_LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]{}"'`，。；！？、」』）》]+/gi;
const FILE_PATH = new RegExp(
    `(?:file:\\/\\/)?(?:~\\/|\\/|\\.{1,2}\\/|[^\\s\`"'<>()[\\]{}/:，。；：！？、「」『』（）《》]+\\/)[^\\s\`"'<>()[\\]{}:，。；：！？、「」『』（）《》]*?\\.(?:${DOC_EXT})(?![A-Za-z0-9])`,
    'gi',
);
const FENCED_CODE = /```[\s\S]*?```/g;
const TRAILING_PUNCTUATION = /[.,;:!?'"*_~>]+$/;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'edit', 'write_file', 'replace']);
const PREVIEW_TOOLS = new Set(['mcp__happy__preview_html', 'mcp:happy:preview_html']);

export function isDocumentPath(path: string): boolean {
    const match = /\.([A-Za-z0-9]+)$/.exec(path);
    return !!match && DOCUMENT_EXTENSIONS.includes(match[1].toLowerCase());
}

/** Preview servers (Coder port forwarding, localhost, explicit port) and .html pages count as prototypes. */
export function isPrototypeUrl(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    if (/^\d{2,5}--/.test(host)) return true;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return true;
    if (url.port) return true;
    return /\.html?$/i.test(url.pathname);
}

/** Same page regardless of query / hash, so `?v=1`, `?v=2` collapse into one entry. */
export function urlKey(url: URL): string {
    const path = url.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '') || '/';
    return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

export function decodeHtmlEntities(text: string): string {
    return text
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&mdash;/g, '—')
        .replace(/&ndash;/g, '–')
        .replace(/&amp;/g, '&');
}

function parseUrl(raw: string): URL | null {
    try {
        const url = new URL(raw.replace(TRAILING_PUNCTUATION, ''));
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch {
        return null;
    }
}

function resolvePath(raw: string, cwd: string | null, homeDir: string | null): string | null {
    let path = raw.trim().replace(TRAILING_PUNCTUATION, '');
    if (path.toLowerCase().startsWith('file://')) path = path.slice('file://'.length);
    path = path.replace(/(?:#L\d+(?:C\d+)?|:\d+(?::\d+)?)$/i, '');
    try {
        path = decodeURIComponent(path);
    } catch {
        // keep raw
    }
    if (!isDocumentPath(path)) return null;
    if (path.startsWith('~/')) return homeDir ? joinPosixPath(homeDir, path.slice(2)) : null;
    if (path.startsWith('/')) return joinPosixPath('/', path);
    return cwd ? joinPosixPath(cwd, path) : null;
}

type Collector = {
    outputs: Map<string, SessionOutput & { versions: Set<string> }>;
    cwd: string | null;
    homeDir: string | null;
};

function touch(
    c: Collector,
    entry: Omit<SessionOutput, 'firstMessageId' | 'firstAt' | 'lastAt' | 'count'>,
    at: { messageId: string; createdAt: number },
    version: string | null,
) {
    const existing = c.outputs.get(entry.key);
    if (!existing) {
        c.outputs.set(entry.key, {
            ...entry,
            firstMessageId: at.messageId,
            firstAt: at.createdAt,
            lastAt: at.createdAt,
            count: version ? 1 : 0,
            versions: new Set(version ? [version] : []),
        });
        return;
    }
    existing.lastAt = Math.max(existing.lastAt, at.createdAt);
    if (entry.url) existing.url = entry.url;
    if (entry.toolMessageId) existing.toolMessageId = entry.toolMessageId;
    if (entry.label) existing.label = entry.label;
    if (version && !existing.versions.has(version)) {
        existing.versions.add(version);
        existing.count = existing.versions.size;
    }
}

function addUrl(c: Collector, raw: string, label: string | null, at: { messageId: string; createdAt: number }) {
    const url = parseUrl(raw);
    if (!url) return;
    const href = url.toString();
    touch(c, {
        key: urlKey(url),
        kind: isPrototypeUrl(url) ? 'prototype' : 'link',
        url: href,
        label,
    }, at, href);
}

function addFile(c: Collector, raw: string, label: string | null, at: { messageId: string; createdAt: number }, writeId: string | null) {
    const filePath = resolvePath(raw, c.cwd, c.homeDir);
    if (!filePath) return;
    touch(c, { key: `file:${filePath}`, kind: 'file', filePath, label }, at, writeId);
}

function collectFromText(c: Collector, text: string, at: { messageId: string; createdAt: number }) {
    let rest = text.replace(FENCED_CODE, ' ');
    rest = rest.replace(MARKDOWN_LINK, (_, label: string, target: string) => {
        const cleanLabel = label.replace(/[`*_]/g, '').trim() || null;
        if (/^https?:/i.test(target)) {
            addUrl(c, target, cleanLabel, at);
        } else {
            addFile(c, target, cleanLabel, at, null);
        }
        return ' ';
    });
    rest = rest.replace(BARE_URL, (raw) => {
        addUrl(c, raw, null, at);
        return ' ';
    });
    for (const match of rest.matchAll(FILE_PATH)) {
        addFile(c, match[0], null, at, null);
    }
}

function collectFromTool(c: Collector, message: Extract<Message, { kind: 'tool-call' }>, at: { messageId: string; createdAt: number }) {
    const { name, input } = message.tool;
    if (PREVIEW_TOOLS.has(name)) {
        const title = typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : null;
        touch(c, {
            key: `preview:${title ?? message.id}`,
            kind: 'prototype',
            toolMessageId: message.id,
            label: title,
        }, at, message.id);
        return;
    }
    if (message.tool.state === 'error') return;
    if (WRITE_TOOLS.has(name)) {
        const path = input?.file_path ?? input?.path;
        if (typeof path !== 'string') return;
        // The CLI strips Write content before it reaches the app, so the
        // title is read from the file on the device later.
        addFile(c, path, null, at, message.id);
        return;
    }
    if (name === 'CodexPatch' && input?.changes && typeof input.changes === 'object') {
        for (const path of Object.keys(input.changes)) {
            addFile(c, path, null, at, message.id);
        }
    }
}

function walk(c: Collector, message: Message, at: { messageId: string; createdAt: number }) {
    if (message.kind === 'agent-text') {
        if (!message.isThinking) collectFromText(c, message.text, at);
        return;
    }
    if (message.kind === 'tool-call') {
        collectFromTool(c, message, at);
        for (const child of message.children) {
            walk(c, child, { messageId: at.messageId, createdAt: child.createdAt });
        }
    }
}

/**
 * @param messages session messages in any order
 * @returns outputs, most recently mentioned first
 */
export function collectSessionOutputs(
    messages: Message[],
    opts: { cwd?: string | null; homeDir?: string | null } = {},
): SessionOutput[] {
    const c: Collector = { outputs: new Map(), cwd: opts.cwd ?? null, homeDir: opts.homeDir ?? null };
    const ordered = [...messages].sort((a, b) => a.createdAt - b.createdAt);
    for (const message of ordered) {
        walk(c, message, { messageId: message.id, createdAt: message.createdAt });
    }
    return [...c.outputs.values()]
        .map(({ versions: _versions, ...output }) => output)
        .sort((a, b) => b.lastAt - a.lastAt);
}
