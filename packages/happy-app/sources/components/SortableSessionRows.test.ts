import * as React from 'react';
// @ts-expect-error -- installed without type declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View' }));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'Row' },
    useSharedValue: (initial: unknown) => React.useRef({ value: initial }).current,
    useAnimatedStyle: () => ({}),
    withTiming: (value: unknown) => value,
}));
vi.mock('react-native-gesture-handler', () => {
    const pan: any = new Proxy({}, { get: () => () => pan });
    return {
        Gesture: { Pan: () => pan },
        GestureDetector: ({ children }: { children: React.ReactNode }) => children,
        MouseButton: { LEFT: 1 },
    };
});
vi.mock('react-native-worklets', () => ({ runOnJS: (fn: unknown) => fn }));
vi.mock('expo-haptics', () => ({}));
vi.mock('@/log', () => ({ log: { log: () => { } } }));

import { SortableSessionRows } from './SortableSessionRows';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type Tree = { root: any };

function mount(ids: string[]): Tree {
    let tree!: Tree;
    act(() => {
        tree = create(React.createElement(SortableSessionRows, {
            sessions: ids.map((id) => ({ id })) as any,
            enabled: true,
            onReorder: () => { },
            renderRow: () => null,
        }));
    });
    return tree;
}

function layoutRows(tree: Tree, height: number) {
    act(() => {
        for (const row of tree.root.findAllByType('Row')) {
            row.props.onLayout({ nativeEvent: { layout: { height } } });
        }
    });
}

const groupHeight = (tree: Tree) => tree.root.findByType('View').props.style.height;

describe('SortableSessionRows', () => {
    it('keeps its height while the list is hidden behind an open session', () => {
        const tree = mount(['a', 'b', 'c']);
        layoutRows(tree, 60);
        expect(groupHeight(tree)).toBe(180);

        // display:none makes every row report 0.
        layoutRows(tree, 0);
        expect(groupHeight(tree)).toBe(180);

        // A list mounted afterwards starts from the remembered heights too.
        expect(groupHeight(mount(['a', 'b', 'c']))).toBe(180);
    });

    it('still follows a row that really changes height', () => {
        const tree = mount(['d', 'e']);
        layoutRows(tree, 45);
        layoutRows(tree, 64);
        expect(groupHeight(tree)).toBe(128);
    });
});
