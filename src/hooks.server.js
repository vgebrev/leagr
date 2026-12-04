import { randomUUID } from 'node:crypto';
import { getLeagueInfo, extractLeagueId } from '#lib/server/league.js';
import { stripPort } from '#lib/server/requestIp.js';
import { initializeEmailService } from '#lib/server/email.js';
import { logger, initializeLogger } from '#lib/server/logger.js';
import { startBackgroundServices } from '#lib/server/backgroundServices.js';
import { DEFAULT_AUTH_PATH } from '#lib/server/whatsapp.js';
import { building, dev } from '$app/env';
import {
    SESSION_COOKIE,
    SESSION_MAX_AGE,
    createSessionToken,
    isValidSessionToken
} from '#lib/server/session.js';

const rateLimitMap = new Map();
// Rule-based rate limiting configuration (first match wins)
/**
 * @typedef {Object} RateRule
 * @property {string} verb - HTTP method, or '*' for any
 * @property {RegExp} routePattern
 * @property {number} maxRequests
 * @property {number} duration - Window length in ms
 * @property {string} message
 * @property {(url: URL) => string} [keyExtractor] - Extra key component, e.g. the session date
 * @property {boolean} [ipOnly] - Key on IP alone rather than ip+clientId
 */

/** @type {RateRule[]} */
const RATE_RULES = [
    {
        verb: 'POST',
        routePattern: /^\/api\/players(?:\/|$)/,
        maxRequests: 100,
        duration: 60 * 60 * 1000, // 1 hour
        message:
            "You've already added a player recently. Please use the share link to invite other players.",
        keyExtractor: (/** @type {URL} */ url) => url.searchParams.get('date') || 'no-date' // Include date in rate limit key
        // Uses ip+clientId key so different people on the same network get separate quotas
    },
    {
        verb: '*',
        routePattern: /^\/api\//,
        maxRequests: 60,
        duration: 60 * 1000, // 1 minute
        message: 'Too many requests.',
        ipOnly: true // Keyed on IP alone so UUID rotation cannot bypass this limit
    }
];

const allowedOrigin = process.env.ALLOWED_ORIGIN || import.meta.env.VITE_ALLOWED_ORIGIN;
// SESSION_SECRET signs HttpOnly session cookies issued to first-party clients.
const SESSION_SECRET = process.env.SESSION_SECRET || import.meta.env.VITE_SESSION_SECRET;
const APP_URL = process.env.APP_URL || import.meta.env.VITE_APP_URL;
const IS_HTTPS = APP_URL?.startsWith('https://') ?? true;
const MAILGUN_API_KEY = process.env.MAILGUN_API_KEY || import.meta.env.VITE_MAILGUN_SENDING_KEY;
const MAILGUN_DOMAIN = process.env.MAILGUN_DOMAIN || import.meta.env.VITE_MAILGUN_DOMAIN;
const LOG_LEVEL = process.env.LOG_LEVEL || import.meta.env.VITE_LOG_LEVEL;

// Initialize services
initializeEmailService(MAILGUN_API_KEY, MAILGUN_DOMAIN, APP_URL);
initializeLogger(LOG_LEVEL);

/**
 * Runs once when the server starts. Starts event logging, the scheduler, which raises
 * time-based events (registration opening), and the WhatsApp connection. The scheduler is on
 * by default in production and off under the dev server; SCHEDULER_ENABLED=true|false
 * overrides either way. WhatsApp is off unless WHATSAPP_ENABLED=true. Nothing starts during
 * the build.
 * @type {import('@sveltejs/kit/hooks').ServerInit}
 */
export const init = () => {
    if (building) return;
    const schedulerSetting = process.env.SCHEDULER_ENABLED ?? (dev ? 'false' : 'true');
    startBackgroundServices({
        schedulerEnabled: schedulerSetting === 'true',
        whatsapp:
            process.env.WHATSAPP_ENABLED === 'true'
                ? {
                      authPath: process.env.WHATSAPP_AUTH_PATH || DEFAULT_AUTH_PATH,
                      devDestination: process.env.WHATSAPP_DEV_DESTINATION || undefined
                  }
                : null
    });
};

/**
 * @param {import('@sveltejs/kit').RequestEvent} event
 */
const getIp = (event) => {
    const { request } = event;
    const address =
        request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
        request.headers.get('x-real-ip') ||
        event.getClientAddress?.() ||
        'unknown';
    // The proxy appends the client's ephemeral source port, which would otherwise
    // rotate the rate-limit key on every new TCP connection.
    return stripPort(address);
};

