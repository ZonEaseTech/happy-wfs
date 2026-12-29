import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ops', () => ({
    sessionRipgrep: vi.fn(),
}));

import { sessionRipgrep } from './ops';
import { searchFiles } from './suggestionFile';

const listOf = (...paths: string[]) => ({ success: true, exitCode: 0, stdout: paths.join('\n') + '\n', stderr: '' });
const names = (found: { fullPath: string }[]) => found.map(file => file.fullPath);

/** Keeps the next list on its way until the returned function is called. */
function holdNextList() {
    let resolve!: (list: ReturnType<typeof listOf>) => void;
    vi.mocked(sessionRipgrep).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    return async (...paths: string[]) => {
        resolve(listOf(...paths));
        await vi.runAllTimersAsync();
    };
}

describe('searchFiles', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(sessionRipgrep).mockReset();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('asks the device to leave node_modules out of the list', async () => {
        vi.mocked(sessionRipgrep).mockResolvedValueOnce(listOf('src/app.ts', 'README.md'));

        const found = await searchFiles('session-1', 'app');

        expect(names(found)).toEqual(['src/app.ts']);
        const [, args] = vi.mocked(sessionRipgrep).mock.calls[0];
        expect(args).toEqual(['--files', '--follow', '-g', '!node_modules']);
    });

    it('lists every folder once, after the files', async () => {
        vi.mocked(sessionRipgrep).mockResolvedValueOnce(listOf('a/b/c/one.ts', 'a/two.ts', 'three.ts', 'a/b/four.ts', 'd/five.ts'));

        expect(names(await searchFiles('session-2', '', { limit: 100 }))).toEqual([
            'a/b/c/one.ts', 'a/two.ts', 'three.ts', 'a/b/four.ts', 'd/five.ts',
            'a/', 'a/b/', 'a/b/c/', 'd/',
        ]);
    });

    it('fetches the list once for all the searches waiting for it, however long they take', async () => {
        vi.mocked(sessionRipgrep).mockResolvedValue(listOf('src/app.ts'));

        const searches = ['a', 'ap', 'app'].map(async query => {
            await searchFiles('session-3', query);
            vi.setSystemTime(Date.now() + 1500);
        });
        await vi.runAllTimersAsync();
        await Promise.all(searches);

        expect(sessionRipgrep).toHaveBeenCalledTimes(1);
    });

    it('waits for a new list once the old one has expired', async () => {
        vi.mocked(sessionRipgrep).mockResolvedValueOnce(listOf('src/app.ts'));
        await searchFiles('session-4', 'app');

        vi.setSystemTime(Date.now() + 6 * 60 * 1000);
        const arrive = holdNextList();
        const waiting = searchFiles('session-4', 'app');
        await arrive('src/app.ts', 'src/app.test.ts');

        expect(names(await waiting)).toEqual(['src/app.ts', 'src/app.test.ts']);
    });

    describe('with onNewList', () => {
        it('answers before the first list is in, and tells once when it is', async () => {
            const arrive = holdNextList();
            const onNewList = vi.fn();
            expect(await searchFiles('session-5', 'app', { onNewList })).toEqual([]);
            expect(onNewList).not.toHaveBeenCalled();

            await arrive('src/app.ts');
            expect(onNewList).toHaveBeenCalledTimes(1);

            expect(names(await searchFiles('session-5', 'app', { onNewList }))).toEqual(['src/app.ts']);
            expect(await searchFiles('session-5', 'zzz', { onNewList })).toEqual([]);
            await vi.runAllTimersAsync();
            expect(onNewList).toHaveBeenCalledTimes(1);
            expect(sessionRipgrep).toHaveBeenCalledTimes(1);
        });

        it('searches an expired list meanwhile, and only tells about a new one if that found nothing', async () => {
            vi.mocked(sessionRipgrep).mockResolvedValueOnce(listOf('src/app.ts'));
            await searchFiles('session-6', 'app');

            vi.setSystemTime(Date.now() + 6 * 60 * 1000);
            const arrive = holdNextList();
            const foundInOldList = vi.fn();
            const missingFromOldList = vi.fn();
            expect(names(await searchFiles('session-6', 'app', { onNewList: foundInOldList }))).toEqual(['src/app.ts']);
            expect(await searchFiles('session-6', 'fresh', { onNewList: missingFromOldList })).toEqual([]);

            await arrive('src/app.ts', 'src/fresh.ts');
            expect(foundInOldList).not.toHaveBeenCalled();
            expect(missingFromOldList).toHaveBeenCalledTimes(1);
            expect(sessionRipgrep).toHaveBeenCalledTimes(2);
        });

        it.each([
            ['the device is offline', { success: false, error: 'offline' }],
            ['the folder has no files', { success: true, exitCode: 0, stdout: 'Using packaged ripgrep binary\n', stderr: '' }],
        ])('stays quiet when %s', async (why, response) => {
            vi.mocked(sessionRipgrep).mockResolvedValue(response);
            const onNewList = vi.fn();
            expect(await searchFiles(why, 'app', { onNewList })).toEqual([]);
            await vi.runAllTimersAsync();
            expect(onNewList).not.toHaveBeenCalled();
        });
    });
});
