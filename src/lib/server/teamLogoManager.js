import path from 'path';
import { errorMessage, errorCode } from '#lib/shared/helpers.js';
import fs from 'fs/promises';
import { Mutex } from 'async-mutex';
import { getLeagueDataPath } from './league.js';
import { generateTeamLogo, pickBadgeShapes } from './openaiImageClient.js';
import { removeCornerBackground } from './imageProcessor.js';
import { logger } from './logger.js';
import { OPENAI_API_KEY, OPENAI_MODEL } from '$app/env/private';

/**
 * How long the draw-media pipeline waits for a draw's logos before giving up and treating
 * them as 'partial', so a hung image request can never hold the draw media back indefinitely.
 */
export const LOGO_WAIT_CEILING_MS = 5 * 60 * 1000;

const logosMutexes = new Map();

/**
 * Team logo management service.
 * Owns all logo business logic: storage, retrieval, and AI generation.
 */
export class TeamLogoManager {
    constructor() {
        /** @type {string | null} */
        this.leagueId = null;
    }

    /**
     * @param {string} leagueId
     * @returns {TeamLogoManager}
     */
    setLeague(leagueId) {
        this.leagueId = leagueId;
        return this;
    }

    getDataPath() {
        if (!this.leagueId) throw new Error('League ID must be set before accessing data path');
        return getLeagueDataPath(this.leagueId);
    }

    getLogosMutex() {
        if (!this.leagueId) throw new Error('League ID must be set before accessing mutex');
        const key = `logos-${this.leagueId}`;
        if (!logosMutexes.has(key)) {
            logosMutexes.set(key, new Mutex());
        }
        return logosMutexes.get(key);
    }

    getLogosMetadataPath() {
        return path.join(this.getDataPath(), 'logos.json');
    }

    getLogosDir() {
        return path.join(this.getDataPath(), 'logos');
    }

    getOpenAIOutputDir() {
        return path.join(this.getLogosDir(), 'openai-output');
    }

    /**
     * Composite key from date + team name.
     * @param {string} date - YYYY-MM-DD
     * @param {string} teamName - e.g. "blue wolves"
     * @returns {string}
     */
    getLogoKey(date, teamName) {
        return `${date}_${teamName}`;
    }

    async loadLogosUnsafe() {
        try {
            const raw = await fs.readFile(this.getLogosMetadataPath(), 'utf-8');
            return JSON.parse(raw);
        } catch (err) {
            if (errorCode(err) === 'ENOENT') return {};
            throw err;
        }
    }

    async loadLogos() {
        return await this.getLogosMutex().runExclusive(() => this.loadLogosUnsafe());
    }

    /** @param {LogosMap} logos */
    async saveLogosUnsafe(logos) {
        await fs.writeFile(this.getLogosMetadataPath(), JSON.stringify(logos, null, 2));
    }

    /**
     * Check whether a logo already exists for a date + team.
     * @param {string} date
     * @param {string} teamName
     * @returns {Promise<boolean>}
     */
    async hasLogo(date, teamName) {
        const logos = await this.loadLogos();
        return !!logos[this.getLogoKey(date, teamName)];
    }

    /**
     * Get logo filename for a date + team, or null if not generated yet.
     * @param {string} date
     * @param {string} teamName
     * @returns {Promise<string | null>}
     */
    async getLogo(date, teamName) {
        const logos = await this.loadLogos();
        return logos[this.getLogoKey(date, teamName)] ?? null;
    }

    /**
     * Persist a logo image buffer and record it in the metadata.
     * @param {string} date
     * @param {string} teamName
     * @param {Buffer} buffer - Raw image bytes (PNG from OpenAI)
     * @returns {Promise<string>} Saved filename
     */
    async saveLogo(date, teamName, buffer) {
        return await this.getLogosMutex().runExclusive(async () => {
            const logos = await this.loadLogosUnsafe();
            const key = this.getLogoKey(date, teamName);

            // Clean up any previously generated logo for this key
            if (logos[key]) {
                try {
                    await fs.unlink(path.join(this.getLogosDir(), logos[key]));
                } catch {
                    // Ignore missing files
                }
            }

            await fs.mkdir(this.getLogosDir(), { recursive: true });

            const safeKey = key.replace(/[^a-z0-9_-]/gi, '_');
            const filename = `${safeKey}.webp`;
            await fs.writeFile(path.join(this.getLogosDir(), filename), buffer);

            logos[key] = filename;
            await this.saveLogosUnsafe(logos);
            return filename;
        });
    }

