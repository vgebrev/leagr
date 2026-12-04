import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Mutex } from 'async-mutex';

/**
 * Which soundtrack a league's next draw video gets: a shuffled list played through in order,
 * then reshuffled (the same idea as the team-name noun pool), so every track is heard before
 * any repeats. Stored per league in data/{leagueId}/soundtrack-pool.json.
 *
 * The library lives with the capture service; the app asks it for the track names and keeps
 * the pool here, because the capture container is stateless and replaced on every deploy.
 */

/** @typedef {{shuffled: string[], index: number}} SoundtrackPoolState */

const FILE_NAME = 'soundtrack-pool.json';

/**
 * @param {{dataRoot?: string, random?: () => number}} [options]
 * @returns {{next: (leagueId: string, tracks: string[]) => Promise<string | null>}}
 */
export function createSoundtrackPool({
    dataRoot = path.join(process.cwd(), 'data'),
    random = Math.random
} = {}) {
    /** @type {Map<string, Mutex>} */
    const mutexes = new Map();

    /**
     * Fisher-Yates.
     * @param {string[]} items
     * @returns {string[]}
     */
    function shuffle(items) {
        const result = [...items];
        for (let i = result.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [result[i], result[j]] = [result[j], result[i]];
        }
        return result;
    }

    /**
     * @param {string} file
     * @returns {Promise<SoundtrackPoolState | null>}
     */
    async function load(file) {
        try {
            const state = JSON.parse(await readFile(file, 'utf8'));
            const valid =
                Array.isArray(state?.shuffled) &&
                state.shuffled.every((/** @type {unknown} */ t) => typeof t === 'string') &&
                Number.isInteger(state.index);
            return valid ? state : null;
        } catch {
            return null;
        }
    }

    /**
     * @param {string[]} a
     * @param {string[]} b
     * @returns {boolean}
     */
    function sameTracks(a, b) {
        return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
    }

    return {
        async next(leagueId, tracks) {
            if (tracks.length === 0) return null;
            const dir = path.join(dataRoot, leagueId);
            const file = path.join(dir, FILE_NAME);
            let mutex = mutexes.get(file);
            if (!mutex) mutexes.set(file, (mutex = new Mutex()));

            return mutex.runExclusive(async () => {
                let state = await load(file);
                if (!state || !sameTracks(state.shuffled, tracks)) {
                    state = { shuffled: shuffle(tracks), index: 0 };
                } else if (state.index >= state.shuffled.length) {
                    const last = state.shuffled.at(-1);
                    const shuffled = shuffle(tracks);
                    // Don't play the same track twice in a row across the reshuffle
                    if (shuffled.length > 1 && shuffled[0] === last) {
                        [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
                    }
                    state = { shuffled, index: 0 };
                }

                const track = state.shuffled[state.index];
                const saved = { shuffled: state.shuffled, index: state.index + 1 };
                await mkdir(dir, { recursive: true });
                const temp = `${file}.tmp`;
                await writeFile(temp, JSON.stringify(saved, null, 2));
                await rename(temp, file);
                return track;
            });
        }
    };
}
