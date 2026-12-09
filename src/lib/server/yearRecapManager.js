import fs from 'fs/promises';
import { getLeagueDataPath } from './league.js';
import { createRankingsManager } from './rankings.js';
import { createAvatarManager } from './avatarManager.js';
import { BALLER_CATEGORIES, ballerAwards, deriveBallerTops } from './momentum.js';
import { awardTotals, longestAwardStreaks } from '#lib/shared/starAwards.js';
import { isRegularPlayer, regularsReferenceDate } from '#lib/shared/regularPlayers.js';

/**
 * @typedef {Object} YearRecapSession
 * @property {string} date
 * @property {{ rounds?: Round[], 'knockout-games'?: { bracket?: KnockoutMatch[] }, knockout?: { bracket?: KnockoutMatch[] } }} [games]
 * @property {Record<string, string[]>} [teams]
 */

/**
 * @typedef {Object} YearRecapTeamStats
 * @property {string} sessionDate
 * @property {string} teamName
 * @property {number} wins
 * @property {number} draws
 * @property {number} losses
 * @property {number} goalsFor
 * @property {number} goalsAgainst
 * @property {number} goalDifference
 * @property {number} totalGames
 * @property {number} points
 * @property {number} totalAvailablePoints
 * @property {number} pointsPercentage
 * @property {string[]} players
 * @property {YearRecapTeamRecord} leagueStats
 * @property {YearRecapTeamRecord} cupStats
 */

/** @typedef {Record<string, { avatar?: string | null }>} AvatarMap */

/** Star award slides, in the order the recap shows them. */
const STAR_AWARD_SLIDE_ORDER = /** @type {BallerAwardType[]} */ ([
    'goldenGlove',
    'playmaker',
    'brickWall',
    'goldenBoot',
    'mvp'
]);

/**
 * Year Recap Manager - Handles aggregation and calculation of yearly statistics
 */
export class YearRecapManager {
    constructor() {
        this.leagueId = null;
        this.currentYear = null;
    }