    /**
     * Returns a map of teamName → filename for all logos on a given date.
     * @param {string} date
     * @returns {Promise<Record<string, string>>}
     */
    async getLogosForDate(date) {
        const logos = await this.loadLogos();
        const prefix = `${date}_`;
        /** @type {Record<string, string>} */
        const result = {};
        for (const [key, filename] of Object.entries(logos)) {
            if (key.startsWith(prefix)) {
                result[key.slice(prefix.length)] = filename;
            }
        }
        return result;
    }

    /**
     * @param {string} filename
     * @returns {string}
     */
    getLogoFilePath(filename) {
        return path.join(this.getLogosDir(), filename);
    }

    /**
     * Save the raw OpenAI-generated image for archival (no mutex needed — no metadata update).
     * @param {string} date
     * @param {string} teamName
     * @param {Buffer} buffer
     */
    async saveRawLogo(date, teamName, buffer) {
        const dir = this.getOpenAIOutputDir();
        await fs.mkdir(dir, { recursive: true });
        const safeKey = this.getLogoKey(date, teamName).replace(/[^a-z0-9_-]/gi, '_');
        await fs.writeFile(path.join(dir, `${safeKey}.webp`), buffer);
    }

    /**
     * Generate logos for all teams in a draw that don't already have one.
     * Assigns a distinct random badge shape to each team.
     * Errors per team are logged and swallowed so a single failure doesn't
     * block the others.
     *
     * Intended to be called fire-and-forget from the teams POST handler.
     *
     * Resolves once every team's logo has been saved or has failed, with the outcome the
     * draw-media pipeline waits on: 'ready' (every team has a logo), 'partial' (at least one
     * failed) or 'disabled' (no API key, so nothing was attempted). Never rejects for a
     * single team's failure.
     *
     * @param {string} date
     * @param {Record<string, string[]>} teams - { teamName: playerNames[] }
     * @returns {Promise<DrawLogosOutcome>}
     */
    async generateLogosForDraw(date, teams) {
        // Without a key there is nothing to call, so bail before spawning a request
        // per team that would each throw. Narrowing here also gives generateTeamLogo
        // the plain string it requires - OPENAI_API_KEY is optional in src/env.js.
        const apiKey = OPENAI_API_KEY;
        if (!apiKey) {
            logger.info('[teamLogos] Skipping logo generation - OPENAI_API_KEY is not set', {
                date
            });
            return 'disabled';
        }

        const teamNames = Object.keys(teams);
        const shapes = pickBadgeShapes(teamNames.length);

        logger.info('[teamLogos] Starting logo generation', { date, teams: teamNames, shapes });

        const results = await Promise.all(
            teamNames.map(async (teamName, i) => {
                try {
                    if (await this.hasLogo(date, teamName)) {
                        logger.info('[teamLogos] Skipping, logo already exists', { teamName });
                        return true;
                    }
                    const rawBuffer = await generateTeamLogo(
                        teamName,
                        shapes[i],
                        apiKey,
                        OPENAI_MODEL
                    );
                    await this.saveRawLogo(date, teamName, rawBuffer);
                    const processedBuffer = await removeCornerBackground(rawBuffer);
                    const filename = await this.saveLogo(date, teamName, processedBuffer);
                    logger.info('[teamLogos] Saved logo', { teamName, filename });
                    return true;
                } catch (err) {
                    logger.error(`[teamLogos] Failed to generate logo for "${teamName}"`, {
                        error: errorMessage(err),
                        stack: err instanceof Error ? err.stack : undefined
                    });
                    return false;
                }
            })
        );

        /** @type {DrawLogosOutcome} */
        const outcome = results.every(Boolean) ? 'ready' : 'partial';
        logger.info('[teamLogos] Logo generation complete', { date, teams: teamNames, outcome });
        return outcome;
    }
}

/**
 * @returns {TeamLogoManager}
 */
export function createTeamLogoManager() {
    return new TeamLogoManager();
}
