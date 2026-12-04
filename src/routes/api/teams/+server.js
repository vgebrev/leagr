import { error, isHttpError, json } from '@sveltejs/kit';
import { toApiError } from '#lib/server/apiError.js';
import { createPlayerManager, PlayerError } from '#lib/server/playerManager.js';
import { createTeamGenerator, TeamError } from '#lib/server/teamGenerator.js';
import { createPlayerAccessControl } from '#lib/server/playerAccessControl.js';
import { buildTeamGenerationContext } from '#lib/server/teamGenerationContext.js';
import { createTeamLogoManager, LOGO_WAIT_CEILING_MS } from '#lib/server/teamLogoManager.js';
import { validateLeagueForAPI } from '#lib/server/league.js';
import { logger } from '#lib/server/logger.js';
import { data } from '#lib/server/data.js';
import { appEvents } from '#lib/server/events.js';
import { errorMessage, settleWithin } from '#lib/shared/helpers.js';
import {
    validateDateParameter,
    parseRequestBody,
    validateRequestBody,
    validateCompetitionOperationsAllowed,
    validateTeamDrawAllowed
} from '#lib/shared/validation.js';

export const GET = async ({ url, locals }) => {
    const { leagueId, isValid } = validateLeagueForAPI(locals);
    if (!isValid) {
        return error(404, 'League not found');
    }

    const dateValidation = validateDateParameter(url.searchParams);
    if (!dateValidation.isValid) {
        return error(400, dateValidation.error);
    }

    // Check for optional teamName filter
    const teamName = url.searchParams.get('teamName');

    try {
        const manager = createPlayerManager()
            .setDate(dateValidation.date)
            .setLeague(leagueId)
            .setAccessControl(
                createPlayerAccessControl().setContext(
                    dateValidation.date,
                    leagueId,
                    locals.clientId,
                    false
                )
            );

        const enhancedData = await manager.getAllDataWithElo();
        const ownedByMe = await manager.getOwnedPlayersForCurrentClient();

        // If teamName is specified, filter to only return that team's data
        if (teamName) {
            const teamData = enhancedData.teams[teamName];
            if (!teamData) {
                return error(404, `Team "${teamName}" not found`);
            }
            return json({
                teams: { [teamName]: teamData },
                ownedByMe
            });
        }

        return json({ ...enhancedData, ownedByMe });
    } catch (err) {
        return toApiError(err, 'Failed to fetch teams');
    }
};