/**
 * The first rate rule matching this request, or null when none applies.
 * @param {string} method
 * @param {string} path
 * @returns {RateRule | null}
 */
function pickRateRule(method, path) {
    const m = method.toUpperCase();
    for (const rule of RATE_RULES) {
        if ((rule.verb === '*' || rule.verb.toUpperCase() === m) && rule.routePattern.test(path)) {
            return rule;
        }
    }
    return null;
}

/**
 * @param {RateRule} rule
 * @param {string} key - ip, or ip+clientId for per-person quotas
 * @param {string} [extraKey]
 * @returns {boolean}
 */
function isRateLimitedFor(rule, key, extraKey = '') {
    const now = Date.now();
    const mapKey = `${rule.verb}:${rule.routePattern}:${key}${extraKey ? `:${extraKey}` : ''}`;
    const data = rateLimitMap.get(mapKey) || { count: 0, firstRequestTime: now };

    if (now - data.firstRequestTime > rule.duration) {
        data.count = 1;
        data.firstRequestTime = now;
    } else {
        data.count += 1;
    }

    rateLimitMap.set(mapKey, data);
    return data.count > rule.maxRequests;
}

/**
 * @param {Request} request
 * @returns {{allowed: boolean, origin: string | null}}
 */
function isOriginAllowed(request) {
    if (!allowedOrigin) return { allowed: true, origin: null };
    const origin = request.headers.get('origin');
    const referrer = request.headers.get('referer');
    const referrerBase = referrer ? new URL(referrer).origin : null;

    for (const ao of allowedOrigin.split(',')) {
        const trimmedAo = ao.trim();

        if (trimmedAo.includes('*')) {
            const pattern = trimmedAo.replace(/\*/g, '.*');
            const regex = new RegExp(`^${pattern}$`);
            if (origin && regex.test(origin)) {
                return { allowed: true, origin };
            }
            if (referrerBase && regex.test(referrerBase)) {
                return { allowed: true, origin: referrerBase };
            }
        } else {
            // Original exact match logic
            if (origin === trimmedAo) {
                return { allowed: true, origin };
            }
            if (referrerBase === trimmedAo) {
                return { allowed: true, origin: referrerBase };
            }
        }
    }

    return { allowed: false, origin: null };
}

// Public endpoints that don't require league access code
const publicEndpoints = [
    { method: '*', pattern: /^\/api\/leagues/ },
    { method: 'GET', pattern: /^\/api\/rankings\/[^/]+\/avatar$/ },
    { method: 'GET', pattern: /^\/api\/teams\/logos\// }
];

/**
 * Check if the request is for a public endpoint
 * @param {string} method - HTTP method
 * @param {string} pathname - Request pathname
 * @returns {boolean}
 */
function isPublicEndpoint(method, pathname) {
    return publicEndpoints.some(
        (endpoint) =>
            (endpoint.method === '*' || endpoint.method === method) &&
            endpoint.pattern.test(pathname)
    );
}

// Credential-bearing fields that must never reach the log file. Access codes were
// previously written to app.log in plaintext by the DEBUG body logger below.
const REDACTED_KEYS = new Set([
    'accesscode',
    'admincode',
    'newaccesscode',
    'password',
    'resetcode',
    'secret',
    'token'
]);

/**
 * Recursively replace credential values with a placeholder.
 * @param {unknown} value
 * @returns {unknown}
 */
function redactSecrets(value) {
    if (Array.isArray(value)) {
        return value.map(redactSecrets);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, val]) => [
                key,
                REDACTED_KEYS.has(key.toLowerCase()) ? '[redacted]' : redactSecrets(val)
            ])
        );
    }
    return value;
}

/**
 * Render a raw JSON request body for logging with credentials stripped.
 * @param {string} rawBody
 * @returns {string}
 */
export function sanitizeBodyForLog(rawBody) {
    try {
        return JSON.stringify(redactSecrets(JSON.parse(rawBody)));
    } catch {
        // Never log a body we could not parse — it may hold credentials in an unknown shape.
        return '[unparseable body omitted]';
    }
}

/**
 * @param {string} method
 * @param {URL} url
 * @param {string | null} leagueId
 * @param {string} ip
 * @param {number} status
 * @param {number} durationMs
 * @param {string | null} [body]
 * @param {string | null} [failureDetail] - Response body of a 5xx, so the reason is logged
 */
