import { describe, expect, it } from 'vitest';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../encryption';
import { RpcHandlerManager } from './RpcHandlerManager';

const key = new Uint8Array(32).fill(7);

/** The reply a device sends for a request whose handler returns this result. */
async function replyWith(result: unknown): Promise<string> {
    const manager = new RpcHandlerManager({
        scopePrefix: 'session',
        encryptionKey: key,
        encryptionVariant: 'dataKey',
        logger: () => { },
    });
    manager.registerHandler('bash', async () => result);
    return manager.handleRequest({
        method: 'session:bash',
        params: encodeBase64(encrypt(key, 'dataKey', {})),
    });
}

const open = (reply: string) => decrypt(key, 'dataKey', decodeBase64(reply));

describe('RpcHandlerManager reply size', () => {
    // happy-server closes the connection on a message over maxHttpBufferSize.
    const SERVER_LIMIT = 20e6;

    it('replies with an error when the result is over the server limit', async () => {
        const reply = await replyWith({ success: true, stdout: 'x'.repeat(16_000_000) });
        expect(reply.length).toBeLessThan(1_000);
        expect(open(reply)).toEqual({ error: 'The result is too large to send' });
    });

    it('still sends a large result that fits', async () => {
        const result = { success: true, stdout: 'x'.repeat(14_000_000) };
        const reply = await replyWith(result);
        expect(reply.length).toBeLessThan(SERVER_LIMIT);
        expect(open(reply).stdout.length).toBe(result.stdout.length);
    });
});
