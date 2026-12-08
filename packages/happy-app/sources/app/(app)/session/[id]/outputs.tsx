import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { SessionOutputsView } from '@/components/sessionOutputs/SessionOutputsView';

export default React.memo(function SessionOutputsScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    return <SessionOutputsView sessionId={id} />;
});
