import { join } from 'node:path';
import { logger } from './logger.js';
import { errorMessage } from '#lib/shared/helpers.js';

/**
 * WhatsApp channel adapter - the ONLY module that imports `baileys`.
 *
 * Callers address groups by display name and pass a neutral message shape; JIDs, Baileys
 * message shapes and socket events never leave this file, so the library can be replaced
 * by changing it alone. Baileys itself is loaded lazily, so it costs nothing when
 * WhatsApp is disabled.
 *
 * - One session per deployment, paired out of band (`npm run whatsapp:pair`). The server
 *   never displays a QR: an unpaired session is reported as `unpaired` and left alone.
 * - Reconnects with backoff, except where reconnecting cannot help: logged out (401) or
 *   replaced by another client using the same session (440 - e.g. dev and prod at once).
 * - Sends are serialised with a gap, so bursts don't look like spam.
 * - Link previews are only ever built from what the caller supplies. Baileys is told
 *   `linkPreview: null` otherwise, so it never fetches a URL found in message text
 *   (which may contain user-controlled player names).
 *
 * See tasks/202604290819-whatsapp-integration-adr.md.
 */

/** Disconnect status codes Baileys reports (its DisconnectReason), as the adapter uses them. */
export const DISCONNECT = Object.freeze({
    loggedOut: 401,
    connectionLost: 408,
    connectionClosed: 428,
    connectionReplaced: 440,
    restartRequired: 515
});

/** Sent messages kept for Baileys' retry requests (getMessage). */
const SENT_CACHE_SIZE = 200;

/** @typedef {'disabled' | 'connecting' | 'connected' | 'unpaired' | 'logged-out' | 'replaced'} WhatsAppStatus */
/** @typedef {'disabled' | 'not-connected' | 'group-not-found' | 'group-ambiguous' | 'send-failed'} WhatsAppSendFailure */
/** @typedef {{ok: true} | {ok: false, reason: WhatsAppSendFailure}} WhatsAppSendResult */
/** @typedef {'valid' | 'not-found' | 'ambiguous' | 'not-connected' | 'disabled'} WhatsAppTargetCheck */

/**
 * A link preview the caller vouches for. `url` must appear verbatim in the text.
 * @typedef {{url: string, title: string, description: string, image?: Buffer}} WhatsAppLinkPreview
 */

/**
 * The neutral message shape callers send.
 * @typedef {{text: string, preview?: WhatsAppLinkPreview}
 *   | {image: Buffer, caption?: string}
 *   | {video: Buffer, caption?: string}} WhatsAppMessage
 */

/**
 * What the adapter needs from a live connection. The default implementation wraps a Baileys
 * socket (connectBaileys); tests substitute a fake.
 * @typedef {object} WhatsAppConnection
 * @property {string | undefined} userId - The paired account's JID, once known
 * @property {(handler: (update: ConnectionUpdate) => void) => void} onUpdate
 * @property {(jid: string, content: BaileysContent) => Promise<SentMessage | undefined>} sendMessage
 * @property {() => Promise<Array<{id: string, subject: string}>>} fetchGroups
 * @property {(image: Buffer) => Promise<LinkThumbnail>} linkThumbnail
 *   Thumbnail fields to merge into a link preview
 * @property {() => void} end
 */

/**
 * A connection state change, reduced to what the adapter acts on.
 * @typedef {object} ConnectionUpdate
 * @property {string} [connection] - 'open' | 'close' | 'connecting'
 * @property {string} [qr]
 * @property {number} [statusCode] - Why a 'close' happened (see DISCONNECT)
 */

/** @typedef {{key?: {id?: string | null}, message?: unknown}} SentMessage */
/**
 * Baileys' own shapes, used as types only (no runtime import).
 * @typedef {import('baileys').AnyMessageContent} BaileysContent
 * @typedef {Pick<import('baileys').WAUrlInfo, 'jpegThumbnail' | 'highQualityThumbnail'>} LinkThumbnail
 */

/**
 * @typedef {object} ConnectContext
 * @property {string} authPath
 * @property {(id: string) => unknown} getSentMessage
 */

