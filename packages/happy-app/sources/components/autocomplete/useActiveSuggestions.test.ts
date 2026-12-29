import * as React from 'react';
// @ts-expect-error -- installed without type declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { useActiveSuggestions } from './useActiveSuggestions';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type Handler = Parameters<typeof useActiveSuggestions>[1];

const rows = (...keys: string[]) => keys.map(key => ({ key, text: key, component: () => null }));

/** An input whose current word is set with `type`; `shown` is what its popup lists. */
function mountInput(handler: Handler) {
    let shown: string[] = [];
    function Input({ word }: { word: string | null }) {
        // A new function on every render, like the session screen passes
        const [suggestions] = useActiveSuggestions(word, (query, askAgain) => handler(query, askAgain));
        shown = suggestions.map(suggestion => suggestion.key);
        return null;
    }
    let tree: any;
    return {
        shown: () => shown,
        type: (word: string | null) => act(async () => {
            const input = React.createElement(Input, { word });
            if (tree) tree.update(input);
            else tree = create(input);
        }),
    };
}

describe('useActiveSuggestions', () => {
    it('fills the popup by itself when the handler asks to be asked again', async () => {
        let files: string[] = [];
        let filesAreIn = () => { };
        const input = mountInput(async (_word, askAgain) => {
            filesAreIn = askAgain;
            return rows(...files);
        });
        await input.type('@app');
        expect(input.shown()).toEqual([]);

        files = ['app.ts'];
        await act(async () => filesAreIn());
        expect(input.shown()).toEqual(['app.ts']);
    });

    it('does not ask again about a word that has changed since', async () => {
        const askAgain: Record<string, () => void> = {};
        const handler = vi.fn<Handler>(async (word, again) => {
            askAgain[word] = again;
            return [];
        });
        const input = mountInput(handler);
        await input.type('@a');
        await input.type('@ap');
        await act(async () => askAgain['@a']());
        expect(handler.mock.calls.map(([word]) => word)).toEqual(['@a', '@ap']);

        await input.type(null);
        await act(async () => askAgain['@ap']());
        expect(handler).toHaveBeenCalledTimes(2);
    });

    it('drops an answer that comes after the word has changed', async () => {
        const answer: Record<string, (found: ReturnType<typeof rows>) => void> = {};
        const input = mountInput(word => new Promise(resolve => { answer[word] = resolve; }));
        await input.type('@a');
        await input.type('@ap');

        await act(async () => answer['@ap'](rows('app.ts')));
        await act(async () => answer['@a'](rows('about.md')));
        expect(input.shown()).toEqual(['app.ts']);
    });
});
