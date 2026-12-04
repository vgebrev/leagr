import { appEvents, APP_EVENT_NAMES } from './events.js';
import { createScheduler } from './scheduler.js';
import { logger } from './logger.js';
import { startWhatsApp, stopWhatsApp } from './whatsapp.js';
import { createNotifications } from './notifications.js';

/**
 * Long-running server-side services, started once from the `init` hook in hooks.server.js:
 * event logging, the scheduler, the WhatsApp connection and the notifications that use it.
 *
 * Kept out of hooks.server.js so it can be tested, and idempotent so a dev-server hook
 * reload never leaves two schedulers ticking.
 */

/** @typedef {{stop: () => void}} BackgroundServices */

/** @type {BackgroundServices | null} */
let current = null;

/**
 * @param {object} options
 * @param {boolean} options.schedulerEnabled
 * @param {{authPath: string, devDestination?: string} | null} [options.whatsapp]
 *   WhatsApp adapter options, or null/absent to leave WhatsApp off
 * @param {import('./events.js').EventBus} [options.bus]
 * @returns {BackgroundServices}
 */
export function startBackgroundServices({ schedulerEnabled, whatsapp = null, bus = appEvents }) {
    current?.stop();

    const unsubscribers = APP_EVENT_NAMES.map((name) =>
        bus.on(name, (payload) => logger.info(`[events] ${name}`, payload))
    );

    const scheduler = schedulerEnabled ? createScheduler({ bus }) : null;
    scheduler?.start();
    if (!scheduler) logger.info('[scheduler] Disabled (SCHEDULER_ENABLED)');

    if (whatsapp) {
        startWhatsApp(whatsapp);
        unsubscribers.push(createNotifications({ bus }).register());
    } else {
        logger.info('[whatsapp] Disabled (WHATSAPP_ENABLED)');
    }

    /** @type {BackgroundServices} */
    const handle = {
        stop() {
            for (const off of unsubscribers) off();
            scheduler?.stop();
            if (whatsapp) stopWhatsApp();
            if (current === handle) current = null;
        }
    };
    current = handle;
    return handle;
}
