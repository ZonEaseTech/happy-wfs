import Fuse from 'fuse.js';
import { describe, expect, it } from 'vitest';
import { searchFileList } from './fileListSearch';
import type { FileItem } from './suggestionFile';

const folders = [
    'src/',
    'src/components/',
    'src/pages/Checkout/',
    'apps/pos/lib/pages/checkout/payment-methods/',
    'docs/收银 说明/',
    'Design Files/New Icons 2x/',
];
const names = [
    'checkout_page.dart', 'CheckoutController.ts', 'index.tsx', 'index.ts', 'README.md', 'list_item_widget_for_feature_001.dart',
    'button.tsx', '收银台.md', 'final notes v2.txt', '$id.tsx', 'café.md',
];
const files: FileItem[] = folders.flatMap(folder => [
    { fileName: folder.split('/').at(-2) + '/', filePath: '', fullPath: folder, fileType: 'folder' as const },
    ...names.map(name => ({ fileName: name, filePath: folder, fullPath: folder + name, fileType: 'file' as const })),
]);

// How the list was searched before; the results must stay the same
const fuse = new Fuse(files, {
    keys: [{ name: 'fileName', weight: 0.7 }, { name: 'fullPath', weight: 0.3 }],
    threshold: 0.3,
    ignoreLocation: true,
    useExtendedSearch: true,
});
const paths = (found: FileItem[]) => found.map(file => file.fullPath);
const expectSameAsFuse = (query: string, limit: number) =>
    expect(paths(searchFileList(files, query, limit)), JSON.stringify(query))
        .toEqual(paths(fuse.search(query, { limit }).map(result => result.item)));

describe('searchFileList', () => {
    it.each([
        ['one letter', 'c'],
        ['a word', 'checkout'],
        ['a word with letters swapped', 'chekcout'],
        ['capitals', 'CHECKOUT'],
        ['a whole file name', 'index.ts'],
        ['Chinese', '收银'],
        ['two words', 'pages button'],
        ['a path of more than 32 letters', 'apps/pos/lib/pages/checkout/payment-methods/'],
        ['a long path and the next word', 'apps/pos/lib/pages/checkout/payment-methods/ kan'],
        ['spaces around it', '  page  '],
        ['a name that starts with $', '$id'],
        ['search operators', "^src 'page .dart$"],
        ['nothing like it', 'zzzzzz'],
    ])('finds what Fuse finds for %s', (_, query) => {
        expectSameAsFuse(query, 5);
        expectSameAsFuse(query, 100);
    });

    it('finds what Fuse finds for pieces of paths with random typos', () => {
        let seed = 7;
        const random = (below: number) => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return Math.floor(seed / 2147483648 * below);
        };
        for (let i = 0; i < 400; i++) {
            const path = files[random(files.length)].fullPath;
            const letters = [...path.slice(random(path.length), path.length - random(8))];
            for (let typos = random(5); typos > 0; typos--) {
                letters.splice(random(letters.length + 1), random(2), ...'ex_/ 银'.charAt(random(8)));
            }
            const query = letters.join('');
            if (query.trim()) expectSameAsFuse(query, random(2) ? 5 : 100);
        }
    });
});
