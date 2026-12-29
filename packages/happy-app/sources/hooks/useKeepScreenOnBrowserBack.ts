import * as React from 'react';
import { Platform } from 'react-native';
import { useNavigation } from 'expo-router';

/**
 * Web: keeps this screen mounted when the browser goes back to it (edge swipe
 * on an iPhone, back key on Android), so it is still scrolled where it was left.
 *
 * On browser back expo-router restores the navigation state it saved for that
 * history entry. The entry a page load starts on is saved before the stack has
 * written its route keys into the shared state, and restoring a state without
 * keys builds the screen anew. Setting no params changes nothing on screen but
 * makes the stack write its state, keys included, and the entry is saved again.
 */
export function useKeepScreenOnBrowserBack() {
    const navigation = useNavigation<{ setParams: (params: object) => void }>();
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        // Once mounting is over: the navigators around this screen write their
        // own state in the same pass, after this effect, and would overwrite it.
        const timer = setTimeout(() => navigation.setParams({}), 0);
        return () => clearTimeout(timer);
    }, []);
}
