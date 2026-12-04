import { logger } from './logger.js';
import { errorMessage } from '#lib/shared/helpers.js';

/**
 * In-process application event bus.
 *
 * Producers (API routes, the scheduler) emit domain events without knowing who listens;
 * consumers (notifications, logging) subscribe. The bus guarantees that nothing downstream
 * can fail or delay a producer: `emit` is synchronous, and each listener is isolated so a
 * throw or a rejected promise is logged and swallowed.
 *
 * Events are not persisted. One in flight during a restart is lost - acceptable for
 * notifications; the scheduler keeps its own durable state so time-based events survive.
 *
 * See tasks/202604290819-whatsapp-integration-adr.md.
 */

/**
 * @template {keyof AppEventMap} K
 * @typedef {(payload: AppEventMap[K]) => void | Promise<void>} AppEventListener
 */

/**
 * Every event name, for consumers that subscribe to all of them (event logging). Written
 * as an object so the type checker fails if an event is added to AppEventMap but not here.
 * @satisfies {Record<keyof AppEventMap, true>}
 */
const EVENT_NAMES = {
    'registration.opened': true,
    'teams.drawn': true,
    'player.removed': true
};

/** @type {ReadonlyArray<keyof AppEventMap>} */
export const APP_EVENT_NAMES = /** @type {Array<keyof AppEventMap>} */ (Object.keys(EVENT_NAMES));

/**
 * @typedef {object} EventBus
 * @property {<K extends keyof AppEventMap>(name: K, listener: AppEventListener<K>) => () => void} on
 *   Subscribe; returns an unsubscribe function.
 * @property {<K extends keyof AppEventMap>(name: K, payload: AppEventMap[K]) => void} emit
 *   Deliver to every current listener. Never throws.
 */

/**
 * @returns {EventBus}
 */
export function createEventBus() {
    /** @type {Map<keyof AppEventMap, Set<AppEventListener<any>>>} */
    const listeners = new Map();

    /**
     * @param {keyof AppEventMap} name
     * @param {unknown} err
     */
    const logFailure = (name, err) =>
        logger.error(`[events] Listener for "${name}" failed`, {
            error: errorMessage(err),
            stack: err instanceof Error ? err.stack : undefined
        });

    return {
        on(name, listener) {
            let set = listeners.get(name);
            if (!set) {
                set = new Set();
                listeners.set(name, set);
            }
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        },

        emit(name, payload) {
            const set = listeners.get(name);
            if (!set) return;
            // Snapshot, so a listener unsubscribing mid-emit cannot skip its neighbour.
            for (const listener of [...set]) {
                try {
                    const result = listener(payload);
                    if (result && typeof result.then === 'function') {
                        result.then(undefined, (err) => logFailure(name, err));
                    }
                } catch (err) {
                    logFailure(name, err);
                }
            }
        }
    };
}

/** The process-wide bus. Tests should use their own via createEventBus(). */
export const appEvents = createEventBus();
