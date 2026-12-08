/**
 * Lets something outside the chat list (the session outputs panel) ask it to
 * scroll to a message. ChatList subscribes for its own session and reuses
 * the timeline rail's jump.
 */
type JumpRequest = { sessionId: string; messageId: string };
type Listener = (request: JumpRequest) => void;

const listeners = new Set<Listener>();

export function requestChatJump(sessionId: string, messageId: string) {
    listeners.forEach((listener) => listener({ sessionId, messageId }));
}

export function subscribeChatJump(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