/**
 * @typedef {object} WhatsAppClient
 * @property {() => Promise<void>} start
 * @property {() => void} stop
 * @property {() => {status: WhatsAppStatus, account: string | null}} getStatus
 * @property {(groupName: string, message: WhatsAppMessage) => Promise<WhatsAppSendResult>} send
 * @property {(groupName: string) => Promise<WhatsAppTargetCheck>} checkTarget
 * @property {() => Promise<string[] | null>} listTargets - Group names; null when not connected
 * @property {(id: string) => unknown} getSentMessage
 */

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} options
 * @param {string} options.authPath - Baileys auth state directory
 * @param {string} [options.devDestination] - When set, every send goes to this number instead
 * @param {number} [options.sendGapMs] - Pause between consecutive sends
 * @param {{initialMs: number, maxMs: number}} [options.backoff]
 * @param {(qr: string) => void} [options.onQr] - Pairing mode: receive QR codes instead of stopping
 * @param {(ctx: ConnectContext) => Promise<WhatsAppConnection>} [options.connect]
 * @returns {WhatsAppClient}
 */
export function createWhatsAppClient({
    authPath,
    devDestination,
    sendGapMs = 2000,
    backoff = { initialMs: 2000, maxMs: 5 * 60 * 1000 },
    onQr,
    connect = connectBaileys
}) {
    /** @type {WhatsAppStatus} */
    let status = 'disabled';
    /** @type {WhatsAppConnection | null} */
    let conn = null;
    /** Set when the client must not reconnect: stopped, or a terminal state. */
    let halted = false;
    let attempt = 0;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let retryTimer = null;
    /** @type {Map<string, string[]>} group display name → JIDs */
    let groups = new Map();
    /** @type {Promise<unknown>} */
    let queue = Promise.resolve();
    /** @type {Map<string, unknown>} */
    const sent = new Map();

    /** @param {string} id */
    const getSentMessage = (id) => sent.get(id);

    async function refreshGroups() {
        if (!conn) return;
        /** @type {Map<string, string[]>} */
        const next = new Map();
        for (const { id, subject } of await conn.fetchGroups()) {
            next.set(subject, [...(next.get(subject) ?? []), id]);
        }
        groups = next;
    }

    /** @param {number} delayMs */
    function scheduleReconnect(delayMs) {
        if (halted) return;
        status = 'connecting';
        retryTimer = setTimeout(() => {
            retryTimer = null;
            void openConnection();
        }, delayMs);
        retryTimer.unref?.();
    }

    function nextBackoff() {
        const delay = Math.min(backoff.initialMs * 2 ** attempt, backoff.maxMs);
        attempt++;
        return delay;
    }

    /**
     * Stop for good: reconnecting cannot fix this state.
     * @param {WhatsAppStatus} terminal
     * @param {string} message
     */
    function halt(terminal, message) {
        halted = true;
        status = terminal;
        logger.error(`[whatsapp] ${message}`, { status: terminal });
        conn?.end();
    }

    /**
     * @param {WhatsAppConnection} own
     * @param {ConnectionUpdate} update
     */
    function handleUpdate(own, update) {
        // Ignore stragglers from a connection we have already replaced or ended.
        if (own !== conn || halted) return;

        if (update.qr) {
            if (onQr) {
                status = 'unpaired';
                onQr(update.qr);
                return;
            }
            halt('unpaired', 'Not paired. Run `npm run whatsapp:pair` to link the number.');
            return;
        }

        if (update.connection === 'open') {
            attempt = 0;
            status = 'connected';
            logger.info('[whatsapp] Connected', { account: accountOf(own.userId) });
            refreshGroups().catch((err) =>
                logger.warn('[whatsapp] Could not read groups', { error: errorMessage(err) })
            );
            return;
        }

        if (update.connection === 'close') {
            const code = update.statusCode;
            if (code === DISCONNECT.loggedOut) {
                halt('logged-out', 'Logged out by WhatsApp. Re-pair with `npm run whatsapp:pair`.');
            } else if (code === DISCONNECT.connectionReplaced) {
                halt(
                    'replaced',
                    'Session taken over by another client using the same pairing. ' +
                        'Stop the other one, then restart this one.'
                );
            } else if (code === DISCONNECT.restartRequired) {
                scheduleReconnect(0);
            } else {
                const delay = nextBackoff();
                logger.warn('[whatsapp] Connection closed, reconnecting', { code, delayMs: delay });
                scheduleReconnect(delay);
            }
        }
    }

    async function openConnection() {
        if (halted) return;
        status = 'connecting';
        try {
            const own = await connect({ authPath, getSentMessage });
            if (halted) {
                own.end();
                return;
            }
            conn = own;
            own.onUpdate((update) => handleUpdate(own, update));
        } catch (err) {
            const delay = nextBackoff();
            logger.error('[whatsapp] Could not connect, retrying', {
                error: errorMessage(err),
                delayMs: delay
            });
            scheduleReconnect(delay);
        }
    }

    /**
     * @param {string} groupName
     * @returns {Promise<{ok: true, jid: string} | {ok: false, reason: 'group-not-found' | 'group-ambiguous'}>}
     */
    async function resolveGroup(groupName) {
        if (!groups.has(groupName)) await refreshGroups();
        const ids = groups.get(groupName) ?? [];
        if (ids.length === 0) return { ok: false, reason: 'group-not-found' };
        if (ids.length > 1) return { ok: false, reason: 'group-ambiguous' };
        return { ok: true, jid: ids[0] };
    }

    /**
     * @param {WhatsAppConnection} own
     * @param {WhatsAppMessage} message
     * @returns {Promise<BaileysContent>}
     */
    async function toContent(own, message) {
        if ('video' in message) {
            return { video: message.video, caption: message.caption, mimetype: 'video/mp4' };
        }
        if ('image' in message) {
            return { image: message.image, caption: message.caption };
        }
        if (!message.preview) return { text: message.text, linkPreview: null };

        const { url, title, description, image } = message.preview;
        /** @type {LinkThumbnail} */
        let thumbnail = {};
        if (image) {
            try {
                thumbnail = await own.linkThumbnail(image);
            } catch (err) {
                logger.warn('[whatsapp] Link preview image failed; sending without it', {
                    error: errorMessage(err)
                });
            }
        }
        return {
            text: message.text,
            linkPreview: {
                'canonical-url': url,
                'matched-text': url,
                title,
                description,
                ...thumbnail
            }
        };
    }

    /**
     * @param {string} groupName
     * @param {WhatsAppMessage} message
     * @returns {Promise<WhatsAppSendResult>}
     */
    async function deliver(groupName, message) {
        const own = conn;
        if (status !== 'connected' || !own) return { ok: false, reason: 'not-connected' };

        let jid;
        if (devDestination) {
            jid = `${devDestination.replace(/\D/g, '')}@s.whatsapp.net`;
            logger.warn('[whatsapp] WHATSAPP_DEV_DESTINATION is set: redirecting send', {
                groupName
            });
        } else {
            const target = await resolveGroup(groupName);
            if (!target.ok) {
                logger.error('[whatsapp] Cannot send: group unusable', {
                    groupName,
                    reason: target.reason
                });
                return target;
            }
            jid = target.jid;
        }

        try {
            const result = await own.sendMessage(jid, await toContent(own, message));
            const id = result?.key?.id;
            if (id) {
                sent.set(id, result.message);
                if (sent.size > SENT_CACHE_SIZE) {
                    const oldest = sent.keys().next().value;
                    if (oldest !== undefined) sent.delete(oldest);
                }
            }
            logger.info('[whatsapp] Sent', { groupName, kind: kindOf(message) });
            return { ok: true };
        } catch (err) {
            logger.error('[whatsapp] Send failed', {
                groupName,
                kind: kindOf(message),
                error: errorMessage(err)
            });
            return { ok: false, reason: 'send-failed' };
        }
    }

    return {
        async start() {
            if (status !== 'disabled') return;
            halted = false;
            await openConnection();
        },

        stop() {
            halted = true;
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = null;
            conn?.end();
            conn = null;
        },

        getStatus() {
            return {
                status,
                account: status === 'connected' ? accountOf(conn?.userId) : null
            };
        },

        send(groupName, message) {
            const result = queue.then(() => deliver(groupName, message));
            queue = result.then(() => (sendGapMs > 0 ? sleep(sendGapMs) : undefined));
            return result;
        },

        async checkTarget(groupName) {
            if (status !== 'connected') return 'not-connected';
            try {
                await refreshGroups();
            } catch {
                return 'not-connected';
            }
            const count = groups.get(groupName)?.length ?? 0;
            if (count === 0) return 'not-found';
            return count > 1 ? 'ambiguous' : 'valid';
        },

        async listTargets() {
            if (status !== 'connected') return null;
            await refreshGroups();
            return [...groups.keys()].sort((a, b) => a.localeCompare(b));
        },

        getSentMessage
    };
}

