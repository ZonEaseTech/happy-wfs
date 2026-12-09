import {
    buildPendingMessageDeleteEphemeral,
    buildPendingMessageUpsertEphemeral,
    eventRouter,
} from "@/app/events/eventRouter";
import { canSendMessages } from "@/app/share/accessControl";
import { isSessionBusy, markDispatched } from "@/app/presence/sessionTurnRuntime";
import {
    deletePendingMessage,
    enqueuePendingMessage,
    listPendingMessages,
    pinPendingMessage,
    type PendingMessageRecord,
} from "@/app/session/pendingMessageService";
import { dispatchNextPendingIfPossible } from "@/app/session/pendingMessageAutoDispatch";
import { dispatchSessionMessage } from "@/app/session/sessionMessageDispatch";
import { notifySessionMentionRecipients } from "@/app/session/sessionMentionNotification";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { z } from "zod";
import { type Fastify } from "../types";
import { scheduleFirstMessageReplay } from "./firstMessageReplay";

const getMessagesQuerySchema = z.object({
    after_seq: z.coerce.number().int().min(0).optional(),
    before_seq: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
});

const MAX_SEND_MESSAGES_PER_REQUEST = 1000;
const SCAN_MAX_RANGE = 2000;

const sendMessagesBodySchema = z.object({
    messages: z.array(z.object({
        content: z.string(),
        localId: z.string().min(1),
        trackCliDelivery: z.boolean().optional().default(false),
        mentionTargetUserIds: z.array(z.string()).max(20).optional().default([]),
        mentionTargetUsernames: z.array(z.string().max(120)).max(20).optional().default([]),
        mentionPreview: z.string().max(2000).optional(),
        // Client-decrypted session title for notification display only; the
        // server cannot derive it (session metadata is E2E encrypted).
        mentionSessionTitle: z.string().max(200).optional(),
    })).min(1).max(MAX_SEND_MESSAGES_PER_REQUEST),
});

const sendMessageBodySchema = z.object({
    content: z.string(),
    localId: z.string().min(1),
    trackCliDelivery: z.boolean().optional().default(false),
});

const pendingMessageParamsSchema = z.object({
    sessionId: z.string(),
    pendingId: z.string(),
});

type SelectedMessage = {
    id: string;
    seq: number;
    content: unknown;
    localId: string | null;
    sentBy: string | null;
    sentByName: string | null;
    deliveryIssue?: {
        status: "waiting" | "error";
        reason: string | null;
    } | null;
    createdAt: Date;
    updatedAt: Date;
};

type SendResponseMessage = Omit<SelectedMessage, "content" | "deliveryIssue">;

type ExistingSendMessage = {
    id: string;
    seq: number;
    localId: string | null;
    sentBy: string | null;
    sentByName: string | null;
    createdAt: Date;
    updatedAt: Date;
};

function toResponseMessage(message: SelectedMessage) {
    return {
        id: message.id,
        seq: message.seq,
        content: message.content,
        localId: message.localId,
        sentBy: message.sentBy,
        sentByName: message.sentByName,
        deliveryIssue: message.deliveryIssue
            ? {
                status: message.deliveryIssue.status,
                reason: message.deliveryIssue.reason,
            }
            : undefined,
        createdAt: message.createdAt.getTime(),
        updatedAt: message.updatedAt.getTime(),
    };
}

function toSendResponseMessage(message: SendResponseMessage) {
    return {
        id: message.id,
        seq: message.seq,
        localId: message.localId,
        sentBy: message.sentBy,
        sentByName: message.sentByName,
        createdAt: message.createdAt.getTime(),
        updatedAt: message.updatedAt.getTime(),
    };
}

function toPendingResponseMessage(message: PendingMessageRecord) {
    return {
        id: message.id,
        localId: message.localId,
        content: message.content,
        sentBy: message.sentBy,
        sentByName: message.sentByName,
        trackCliDelivery: message.trackCliDelivery,
        pinnedAt: message.pinnedAt ? message.pinnedAt.getTime() : null,
        createdAt: message.createdAt.getTime(),
        updatedAt: message.updatedAt.getTime(),
    };
}

function extractEncryptedText(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }

    if (
        content &&
        typeof content === "object" &&
        "t" in content &&
        "c" in content &&
        (content as { t?: unknown }).t === "encrypted" &&
        typeof (content as { c?: unknown }).c === "string"
    ) {
        return (content as { c: string }).c;
    }

    return "";
}

async function getSessionOwnerId(sessionId: string): Promise<string | null> {
    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: { accountId: true },
    });

    return session?.accountId ?? null;
}