    /** @returns {string} */
    #requireLeagueId() {
        if (!this.leagueId) {
            throw new Error('League ID must be set before accessing data path');
        }
        return this.leagueId;
    }

    /**
     * Set the league ID for this manager instance
     * @param {string} leagueId - League identifier
     * @returns {YearRecapManager} - Fluent interface
     */
    setLeague(leagueId) {
        this.leagueId = leagueId;
        return this;
    }

    /**
     * Get the data path for the current league
     * @returns {string} - Data path
     */
    getDataPath() {
        return getLeagueDataPath(this.#requireLeagueId());
    }

    /**
     * Load all session files for a given year
     * @param {number} year - Year to load sessions for
     * @returns {Promise<YearRecapSession[]>} - Array of session objects with date and data
     */
    async loadYearSessions(year) {
        const leagueId = this.#requireLeagueId();
        const rankingsManager = createRankingsManager().setLeague(leagueId);
        const dataPath = this.getDataPath();
        const allFiles = await fs.readdir(dataPath);
        const sessionFiles = rankingsManager.filterSessionFilesByYear(
            allFiles.filter((f) => f.match(/^\d{4}-\d{2}-\d{2}\.json$/)),
            year
        );

        /** @type {YearRecapSession[]} */
        const sessions = [];
        for (const file of sessionFiles) {
            try {
                const date = file.replace('.json', '');
                const filePath = `${dataPath}/${file}`;
                const fileContent = await fs.readFile(filePath, 'utf-8');
                const sessionData = JSON.parse(fileContent);

                // Only include sessions that have games data
                if (sessionData.games?.rounds && sessionData.teams) {
                    sessions.push({ date, ...sessionData });
                }
            } catch (error) {
                console.error(`Error loading session file ${file}:`, error);
                // Skip this file and continue
            }
        }

        return sessions;
    }

    /**
     * Generate comprehensive year recap statistics
     * @param {number} year - Year to generate statistics for
     * @returns {Promise<YearRecapData>} - Year recap statistics
     */
    async generateYearRecap(year) {
        const leagueId = this.#requireLeagueId();
        // Store year for use in other methods
        this.currentYear = year;

        const rankingsManager = createRankingsManager().setLeague(leagueId);
        const rankingsData = /** @type {RankingsData} */ (
            await rankingsManager.loadEnhancedRankings(year)
        );

        // Check if we have data for this year
        if (!rankingsData?.calculatedDates || rankingsData.calculatedDates.length === 0) {
            throw new Error('No data available for this year');
        }

        // Previous year's final ranks are Most Improved's baseline (empty when that year has no data)
        const previousRankings = await rankingsManager.loadEnhancedRankings(year - 1);

        // Load all session files for the year
        const sessions = await this.loadYearSessions(year);

        // Calculate aggregated statistics
        return await this.calculateYearStats(rankingsData, sessions, previousRankings?.players);
    }

    /**
     * Calculate comprehensive year statistics
     * @param {RankingsData} rankingsData - Current year rankings data
     * @param {YearRecapSession[]} sessions - All session data for the year
     * @param {Record<string, PlayerRankingData>} [previousPlayers] - Previous year's ranked players
     * @returns {Promise<YearRecapData>} - Comprehensive year statistics
     */
    async calculateYearStats(rankingsData, sessions, previousPlayers = {}) {
        /** @type {Record<string, any>} */
        const players = rankingsData.players || {};
        /** @type {string[]} */
        const sessionDates = rankingsData.calculatedDates || [];

        // Year Overview
        const overview = this.calculateOverview(sessionDates, sessions, players);

        // Individual Awards
        const ironManAward = await this.calculateIronManAward(players);
        const mostImproved = await this.calculateMostImproved(players, previousPlayers);
        const kingOfKings = await this.calculateKingOfKings(players);
        const playersFavourite = await this.calculatePlayersFavourite();
        const playerOfYear = await this.calculatePlayerOfYear(players);

        // Team Awards
        const teamOfYear = await this.calculateTeamOfYear(players);
        const dreamTeam = await this.calculateDreamTeam(players);
        const teamStats = await this.calculateTeamStats(sessions);
        const trueColours = await this.calculateTrueColours(sessions);

        // Other Awards
        const bottle = await this.calculateBottle();
        const starAwards = await this.calculateStarAwards(players);

        // Fun Facts
        const funFacts = this.calculateFunFacts(sessions);

        return {
            overview,
            ironManAward,
            mostImproved,
            kingOfKings,
            playersFavourite,
            playerOfYear,
            teamOfYear,
            dreamTeam,
            invincibles: teamStats.bestTeam,
            underdogs: teamStats.worstTeam,
            trueColours,
            bottle,
            starAwards,
            funFacts
        };
    }

    /**
     * Calculate year overview statistics
     * @param {string[]} sessionDates - Array of session dates
     * @param {YearRecapSession[]} sessions - All session data
     * @param {Record<string, any>} players - Player data
     * @returns {YearRecapOverview} - Overview statistics
     */
    calculateOverview(sessionDates, sessions, players) {
        return {
            totalSessions: sessionDates.length,
            totalMatches: sessions.reduce(
                (sum, s) => sum + (s.games?.rounds?.flat().length || 0),
                0
            ),
            totalPlayers: Object.keys(players).length,
            totalGoals: sessions.reduce((sum, s) => {
                return (
                    sum +
                    (s.games?.rounds?.flat().reduce((g, match) => {
                        return g + (match.homeScore || 0) + (match.awayScore || 0);
                    }, 0) || 0)
                );
            }, 0),
            totalSaves: sumOf(players, 'saveActions'),
            totalAttackActions: sumOf(players, 'offActions'),
            totalDefenseActions: sumOf(players, 'defActions'),
            firstSession: sessionDates[0],
            lastSession: sessionDates[sessionDates.length - 1]
        };
    }

    /**
     * Calculate Iron Man Award (most appearances, tiebreaker: total games played)
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapIronManEntry[]>} - Top 3 players
     */
    async calculateIronManAward(players) {
        const leagueId = this.#requireLeagueId();
        // Load avatar data
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        return Object.entries(players)
            .map(([name, p]) => {
                // Get actual total games played from ELO data
                const totalGames = p.elo?.gamesPlayed || 0;

                // Generate proper avatar URL if player has an avatar
                const avatarUrl = avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null;

                return {
                    name,
                    appearances: p.appearances,
                    totalGames,
                    rankingPoints: p.rankingPoints,
                    avatarUrl
                };
            })
            .sort((a, b) => {
                if (b.appearances !== a.appearances) return b.appearances - a.appearances;
                return b.totalGames - a.totalGames;
            })
            .slice(0, 3);
    }

    /**
     * Calculate Most Improved (full confidence players only). The baseline is the player's
     * final rank the previous year when that year has rankings - players new this year are
     * then not eligible - and otherwise their lowest rank this year.
     * @param {Record<string, any>} players - Current year player data
     * @param {Record<string, PlayerRankingData>} [previousPlayers] - Previous year's ranked players
     * @returns {Promise<YearRecapMostImprovedEntry[]>} - Top 3 most improved players
     */
    async calculateMostImproved(players, previousPlayers = {}) {
        const hasPreviousYear = Object.keys(previousPlayers).length > 0;
        const leagueId = this.#requireLeagueId();
        // Load avatar data
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        // Calculate confidence threshold (66% of max appearances)
        const CONFIDENCE_FRACTION = 0.66;
        const maxAppearances = Math.max(...Object.values(players).map((p) => p.appearances || 0));
        const confidenceThreshold = Math.max(1, Math.round(maxAppearances * CONFIDENCE_FRACTION));

        const improvedPlayers = Object.entries(players)
            .map(([name, p]) => {
                // Only include players with full confidence
                if (p.appearances < confidenceThreshold) {
                    return null;
                }

                /** @type {Record<string, any>} */
                const history = p.history || {};
                const sessionDatesForPlayer = Object.keys(history).sort();

                // Need at least 2 sessions to show improvement
                if (sessionDatesForPlayer.length < 2) {
                    return null;
                }

                // Get starting rank (first session)
                const startingRank = history[sessionDatesForPlayer[0]]?.ranking?.rank ?? 0;

                // Find lowest rank (worst position) across all sessions
                let lowestRank = startingRank;
                for (const date of sessionDatesForPlayer) {
                    const sessionRank = history[date]?.ranking?.rank ?? startingRank;
                    if (sessionRank > lowestRank) {
                        lowestRank = sessionRank;
                    }
                }

                // Current rank is the final rank
                const currentRank = p.rank ?? startingRank;

                const previousYearRank = hasPreviousYear
                    ? (previousPlayers[name]?.rank ?? null)
                    : null;
                if (hasPreviousYear && previousYearRank == null) {
                    return null;
                }

                // Improvement against the baseline: last year's final rank, else this year's low
                const rankImprovement = (previousYearRank ?? lowestRank) - currentRank;

                // Generate proper avatar URL if player has an avatar
                const playerAvatar = avatars[name];
                const avatarUrl =
                    playerAvatar && playerAvatar.avatar
                        ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                        : null;

                return {
                    name,
                    startingRank,
                    lowestRank,
                    currentRank,
                    previousYearRank,
                    rankImprovement,
                    rankingPoints: p.rankingPoints ?? 0,
                    avatarUrl
                };
            })
            .filter((p) => p !== null && p.rankImprovement > 0);

        const filteredPlayers = /** @type {YearRecapMostImprovedEntry[]} */ (
            improvedPlayers.filter((player) => player && player.rankImprovement > 0)
        );

        return filteredPlayers.sort((a, b) => b.rankImprovement - a.rankImprovement).slice(0, 3);
    }

    /**
     * Calculate King of Kings (most trophies)
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapKingOfKingsEntry[]>} - Top 3 trophy winners
     */
    async calculateKingOfKings(players) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        return Object.entries(players)
            .map(([name, p]) => {
                const avatarUrl = avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null;

                return {
                    name,
                    leagueWins: p.leagueWins || 0,
                    cupWins: p.cupWins || 0,
                    totalTrophies: (p.leagueWins || 0) + (p.cupWins || 0),
                    rankingPoints: p.rankingPoints ?? 0,
                    avatarUrl
                };
            })
            .filter((p) => p.totalTrophies > 0)
            .sort((a, b) => b.totalTrophies - a.totalTrophies)
            .slice(0, 3);
    }

    /**
     * Calculate Players' Favourite (manually voted award)
     * @returns {Promise<YearRecapPlayersFavourite | null>} - The podium (gold, silver and bronze, ties shared) and other nominations, or null if no data
     */
    async calculatePlayersFavourite() {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());
        const dataPath = this.getDataPath();

        // Get the year from the current context (stored during generateYearRecap)
        const year = this.currentYear;
        const filePath = `${dataPath}/players-favourite-${year}.json`;

        try {
            const fileContent = await fs.readFile(filePath, 'utf-8');
            /** @type {Array<Record<string, number>>} */
            const votesData = JSON.parse(fileContent);

            // Convert the format [{ "player name": vote count }, ...] to a flat array
            /** @type {Array<YearRecapPlayerAvatar & { votes: number }>} */
            const playerVotes = [];
            for (const voteObj of votesData) {
                for (const [playerName, voteCount] of Object.entries(voteObj)) {
                    playerVotes.push({
                        name: playerName,
                        votes: Number(voteCount) || 0,
                        avatarUrl: avatars[playerName]?.avatar
                            ? `/api/rankings/${encodeURIComponent(playerName)}/avatar`
                            : null
                    });
                }
            }

            // Sort by votes descending (alphabetical among equals, for a stable order)
            playerVotes.sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name));

            // Dense ranking: equal votes share a place and the next place is not skipped
            // (8, 8, 6 -> 2, 2, 3), so a tie never costs the podium a medal
            const distinctVotes = [...new Set(playerVotes.map((player) => player.votes))];
            const ranked = playerVotes.map((player) => ({
                ...player,
                place: 1 + distinctVotes.indexOf(player.votes)
            }));

            // The podium: every 1st, 2nd and 3rd place, so ties can make it more than three
            const topThree = ranked.filter((player) => player.place <= 3);

            // Other nominations (everyone else with votes)
            const otherNominations = ranked.filter((player) => player.place > 3);

            return {
                topThree,
                otherNominations
            };
        } catch {
            // File doesn't exist or couldn't be read - return null
            return null;
        }
    }

    /**
     * Calculate Player of the Year (top ranking points)
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapPlayerOfYearEntry[]>} - Top 3 players by ranking points
     */
    async calculatePlayerOfYear(players) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        return Object.entries(players)
            .map(([name, p]) => {
                const avatarUrl = avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null;

                return {
                    name,
                    rankingPoints: p.rankingPoints ?? 0,
                    rank: p.rank ?? 0,
                    appearances: p.appearances ?? 0,
                    ptsPerAppearance: p.weightedAverage || 0,
                    avatarUrl
                };
            })
            .sort((a, b) => b.rankingPoints - a.rankingPoints)
            .slice(0, 3);
    }

    /**
     * Calculate Team of the Year (top 6 regular players by ranking points)
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapTeamOfYearEntry[]>} - Top 6 players
     */
    async calculateTeamOfYear(players) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        return Object.entries(this.#regularsOnly(players))
            .map(([name, p]) => {
                const avatarUrl = avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null;

                return {
                    name,
                    rankingPoints: p.rankingPoints ?? 0,
                    rank: p.rank ?? 0,
                    avatarUrl
                };
            })
            .sort((a, b) => b.rankingPoints - a.rankingPoints)
            .slice(0, 6);
    }

    /**
     * Calculate Dream Team (top 6 regular players by ELO rating)
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapDreamTeamEntry[]>} - Top 6 players by ELO
     */
    async calculateDreamTeam(players) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        return (
            Object.entries(this.#regularsOnly(players))
                // eslint-disable-next-line no-unused-vars
                .filter(([_, p]) => p.elo && p.elo.rating)
                .map(([name, p]) => {
                    const avatarUrl = avatars[name]?.avatar
                        ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                        : null;

                    return {
                        name,
                        eloRating: p.elo.rating,
                        gamesPlayed: p.elo.gamesPlayed || 0,
                        avatarUrl
                    };
                })
                .sort((a, b) => b.eloRating - a.eloRating)
                .slice(0, 6)
        );
    }

    /**
     * Calculate team statistics - finds best/worst single team across all sessions
     * Includes both league games and knockout cup games
     * @param {YearRecapSession[]} sessions - All session data
     * @returns {Promise<{ bestTeam: YearRecapTeamHighlight | null, worstTeam: YearRecapTeamHighlight | null }>} - Team statistics including best and worst teams
     */
    async calculateTeamStats(sessions) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());
        /** @type {YearRecapTeamStats[]} */
        const allTeams = [];

        // Evaluate each team in each session independently
        for (const session of sessions) {
            const { date, teams, games } = session;
            if (!teams || !games?.rounds) continue;

            const teamNames = Object.keys(teams);
            /** @typedef {{ home: string, away: string, homeScore: number, awayScore: number, homePenalties?: number | null, awayPenalties?: number | null }} ScoredMatch */
            /** @type {ScoredMatch[]} */
            const leagueMatches = [];
            /** @type {ScoredMatch[]} */
            const cupMatches = [];

            // Extract league match results for this session
            for (const round of games.rounds) {
                for (const game of round) {
                    if (
                        typeof game.homeScore === 'number' &&
                        typeof game.awayScore === 'number' &&
                        typeof game.home === 'string' &&
                        typeof game.away === 'string'
                    ) {
                        leagueMatches.push({
                            home: game.home,
                            away: game.away,
                            homeScore: game.homeScore,
                            awayScore: game.awayScore
                        });
                    }
                }
            }

            // Extract knockout cup match results if available
            const knockoutGames = games['knockout-games'] || games.knockout;
            if (knockoutGames && knockoutGames.bracket) {
                for (const game of knockoutGames.bracket) {
                    if (
                        typeof game.homeScore === 'number' &&
                        typeof game.awayScore === 'number' &&
                        typeof game.home === 'string' &&
                        typeof game.away === 'string'
                    ) {
                        cupMatches.push({
                            home: game.home,
                            away: game.away,
                            homeScore: game.homeScore,
                            awayScore: game.awayScore,
                            homePenalties: game.homePenalties,
                            awayPenalties: game.awayPenalties
                        });
                    }
                }
            }

            // Helper function to calculate stats for a set of matches
            /**
             * @param {ScoredMatch[]} matches
             * @param {string} teamName
             * @returns {YearRecapTeamRecord}
             */
            const calculateMatchStats = (matches, teamName) => {
                /** @param {number} own @param {number} other @param {number|null|undefined} ownPens @param {number|null|undefined} otherPens */
                const result = (own, other, ownPens, otherPens) => {
                    if (own !== other) return own > other ? 'win' : 'loss';
                    // A cup tie decided on penalties is a win/loss, not a draw
                    if (ownPens != null && otherPens != null && ownPens !== otherPens) {
                        return ownPens > otherPens ? 'win' : 'loss';
                    }
                    return 'draw';
                };

                let wins = 0;
                let draws = 0;
                let losses = 0;
                let goalsFor = 0;
                let goalsAgainst = 0;

                for (const match of matches) {
                    const isHome = match.home === teamName;
                    if (!isHome && match.away !== teamName) continue;
                    const own = isHome ? match.homeScore : match.awayScore;
                    const other = isHome ? match.awayScore : match.homeScore;
                    goalsFor += own;
                    goalsAgainst += other;
                    const outcome = isHome
                        ? result(own, other, match.homePenalties, match.awayPenalties)
                        : result(own, other, match.awayPenalties, match.homePenalties);
                    if (outcome === 'win') wins++;
                    else if (outcome === 'loss') losses++;
                    else draws++;
                }

                return { wins, draws, losses, goalsFor, goalsAgainst };
            };

            // Calculate stats for each team in this session
            for (const teamName of teamNames) {
                // Calculate league stats
                const leagueStats = calculateMatchStats(leagueMatches, teamName);
                // Calculate cup stats
                const cupStats = calculateMatchStats(cupMatches, teamName);

                // Combined totals
                const wins = leagueStats.wins + cupStats.wins;
                const draws = leagueStats.draws + cupStats.draws;
                const losses = leagueStats.losses + cupStats.losses;
                const goalsFor = leagueStats.goalsFor + cupStats.goalsFor;
                const goalsAgainst = leagueStats.goalsAgainst + cupStats.goalsAgainst;
                const totalGames = wins + draws + losses;

                // Calculate points (3 for win, 1 for draw)
                const points = wins * 3 + draws;
                // Total available points if they won all games
                const totalAvailablePoints = totalGames * 3;
                // Points percentage
                const pointsPercentage =
                    totalAvailablePoints > 0 ? (points / totalAvailablePoints) * 100 : 0;
                const goalDifference = goalsFor - goalsAgainst;

                // Only include teams that have actually played at least one game
                if (totalGames > 0) {
                    // Each team is unique per session
                    allTeams.push({
                        sessionDate: date,
                        teamName,
                        wins,
                        draws,
                        losses,
                        goalsFor,
                        goalsAgainst,
                        goalDifference,
                        totalGames,
                        points,
                        totalAvailablePoints,
                        pointsPercentage,
                        // Unfilled slots are null - only real players get a card
                        players: (teams[teamName] || []).filter(Boolean),
                        leagueStats,
                        cupStats
                    });
                }
            }
        }

        // Find top 3 best teams (Invincibles)
        // Sort by: points percentage DESC, goal difference DESC, goals scored DESC, total points DESC
        const bestTeams = [...allTeams]
            .sort((a, b) => {
                if (Math.abs(b.pointsPercentage - a.pointsPercentage) > 0.01)
                    return b.pointsPercentage - a.pointsPercentage;
                if (b.goalDifference !== a.goalDifference)
                    return b.goalDifference - a.goalDifference;
                if (b.goalsFor !== a.goalsFor) return b.goalsFor - a.goalsFor;
                return b.points - a.points;
            })
            .slice(0, 3);

        // Find top 3 worst teams (Underdogs)
        // Sort by: points percentage ASC, goal difference ASC, goals scored ASC, total points ASC
        const worstTeams = [...allTeams]
            .sort((a, b) => {
                if (Math.abs(a.pointsPercentage - b.pointsPercentage) > 0.01)
                    return a.pointsPercentage - b.pointsPercentage;
                if (a.goalDifference !== b.goalDifference)
                    return a.goalDifference - b.goalDifference;
                if (a.goalsFor !== b.goalsFor) return a.goalsFor - b.goalsFor;
                return a.points - b.points;
            })
            .slice(0, 3);

        // Helper to add avatars to players
        /**
         * @param {string[]} playerNames
         * @returns {YearRecapPlayerAvatar[]}
         */
        const addAvatarsToPlayers = (playerNames) => {
            return playerNames.map((name) => ({
                name,
                avatarUrl: avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null
            }));
        };

        return {
            bestTeam:
                bestTeams.length > 0
                    ? {
                          sessionDate: bestTeams[0].sessionDate,
                          teamName: bestTeams[0].teamName,
                          wins: bestTeams[0].wins,
                          draws: bestTeams[0].draws,
                          losses: bestTeams[0].losses,
                          goalsFor: bestTeams[0].goalsFor,
                          goalsAgainst: bestTeams[0].goalsAgainst,
                          goalDifference: bestTeams[0].goalDifference,
                          totalGames: bestTeams[0].totalGames,
                          points: bestTeams[0].points,
                          totalAvailablePoints: bestTeams[0].totalAvailablePoints,
                          pointsPercentage: bestTeams[0].pointsPercentage,
                          players: addAvatarsToPlayers(bestTeams[0].players),
                          leagueRecord: bestTeams[0].leagueStats,
                          cupRecord: bestTeams[0].cupStats,
                          honorableMentions: bestTeams.slice(1).map((t) => ({
                              sessionDate: t.sessionDate,
                              teamName: t.teamName,
                              pointsPercentage: t.pointsPercentage
                          }))
                      }
                    : null,
            worstTeam:
                worstTeams.length > 0
                    ? {
                          sessionDate: worstTeams[0].sessionDate,
                          teamName: worstTeams[0].teamName,
                          wins: worstTeams[0].wins,
                          draws: worstTeams[0].draws,
                          losses: worstTeams[0].losses,
                          goalsFor: worstTeams[0].goalsFor,
                          goalsAgainst: worstTeams[0].goalsAgainst,
                          goalDifference: worstTeams[0].goalDifference,
                          totalGames: worstTeams[0].totalGames,
                          points: worstTeams[0].points,
                          totalAvailablePoints: worstTeams[0].totalAvailablePoints,
                          pointsPercentage: worstTeams[0].pointsPercentage,
                          players: addAvatarsToPlayers(worstTeams[0].players),
                          leagueRecord: worstTeams[0].leagueStats,
                          cupRecord: worstTeams[0].cupStats,
                          honorableMentions: worstTeams.slice(1).map((t) => ({
                              sessionDate: t.sessionDate,
                              teamName: t.teamName,
                              pointsPercentage: t.pointsPercentage
                          }))
                      }
                    : null
        };
    }

    /**
     * Calculate True Colours statistics (team color achievements)
     * @param {YearRecapSession[]} sessions - All session data
     * @returns {Promise<YearRecapTrueColoursEntry[]>} - Array of color statistics
     */
    async calculateTrueColours(sessions) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        // Track data by color
        /** @type {Record<string, { leagueWins: number, cupWins: number, wins: number, draws: number, losses: number, playerCaps: Record<string, number> }>} */
        const colorData = {};

        // Process each session
        for (const session of sessions) {
            const { teams, games } = session;
            if (!teams || !games?.rounds) continue;

            // Calculate league standings for this session
            /** @type {Record<string, YearRecapTeamRecord & { points: number }>} */
            const standings = {};
            for (const teamName of Object.keys(teams)) {
                standings[teamName] = {
                    wins: 0,
                    draws: 0,
                    losses: 0,
                    points: 0,
                    goalsFor: 0,
                    goalsAgainst: 0
                };
            }

            // Process league games
            for (const round of games.rounds) {
                for (const match of round) {
                    if (
                        typeof match.homeScore !== 'number' ||
                        typeof match.awayScore !== 'number'
                    ) {
                        continue;
                    }
                    if (typeof match.home !== 'string' || typeof match.away !== 'string') continue;

                    const homeTeam = standings[match.home];
                    const awayTeam = standings[match.away];

                    // Skip if teams don't exist in standings
                    if (!homeTeam || !awayTeam) continue;

                    homeTeam.goalsFor += match.homeScore;
                    homeTeam.goalsAgainst += match.awayScore;
                    awayTeam.goalsFor += match.awayScore;
                    awayTeam.goalsAgainst += match.homeScore;

                    if (match.homeScore > match.awayScore) {
                        homeTeam.wins++;
                        homeTeam.points += 3;
                        awayTeam.losses++;
                    } else if (match.homeScore < match.awayScore) {
                        awayTeam.wins++;
                        awayTeam.points += 3;
                        homeTeam.losses++;
                    } else {
                        homeTeam.draws++;
                        homeTeam.points++;
                        awayTeam.draws++;
                        awayTeam.points++;
                    }
                }
            }

            // Find league winner (highest points, then goal difference)
            let leagueWinner = null;
            let maxPoints = -1;
            let maxGD = -Infinity;

            for (const [teamName, stats] of Object.entries(standings)) {
                const gd = stats.goalsFor - stats.goalsAgainst;
                if (stats.points > maxPoints || (stats.points === maxPoints && gd > maxGD)) {
                    maxPoints = stats.points;
                    maxGD = gd;
                    leagueWinner = teamName;
                }
            }

            // Extract color from league winner
            if (leagueWinner) {
                const color = leagueWinner.split(' ')[0];
                if (!colorData[color]) {
                    colorData[color] = {
                        leagueWins: 0,
                        cupWins: 0,
                        wins: 0,
                        draws: 0,
                        losses: 0,
                        playerCaps: {}
                    };
                }
                colorData[color].leagueWins++;
            }

            // Aggregate W/D/L for all teams by color
            for (const [teamName, stats] of Object.entries(standings)) {
                const color = teamName.split(' ')[0];
                if (!colorData[color]) {
                    colorData[color] = {
                        leagueWins: 0,
                        cupWins: 0,
                        wins: 0,
                        draws: 0,
                        losses: 0,
                        playerCaps: {}
                    };
                }
                colorData[color].wins += stats.wins;
                colorData[color].draws += stats.draws;
                colorData[color].losses += stats.losses;
            }

            // Check for cup winner
            const knockoutGames = games['knockout-games'] || games.knockout;
            if (knockoutGames?.bracket) {
                /** @type {KnockoutMatch[]} */
                const bracket = knockoutGames.bracket;
                // Find the final
                const final = bracket.find((match) => match.round === 'final');
                if (
                    final &&
                    typeof final.homeScore === 'number' &&
                    typeof final.awayScore === 'number' &&
                    typeof final.home === 'string' &&
                    typeof final.away === 'string'
                ) {
                    let cupWinner;
                    if (final.homeScore > final.awayScore) {
                        cupWinner = final.home;
                    } else if (final.awayScore > final.homeScore) {
                        cupWinner = final.away;
                    } else if (final.homePenalties != null && final.awayPenalties != null) {
                        cupWinner =
                            final.homePenalties > final.awayPenalties ? final.home : final.away;
                    } else {
                        cupWinner = null;
                    }
                    if (cupWinner) {
                        const color = cupWinner.split(' ')[0];
                        if (!colorData[color]) {
                            colorData[color] = {
                                leagueWins: 0,
                                cupWins: 0,
                                wins: 0,
                                draws: 0,
                                losses: 0,
                                playerCaps: {}
                            };
                        }
                        colorData[color].cupWins++;
                    }
                }
            }

            // Track player appearances by color
            for (const [teamName, players] of Object.entries(teams)) {
                const color = teamName.split(' ')[0];
                if (!colorData[color]) {
                    colorData[color] = {
                        leagueWins: 0,
                        cupWins: 0,
                        wins: 0,
                        draws: 0,
                        losses: 0,
                        playerCaps: {}
                    };
                }

                for (const playerName of players) {
                    if (!colorData[color].playerCaps[playerName]) {
                        colorData[color].playerCaps[playerName] = 0;
                    }
                    colorData[color].playerCaps[playerName]++;
                }
            }
        }

        // For each team/color, get their top player
        /** @type {Array<{ color: TeamColour, players: Array<[string, number]>, topCaps: number }>} */
        const teamPriorities = [];
        for (const [color, data] of Object.entries(colorData)) {
            const sortedPlayers = Object.entries(data.playerCaps).sort((a, b) => b[1] - a[1]);
            if (sortedPlayers.length > 0) {
                const [, topCaps] = sortedPlayers[0];
                teamPriorities.push({
                    color: /** @type {TeamColour} */ (color),
                    players: sortedPlayers, // All players sorted by caps for this team
                    topCaps // Highest cap count for this team
                });
            }
        }

        // Sort teams by their top player's cap count (highest first)
        teamPriorities.sort((a, b) => b.topCaps - a.topCaps);

        // Build result array - get top 3 players for each team
        /** @type {YearRecapTrueColoursEntry[]} */
        const result = [];
        for (const team of teamPriorities) {
            const { color, players } = team;

            // Get top 4 players for this team
            const topPlayers = players.slice(0, 4).map(([playerName, caps]) => ({
                name: playerName,
                caps: caps,
                avatarUrl: avatars[playerName]?.avatar
                    ? `/api/rankings/${encodeURIComponent(playerName)}/avatar`
                    : null
            }));

            result.push({
                color,
                leagueWins: colorData[color].leagueWins,
                cupWins: colorData[color].cupWins,
                wins: colorData[color].wins,
                draws: colorData[color].draws,
                losses: colorData[color].losses,
                topPlayers
            });
        }

        // Sort by total trophies (league + cup wins), then alphabetically
        result.sort((a, b) => {
            const aTrophies = a.leagueWins + a.cupWins;
            const bTrophies = b.leagueWins + b.cupWins;
            if (bTrophies !== aTrophies) return bTrophies - aTrophies;
            return a.color.localeCompare(b.color);
        });

        return result;
    }

    /**
     * Calculate Bottle statistics (2nd place finishes and cup final losses)
     * @returns {Promise<YearRecapBottle>} - Top bottlers
     */
    async calculateBottle() {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());

        // Track counts for each player
        /** @type {Record<string, number>} */
        const leagueSecondPlace = {};
        /** @type {Record<string, number>} */
        const cupFinalLosses = {};

        // Get detailed player data from rankings
        const rankingsManager = createRankingsManager().setLeague(leagueId);
        const recapYear = this.currentYear;
        if (!recapYear) {
            throw new Error('Year not set for recap calculations');
        }
        const detailedRankings = /** @type {RankingsData} */ (
            await rankingsManager.loadEnhancedRankings(recapYear)
        );

        // If no rankings data exists, return empty arrays
        if (!detailedRankings?.players) {
            return {
                leagueSecond: [],
                cupFinalLosses: []
            };
        }

        for (const [playerName, playerData] of Object.entries(detailedRankings.players)) {
            if (!playerData.history) continue;

            let secondPlaces = 0;
            let finalLosses = 0;

            // Iterate through each appearance entry in history
            for (const [, entry] of Object.entries(playerData.history)) {
                if (!entry.performance) continue; // Skip non-appearance entries
                // Count league 2nd place finishes
                if (entry.performance.leaguePosition === 2) {
                    secondPlaces++;
                }

                // Count cup final losses (reached final but didn't win)
                if (entry.performance.cupProgress === 'final' && !entry.performance.cupWinner) {
                    finalLosses++;
                }
            }

            if (secondPlaces > 0) {
                leagueSecondPlace[playerName] = secondPlaces;
            }

            if (finalLosses > 0) {
                cupFinalLosses[playerName] = finalLosses;
            }
        }

        // Get top 3 for each category
        const topLeagueSecond = Object.entries(leagueSecondPlace)
            .map(([name, count]) => ({
                name,
                count,
                avatarUrl: avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null
            }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 3);

        const topCupFinalLosses = Object.entries(cupFinalLosses)
            .map(([name, count]) => ({
                name,
                count,
                avatarUrl: avatars[name]?.avatar
                    ? `/api/rankings/${encodeURIComponent(name)}/avatar`
                    : null
            }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 3);

        return {
            leagueSecond: topLeagueSecond,
            cupFinalLosses: topCupFinalLosses
        };
    }

    /**
     * Calculate the Stars of the Day categories over the year: per award, the top 3 by the
     * underlying stat summed over the year (tiebreak: times awarded), each with how often
     * they took the award and their longest run of consecutive appearances taking it.
     * Untracked categories come back with no entries.
     * @param {Record<string, any>} players - Player data
     * @returns {Promise<YearRecapStarAward[]>} - In STAR_AWARD_SLIDE_ORDER
     */
    async calculateStarAwards(players) {
        const leagueId = this.#requireLeagueId();
        const avatarManager = createAvatarManager().setLeague(leagueId);
        const avatars = /** @type {AvatarMap} */ (await avatarManager.loadAvatars());
        /** @param {string} name */
        const avatarUrlOf = (name) =>
            avatars[name]?.avatar ? `/api/rankings/${encodeURIComponent(name)}/avatar` : null;

        const tops = deriveBallerTops(players);
        const perPlayer = Object.entries(players).map(([name, p]) => {
            /** @type {Array<[string, RankingHistoryEntry]>} */
            const history = Object.entries(p.history ?? {}).sort(([a], [b]) => a.localeCompare(b));
            const details = history.map(([date, entry]) => ({
                played: entry.points != null,
                awards: entry.points != null ? ballerAwards(entry.stats, tops.get(date)) : []
            }));
            /** @type {Record<string, number>} */
            const statTotals = {};
            for (const category of BALLER_CATEGORIES) {
                statTotals[category.type] = history.reduce(
                    (sum, [, entry]) => sum + (category.valueOf(entry.stats) ?? 0),
                    0
                );
            }
            return {
                name,
                awards: awardTotals(details),
                streaks: longestAwardStreaks(details),
                statTotals
            };
        });

        return STAR_AWARD_SLIDE_ORDER.map((type) => ({
            type,
            top: perPlayer
                .filter((p) => p.statTotals[type] > 0)
                .sort(
                    (a, b) =>
                        b.statTotals[type] - a.statTotals[type] ||
                        b.awards[type] - a.awards[type] ||
                        a.name.localeCompare(b.name)
                )
                .slice(0, 3)
                .map((p) => ({
                    name: p.name,
                    total: p.statTotals[type],
                    awards: p.awards[type],
                    longestStreak: p.streaks[type],
                    avatarUrl: avatarUrlOf(p.name)
                }))
        }));
    }

    /**
     * The year's regular players (Rankings page rule), judged at the year's reference date.
     * @template {{ lastAppearance?: string | null, appearances?: number }} P
     * @param {Record<string, P>} players
     * @returns {Record<string, P>}
     */
    #regularsOnly(players) {
        const referenceDate = regularsReferenceDate(this.currentYear ?? new Date().getFullYear());
        return Object.fromEntries(
            Object.entries(players).filter(([, p]) =>
                isRegularPlayer(p.lastAppearance, p.appearances, referenceDate)
            )
        );
    }

    /**
     * Calculate fun facts from session data
     * @param {YearRecapSession[]} sessions - All session data
     * @returns {YearRecapFunFacts} - Fun facts
     */
    calculateFunFacts(sessions) {
        /** @type {YearRecapMatchFact | null} */
        let highestScoringMatch = null;
        /** @type {YearRecapMarginFact | null} */
        let biggestMarginWin = null;
        /** @type {YearRecapGoalsSession | null} */
        let mostGoalsSession = null;
        /** @type {YearRecapGoalsSession | null} */
        let fewestGoalsSession = null;
        let fewestGoalsCount = Infinity;

        for (const session of sessions) {
            const { date, games } = session;
            if (!games?.rounds) continue;

            let sessionGoals = 0;
            let hasCompletedGames = false;

            for (const round of games.rounds) {
                for (const match of round) {
                    if (
                        typeof match.homeScore === 'number' &&
                        typeof match.awayScore === 'number' &&
                        typeof match.home === 'string' &&
                        typeof match.away === 'string'
                    ) {
                        hasCompletedGames = true;
                        const totalGoals = match.homeScore + match.awayScore;
                        const margin = Math.abs(match.homeScore - match.awayScore);

                        sessionGoals += totalGoals;

                        // Highest scoring match
                        if (!highestScoringMatch || totalGoals > highestScoringMatch.totalGoals) {
                            highestScoringMatch = {
                                date,
                                home: match.home,
                                away: match.away,
                                homeScore: match.homeScore,
                                awayScore: match.awayScore,
                                totalGoals
                            };
                        }

                        // Biggest margin win
                        if (!biggestMarginWin || margin > biggestMarginWin.margin) {
                            biggestMarginWin = {
                                date,
                                home: match.home,
                                away: match.away,
                                homeScore: match.homeScore,
                                awayScore: match.awayScore,
                                margin
                            };
                        }
                    }
                }
            }

            // Only count sessions with completed games for most/fewest goals
            if (hasCompletedGames) {
                if (!mostGoalsSession || sessionGoals > mostGoalsSession.goals) {
                    mostGoalsSession = { date, goals: sessionGoals };
                }
                if (sessionGoals < fewestGoalsCount) {
                    fewestGoalsCount = sessionGoals;
                    fewestGoalsSession = { date, goals: sessionGoals };
                }
            }
        }

        return {
            highestScoringMatch,
            biggestMarginWin,
            mostGoalsSession,
            fewestGoalsSession
        };
    }
}

/**
 * Sum one numeric field across all players (missing/null count as 0).
 * @param {Record<string, any>} players
 * @param {'saveActions' | 'offActions' | 'defActions'} field
 * @returns {number}
 */
function sumOf(players, field) {
    return Object.values(players).reduce((sum, p) => sum + (p[field] || 0), 0);
}

/**
 * Factory function to create a new YearRecapManager instance
 * @returns {YearRecapManager}
 */
export const createYearRecapManager = () => new YearRecapManager();
