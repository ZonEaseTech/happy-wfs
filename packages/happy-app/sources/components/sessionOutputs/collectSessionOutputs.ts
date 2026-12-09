/**
 * Collects what a session produced — preview pages, report files and other
 * links — from its messages, for the "session outputs" panel.
 *
 * Only the agent's side counts: links in agent replies, documents it wrote or
 * edited, and preview_html pages. Files written through shell commands are
 * invisible here unless the agent also names the path in a reply.
 */
import type { Message } from '@/sync/typesMessage';
import type { NormalizedMessage } from '@/sync/typesRaw';
import { joinPosixPath } from '@/components/markdown/markdownLinkUtils';

export type SessionOutputKind = 'prototype' | 'file' | 'link';

export type SessionOutput = {
    key: string;
    kind: SessionOutputKind;
    /** Latest full URL (prototype / link). */
    url?: string;
    /** Absolute path (file). */
    filePath?: string;
    /** preview_html call to reopen: its message seq, and its id when the chat holds it. */
    previewSeq?: number | null;
    previewMessageId?: string;
    /** Title known from the conversation itself: markdown link text or preview_html title. */
    label: string | null;
    /** Where it first showed up — the "locate" target. The id is only known
     *  for messages the chat has loaded; the seq is stable everywhere. */
    firstSeq: number | null;
    firstMessageId?: string;
    firstAt: number;
    lastAt: number;
    /** Distinct URL versions (prototype / link) or write/edit calls (file). */
    count: number;
};

/**
 * What the collector keeps per output. Serializable, and merging two of them
 * gives the same result in any order, so an index saved earlier can be
 * combined with messages scanned later (newest-first or oldest-first).
 */
export type OutputEntry = {
    key: string;
    kind: SessionOutputKind;
    url?: string;
    urlAt: number;
    filePath?: string;
    label: string | null;
    labelAt: number;
    previewSeq?: number | null;
    previewMessageId?: string;
    previewAt?: number;
    firstSeq: number | null;
    firstMessageId?: string;
    firstAt: number;
    lastAt: number;
    versions: string[];
};

/** Where an occurrence was seen. */
export type OutputAt = { seq: number | null; createdAt: number; messageId?: string };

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

function mergeEntry(target: OutputEntry, source: OutputEntry) {
    if (source.firstAt < target.firstAt) {
        target.firstAt = source.firstAt;
        target.firstSeq = source.firstSeq;
        target.firstMessageId = source.firstMessageId;
    } else if (source.firstAt === target.firstAt && !target.firstMessageId && source.firstMessageId) {
        target.firstMessageId = source.firstMessageId;
    }
    target.lastAt = Math.max(target.lastAt, source.lastAt);
    if (source.url && source.urlAt >= target.urlAt) {
        target.url = source.url;
        target.urlAt = source.urlAt;
    }
    if (source.label && source.labelAt >= target.labelAt) {
        target.label = source.label;
        target.labelAt = source.labelAt;
    }
    if (source.previewAt !== undefined && (target.previewAt === undefined || source.previewAt >= target.previewAt)) {
        target.previewSeq = source.previewSeq;
        target.previewAt = source.previewAt;
        target.previewMessageId = source.previewMessageId ?? (source.previewSeq === target.previewSeq ? target.previewMessageId : undefined);
    }
    for (const version of source.versions) {
        if (!target.versions.includes(version)) target.versions.push(version);
    }
}

function occurrenceId(prefix: string, at: OutputAt): string {
    return `${prefix}:${at.seq ?? `t${at.createdAt}`}`;
}

/**
 * Accumulates outputs from chat messages (already reduced), raw scanned pages
 * (normalized) and previously saved entries, in any order.
 */
export class OutputCollector {
    private entries = new Map<string, OutputEntry>();
    private readonly cwd: string | null;
    private readonly homeDir: string | null;

    constructor(opts: { cwd?: string | null; homeDir?: string | null } = {}) {
        this.cwd = opts.cwd ?? null;
        this.homeDir = opts.homeDir ?? null;
    }

    get size(): number {
        return this.entries.size;
    }

    addEntries(entries: OutputEntry[]) {
        for (const entry of entries) {
            const existing = this.entries.get(entry.key);
            if (existing) {
                mergeEntry(existing, entry);
            } else {
                this.entries.set(entry.key, { ...entry, versions: [...entry.versions] });
            }
        }
    }

    /** Reduced chat messages (newest-first or any order). */
    addMessages(messages: Message[]) {
        for (const message of messages) {
            this.walk(message, { seq: message.seq ?? null, createdAt: message.createdAt, messageId: message.id });
        }
    }

    /** Raw pages from the scanner. */
    addNormalized(messages: Array<{ seq: number; message: NormalizedMessage }>) {
        for (const { seq, message } of messages) {
            if (message.role !== 'agent') continue;
            const at: OutputAt = { seq, createdAt: message.createdAt };
            for (const content of message.content) {
                if (content.type === 'text') {
                    this.addText(content.text, at);
                } else if (content.type === 'tool-call') {
                    this.addTool(content.name, content.input, at, false);
                }
            }
        }
    }