/**
 * '27820000000:5@s.whatsapp.net' → '27820000000'
 * @param {string | undefined} jid
 * @returns {string | null}
 */
function accountOf(jid) {
    return jid ? jid.split(/[:@]/)[0] : null;
}

/** @param {WhatsAppMessage} message */
function kindOf(message) {
    if ('video' in message) return 'video';
    if ('image' in message) return 'image';
    return 'text';
}

/**
 * Baileys expects a pino-shaped logger. Route its warnings and errors into ours and drop the
 * rest - at info and below it is very chatty.
 * @type {import('baileys').SocketConfig['logger']}
 */
const baileysLogger = {
    level: 'warn',
    child() {
        return baileysLogger;
    },
    trace() {},
    debug() {},
    info() {},
    /** @param {unknown} obj @param {string} [msg] */
    warn(obj, msg) {
        logger.warn(`[whatsapp:baileys] ${msg ?? (typeof obj === 'string' ? obj : '')}`);
    },
    /** @param {unknown} obj @param {string} [msg] */
    error(obj, msg) {
        logger.error(`[whatsapp:baileys] ${msg ?? (typeof obj === 'string' ? obj : '')}`);
    }
};

/**
 * The real connection: a Baileys socket behind the WhatsAppConnection surface.
 * @param {ConnectContext} ctx
 * @returns {Promise<WhatsAppConnection>}
 */
