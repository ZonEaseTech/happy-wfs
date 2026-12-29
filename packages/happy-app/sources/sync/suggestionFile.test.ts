import { describe, expect, it, vi } from 'vitest';

vi.mock('./ops', () => ({
    sessionRipgrep: vi.fn(),
}));

import { sessionRipgrep } from './ops';
import { searchFiles } from './suggestionFile';

describe('searchFiles', () => {
    it('asks the device to leave node_modules out of the list', async () => {
        vi.mocked(sessionRipgrep).mockResolvedValueOnce({
            success: true,
            exitCode: 0,
            stdout: 'src/app.ts\nREADME.md\n',
            stderr: '',
        });

        const found = await searchFiles('session-1', 'app');

        expect(found.map(file => file.fullPath)).toEqual(['src/app.ts']);
        const [, args] = vi.mocked(sessionRipgrep).mock.calls[0];
        expect(args).toEqual(['--files', '--follow', '-g', '!node_modules']);
    });
});
