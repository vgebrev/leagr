import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSoundtrackPool } from '#lib/server/soundtrackPool.js';

const TRACKS = ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3'];

describe('soundtrack pool', () => {
    /** @type {string} */
    let dataRoot;
    beforeEach(async () => {
        dataRoot = await mkdtemp(path.join(tmpdir(), 'pool-'));
        await mkdir(path.join(dataRoot, 'pirates'));
    });
    afterEach(() => rm(dataRoot, { recursive: true, force: true }));

    /** @param {number} n */
    async function draw(n, pool = createSoundtrackPool({ dataRoot }), tracks = TRACKS) {
        const picks = [];
        for (let i = 0; i < n; i++) picks.push(await pool.next('pirates', tracks));
        return picks;
    }

    it('plays every track once before any repeats', async () => {
        const picks = await draw(4);
        expect([...picks].sort()).toEqual(TRACKS);
    });

    it('reshuffles when the list is used up, never repeating across the boundary', async () => {
        for (let round = 0; round < 20; round++) {
            await rm(path.join(dataRoot, 'pirates', 'soundtrack-pool.json'), { force: true });
            const picks = await draw(8);
            expect([...picks.slice(4)].sort()).toEqual(TRACKS);
            expect(picks[4]).not.toBe(picks[3]);
        }
    });

    it('keeps its place across instances (and restarts)', async () => {
        const first = await draw(2);
        const rest = await draw(2, createSoundtrackPool({ dataRoot }));
        expect([...first, ...rest].sort()).toEqual(TRACKS);
    });

    it('starts afresh when the library changes', async () => {
        await draw(2);
        const picks = await draw(3, undefined, ['x.mp3', 'y.mp3', 'z.mp3']);
        expect([...picks].sort()).toEqual(['x.mp3', 'y.mp3', 'z.mp3']);
    });

    it('is null for an empty library', async () => {
        expect(await createSoundtrackPool({ dataRoot }).next('pirates', [])).toBeNull();
    });

    it('stores the pool per league', async () => {
        await draw(1);
        const stored = JSON.parse(
            await readFile(path.join(dataRoot, 'pirates', 'soundtrack-pool.json'), 'utf8')
        );
        expect(stored).toMatchObject({ index: 1 });
        expect([...stored.shuffled].sort()).toEqual(TRACKS);
    });

    it('recovers from a corrupt pool file', async () => {
        const { writeFile } = await import('node:fs/promises');
        await writeFile(path.join(dataRoot, 'pirates', 'soundtrack-pool.json'), '{not json');
        expect(TRACKS).toContain(await createSoundtrackPool({ dataRoot }).next('pirates', TRACKS));
    });

    it('hands out distinct tracks to concurrent callers', async () => {
        const pool = createSoundtrackPool({ dataRoot });
        const picks = await Promise.all(TRACKS.map(() => pool.next('pirates', TRACKS)));
        expect([...picks].sort()).toEqual(TRACKS);
    });
});