async function connectBaileys({ authPath, getSentMessage }) {
    const {
        default: makeWASocket,
        useMultiFileAuthState,
        fetchLatestBaileysVersion,
        Browsers,
        prepareWAMessageMedia
    } = await import('baileys');

    const { state, saveCreds } = await useMultiFileAuthState(authPath);

    // Baileys bundles a WhatsApp Web version that can lag behind; prefer the live one.
    /** @type {[number, number, number] | undefined} */
    let version;
    try {
        ({ version } = await fetchLatestBaileysVersion());
    } catch (err) {
        logger.warn('[whatsapp] Could not fetch the WA Web version; using the bundled one', {
            error: errorMessage(err)
        });
    }

    const sock = makeWASocket({
        auth: state,
        version,
        browser: Browsers.ubuntu('Leagr'),
        logger: baileysLogger,
        markOnlineOnConnect: false,
        // Don't request the full chat archive. Leave shouldSyncHistoryMessage at its default:
        // disabling every history sync starves Baileys of LID mappings, and it warns that this
        // causes session errors.
        syncFullHistory: false,
        getMessage: async (key) =>
            /** @type {import('baileys').proto.IMessage | undefined} */ (
                key.id ? getSentMessage(key.id) : undefined
            )
    });
    sock.ev.on('creds.update', saveCreds);

    return {
        get userId() {
            return sock.user?.id;
        },
        onUpdate(handler) {
            sock.ev.on('connection.update', ({ connection, qr, lastDisconnect }) => {
                // Baileys reports the reason as a Boom error; keep only its status code.
                const error = lastDisconnect?.error;
                const statusCode =
                    error && 'output' in error ? error.output?.statusCode : undefined;
                handler({ connection, qr, statusCode });
            });
        },
        async sendMessage(jid, content) {
            return await sock.sendMessage(jid, content);
        },
        async fetchGroups() {
            const all = await sock.groupFetchAllParticipating();
            return Object.values(all).map((g) => ({ id: g.id, subject: g.subject }));
        },
        async linkThumbnail(image) {
            // Uploads the full image as a link thumbnail, so the preview renders large.
            const { imageMessage } = await prepareWAMessageMedia(
                { image },
                { upload: sock.waUploadToServer, mediaTypeOverride: 'thumbnail-link' }
            );
            if (!imageMessage) return {};
            return {
                jpegThumbnail: imageMessage.jpegThumbnail
                    ? Buffer.from(imageMessage.jpegThumbnail)
                    : undefined,
                highQualityThumbnail: imageMessage
            };
        },
        end() {
            sock.end(undefined);
        }
    };
}

/** Default auth-state location, inside the data directory (gitignored; reserved league name). */
export const DEFAULT_AUTH_PATH = join(process.cwd(), 'data', 'whatsapp-auth');

/** @type {WhatsAppClient} */
const disabledClient = {
    async start() {},
    stop() {},
    getStatus: () => ({ status: 'disabled', account: null }),
    send: async () => ({ ok: false, reason: 'disabled' }),
    checkTarget: async () => 'disabled',
    listTargets: async () => null,
    getSentMessage: () => undefined
};

/** @type {WhatsAppClient | null} */
let active = null;

/**
 * Start the process-wide client (replacing any previous one).
 * @param {Parameters<typeof createWhatsAppClient>[0]} options
 * @returns {WhatsAppClient}
 */
export function startWhatsApp(options) {
    active?.stop();
    active = createWhatsAppClient(options);
    void active.start();
    return active;
}

export function stopWhatsApp() {
    active?.stop();
    active = null;
}

/**
 * The process-wide client; a disabled stand-in when WhatsApp is not running.
 * @returns {WhatsAppClient}
 */
export function getWhatsApp() {
    return active ?? disabledClient;
}