export const POST = async ({ request, url, locals }) => {
    const { leagueId, isValid } = validateLeagueForAPI(locals);
    if (!isValid) {
        return error(404, 'League not found');
    }

    const dateValidation = validateDateParameter(url.searchParams);
    if (!dateValidation.isValid) {
        return error(400, dateValidation.error);
    }

    const bodyParseResult = await parseRequestBody(request);
    if (!bodyParseResult.isValid) {
        return error(400, bodyParseResult.error);
    }

    // Validate request body structure
    const bodyValidation = validateRequestBody(bodyParseResult.data, ['method', 'teamConfig']);
    if (!bodyValidation.isValid) {
        return error(400, `Invalid request body: ${bodyValidation.errors.join(', ')}`);
    }

    const { method, teamConfig } = bodyParseResult.data;

    if (!['random', 'seeded'].includes(method)) {
        return error(400, 'Invalid method. Must be "random" or "seeded"');
    }

    if (!teamConfig.teams || !teamConfig.teamSizes || !Array.isArray(teamConfig.teamSizes)) {
        return error(400, 'Invalid teamConfig. Must include teams and teamSizes array');
    }

    try {
        // Get player data, settings, and rankings
        const playerManager = createPlayerManager()
            .setDate(dateValidation.date)
            .setLeague(leagueId);

        const gameData = await playerManager.getData({
            players: true,
            teams: false,
            settings: true
        });

        const settings = gameData.settings;
        const players = gameData.players;
        if (!settings || !players) {
            return error(500, 'Session data could not be loaded');
        }

        // Validate if operations are allowed based on competition end state
        const operationValidation = validateCompetitionOperationsAllowed(
            dateValidation.date,
            settings,
            locals.adminUnlockDate
        );
        if (!operationValidation.isValid) {
            return error(400, operationValidation.error);
        }

        const drawValidation = validateTeamDrawAllowed(
            dateValidation.date,
            settings,
            locals.isAdmin ?? false
        );
        if (!drawValidation.isValid) {
            return error(401, drawValidation.error);
        }

        // Build shared generation context (rankings, previous-year rankings, teammate history).
        // Teammate history is only needed for seeded (variance-conscious) draws.
        const { rankings, previousYearRankings, teammateHistory, overduePairs } =
            await buildTeamGenerationContext({
                leagueId,
                date: dateValidation.date,
                includeTeammateHistory: method === 'seeded'
            });

        // Get eligible players (respecting player limit)
        const effectivePlayerLimit =
            settings[dateValidation.date]?.playerLimit || settings.playerLimit;
        const eligiblePlayers = players.available.slice(
            0,
            Math.min(players.available.length, effectivePlayerLimit)
        );

        // Generate teams with history recording enabled
        const teamGenerator = createTeamGenerator()
            .setLeague(leagueId)
            .setSettings(settings)
            .setPlayers(eligiblePlayers)
            .setRankings(rankings)
            .setPreviousYearRankings(previousYearRankings)
            .setTeammateHistory(teammateHistory)
            .setOverduePairs(overduePairs)
            .setHistoryRecording(true);

        const result = await teamGenerator.generateTeams(method, teamConfig);

        // Store the generated teams and draw history
        await data.set('teams', dateValidation.date, result.teams, {}, true, leagueId);

        // Store draw history if it exists
        if (result.drawHistory) {
            await data.set(
                'drawHistory',
                dateValidation.date,
                result.drawHistory,
                {},
                true,
                leagueId
            );
        }

        // Logo generation runs in the background (the response never waits for it). Its
        // outcome is kept, not discarded: teams.drawn is raised once the logos have settled,
        // so the draw replay is recorded with them in place.
        /** @type {Promise<DrawLogosOutcome>} */
        let logosSettled;
        if (settings.teamLogos?.enabled) {
            logger.info('[teamLogos] Logo generation enabled, triggering for draw', {
                date: dateValidation.date,
                teams: Object.keys(result.teams)
            });
            logosSettled = createTeamLogoManager()
                .setLeague(leagueId)
                .generateLogosForDraw(dateValidation.date, result.teams)
                .catch((err) => {
                    logger.error('[teamLogos] Unhandled error in generateLogosForDraw', {
                        error: errorMessage(err)
                    });
                    return /** @type {DrawLogosOutcome} */ ('partial');
                });
        } else {
            logger.info('[teamLogos] Logo generation disabled, skipping', {
                teamLogos: settings.teamLogos
            });
            logosSettled = Promise.resolve('disabled');
        }
        const drawDate = dateValidation.date;
        void settleWithin(
            logosSettled,
            LOGO_WAIT_CEILING_MS,
            /** @type {const} */ ('partial')
        ).then((logos) => appEvents.emit('teams.drawn', { leagueId, date: drawDate, logos }));

        // Validate and clean-up any inconsistencies
        await playerManager.validateAndCleanup();

        // Get the enhanced data with ELO ratings for the response
        const enhancedData = await playerManager.getAllDataWithElo();
        const ownedByMe = await playerManager.getOwnedPlayersForCurrentClient();

        return json({
            teams: enhancedData.teams,
            config: result.config,
            ownedByMe
        });
    } catch (err) {
        console.error('Error generating teams:', err);

        // Re-throw SvelteKit HTTP errors (validation, auth) so the framework returns them correctly
        if (isHttpError(err)) {
            throw err;
        }

        // Handle known error types with their specific status codes
        if (err instanceof TeamError || err instanceof PlayerError) {
            return error(err.statusCode, err.message);
        }

        // Handle unexpected errors with a generic message
        return error(500, 'Failed to generate teams');
    }
};