function logApiRequest(
    method,
    url,
    leagueId,
    ip,
    status,
    durationMs,
    body = null,
    failureDetail = null
) {
    const path = url.pathname + (url.search ? url.search : '');
    // Tag failures so a status line is greppable alongside its [ERROR] entry.
    const marker = status >= 500 ? ' FAILED' : status >= 400 ? ' REJECTED' : '';
    logger.info(
        `${method} ${path} ${status}${marker} ${durationMs}ms league=${leagueId ?? 'none'} ip=${ip}`
    );
    if (failureDetail) {
        logger.error(`${method} ${path} ${status} reason:`, failureDetail);
    }
    if (body) {
        logger.debug(`${method} ${path} body:`, sanitizeBodyForLog(body));
    }
}

export const handle = async ({ event, resolve }) => {
    const start = Date.now();
    const ip = getIp(event);
    const { url, request } = event;

    if (request.method === 'OPTIONS') {
        const { allowed, origin } = isOriginAllowed(request);
        if (url.pathname.startsWith('/api/')) {
            logApiRequest(request.method, url, null, ip, 204, Date.now() - start);
        }
        return new Response(null, {
            status: 204,
            headers: {
                'Access-Control-Allow-Origin': allowed ? origin || '*' : 'null',
                'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
                'Access-Control-Allow-Headers':
                    'Content-Type,X-CLIENT-ID,X-ADMIN-CODE,X-ADMIN-UNLOCK,Authorization',
                'Access-Control-Max-Age': '86400'
            }
        });
    }

    // Issue a signed HttpOnly session cookie on page loads so the API can verify it.
    // Cookies are scoped to the current host (per-league subdomain) automatically.
    if (!url.pathname.startsWith('/api/')) {
        const existing = event.cookies.get(SESSION_COOKIE);
        if (SESSION_SECRET && !isValidSessionToken(existing, SESSION_SECRET)) {
            event.cookies.set(SESSION_COOKIE, createSessionToken(SESSION_SECRET), {
                httpOnly: true,
                secure: IS_HTTPS,
                sameSite: 'strict',
                path: '/',
                maxAge: SESSION_MAX_AGE
            });
        }
    }

    // Extract league ID from host and load league info
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    const leagueId = extractLeagueId(host, APP_URL);
    // Add league info to event locals for use in routes
    event.locals.leagueId = leagueId;
    event.locals.leagueInfo = getLeagueInfo(leagueId);

    const { allowed, origin } = isOriginAllowed(request);

    if (url.pathname.startsWith('/api/')) {
        const isPublic = isPublicEndpoint(request.method, url.pathname);

        if (!allowed) {
            // Use 401 so the client does not treat this as a league auth failure (403 triggers logout)
            logApiRequest(request.method, url, leagueId, ip, 401, Date.now() - start);
            return new Response(JSON.stringify({ message: 'Origin not allowed' }), { status: 401 });
        }

        if (!isPublic && !isValidSessionToken(event.cookies.get(SESSION_COOKIE), SESSION_SECRET)) {
            logApiRequest(request.method, url, leagueId, ip, 401, Date.now() - start);
            return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
        }

        // Require client identification for all API endpoints (except public)
        const clientId = request.headers.get('x-client-id');
        if (!isPublic && !clientId) {
            logApiRequest(request.method, url, leagueId, ip, 400, Date.now() - start);
            return new Response(JSON.stringify({ message: 'Unidentified Client' }), {
                status: 400
            });
        }

        // Apply rule-based rate-limiting (first matching rule)
        const rule = pickRateRule(request.method, url.pathname);
        if (rule) {
            const rateLimitKey = rule.ipOnly ? ip : `${ip}|${clientId || 'public'}`;
            const extraKey = rule.keyExtractor ? rule.keyExtractor(url) : '';
            if (isRateLimitedFor(rule, rateLimitKey, extraKey)) {
                logApiRequest(request.method, url, leagueId, ip, 429, Date.now() - start);
                return new Response(JSON.stringify({ message: rule.message }), { status: 429 });
            }
        }

        // Check access code for API requests (except public endpoints)
        if (!isPublic) {
            const accessCode = request.headers.get('authorization');

            // Must have league info and access code for protected endpoints
            if (!event.locals.leagueInfo) {
                logApiRequest(request.method, url, leagueId, ip, 400, Date.now() - start);
                return new Response(JSON.stringify({ message: 'League info missing.' }), {
                    status: 400
                });
            }

            if (!accessCode) {
                logApiRequest(request.method, url, leagueId, ip, 403, Date.now() - start);
                return new Response(JSON.stringify({ message: 'League access code required.' }), {
                    status: 403
                });
            }

            if (accessCode !== event.locals.leagueInfo.accessCode) {
                logApiRequest(request.method, url, leagueId, ip, 403, Date.now() - start);
                return new Response(JSON.stringify({ message: 'Invalid league access code.' }), {
                    status: 403
                });
            }
        }

        // Admin claim via header (optional): when provided and matches, elevate privileges
        // If adminCode not configured, fallback to accessCode as admin for backward-compat
        const suppliedAdminCode = request.headers.get('x-admin-code');
        const expectedAdminCode = event.locals.leagueInfo?.adminCode; // strict: do not fallback to accessCode
        event.locals.isAdmin = Boolean(
            suppliedAdminCode && expectedAdminCode && suppliedAdminCode === expectedAdminCode
        );

        // Admin "unlock session" intent for post-session fixes. The header carries the date the
        // admin explicitly unlocked, so a stale unlock can never affect a different session.
        const suppliedUnlockDate = request.headers.get('x-admin-unlock');
        event.locals.adminUnlockDate =
            event.locals.isAdmin &&
            suppliedUnlockDate &&
            /^\d{4}-\d{2}-\d{2}$/.test(suppliedUnlockDate)
                ? suppliedUnlockDate
                : null;

        event.locals.clientId = clientId;
    }

    let requestBody = null;
    if (
        ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) &&
        url.pathname.startsWith('/api/') &&
        (request.headers.get('content-type') || '').includes('application/json')
    ) {
        try {
            requestBody = await request.clone().text();
        } catch {
            // ignore — body read failure should never affect the request
        }
    }

    let response;
    try {
        response = await resolve(event);
    } catch (err) {
        // resolve() throwing means the request never produced a Response. Record the
        // attempt here, then re-throw so handleError logs the cause with its stack.
        if (url.pathname.startsWith('/api/')) {
            logApiRequest(request.method, url, leagueId, ip, 500, Date.now() - start, requestBody);
        }
        throw err;
    }

    if (url.pathname.startsWith('/api/')) {
        // A 5xx that comes back as a Response was declared by a route - error(500, ...) is an
        // intended response, so handleError deliberately ignores it and nothing else records
        // why. Carry the reason into the log; a thrown error still logs its stack there.
        let failureDetail = null;
        if (response.status >= 500) {
            try {
                failureDetail = await response.clone().text();
            } catch {
                // ignore - reading the body must never affect the response we return
            }
        }
        logApiRequest(
            request.method,
            url,
            leagueId,
            ip,
            response.status,
            Date.now() - start,
            requestBody,
            failureDetail
        );
    }

    response.headers.set('Access-Control-Allow-Origin', allowed ? origin || '*' : 'null');
    return response;
};

