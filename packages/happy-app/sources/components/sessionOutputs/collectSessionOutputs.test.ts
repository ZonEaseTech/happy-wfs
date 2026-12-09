import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { collectSessionOutputs, decodeHtmlEntities, OutputCollector } from './collectSessionOutputs';
import type { NormalizedMessage } from '@/sync/typesRaw';

let seq = 0;
function agent(text: string, createdAt: number): Message {
    return { kind: 'agent-text', id: `a${seq++}`, localId: null, createdAt, text };
}
function user(text: string, createdAt: number): Message {
    return { kind: 'user-text', id: `u${seq++}`, localId: null, createdAt, text };
}
function tool(name: string, input: any, createdAt: number, children: Message[] = []): Message {
    return {
        kind: 'tool-call',
        id: `t${seq++}`,
        localId: null,
        createdAt,
        tool: { name, state: 'completed', input, createdAt, startedAt: createdAt, completedAt: createdAt, description: null },
        children,
    };
}

const PREVIEW = 'https://8008--main--admin-jbcnet--weifashi.coder.tbc.5ok.co/esim-app/';

describe('collectSessionOutputs', () => {
    it('merges URL versions into one prototype and keeps the newest URL', () => {
        const first = agent(`看这里：${PREVIEW}?v=1`, 1);
        const outputs = collectSessionOutputs([
            agent(`看这里：${PREVIEW}?v=3`, 3),
            first,
            agent(`更新了：${PREVIEW}?v=2。`, 2),
            agent(`再看一次 ${PREVIEW}?v=2`, 4),
        ]);
        expect(outputs).toHaveLength(1);
        expect(outputs[0]).toMatchObject({
            kind: 'prototype',
            url: `${PREVIEW}?v=2`,
            count: 3,
            firstMessageId: first.id,
            firstAt: 1,
            lastAt: 4,
        });
    });

    it('uses markdown link text as the title and classifies other links', () => {
        const outputs = collectSessionOutputs([
            agent('资料见 [Airalo 官网](https://www.airalo.com/japan-esim) 和 https://trifa.jp/。', 1),
        ]);
        expect(outputs.map((o) => [o.kind, o.label, o.url])).toEqual([
            ['link', 'Airalo 官网', 'https://www.airalo.com/japan-esim'],
            ['link', null, 'https://trifa.jp/'],
        ]);
    });

    it('collects written documents, counts edits, skips code files and user messages', () => {
        const outputs = collectSessionOutputs([
            user('参考 https://example.com/from-user', 1),
            tool('Write', { file_path: '/w/docs/research/06-竞品App界面.md', content: '# 竞品 App 界面还原\n\nbody' }, 2),
            tool('Edit', { file_path: '/w/docs/research/06-竞品App界面.md', old_string: 'a', new_string: 'b' }, 3),
            tool('Write', { file_path: '/w/src/index.ts', content: 'export {}' }, 4),
        ], { cwd: '/w' });
        expect(outputs).toHaveLength(1);
        expect(outputs[0]).toMatchObject({
            kind: 'file',
            filePath: '/w/docs/research/06-竞品App界面.md',
            label: null,
            count: 2,
        });
    });

    it('picks up document paths named in replies, resolved against the session folder', () => {
        const outputs = collectSessionOutputs([
            agent('总结写进了 `docs/research/00-调研总结.md`，原型在 ~/www/esim-app/index.html。\n```\ncat docs/ignored.md\n```', 1),
        ], { cwd: '/workspace/eslm', homeDir: '/home/me' });
        expect(outputs.map((o) => o.filePath).sort()).toEqual([
            '/home/me/www/esim-app/index.html',
            '/workspace/eslm/docs/research/00-调研总结.md',
        ]);
    });

    it('lists preview_html pages by title and locates nested tool calls at their parent', () => {
        const preview = tool('mcp__happy__preview_html', { title: '竞品对比', html: '<p>x</p>' }, 2);
        const task = tool('Task', { prompt: 'x' }, 1, [preview]);
        const outputs = collectSessionOutputs([task]);
        expect(outputs).toHaveLength(1);
        expect(outputs[0]).toMatchObject({ kind: 'prototype', label: '竞品对比', previewMessageId: preview.id, firstMessageId: task.id });
    });
});

function raw(seq: number, createdAt: number, content: any[]): { seq: number; message: NormalizedMessage } {
    return { seq, message: { role: 'agent', id: `r${seq}`, localId: null, createdAt, isSidechain: false, content } as NormalizedMessage };
}

describe('OutputCollector', () => {
    it('gives the same result whatever order scanned pages, saved entries and chat messages arrive in', () => {
        const pages = [
            raw(10, 10, [{ type: 'text', text: `原型 ${PREVIEW}?v=1` }]),
            raw(20, 20, [{ type: 'tool-call', id: 'c1', name: 'Write', input: { file_path: '/w/docs/a.md' } }]),
            raw(30, 30, [{ type: 'text', text: `新版 [eSIM 原型](${PREVIEW}?v=2)` }]),
        ];
        const forward = new OutputCollector({ cwd: '/w' });
        forward.addNormalized(pages);
        const backward = new OutputCollector({ cwd: '/w' });
        backward.addNormalized([...pages].reverse());
        expect(backward.toOutputs()).toEqual(forward.toOutputs());

        // An index saved earlier plus the same write seen again in the chat
        // does not double count, and the chat supplies the message id.
        const restored = new OutputCollector({ cwd: '/w' });
        restored.addEntries(JSON.parse(JSON.stringify(forward.toEntries())));
        const write = tool('Write', { file_path: '/w/docs/a.md' }, 20);
        (write as any).seq = 20;
        restored.addMessages([write]);
        const outputs = restored.toOutputs();
        expect(outputs.find((o) => o.kind === 'file')).toMatchObject({ count: 1, firstSeq: 20, firstMessageId: write.id });
        expect(outputs.find((o) => o.kind === 'prototype')).toMatchObject({ label: 'eSIM 原型', url: `${PREVIEW}?v=2`, count: 2, firstSeq: 10 });
    });
});

describe('title helpers', () => {
    it('decodes entities in fetched titles', () => {
        expect(decodeHtmlEntities('Tabi eSIM &mdash; 原型 &amp; 调研 &#12304;公式&#12305;')).toBe('Tabi eSIM — 原型 & 调研 【公式】');
    });
});