async function getSenderName(userId: string): Promise<string | null> {
    const senderAccount = await db.account.findUnique({
        where: { id: userId },
        select: { firstName: true, username: true },
    });

    return senderAccount?.firstName || senderAccount?.username || null;
}

async function filterMentionTargetsWithSessionAccess(
    sessionId: string,
    targetUserIds: string[],
    actorId: string,
): Promise<string[]> {
    const uniqueTargetUserIds = Array.from(new Set(targetUserIds)).filter((userId) => userId && userId !== actorId);
    if (uniqueTargetUserIds.length === 0) {
        return [];
    }

    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: {
            accountId: true,
            shares: {
                where: {
                    sharedWithUserId: { in: uniqueTargetUserIds },
                },
                select: {
                    sharedWithUserId: true,
                },
            },
        },
    });
    if (!session) {
        return [];
    }

    const sharedUserIds = new Set(session.shares.map((share) => share.sharedWithUserId));
    return uniqueTargetUserIds.filter((userId) => userId === session.accountId || sharedUserIds.has(userId));
}

async function findExistingSentMessageByLocalId(sessionId: string, localId: string): Promise<ExistingSendMessage | null> {
    const existingMessages = await db.sessionMessage.findMany({
        where: {
            sessionId,
            localId: { in: [localId] },
        },
        take: 1,
        select: {
            id: true,
            seq: true,
            localId: true,
            sentBy: true,
            sentByName: true,
            createdAt: true,
            updatedAt: true,
        },
    });

    return (existingMessages[0] as ExistingSendMessage | undefined) ?? null;
}

async function emitPendingUpsert(ownerId: string, sessionId: string, pending: PendingMessageRecord) {
    await eventRouter.emitEphemeralToSessionSubscribers({
        ownerId,
        sessionId,
        payload: buildPendingMessageUpsertEphemeral(sessionId, pending),
        recipientFilter: { type: "all-interested-in-session", sessionId },
    });
}

async function emitPendingDelete(ownerId: string, sessionId: string, pendingId: string) {
    await eventRouter.emitEphemeralToSessionSubscribers({
        ownerId,
        sessionId,
        payload: buildPendingMessageDeleteEphemeral(sessionId, pendingId),
        recipientFilter: { type: "all-interested-in-session", sessionId },
    });
}

export function resolveSendMode(input: { hasPending: boolean; isThinking: boolean }): "queued" | "sent" {
    if (input.hasPending || input.isThinking) {
        return "queued";
    }

    return "sent";
}