/**
 * Catch-all handler for unexpected server errors.
 *
 * SvelteKit routes every error through here, but only `unknown` ones are failures:
 * `app` errors come from our own `error()` calls and `framework` errors are 404s and
 * bad requests - both intended responses, left to SvelteKit's defaults. This is the
 * single place a stack reaches the log file; routes no longer need their own console.error.
 *
 * @type {import('@sveltejs/kit/hooks').HandleServerError}
 */
export const handleError = ({ kind, error: err, event }) => {
    if (kind !== 'unknown') return;

    const errorId = randomUUID();
    const path = event.url.pathname + (event.url.search ? event.url.search : '');
    const cause =
        /** @type {{ name?: string, message?: string, apiFallbackMessage?: string, apiContext?: Record<string, unknown> } | null | undefined} */ (
            err
        );

    logger.error(
        `Unhandled 500 ${event.request.method} ${path} errorId=${errorId}`,
        {
            errorId,
            league: event.locals?.leagueId ?? 'none',
            clientId: event.locals?.clientId ?? null,
            name: cause?.name,
            message: cause?.message,
            ...(cause?.apiContext ?? {})
        },
        err instanceof Error ? err : String(err)
    );

    // apiFallbackMessage is attached by toApiError so the client still gets a
    // route-specific message instead of SvelteKit's bare "Internal Error".
    // Omit message otherwise: an explicit undefined would replace SvelteKit's default.
    return cause?.apiFallbackMessage ? { message: cause.apiFallbackMessage, errorId } : { errorId };
};