    toEntries(): OutputEntry[] {
        return [...this.entries.values()].map((entry) => ({ ...entry, versions: [...entry.versions] }));
    }

    /** Outputs, most recently mentioned first. */
    toOutputs(): SessionOutput[] {
        return [...this.entries.values()]
            .map((entry): SessionOutput => ({
                key: entry.key,
                kind: entry.kind,
                url: entry.url,
                filePath: entry.filePath,
                previewSeq: entry.previewSeq,
                previewMessageId: entry.previewMessageId,
                label: entry.label,
                firstSeq: entry.firstSeq,
                firstMessageId: entry.firstMessageId,
                firstAt: entry.firstAt,
                lastAt: entry.lastAt,
                count: entry.versions.length,
            }))
            .sort((a, b) => b.lastAt - a.lastAt);
    }

    private touch(
        base: Pick<OutputEntry, 'key' | 'kind' | 'url' | 'filePath' | 'label'> & { previewSeq?: number | null; previewMessageId?: string },
        at: OutputAt,
        version: string | null,
    ) {
        const isPreview = base.previewSeq !== undefined;
        this.addEntries([{
            key: base.key,
            kind: base.kind,
            url: base.url,
            urlAt: base.url ? at.createdAt : -1,
            filePath: base.filePath,
            label: base.label,
            labelAt: base.label ? at.createdAt : -1,
            previewSeq: isPreview ? base.previewSeq : undefined,
            previewMessageId: isPreview ? base.previewMessageId : undefined,
            previewAt: isPreview ? at.createdAt : undefined,
            firstSeq: at.seq,
            firstMessageId: at.messageId,
            firstAt: at.createdAt,
            lastAt: at.createdAt,
            versions: version ? [version] : [],
        }]);
    }

    private addUrl(raw: string, label: string | null, at: OutputAt) {
        const url = parseUrl(raw);
        if (!url) return;
        const href = url.toString();
        this.touch({ key: urlKey(url), kind: isPrototypeUrl(url) ? 'prototype' : 'link', url: href, label }, at, href);
    }

    private addFile(raw: string, label: string | null, at: OutputAt, version: string | null) {
        const filePath = resolvePath(raw, this.cwd, this.homeDir);
        if (!filePath) return;
        this.touch({ key: `file:${filePath}`, kind: 'file', filePath, label }, at, version);
    }

    private addText(text: string, at: OutputAt) {
        let rest = text.replace(FENCED_CODE, ' ');
        rest = rest.replace(MARKDOWN_LINK, (_, label: string, target: string) => {
            const cleanLabel = label.replace(/[`*_]/g, '').trim() || null;
            if (/^https?:/i.test(target)) {
                this.addUrl(target, cleanLabel, at);
            } else {
                this.addFile(target, cleanLabel, at, null);
            }
            return ' ';
        });
        rest = rest.replace(BARE_URL, (raw) => {
            this.addUrl(raw, null, at);
            return ' ';
        });
        for (const match of rest.matchAll(FILE_PATH)) {
            this.addFile(match[0], null, at, null);
        }
    }

    private addTool(name: string, input: any, at: OutputAt, failed: boolean, toolMessageId?: string) {
        if (PREVIEW_TOOLS.has(name)) {
            const title = typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : null;
            this.touch({
                key: `preview:${title ?? occurrenceId('p', at)}`,
                kind: 'prototype',
                label: title,
                previewSeq: at.seq,
                previewMessageId: toolMessageId,
            }, at, occurrenceId('p', at));
            return;
        }
        if (failed) return;
        if (WRITE_TOOLS.has(name)) {
            const path = input?.file_path ?? input?.path;
            if (typeof path !== 'string') return;
            // The CLI strips Write content before it reaches the app, so the
            // title is read from the file on the device later.
            this.addFile(path, null, at, occurrenceId('w', at));
            return;
        }
        if (name === 'CodexPatch' && input?.changes && typeof input.changes === 'object') {
            for (const path of Object.keys(input.changes)) {
                this.addFile(path, null, at, occurrenceId('w', at));
            }
        }
    }

    private walk(message: Message, at: OutputAt) {
        if (message.kind === 'agent-text') {
            if (!message.isThinking) this.addText(message.text, at);
            return;
        }
        if (message.kind === 'tool-call') {
            this.addTool(message.tool.name, message.tool.input, at, message.tool.state === 'error', message.id);
            for (const child of message.children) {
                // Children are located through their top-level parent, but keep
                // their own seq so they match the same call found by a scan.
                this.walk(child, { seq: child.seq ?? at.seq, createdAt: child.createdAt, messageId: at.messageId });
            }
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
    const collector = new OutputCollector(opts);
    collector.addMessages(messages);
    return collector.toOutputs();
}