export function v3SessionRoutes(app: Fastify) {
    app.get("/v3/sessions/:sessionId/messages", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            querystring: getMessagesQuerySchema,
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const { after_seq, before_seq, limit } = request.query;

        if (after_seq !== undefined && before_seq !== undefined) {
            return reply.code(400).send({ error: "Cannot specify both after_seq and before_seq" });
        }

        const session = await db.session.findFirst({
            where: {
                id: sessionId,
                OR: [
                    { accountId: userId },
                    { shares: { some: { sharedWithUserId: userId } } },
                ],
            },
            select: { id: true },
        });

        if (!session) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const isForward = after_seq !== undefined;
        const seqFilter = after_seq !== undefined
            ? { gt: after_seq }
            : before_seq !== undefined
                ? { lt: before_seq }
                : undefined;
        const orderBy = isForward ? "asc" as const : "desc" as const;

        const messages = await db.sessionMessage.findMany({
            where: {
                sessionId,
                ...(seqFilter ? { seq: seqFilter } : {}),
            },
            orderBy: { seq: orderBy },
            take: limit + 1,
            select: {
                id: true,
                seq: true,
                content: true,
                localId: true,
                sentBy: true,
                sentByName: true,
                deliveryIssue: {
                    select: {
                        status: true,
                        reason: true,
                    },
                },
                createdAt: true,
                updatedAt: true,
            },
        });

        const hasMore = messages.length > limit;
        const page = hasMore ? messages.slice(0, limit) : messages;

        return reply.send({
            messages: page.map(toResponseMessage),
            hasMore,
        });
    });

    // Scan a seq range for messages no larger than max_bytes (stored size).
    // Contents are end-to-end encrypted, so the server can't look for links
    // itself; what it can do is skip the large records (file reads, command
    // output) that never carry them. Lets the app build a session's outputs
    // index while downloading a fraction of a long history.
    app.get("/v3/sessions/:sessionId/messages/scan", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            querystring: z.object({
                from_seq: z.coerce.number().int().min(0),
                to_seq: z.coerce.number().int().min(1),
                // Stored-size window: max_bytes (inclusive) for the quick pass
                // over small records, min_bytes (exclusive) for the follow-up
                // pass that fetches only the large ones. Either may be omitted.
                max_bytes: z.coerce.number().int().min(1).optional(),
                min_bytes: z.coerce.number().int().min(0).optional(),
            }),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const { from_seq, to_seq, max_bytes, min_bytes } = request.query;

        if (to_seq <= from_seq || to_seq - from_seq > SCAN_MAX_RANGE) {
            return reply.code(400).send({ error: `Range must cover 1..${SCAN_MAX_RANGE} seqs` });
        }

        const session = await db.session.findFirst({
            where: {
                id: sessionId,
                OR: [
                    { accountId: userId },
                    { shares: { some: { sharedWithUserId: userId } } },
                ],
            },
            select: { id: true },
        });
        if (!session) {
            return reply.code(404).send({ error: "Session not found" });
        }

        // pg_column_size reads the stored (TOAST) size without detoasting,
        // so skipped rows cost almost nothing.
        const rows = await db.$queryRaw<Array<{ id: string; seq: number; content: unknown; localId: string | null; createdAt: Date }>>`
            SELECT "id", "seq", "content", "localId", "createdAt"
            FROM "SessionMessage"
            WHERE "sessionId" = ${sessionId}
              AND "seq" >= ${from_seq}
              AND "seq" < ${to_seq}
              AND pg_column_size("content") <= ${max_bytes ?? 2147483647}
              AND pg_column_size("content") > ${min_bytes ?? -1}
            ORDER BY "seq" DESC
        `;

        return reply.send({
            messages: rows.map((row) => ({
                id: row.id,
                seq: row.seq,
                content: row.content,
                localId: row.localId,
                createdAt: row.createdAt.getTime(),
            })),
        });
    });

    app.post("/v3/sessions/:sessionId/messages", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            body: sendMessagesBodySchema,
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const { messages } = request.body;

        if (!await canSendMessages(userId, sessionId)) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const ownerId = await getSessionOwnerId(sessionId);
        if (!ownerId) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const sentByName = await getSenderName(userId);

        const firstMessageByLocalId = new Map<string, {
            localId: string;
            content: string;
            trackCliDelivery: boolean;
            mentionTargetUserIds: string[];
            mentionTargetUsernames: string[];
            mentionPreview?: string;
            mentionSessionTitle?: string;
        }>();
        for (const message of messages) {
            if (!firstMessageByLocalId.has(message.localId)) {
                firstMessageByLocalId.set(message.localId, message);
            }
        }

        const uniqueMessages = Array.from(firstMessageByLocalId.values());
        const existingMessages = await db.sessionMessage.findMany({
            where: {
                sessionId,
                localId: { in: uniqueMessages.map((message) => message.localId) },
            },
            select: {
                id: true,
                seq: true,
                localId: true,
                sentBy: true,
                sentByName: true,
                createdAt: true,
                updatedAt: true,
            },
        });
        const existingByLocalId = new Map<string, ExistingSendMessage>();
        for (const message of existingMessages) {
            if (message.localId) {
                existingByLocalId.set(message.localId, message as ExistingSendMessage);
            }
        }

        const responseMessages: ExistingSendMessage[] = [];
        for (const message of uniqueMessages) {
            const existing = existingByLocalId.get(message.localId);
            if (existing) {
                responseMessages.push(existing);
                continue;
            }

            const dispatched = await dispatchSessionMessage({
                ownerId,
                sessionId,
                content: message.content,
                localId: message.localId,
                sentBy: userId,
                sentByName,
                trackCliDelivery: message.trackCliDelivery,
            });

            if (message.mentionTargetUserIds.length === 0 && dispatched.message.seq === 1 && dispatched.ownerSessionScopedDeliveries === 0) {
                scheduleFirstMessageReplay({
                    ownerId,
                    sessionId,
                    message: {
                        ...dispatched.message,
                        content: {
                            t: "encrypted",
                            c: message.content,
                        },
                    },
                });
            }

            if (message.mentionTargetUserIds.length > 0) {
                const recipientUserIds = await filterMentionTargetsWithSessionAccess(
                    sessionId,
                    message.mentionTargetUserIds,
                    userId,
                );
                if (recipientUserIds.length > 0) {
                    const usernameByUserId = new Map<string, string>();
                    message.mentionTargetUserIds.forEach((targetUserId, index) => {
                        const username = message.mentionTargetUsernames[index]?.trim();
                        if (targetUserId && username && !usernameByUserId.has(targetUserId)) {
                            usernameByUserId.set(targetUserId, username);
                        }
                    });
                    const sessionForNotification = await db.session.findUnique({
                        where: { id: sessionId },
                        select: { tag: true },
                    });
                    await inTx(async (tx) => {
                        await notifySessionMentionRecipients(tx, {
                            recipientUserIds,
                            recipientUsernames: recipientUserIds.map((recipientUserId) => (
                                usernameByUserId.get(recipientUserId) ?? recipientUserId
                            )),
                            ownerId,
                            actorId: userId,
                            actorName: sentByName,
                            sessionId,
                            messageLocalId: message.localId,
                            sessionTitle: message.mentionSessionTitle?.trim() || (sessionForNotification?.tag ?? null),
                            preview: message.mentionPreview?.trim() || "Mentioned you in a session",
                        });
                    });
                }
            }

            responseMessages.push(dispatched.message);
        }

        responseMessages.sort((a, b) => a.seq - b.seq);

        return reply.send({
            messages: responseMessages.map(toSendResponseMessage),
        });
    });

    app.get("/v3/sessions/:sessionId/pending-messages", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;

        if (!await canSendMessages(userId, sessionId)) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const messages = await listPendingMessages(sessionId);
        return reply.send({
            messages: messages.map(toPendingResponseMessage),
        });
    });

    app.post("/v3/sessions/:sessionId/send", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            body: sendMessageBodySchema,
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const { localId, content, trackCliDelivery } = request.body;

        if (!await canSendMessages(userId, sessionId)) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const ownerId = await getSessionOwnerId(sessionId);
        if (!ownerId) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const existingSentMessage = await findExistingSentMessageByLocalId(sessionId, localId);
        if (existingSentMessage) {
            return reply.send({
                mode: "sent",
                message: toSendResponseMessage(existingSentMessage),
            });
        }

        const sentByName = await getSenderName(userId);

        const hasPending = !!await db.sessionPendingMessage.findFirst({
            where: {
                sessionId,
            },
            select: {
                id: true,
            },
        });

        const mode = resolveSendMode({
            hasPending,
            isThinking: isSessionBusy(sessionId),
        });

        if (mode === "queued") {
            const { message: pendingMessage, created } = await enqueuePendingMessage({
                sessionId,
                localId,
                content,
                sentBy: userId,
                sentByName,
                trackCliDelivery,
            });

            if (created) {
                await emitPendingUpsert(ownerId, sessionId, pendingMessage);
            }

            await dispatchNextPendingIfPossible({
                ownerId,
                sessionId,
            });

            return reply.send({
                mode,
                pending: toPendingResponseMessage(pendingMessage),
            });
        }

        const dispatched = await dispatchSessionMessage({
            ownerId,
            sessionId,
            content,
            localId,
            sentBy: userId,
            sentByName,
            trackCliDelivery,
        });

        if (dispatched.message.seq === 1 && dispatched.ownerSessionScopedDeliveries === 0) {
            scheduleFirstMessageReplay({
                ownerId,
                sessionId,
                message: {
                    ...dispatched.message,
                    content: {
                        t: "encrypted",
                        c: content,
                    },
                },
            });
        }

        // Direct send doesn't pass through the auto-dispatch worker, but we still
        // mark the runtime as awaiting turn start so subsequent /send calls queue
        // until we observe the next thinking=true heartbeat.
        markDispatched(sessionId);

        return reply.send({
            mode,
            message: toSendResponseMessage(dispatched.message),
        });
    });

    app.post("/v3/sessions/:sessionId/pending-messages/:pendingId/pin", {
        preHandler: app.authenticate,
        schema: {
            params: pendingMessageParamsSchema,
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, pendingId } = request.params;

        if (!await canSendMessages(userId, sessionId)) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const ownerId = await getSessionOwnerId(sessionId);
        if (!ownerId) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const pending = await pinPendingMessage(sessionId, pendingId);
        if (!pending) {
            return reply.code(404).send({ error: "Pending message not found" });
        }

        await emitPendingUpsert(ownerId, sessionId, pending);

        return reply.send({
            message: toPendingResponseMessage(pending),
        });
    });

    app.delete("/v3/sessions/:sessionId/pending-messages/:pendingId", {
        preHandler: app.authenticate,
        schema: {
            params: pendingMessageParamsSchema,
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, pendingId } = request.params;

        if (!await canSendMessages(userId, sessionId)) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const ownerId = await getSessionOwnerId(sessionId);
        if (!ownerId) {
            return reply.code(404).send({ error: "Session not found" });
        }

        const pending = await deletePendingMessage(sessionId, pendingId);
        if (!pending) {
            return reply.code(404).send({ error: "Pending message not found" });
        }

        await emitPendingDelete(ownerId, sessionId, pending.id);

        return reply.send({
            ok: true,
            pendingId: pending.id,
        });
    });

}
