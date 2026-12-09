/**
 * Lets something outside the chat list (the session outputs panel) ask it to
 * scroll to a message. ChatList subscribes for its own session and reuses
 * the timeline rail's jump.
 */
/** Jump by message id when the chat holds it, otherwise to the newest message at or before `seq`. */
type JumpRequest = { sessionId: string; messageId?: string; seq?: number | null };
type Listener = (request: JumpRequest) => void;

const listeners = new Set<Listener>();

export function requestChatJump(request: JumpRequest) {
    listeners.forEach((listener) => listener(request));
}

export function subscribeChatJump(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
