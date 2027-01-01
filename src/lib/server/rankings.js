import fs from 'fs/promises';
import path from 'path';
import { Mutex } from 'async-mutex';
import { getLeagueDataPath } from './league.js';
import { createStandingsManager } from './standings.js';
import { createDisciplineManager } from './discipline.js';
import * as fuzzball from 'fuzzball';
import {
    qualifiedBadges,
    BASE_PERCENTILE,
    eliteBandFor,
    TRAIT_SEASON_GAMES_THRESHOLD,
    TRAIT_MIN_TRACKED_SESSIONS
} from '../shared/badges.js';

/**
 * @typedef {Object} SessionData
 * @property {Record<string, string[]>} [teams]
 * @property {{ rounds?: Round[], 'knockout-games'?: { bracket?: KnockoutMatch[] } }} [games]
 * @property {{ discipline?: { enabled?: boolean } }} [settings]
 */

const rankingsMutexes = new Map();

const BONUS_MULTIPLIER = 2;
const KNOCKOUT_MULTIPLIER = 4;

// Hybrid ranking algorithm configuration
const CONFIDENCE_FRACTION = 0.66; // Full confidence at 66% of max appearances
const PULL_STRENGTH = 1.0; // Multiplier for proportional pull below the threshold

// ELO rating configuration
const ELO_BASELINE_RATING = 1000;
const ELO_K_LEAGUE = 24; // Increased from 16 for better skill separation
const ELO_K_CUP = 15; // Increased from 10 for better skill separation
const ELO_DECAY_RATE = 0.02; // Reduced from 0.05 (2% per week) to maintain differentiation
const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * Server-side rankings management service
 */
export class RankingsManager {
    constructor() {
        this.leagueId = null;
    }

    /**
     * Set the league ID for this manager instance
     * @param {string|null} leagueId - League identifier
     * @returns {RankingsManager} - Fluent interface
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
        if (!this.leagueId) {
            throw new Error('League ID must be set before accessing data path');
        }
        return getLeagueDataPath(this.leagueId);
    }

    /**
     * Get the Rankings file path for the current league
     * @param {number} [year] - Year for rankings file (defaults to current year)
     * @returns {string} - Rankings file path
     */
    getRankingsPath(year) {
        const targetYear = year ?? new Date().getFullYear();
        return path.join(this.getDataPath(), `rankings-${targetYear}.json`);
    }

    /**
     * Filter session files to only include those from a specific year
     * @param {string[]} files - Array of session file names
     * @param {number} year - Year to filter by
     * @returns {string[]} - Filtered array of file names
     */
    filterSessionFilesByYear(files, year) {
        const yearPrefix = `${year}-`;
        return files.filter((file) => file.startsWith(yearPrefix));
    }

    /**
     * Get mutex for the current league
     * @returns {Mutex} - League-specific mutex
     */
    getRankingsMutex() {
        if (!this.leagueId) {
            throw new Error('League ID must be set before accessing mutex');
        }
        if (!rankingsMutexes.has(this.leagueId)) {
            rankingsMutexes.set(this.leagueId, new Mutex());
        }
        return rankingsMutexes.get(this.leagueId);
    }

    /**
     * Load rankings without mutex protection (internal use)
     * @param {number} [year] - Year to load rankings for (defaults to current year)
     * @returns {Promise<RankingsData>} - Raw rankings data
     */
    async loadRankingsUnsafe(year) {
        try {
            const raw = await fs.readFile(this.getRankingsPath(year), 'utf-8');
            return JSON.parse(raw);
        } catch {
            return {
                lastUpdated: null,
                calculatedDates: [],
                players: {}
            };
        }
    }

    /**
     * Load rankings with mutex protection
     * @param {number} [year] - Year to load rankings for (defaults to current year)
     * @returns {Promise<RankingsData>} - Raw rankings data
     */
    async loadRankings(year) {
        const mutex = this.getRankingsMutex();
        return await mutex.runExclusive(async () => {
            return await this.loadRankingsUnsafe(year);
        });
    }

    /**
     * Save rankings without mutex protection (internal use)
     * @param {RankingsData} rankings - Rankings data to save
     * @param {number} [year] - Year to save rankings for (defaults to current year)
     * @returns {Promise<void>}
     */
    async saveRankingsUnsafe(rankings, year) {
        await fs.writeFile(this.getRankingsPath(year), JSON.stringify(rankings, null, 2));
    }

    /**
     * Check if session has any completed games (games with scores)
     * @param {SessionData} sessionData - Session data containing games
     * @returns {boolean} - True if there are completed games
     */
    hasCompletedGames(sessionData) {
        const { games } = sessionData;
        const rounds = games?.rounds ?? [];

        // Check league games
        for (const round of rounds) {
            for (const game of round) {
                const { homeScore, awayScore } = game;
                if (homeScore !== null && awayScore !== null) {
                    return true;
                }
            }
        }

        // Check knockout games
        const knockoutBracket = games?.['knockout-games']?.bracket;
        if (knockoutBracket && Array.isArray(knockoutBracket)) {
            for (const match of knockoutBracket) {
                if (match.homeScore !== null && match.awayScore !== null) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Extract match results from game rounds
     * @param {Round[]} rounds - Game rounds data
     * @returns {MatchResult[]} - Match results
     */
    getMatchResults(rounds) {
        const results = [];
        for (const round of rounds) {
            for (const game of round) {
                const { home, away, homeScore, awayScore } = game;
                if (
                    homeScore != null &&
                    awayScore != null &&
                    typeof home === 'string' &&
                    typeof away === 'string'
                ) {
                    results.push({ home, away, homeScore, awayScore });
                }
            }
        }
        return results;
    }

    /**
     * Calculate team statistics from match results
     * @param {string[]} teamNames - Team names
     * @param {MatchResult[]} results - Match results
     * @returns {Record<string, TeamStats>} - Team statistics
     */
    getTeamStats(teamNames, results) {
        /** @type {Record<string, TeamStats>} */
        const stats = {};

        for (const name of teamNames) {
            stats[name] = { points: 0, gf: 0, ga: 0 };
        }

        for (const { home, away, homeScore, awayScore } of results) {
            // Skip games with teams that aren't in the current teams list (from team regeneration)
            if (!stats[home] || !stats[away]) {
                continue;
            }

            // Points
            if (homeScore > awayScore) {
                stats[home].points += 3;
            } else if (homeScore < awayScore) {
                stats[away].points += 3;
            } else {
                stats[home].points += 1;
                stats[away].points += 1;
            }

            // Goals
            stats[home].gf += homeScore;
            stats[home].ga += awayScore;

            stats[away].gf += awayScore;
            stats[away].ga += homeScore;
        }

        return stats;
    }

    /**
     * Calculate team standings from match results
     * @param {string[]} teamNames - Team names
     * @param {MatchResult[]} results - Match results
     * @returns {Record<string, number>} - Team standings
     */
    getStandings(teamNames, results) {
        const stats = this.getTeamStats(teamNames, results);

        const ranked = teamNames.map((name) => ({
            name,
            ...stats[name],
            gd: stats[name].gf - stats[name].ga
        }));

        ranked.sort((a, b) => {
            if (b.points !== a.points) return b.points - a.points;
            if (b.gd !== a.gd) return b.gd - a.gd;
            return b.gf - a.gf;
        });

        /** @type {Record<string, number>} */
        const standings = {};
        ranked.forEach((entry, index) => {
            standings[entry.name] = index;
        });

        return standings;
    }

    /**
     * Add knockout game goals to team stats
     * @param {Record<string, TeamStats>} teamStats - Team statistics object to update
     * @param {KnockoutMatch[] | null | undefined} knockoutBracket - Knockout tournament bracket
     */
    addKnockoutGoalsToTeamStats(teamStats, knockoutBracket) {
        if (!knockoutBracket || !Array.isArray(knockoutBracket)) {
            return;
        }

        for (const match of knockoutBracket) {
            // Skip bye matches and incomplete matches
            if (match.bye || match.homeScore == null || match.awayScore == null) {
                continue;
            }

            if (typeof match.home !== 'string' || typeof match.away !== 'string') {
                continue;
            }

            // Only add goals for teams that exist in teamStats (they played in the league)
            if (teamStats[match.home]) {
                teamStats[match.home].gf += match.homeScore;
                teamStats[match.home].ga += match.awayScore;
            }

            if (teamStats[match.away]) {
                teamStats[match.away].gf += match.awayScore;
                teamStats[match.away].ga += match.homeScore;
            }
        }
    }

    /**
     * Calculate knockout points for players based on knockout game results
     * @param {KnockoutMatch[] | null | undefined} knockoutBracket - Knockout tournament bracket
     * @param {Record<string, string[]>} teams - Teams data with player lists
     * @returns {Record<string, number>} Player knockout wins count
     */
    getKnockoutPoints(knockoutBracket, teams) {
        /** @type {Record<string, number>} */
        const playerKnockoutWins = {};

        if (!knockoutBracket || !Array.isArray(knockoutBracket)) {
            return playerKnockoutWins;
        }

        // Process each knockout match (completed games and bye matches)
        for (const match of knockoutBracket) {
            let winner = null;

            if (match.bye) {
                // Bye match: automatically advance the non-bye team
                winner = match.home === 'BYE' ? match.away : match.home;
            } else if (match.homeScore != null && match.awayScore != null) {
                // Regular completed match: determine winner by score
                if (match.homeScore > match.awayScore) {
                    winner = match.home;
                } else if (match.awayScore > match.homeScore) {
                    winner = match.away;
                } else if (match.homePenalties != null && match.awayPenalties != null) {
                    // Draw resolved on penalties: penalty winner still progresses and earns knockout points
                    if (match.homePenalties > match.awayPenalties) {
                        winner = match.home;
                    } else if (match.awayPenalties > match.homePenalties) {
                        winner = match.away;
                    }
                }
            }

            if (winner && teams[winner]) {
                // Award knockout win to all players in winning team
                for (const player of teams[winner]) {
                    if (!player) continue;

                    if (!playerKnockoutWins[player]) {
                        playerKnockoutWins[player] = 0;
                    }
                    playerKnockoutWins[player] += 1;
                }
            }
        }

        return playerKnockoutWins;
    }

    /**
     * Determine cup progress for each team based on knockout bracket results
     * Returns the furthest round each team reached (raw round name from bracket)
     * @param {KnockoutMatch[] | null | undefined} knockoutBracket - Knockout tournament bracket
     * @returns {Record<string, string>} Map of team names to cup progress (raw round names or 'winner')
     */
    getTeamCupProgress(knockoutBracket) {
        /** @type {Record<string, string>} */
        const cupProgress = {};

        if (!knockoutBracket || !Array.isArray(knockoutBracket)) {
            return cupProgress;
        }

        // Check if there are any completed knockout matches
        const hasCompletedMatches = knockoutBracket.some(
            (match) => match.homeScore != null && match.awayScore != null
        );

        if (!hasCompletedMatches) {
            return cupProgress;
        }

        // Track which teams participated in each round and their results
        /** @type {Record<string, { rounds: Set<string>, wonFinal: boolean }>} */
        const teamRounds = {};

        for (const match of knockoutBracket) {
            if (match.homeScore == null || match.awayScore == null) {
                continue; // Skip incomplete matches
            }

            const { home, away, homeScore, awayScore, round } = match;
            if (typeof home !== 'string' || typeof away !== 'string') {
                continue;
            }
            let winner;
            if (homeScore > awayScore) {
                winner = home;
            } else if (awayScore > homeScore) {
                winner = away;
            } else if (match.homePenalties != null && match.awayPenalties != null) {
                winner = match.homePenalties > match.awayPenalties ? home : away;
            } else {
                continue; // unresolved draw, skip
            }
            const roundName = round ?? 'unknown';

            // Initialize team tracking
            if (!teamRounds[home]) teamRounds[home] = { rounds: new Set(), wonFinal: false };
            if (!teamRounds[away]) teamRounds[away] = { rounds: new Set(), wonFinal: false };

            // Track participation in this round
            teamRounds[home].rounds.add(roundName);
            teamRounds[away].rounds.add(roundName);

            // Track final winner
            if (roundName === 'final') {
                teamRounds[winner].wonFinal = true;
            }
        }

        // Helper to get team count from round name for sorting
        /** @param {string} roundName */
        const getTeamCount = (roundName) => {
            if (roundName === 'final') return 2;
            if (roundName === 'semi') return 4;
            if (roundName === 'quarter') return 8;
            if (roundName === 'round-of-16') return 16;
            if (roundName.startsWith('round-of-')) {
                return parseInt(roundName.replace('round-of-', ''), 10);
            }
            return 999;
        };

        // Determine cup progress for each team (furthest round reached)
        for (const [team, data] of Object.entries(teamRounds)) {
            if (data.wonFinal) {
                cupProgress[team] = 'winner';
            } else {
                // Find the furthest round (smallest team count)
                const roundNames = Array.from(data.rounds);
                cupProgress[team] = roundNames.sort((a, b) => getTeamCount(a) - getTeamCount(b))[0];
            }
        }

        return cupProgress;
    }

    /**
     * Convert team standings to league positions (1-indexed)
     * @param {Record<string, number>} standings - Team standings object (team name -> 0-indexed position)
     * @returns {Record<string, number>} Map of team names to league positions (1-indexed)
     */
    getLeaguePositions(standings) {
        /** @type {Record<string, number>} */
        const positions = {};
        for (const [teamName, zeroIndexedPosition] of Object.entries(standings)) {
            positions[teamName] = zeroIndexedPosition + 1;
        }
        return positions;
    }

    /**
     * Process ELO ratings for all games in a session
     * @param {Map<string, EnrichingPlayerRankingData>} playerTracker - Map of all player data
     * @param {Record<string, string[]>} teams - Teams data with player lists
     * @param {Round[]} rounds - Game rounds data
     * @param {KnockoutMatch[] | null | undefined} knockoutBracket - Knockout tournament bracket
     * @param {string} date - Current session date
     * @param {Record<string, EloCarryOver>} eloCarryOver - ELO carry-over data from previous year
     */
    processEloRatings(playerTracker, teams, rounds, knockoutBracket, date, eloCarryOver = {}) {
        // Apply ELO decay to all players before processing games for this date
        this.applyEloDecayToAllPlayers(playerTracker, date);

        // Process ELO ratings for league games
        for (const round of rounds) {
            for (const game of round) {
                const { home, away, homeScore, awayScore } = game;
                if (
                    homeScore != null &&
                    awayScore != null &&
                    typeof home === 'string' &&
                    typeof away === 'string'
                ) {
                    const homeTeam = teams[home] || [];
                    const awayTeam = teams[away] || [];
                    this.updateEloRatingsForGame(
                        playerTracker,
                        homeTeam,
                        awayTeam,
                        homeScore,
                        awayScore,
                        'league',
                        eloCarryOver
                    );
                }
            }
        }

        // Process ELO ratings for knockout games
        if (knockoutBracket && Array.isArray(knockoutBracket)) {
            for (const match of knockoutBracket) {
                if (
                    match.homeScore != null &&
                    match.awayScore != null &&
                    typeof match.home === 'string' &&
                    typeof match.away === 'string'
                ) {
                    const homeTeam = teams[match.home] || [];
                    const awayTeam = teams[match.away] || [];
                    this.updateEloRatingsForGame(
                        playerTracker,
                        homeTeam,
                        awayTeam,
                        match.homeScore,
                        match.awayScore,
                        'cup',
                        eloCarryOver,
                        match.homePenalties ?? null,
                        match.awayPenalties ?? null
                    );
                }
            }
        }
    }

    /**
     * Calculate expected score for team A vs team B in ELO system
     * @param {number} ratingA - Team A average rating
     * @param {number} ratingB - Team B average rating
     * @returns {number} - Expected score for team A (0-1)
     */
    calculateExpectedScore(ratingA, ratingB) {
        return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
    }

    /**
     * Calculate actual score based on game result
     * @param {number} homeScore - Home team score
     * @param {number} awayScore - Away team score
     * @returns {number} - Actual score for home team (0, 0.5, or 1)
     */
    calculateActualScore(homeScore, awayScore) {
        if (homeScore > awayScore) return 1;
        if (homeScore < awayScore) return 0;
        return 0.5; // Draw
    }

    /**
     * Calculate win margin multiplier for ELO K-factor
     * Uses logarithmic scaling with strict cap to avoid perverse incentives
     * @param {number} goalDifference - Goal difference (positive or negative)
     * @returns {number} - Multiplier for K-factor (1.0 to 1.3)
     */
    calculateMarginMultiplier(goalDifference) {
        const absDiff = Math.abs(goalDifference);

        if (absDiff === 0) return 1.0; // Draw - no bonus
        if (absDiff === 1) return 1.0; // Narrow win - standard
        if (absDiff === 2) return 1.15; // +15% bonus
        if (absDiff === 3) return 1.25; // +25% bonus
        return 1.3; // +30% max (caps at 4+ goal margin)
    }

    /**
     * Calculate team average ELO rating from player ratings
     * @param {Array<string | null | undefined>} players - Array of player names (may contain nulls)
     * @param {Record<string, EnrichingPlayerRankingData>} playerRatings - Player rankings data
     * @returns {number} - Average ELO rating of team (ignoring nulls)
     */
    calculateTeamEloRating(players, playerRatings) {
        const validPlayers = players.filter((player) => player !== null && player !== undefined);
        if (validPlayers.length === 0) return ELO_BASELINE_RATING;

        const totalRating = validPlayers.reduce((sum, player) => {
            const playerData = playerRatings[player];
            const eloData = playerData?.elo || { rating: ELO_BASELINE_RATING };
            return sum + eloData.rating;
        }, 0);

        return totalRating / validPlayers.length;
    }

    /**
     * Apply weekly decay to a player's ELO rating
     * @param {number} currentRating - Current player rating
     * @param {number} weeksElapsed - Number of whole weeks since last decay
     * @returns {number} - New rating after decay
     */
    applyEloDecay(currentRating, weeksElapsed) {
        if (weeksElapsed <= 0) return currentRating;

        const decayFactor = Math.pow(1 - ELO_DECAY_RATE, weeksElapsed);
        return ELO_BASELINE_RATING + (currentRating - ELO_BASELINE_RATING) * decayFactor;
    }

    /**
     * Calculate weeks elapsed between two dates
     * @param {string} fromDate - Start date (YYYY-MM-DD)
     * @param {string} toDate - End date (YYYY-MM-DD)
     * @returns {number} - Whole weeks elapsed
     */
    calculateWeeksElapsed(fromDate, toDate) {
        const fromMs = new Date(fromDate).getTime();
        const toMs = new Date(toDate).getTime();
        const msElapsed = toMs - fromMs;
        return Math.floor(msElapsed / MS_PER_WEEK);
    }

    /**
     * Update player ELO ratings based on game result
     * @param {Map<string, EnrichingPlayerRankingData>} playerTracker - Map of all player data
     * @param {string[]} homeTeam - Home team player names
     * @param {string[]} awayTeam - Away team player names
     * @param {number} homeScore - Home team score
     * @param {number} awayScore - Away team score
     * @param {string} phase - Game phase ('league' or cup-related)
     * @param {Record<string, EloCarryOver>} eloCarryOver - ELO carry-over data from previous year
     * @param {number|null} [homePenalties]
     * @param {number|null} [awayPenalties]
     */
    updateEloRatingsForGame(
        playerTracker,
        homeTeam,
        awayTeam,
        homeScore,
        awayScore,
        phase,
        eloCarryOver = {},
        homePenalties = null,
        awayPenalties = null
    ) {
        // Filter out null players
        const homePlayersValid = homeTeam.filter((p) => p !== null && p !== undefined);
        const awayPlayersValid = awayTeam.filter((p) => p !== null && p !== undefined);

        if (homePlayersValid.length === 0 || awayPlayersValid.length === 0) {
            return; // Skip games with no valid players
        }

        // Ensure all players exist and have ELO data (with carry-over if available)
        [...homePlayersValid, ...awayPlayersValid].forEach((playerName) => {
            if (!playerTracker.has(playerName)) {
                playerTracker.set(
                    playerName,
                    this.initializePlayerWithCarryOverElo(playerName, eloCarryOver)
                );
            }

            const playerData = playerTracker.get(playerName);
            if (!playerData) return;
            if (!playerData.elo) {
                const carryOverData = eloCarryOver[playerName];
                playerData.elo = {
                    rating: carryOverData?.rating ?? ELO_BASELINE_RATING,
                    lastDecayAt: null,
                    gamesPlayed: carryOverData?.gamesPlayed ?? 0
                };
            }
        });

        // Convert playerTracker to simple object for rating calculation
        /** @type {Record<string, EnrichingPlayerRankingData>} */
        const playerRatings = {};
        playerTracker.forEach((data, name) => {
            playerRatings[name] = data;
        });

        // Calculate team ratings
        const homeRating = this.calculateTeamEloRating(homeTeam, playerRatings);
        const awayRating = this.calculateTeamEloRating(awayTeam, playerRatings);

        // Calculate expected scores
        const homeExpected = this.calculateExpectedScore(homeRating, awayRating);
        const awayExpected = 1 - homeExpected;

        // Calculate actual scores
        let homeActual = this.calculateActualScore(homeScore, awayScore);
        let awayActual = 1 - homeActual;

        // Penalty winner gets 0.65, loser 0.35 (instead of 0.5/0.5 for a draw)
        if (homeScore === awayScore && homePenalties != null && awayPenalties != null) {
            if (homePenalties > awayPenalties) {
                homeActual = 0.65;
                awayActual = 0.35;
            } else if (awayPenalties > homePenalties) {
                homeActual = 0.35;
                awayActual = 0.65;
            }
        }

        // Determine K factor based on phase
        const kFactor = phase === 'league' ? ELO_K_LEAGUE : ELO_K_CUP;

        // Calculate margin multiplier based on goal difference
        const marginMultiplier = this.calculateMarginMultiplier(homeScore - awayScore);
        const effectiveKFactor = kFactor * marginMultiplier;

        // Update home team players
        homePlayersValid.forEach((playerName) => {
            const playerData = playerTracker.get(playerName);
            if (!playerData?.elo) return;
            playerData.elo.rating += effectiveKFactor * (homeActual - homeExpected);
            playerData.elo.gamesPlayed++;
            playerData.seasonEloGames = (playerData.seasonEloGames ?? 0) + 1;
        });

        // Update away team players
        awayPlayersValid.forEach((playerName) => {
            const playerData = playerTracker.get(playerName);
            if (!playerData?.elo) return;
            playerData.elo.rating += effectiveKFactor * (awayActual - awayExpected);
            playerData.elo.gamesPlayed++;
            playerData.seasonEloGames = (playerData.seasonEloGames ?? 0) + 1;
        });
    }

    /**
     * Apply ELO decay to all players since their last decay date
     * @param {Map<string, EnrichingPlayerRankingData>} playerTracker - Map of all player data
     * @param {string} currentDate - Current session date (YYYY-MM-DD)
     */
    applyEloDecayToAllPlayers(playerTracker, currentDate) {
        playerTracker.forEach((playerData) => {
            if (!playerData.elo) {
                playerData.elo = {
                    rating: ELO_BASELINE_RATING,
                    lastDecayAt: null,
                    gamesPlayed: 0
                };
                return;
            }

            let lastDecayDate = playerData.elo.lastDecayAt;

            // If never decayed before, use their first session date as the baseline
            if (!lastDecayDate) {
                const historyDates = Object.keys(playerData.history || {}).sort();
                if (historyDates.length > 0) {
                    lastDecayDate = historyDates[0]; // First session date
                } else {
                    // No ranking detail yet, use current date (no decay)
                    lastDecayDate = currentDate;
                }
            }

            const weeksElapsed = this.calculateWeeksElapsed(lastDecayDate, currentDate);

            if (weeksElapsed > 0) {
                playerData.elo.rating = this.applyEloDecay(playerData.elo.rating, weeksElapsed);
                playerData.elo.lastDecayAt = currentDate;
            }
        });
    }

    /**
     * Find the last appearance date for a player (last history entry where they scored points)
     * @param {Record<string, RankingHistoryEntry>} history - Player's history object
     * @returns {string|null} - Last appearance date (YYYY-MM-DD) or null if no appearances
     */
    findLastAppearance(history) {
        if (!history || Object.keys(history).length === 0) {
            return null;
        }

        // Appearance entries have a `points` group; non-appearance entries do not
        const appearanceDates = Object.keys(history)
            .filter((date) => {
                const entry = history[date];
                return entry && entry.points && entry.points.total > 0;
            })
            .sort();

        return appearanceDates.length > 0 ? appearanceDates[appearanceDates.length - 1] : null;
    }

    /**
     * Apply hybrid ranking algorithm to raw player data
     * @param {WorkingRankingsData} rawRankings - Rankings with basic points/appearances
     * @returns {WorkingRankingsData} Enhanced rankings with calculated fields
     */
    calculateEnhancedRankings(rawRankings) {
        if (!rawRankings || !rawRankings.players || Object.keys(rawRankings.players).length === 0) {
            return {
                ...rawRankings,
                players: {},
                rankingMetadata: {
                    globalAverage: 0,
                    minAverage: 0,
                    maxAppearances: 0,
                    confidenceThreshold: 0,
                    lastCalculated: new Date().toISOString()
                }
            };
        }

        // Step 1: Calculate global statistics
        let totalPoints = 0;
        let totalAppearances = 0;
        let maxAppearances = 0;
        /** @type {number[]} */
        const allAverages = [];

        Object.values(rawRankings.players).forEach((player) => {
            totalPoints += player.points;
            totalAppearances += player.appearances;
            maxAppearances = Math.max(maxAppearances, player.appearances);
            allAverages.push(player.points / player.appearances);
        });

        const globalAverage = totalPoints / totalAppearances;
        const minAverage = Math.min(...allAverages);
        const confidenceThreshold = Math.max(1, Math.round(maxAppearances * CONFIDENCE_FRACTION));

        // Step 2: Calculate enhanced player data
        /** @type {Record<string, EnrichingPlayerRankingData>} */
        const enhancedPlayers = {};

        Object.entries(rawRankings.players).forEach(([name, data]) => {
            const rawAverage = data.points / data.appearances;

            let weightedAverage, pullFactor, hasFullConfidence;

            if (data.appearances >= confidenceThreshold) {
                // Above threshold: full confidence (no pull)
                weightedAverage = rawAverage;
                pullFactor = 0;
                hasFullConfidence = true;
            } else {
                // Under threshold: proportional pull toward the minimum
                const gamesNeeded = confidenceThreshold - data.appearances;
                pullFactor = (gamesNeeded / confidenceThreshold) * PULL_STRENGTH;

                // Clamp pullFactor between 0 and 1
                pullFactor = Math.max(0, Math.min(1, pullFactor));

                // Apply proportional pull toward the minimum
                weightedAverage = rawAverage - pullFactor * (rawAverage - minAverage);
                hasFullConfidence = false;
            }

            // Calculate ranking points (weighted average * max appearances)
            const rankingPoints = weightedAverage * maxAppearances;

            // Find last appearance date (last history entry with points scored)
            const lastAppearance = this.findLastAppearance(data.history || {});

            enhancedPlayers[name] = {
                // Original data
                points: data.points,
                appearances: data.appearances,
                history: data.history || {},

                // ELO data
                elo: data.elo || null,
                seasonEloGames: data.seasonEloGames ?? 0,

                // Season stat totals
                indGoals: data.indGoals ?? 0,
                offActions: data.offActions ?? 0,
                defActions: data.defActions ?? 0,
                saveActions: data.saveActions ?? 0,

                // Per-stat session counters (for accurate total calculations). Saves carry
                // two: sessionsWithSaveActions is the measured-attendance denominator the
                // other three stats use, and sessionsInGoal counts the sessions the player
                // actually kept goal — the eligibility gate, not the divisor.
                sessionsWithGoals: data.sessionsWithGoals ?? 0,
                sessionsWithOffActions: data.sessionsWithOffActions ?? 0,
                sessionsWithDefActions: data.sessionsWithDefActions ?? 0,
                sessionsWithSaveActions: data.sessionsWithSaveActions ?? 0,
                sessionsInGoal: data.sessionsInGoal ?? 0,

                // Activity tracking
                lastAppearance: lastAppearance,

                // Calculated averages
                rawAverage: parseFloat(rawAverage.toFixed(2)),
                weightedAverage: parseFloat(weightedAverage.toFixed(2)),

                // New ranking points (primary ranking metric)
                rankingPoints: parseFloat(rankingPoints.toFixed(1)),

                // Metadata for transparency
                pullFactor: parseFloat(pullFactor.toFixed(3)),
                hasFullConfidence: hasFullConfidence,
                gamesUntilFullConfidence: hasFullConfidence
                    ? 0
                    : confidenceThreshold - data.appearances
            };
        });

        // Step 3: Add ranking positions
        const playersArray = Object.entries(enhancedPlayers);

        // Sort by ranking points (descending), with total points and ELO as tiebreakers
        playersArray.sort((a, b) => {
            if (b[1].rankingPoints !== a[1].rankingPoints) {
                return (b[1].rankingPoints ?? 0) - (a[1].rankingPoints ?? 0);
            }
            if (b[1].points !== a[1].points) {
                return b[1].points - a[1].points;
            }
            // Tertiary tiebreaker: ELO rating
            const aElo = a[1].elo?.rating || ELO_BASELINE_RATING;
            const bElo = b[1].elo?.rating || ELO_BASELINE_RATING;
            return bElo - aElo;
        });

        // Add rank positions
        playersArray.forEach(([name], index) => {
            enhancedPlayers[name].rank = index + 1;
        });

        return {
            ...rawRankings,
            players: enhancedPlayers,
            rankingMetadata: {
                globalAverage: parseFloat(globalAverage.toFixed(2)),
                minAverage: parseFloat(minAverage.toFixed(2)),
                maxAppearances: maxAppearances,
                confidenceThreshold: confidenceThreshold,
                confidenceFraction: CONFIDENCE_FRACTION,
                pullStrength: PULL_STRENGTH,
                totalPlayers: Object.keys(enhancedPlayers).length,
                lastCalculated: new Date().toISOString()
            }
        };
    }

    /**
     * Load ELO data from previous year's rankings file
     * @param {RankingsData|null} previousRankings - Previous year's rankings data
     * @returns {Record<string, EloCarryOver>} - Map of player names to their complete ELO data
     */
    loadPreviousYearElo(previousRankings) {
        if (!previousRankings || !previousRankings.players) {
            return {};
        }

        /** @type {Record<string, EloCarryOver>} */
        const eloCarryOver = {};
        for (const [playerName, playerData] of Object.entries(previousRankings.players)) {
            if (playerData.elo && playerData.elo.rating !== undefined) {
                eloCarryOver[playerName] = {
                    rating: playerData.elo.rating,
                    gamesPlayed: playerData.elo.gamesPlayed || 0,
                    // Decay resumes where last year's stopped. The rating already includes every
                    // week up to lastDecayAt, so starting from the last appearance would charge
                    // an absent player twice. Null means never decayed: count from the last game.
                    lastDecayAt:
                        playerData.elo.lastDecayAt ?? this.findLastAppearance(playerData.history)
                };
            }
        }
        return eloCarryOver;
    }

    /**
     * Initialize a new player with ELO carry-over from previous year
     * @param {string} playerName - Player's name
     * @param {Record<string, EloCarryOver>} eloCarryOver - Map of player names to ELO data
     * @returns {EnrichingPlayerRankingData} - Initialized player data
     */
    initializePlayerWithCarryOverElo(playerName, eloCarryOver) {
        const carryOverData = eloCarryOver[playerName];
        return {
            points: 0,
            appearances: 0,
            goalsFor: 0,
            goalsAgainst: 0,
            indGoals: 0,
            offActions: 0,
            defActions: 0,
            saveActions: 0,
            seasonEloGames: 0, // current-season ELO games — resets each year
            history: {},
            elo: {
                rating: carryOverData?.rating ?? ELO_BASELINE_RATING,
                lastDecayAt: carryOverData?.lastDecayAt ?? null,
                gamesPlayed: carryOverData?.gamesPlayed ?? 0 // all-time cumulative — used only for ELO maths
            }
        };
    }

    /**
     * Collect individual stats (goals, offensive/defensive/save actions) for each player
     * across all matches in a session.
     *
     * Returns a map of playerName → { goals, offensiveActions, defensiveActions, saveActions }.
     * Every player present in the teams object is guaranteed an entry (with zeros as defaults).
     * Reserved scorer keys (__ownGoal__, __unassigned__) are excluded.
     *
     * @param {Round[]} rounds - League game rounds
     * @param {KnockoutMatch[]|null|undefined} knockoutBracket - Knockout bracket matches
     * @param {Record<string, string[]>} teams - Teams map
     * @returns {{stats: Record<string, SessionStatTotals>, tracked: TrackedStatFlags}}
     */
    collectIndividualStatsForSession(rounds, knockoutBracket, teams) {
        const RESERVED = ['__ownGoal__', '__unassigned__'];

        /** @type {Record<string, SessionStatTotals>} */
        const stats = {};

        // Initialise every player in teams with zeros
        for (const players of Object.values(teams)) {
            for (const player of players) {
                if (player && !stats[player]) {
                    stats[player] = {
                        goals: 0,
                        offensiveActions: 0,
                        defensiveActions: 0,
                        saveActions: 0
                    };
                }
            }
        }

        // Track which stat types are actually present in this session's data.
        // A type is only "tracked" if at least one match has a non-null map for it.
        /** @type {TrackedStatFlags} */
        const tracked = { goals: false, offActions: false, defActions: false, saveActions: false };

        /**
         * @param {Record<string, number>|null|undefined} map
         * @param {'goals'|'offensiveActions'|'defensiveActions'|'saveActions'} field
         * @param {keyof tracked} trackedKey
         */
        const absorb = (map, field, trackedKey) => {
            if (!map || typeof map !== 'object') return;
            tracked[trackedKey] = true;
            for (const [player, count] of Object.entries(map)) {
                if (RESERVED.includes(player)) continue;
                if (typeof count !== 'number' || count <= 0) continue;
                if (!stats[player]) {
                    stats[player] = {
                        goals: 0,
                        offensiveActions: 0,
                        defensiveActions: 0,
                        saveActions: 0
                    };
                }
                stats[player][field] += count;
            }
        };

        /** @param {Match | KnockoutMatch} match */
        const processMatch = (match) => {
            absorb(match.homeScorers, 'goals', 'goals');
            absorb(match.awayScorers, 'goals', 'goals');
            absorb(match.homeOffensiveActions, 'offensiveActions', 'offActions');
            absorb(match.awayOffensiveActions, 'offensiveActions', 'offActions');
            absorb(match.homeDefensiveActions, 'defensiveActions', 'defActions');
            absorb(match.awayDefensiveActions, 'defensiveActions', 'defActions');
            absorb(match.homeSaveActions, 'saveActions', 'saveActions');
            absorb(match.awaySaveActions, 'saveActions', 'saveActions');
        };

        for (const round of rounds) {
            for (const match of round) {
                processMatch(match);
            }
        }

        if (Array.isArray(knockoutBracket)) {
            for (const match of knockoutBracket) {
                processMatch(match);
            }
        }

        return { stats, tracked };
    }

    /**
     * Assign player traits, trait tiers and the derived badge profile to each player.
     *
     * Eligibility is a hard gate, not a confidence ramp: a player must be established
     * (35 season ELO games, ~5 sessions — the same bar the team generator uses for
     * provisional ratings) AND have at least TRAIT_MIN_TRACKED_SESSIONS sessions of the
     * specific stat being measured. The second condition matters because a league can
     * start recording a stat mid-season: without it, attendance from before the stat
     * existed would count toward "proving yourself" at it.
     *
     * Eligible players are then banded per stat against the live distribution: base at the
     * 45th percentile, Elite at the 85th (top 15%) — or at the trait's own band where it
     * sets one, which only Shot Stopper does (75th, top 25%).
     * Bands recompute on every recalculation, so they never go stale as the league grows.
     *
     * Called after calculateAttackControlRatings() so goalsNorm etc. are available.
     *
     * @param {WorkingRankingsData} enhancedRankings - Rankings with normalised individual stats
     */
    calculatePlayerProfiles(enhancedRankings) {
        // Eligibility gates and band positions both come from shared/badges.js, so the
        // rule that awards a trait and the page that explains it read the same numbers.

        /**
         * Stat key → the fields it reads and the trait it awards.
         *
         * All four stats measure per session attended-with-tracking. Saves additionally
         * carry a volume half inside their norm, and gate on sessionsInGoal rather than on
         * sessionsWithSaveActions: attendance proves you were measured, but only sessions
         * actually spent in goal prove the role (see the note where the counters are
         * incremented, and calculateAttackControlRatings).
         */
        /** @type {TraitStatSource[]} */
        const STAT_SOURCES = [
            { key: 'g', trait: 'isFinisher', norm: 'goalsNorm', sessions: 'sessionsWithGoals' },
            {
                key: 'o',
                trait: 'isAttacker',
                norm: 'offActionsNorm',
                sessions: 'sessionsWithOffActions'
            },
            {
                key: 'd',
                trait: 'isDefender',
                norm: 'defActionsNorm',
                sessions: 'sessionsWithDefActions'
            },
            {
                key: 's',
                trait: 'isShotStopper',
                norm: 'saveActionsNorm',
                sessions: 'sessionsInGoal'
            }
        ];

        // Nearest-rank percentile. Returns null for an empty pool so the caller can
        // fall back to awarding nothing rather than to a meaningless bar of 0.
        /**
         * @param {number[]} values
         * @param {number} fraction
         * @returns {number|null}
         */
        const percentileOf = (values, fraction) => {
            if (!values.length) return null;
            const sorted = [...values].sort((a, b) => a - b);
            const index = Math.max(0, Math.ceil(fraction * sorted.length) - 1);
            return sorted[index];
        };

        const allPlayers = Object.values(enhancedRankings.players);

        // A player is eligible for a stat's trait only if established overall AND
        // measured often enough on that specific stat.
        /**
         * @param {EnrichingPlayerRankingData} playerData
         * @param {TraitStatSource} source
         * @returns {boolean}
         */
        const isEligible = (playerData, source) =>
            (playerData.seasonEloGames ?? 0) >= TRAIT_SEASON_GAMES_THRESHOLD &&
            (playerData[source.sessions] ?? 0) >= TRAIT_MIN_TRACKED_SESSIONS &&
            playerData[source.norm] != null;

        // Bands are set by the eligible pool only, so newcomers and players who have
        // barely been measured on a stat cannot drag the bar around.
        /** @type {Record<string, {base: number|null, elite: number|null}>} */
        const bands = {};
        for (const source of STAT_SOURCES) {
            const pool = allPlayers
                .filter((p) => isEligible(p, source))
                .map((p) => p[source.norm])
                .filter(/** @returns {v is number} */ (v) => v != null);
            bands[source.key] = {
                base: percentileOf(pool, BASE_PERCENTILE),
                // Per-trait: Shot Stopper's pool is much smaller than the outfield pools,
                // so a flat band made it the scarcest trait for a reason unrelated to the
                // standard. See TRAIT_DEFS in shared/badges.js.
                elite: percentileOf(pool, eliteBandFor(source.trait))
            };
        }

        allPlayers.forEach((playerData) => {
            const traitTiers = /** @type {TraitTiers} */ ({});
            const traits = /** @type {PlayerTraits} */ ({});

            for (const source of STAT_SOURCES) {
                const band = bands[source.key];
                /** @type {0 | 1 | 2} */
                let tier = 0;
                const norm = playerData[source.norm];
                if (isEligible(playerData, source) && band.base != null && norm != null) {
                    tier = band.elite != null && norm >= band.elite ? 2 : norm >= band.base ? 1 : 0;
                }
                traitTiers[source.trait] = tier;
                traits[source.trait] = tier > 0;
            }

            playerData.traits = traits;
            playerData.traitTiers = traitTiers;

            // The badge lattice reads tiers, not booleans, so Elite qualification earns
            // its own badges (see shared/badges.js and the ADR it implements). Stored as
            // ids, and as the FULL qualification set: supersession is a presentation
            // concern and must not destroy the underlying facts. Trait badges are omitted
            // because traitTiers already describes them exactly.
            playerData.playerProfile = qualifiedBadges(traitTiers)
                .filter((badge) => badge.category !== 'trait')
                .map((badge) => badge.id);
        });
    }

    /**
     * Update rankings by processing all game data from scratch with complete history tracking
     * @param {number} [year] - Year to calculate rankings for (defaults to current year)
     * @returns {Promise<RankingsData>} - Updated rankings
     */
    async updateRankings(year) {
        const mutex = this.getRankingsMutex();
        return await mutex.runExclusive(async () => {
            const targetYear = year ?? new Date().getFullYear();

            // Load previous year's ELO ratings for carry-over
            let previousYearRankings;
            try {
                const prevYearPath = this.getRankingsPath(targetYear - 1);
                const raw = await fs.readFile(prevYearPath, 'utf-8');
                previousYearRankings = JSON.parse(raw);
            } catch {
                // No previous year rankings - this is fine for the first year
                previousYearRankings = null;
            }
            const eloCarryOver = this.loadPreviousYearElo(previousYearRankings);

            const files = await fs.readdir(this.getDataPath());
            const dateFiles = files
                .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
                .filter((f) => this.filterSessionFilesByYear([f], targetYear).length > 0)
                .sort(); // Process chronologically

            // Track all players we've seen and their cumulative data
            const playerTracker = new Map();
            const allCalculatedDates = [];

            // Process each date file chronologically
            for (const file of dateFiles) {
                const date = file.replace('.json', '');

                const raw = await fs.readFile(path.join(this.getDataPath(), file), 'utf-8');
                const sessionData = JSON.parse(raw);
                const { teams, games } = sessionData;

                const teamEntries = Object.entries(teams ?? {});
                const rounds = games?.rounds ?? [];

                // Skip dates with no completed games - don't add to calculatedDates and don't process rankings
                if (!teamEntries.length || !rounds.length || !this.hasCompletedGames(sessionData)) {
                    continue;
                }

                // Only add to calculatedDates if we're actually processing this date
                allCalculatedDates.push(date);

                // Process game data for this date
                const teamNames = teamEntries.map(([name]) => name);
                const results = this.getMatchResults(rounds);
                const teamStats = this.getTeamStats(teamNames, results);
                const knockoutBracket = games?.['knockout-games']?.bracket;

                // Add knockout game goals to team stats (must be done before calculating goalsForPerSession)
                this.addKnockoutGoalsToTeamStats(teamStats, knockoutBracket);

                const standings = this.getStandings(teamNames, results);
                const playerKnockoutWins = this.getKnockoutPoints(knockoutBracket, teams);

                // Calculate league positions and cup progress for performance tracking
                const leaguePositions = this.getLeaguePositions(standings);
                const teamCupProgress = this.getTeamCupProgress(knockoutBracket);

                // Process ELO ratings for all games in this session
                this.processEloRatings(
                    playerTracker,
                    teams,
                    rounds,
                    knockoutBracket,
                    date,
                    eloCarryOver
                );

                // Collect individual stats (goals, actions) for this session
                const { stats: sessionIndStats, tracked: sessionTracked } =
                    this.collectIndividualStatsForSession(rounds, knockoutBracket, teams);

                // Track players who appeared this date
                const playersWhoAppeared = new Set();

                // Update player data for those who appeared
                for (const [teamName, players] of teamEntries) {
                    const matchPoints = teamStats[teamName].points;
                    const bonusPoints =
                        (teamNames.length - 1 - standings[teamName]) * BONUS_MULTIPLIER;

                    for (const player of players) {
                        if (!player) continue;

                        playersWhoAppeared.add(player);

                        // Initialize player if first appearance
                        if (!playerTracker.has(player)) {
                            playerTracker.set(
                                player,
                                this.initializePlayerWithCarryOverElo(player, eloCarryOver)
                            );
                        }

                        const playerData = playerTracker.get(player);
                        if (!playerData) continue;
                        const knockoutWins = playerKnockoutWins[player] || 0;
                        const knockoutPoints = knockoutWins * KNOCKOUT_MULTIPLIER;
                        const appearancePoints = 1;
                        const totalDatePoints =
                            appearancePoints + matchPoints + bonusPoints + knockoutPoints;

                        // Update cumulative goals (before incrementing appearances)
                        playerData.goalsFor += teamStats[teamName].gf;
                        playerData.goalsAgainst += teamStats[teamName].ga;
                        playerData.points += totalDatePoints;
                        playerData.appearances += 1;

                        // Accumulate individual stats — only for session types that were actually tracked.
                        // Each stat type has its own session counter so averages aren't diluted
                        // by sessions that predate tracking for that stat type. Saves count a
                        // narrower denominator still — see below.
                        const ind = sessionIndStats[player] ?? {
                            goals: 0,
                            offensiveActions: 0,
                            defensiveActions: 0,
                            saveActions: 0
                        };
                        if (!playerData.indGoals) playerData.indGoals = 0;
                        if (!playerData.sessionsWithGoals) playerData.sessionsWithGoals = 0;
                        if (!playerData.offActions) playerData.offActions = 0;
                        if (!playerData.sessionsWithOffActions)
                            playerData.sessionsWithOffActions = 0;
                        if (!playerData.defActions) playerData.defActions = 0;
                        if (!playerData.sessionsWithDefActions)
                            playerData.sessionsWithDefActions = 0;
                        if (!playerData.saveActions) playerData.saveActions = 0;
                        if (!playerData.sessionsWithSaveActions)
                            playerData.sessionsWithSaveActions = 0;
                        if (!playerData.sessionsInGoal) playerData.sessionsInGoal = 0;

                        if (sessionTracked.goals) {
                            playerData.indGoals += ind.goals;
                            playerData.sessionsWithGoals += 1;
                        }
                        if (sessionTracked.offActions) {
                            playerData.offActions += ind.offensiveActions;
                            playerData.sessionsWithOffActions += 1;
                        }
                        if (sessionTracked.defActions) {
                            playerData.defActions += ind.defensiveActions;
                            playerData.sessionsWithDefActions += 1;
                        }
                        // Saves keep two counters because Shot Stopper is scored on two
                        // things at once: a rate over sessions attended (the same denominator
                        // the other three stats use) and season volume. Measured on pirates
                        // 2026, saves per session ATTENDED is the more reliable of the two
                        // available rates — r 0.877 across 400 random half-splits, against
                        // 0.746 for saves per session IN GOAL — because dividing by sessions
                        // in goal discards how often a player takes the gloves at all and
                        // keeps only intensity-when-keeping, which is noisier.
                        //
                        // Attendance dilution is therefore back, deliberately: an outfield
                        // week is honest evidence. It no longer costs a badge on its own,
                        // because it moves only the rate half of the norm — see
                        // calculateAttackControlRatings() and docs/traits.md.
                        //
                        // Session files carry no keeper field, so "in goal" is proxied by
                        // "recorded at least one save". A keeper who faced nothing is therefore
                        // invisible; see docs/traits.md for what that costs in practice.
                        if (sessionTracked.saveActions) {
                            playerData.sessionsWithSaveActions += 1;
                            if (ind.saveActions > 0) {
                                playerData.saveActions += ind.saveActions;
                                playerData.sessionsInGoal += 1;
                            }
                        }

                        // Calculate running averages — null when no tracked sessions yet for that type
                        const goalsForPerSession = playerData.goalsFor / playerData.appearances;
                        const goalsAgainstPerSession =
                            playerData.goalsAgainst / playerData.appearances;
                        const goalsPerSession =
                            playerData.sessionsWithGoals > 0
                                ? playerData.indGoals / playerData.sessionsWithGoals
                                : null;
                        const offActionsPerSession =
                            playerData.sessionsWithOffActions > 0
                                ? playerData.offActions / playerData.sessionsWithOffActions
                                : null;
                        const defActionsPerSession =
                            playerData.sessionsWithDefActions > 0
                                ? playerData.defActions / playerData.sessionsWithDefActions
                                : null;
                        // Null, not zero, until the player has actually kept goal: a player
                        // who has only ever been outfield was never measured at this, and a
                        // phantom zero would drag the trait bands down for everyone. The
                        // denominator is sessions attended-with-tracking; the sessionsInGoal
                        // test only decides whether the player is measured at all.
                        const saveActionsPerSession =
                            playerData.sessionsInGoal > 0 && playerData.sessionsWithSaveActions > 0
                                ? playerData.saveActions / playerData.sessionsWithSaveActions
                                : null;

                        // Store appearance data for this date (grouped structure)
                        playerData.history[date] = {
                            team: teamName,
                            points: {
                                appearance: appearancePoints,
                                match: matchPoints,
                                bonus: bonusPoints,
                                knockout: knockoutPoints,
                                total: totalDatePoints
                            },
                            performance: {
                                leaguePosition: leaguePositions[teamName] || null,
                                cupProgress: teamCupProgress[teamName] || null,
                                leagueWinner: false,
                                cupWinner: false
                            },
                            // Raw per-session individual stats (null = not tracked
                            // that session). Consumed by the momentum/form boards.
                            stats: {
                                goals: sessionTracked.goals ? ind.goals : null,
                                offActions: sessionTracked.offActions ? ind.offensiveActions : null,
                                defActions: sessionTracked.defActions ? ind.defensiveActions : null,
                                saveActions: sessionTracked.saveActions ? ind.saveActions : null
                            },
                            ratings: {
                                elo: parseFloat(
                                    (playerData.elo
                                        ? playerData.elo.rating
                                        : ELO_BASELINE_RATING
                                    ).toFixed(4)
                                ),
                                eloGames: {
                                    allTime: playerData.elo ? playerData.elo.gamesPlayed : 0,
                                    season: playerData.seasonEloGames
                                },
                                attacking: null,
                                control: null,
                                teamGF: { perSession: parseFloat(goalsForPerSession.toFixed(2)) },
                                teamGA: {
                                    perSession: parseFloat(goalsAgainstPerSession.toFixed(2))
                                },
                                goals: {
                                    perSession:
                                        goalsPerSession !== null
                                            ? parseFloat(goalsPerSession.toFixed(3))
                                            : null
                                },
                                offActions: {
                                    perSession:
                                        offActionsPerSession !== null
                                            ? parseFloat(offActionsPerSession.toFixed(3))
                                            : null
                                },
                                defActions: {
                                    perSession:
                                        defActionsPerSession !== null
                                            ? parseFloat(defActionsPerSession.toFixed(3))
                                            : null
                                },
                                // Two halves: the rate, and the cumulative season total that
                                // the second half of the keeper norm is built from.
                                saveActions: {
                                    perSession:
                                        saveActionsPerSession !== null
                                            ? parseFloat(saveActionsPerSession.toFixed(3))
                                            : null,
                                    total:
                                        playerData.sessionsInGoal > 0
                                            ? playerData.saveActions
                                            : null
                                }
                            },
                            ranking: {
                                rank: null,
                                totalPlayers: null,
                                rankingPoints: null
                            }
                        };

                        // Add championship flags
                        this.addChampionshipFlags(playerData.history[date], sessionData);
                    }
                }

                // Clear active no-shows for players who appeared after their latest no-show
                // Only do this if discipline system is enabled
                if (
                    playersWhoAppeared.size > 0 &&
                    sessionData.settings?.discipline?.enabled !== false
                ) {
                    const disciplineManager = createDisciplineManager().setLeague(this.leagueId);
                    for (const player of playersWhoAppeared) {
                        try {
                            await disciplineManager.clearNoShowsIfAppeared(player, date);
                        } catch (error) {
                            // Log but don't fail rankings update if discipline clearing fails
                            console.error(
                                `Failed to clear no-shows for player ${player} on date ${date}:`,
                                error
                            );
                        }
                    }
                }

                // Calculate and store ranks for all tracked players on this date
                this.updateRanksForDate(date, playerTracker);
            }

            // Convert tracker to final rankings format
            const rankings = {
                lastUpdated: allCalculatedDates[allCalculatedDates.length - 1] || null,
                calculatedDates: allCalculatedDates,
                players: Object.fromEntries(playerTracker)
            };

            // Apply hybrid ranking algorithm to get final enhanced data
            const enhancedRankings = this.calculateEnhancedRankings(rankings);

            // Calculate movement from complete history
            this.calculateMovementFromHistory(enhancedRankings);

            // Add championship counts to each player
            Object.entries(enhancedRankings.players).forEach(([, playerData]) => {
                const championships = this.countChampionships(playerData.history);
                playerData.leagueWins = championships.leagueWins;
                playerData.cupWins = championships.cupWins;
            });

            // Calculate normalized attack/control ratings for team balancing
            this.calculateAttackControlRatings(enhancedRankings);

            // Derive player traits and profile labels from normalised individual stats
            this.calculatePlayerProfiles(enhancedRankings);

            // The three passes above fill in every remaining field, so the working
            // records are complete RankingsData from here on. In-place mutation is not
            // something the checker can follow, so the contract is stated once.
            const completed = /** @type {RankingsData} */ (
                /** @type {unknown} */ (enhancedRankings)
            );
            await this.saveRankingsUnsafe(completed, targetYear);
            return completed;
        });
    }

    /**
     * Calculate and store ranks for all tracked players on a specific date
     * @param {string} date - The date to calculate ranks for
     * @param {Map<string, EnrichingPlayerRankingData>} playerTracker - Map of all player data
     */
    updateRanksForDate(date, playerTracker) {
        // Create snapshot of all players' cumulative data up to this date
        /** @type {Record<string, RankablePlayer>} */
        const playersForRanking = {};

        playerTracker.forEach((playerData, playerName) => {
            playersForRanking[playerName] = {
                points: playerData.points,
                appearances: playerData.appearances,
                history: {}, // Not needed for ranking calculation
                elo: playerData.elo // Needed for tiebreaker in rank calculation
            };
        });

        // Calculate enhanced rankings for this snapshot
        const enhancedSnapshot = this.calculateEnhancedRankings({
            players: playersForRanking
        });

        // Store rank data for each player
        Object.entries(enhancedSnapshot.players).forEach(([playerName, data]) => {
            const playerData = playerTracker.get(playerName);
            if (!playerData) return;

            if (!playerData.history[date]) {
                // Non-appearance entry — only carry forward the fields that change each session
                playerData.history[date] = {
                    ratings: {
                        elo: parseFloat(
                            (playerData.elo ? playerData.elo.rating : ELO_BASELINE_RATING).toFixed(
                                4
                            )
                        ),
                        eloGames: {
                            allTime: playerData.elo ? playerData.elo.gamesPlayed : 0,
                            season: playerData.seasonEloGames ?? 0
                        },
                        attacking: playerData.attackingRating ?? null,
                        control: playerData.controlRating ?? null,
                        teamGF: null,
                        teamGA: null,
                        goals: null,
                        offActions: null,
                        defActions: null,
                        saveActions: null
                    },
                    ranking: {
                        rank: data.rank ?? 0,
                        totalPlayers: enhancedSnapshot.rankingMetadata?.totalPlayers ?? 0,
                        rankingPoints: data.rankingPoints ?? 0
                    }
                };
            } else {
                // Appearance entry — fill in the ranking group (was set to null placeholders)
                playerData.history[date].ranking = {
                    rank: data.rank ?? 0,
                    totalPlayers: enhancedSnapshot.rankingMetadata?.totalPlayers ?? 0,
                    rankingPoints: data.rankingPoints ?? 0
                };
            }
        });
    }

    /**
     * Calculate movement data using complete ranking history
     * @param {WorkingRankingsData} enhancedRankings - Enhanced rankings with complete history
     */
    calculateMovementFromHistory(enhancedRankings) {
        Object.entries(enhancedRankings.players).forEach(([, playerData]) => {
            const dates = Object.keys(playerData.history).sort();

            if (dates.length < 2) {
                // New player or only one date
                playerData.previousRank = null;
                playerData.rankMovement = 0;
                playerData.isNew = true;
                return;
            }

            // Get the last two dates for movement calculation
            const currentDate = dates[dates.length - 1];
            const previousDate = dates[dates.length - 2];

            const currentRank = playerData.history[currentDate].ranking.rank;
            const previousRank = playerData.history[previousDate].ranking.rank;

            playerData.previousRank = previousRank;
            playerData.rankMovement = previousRank - currentRank; // Positive = moved up
            playerData.isNew = false;
        });
    }

    /**
     * Calculate normalized attack/control ratings using percentile normalization.
     * Composite formula blends individual stats (goals, offensive/defensive/save actions)
     * with team-level goals for/against. All six metrics are normalised per date against
     * the distribution of established players (35+ season ELO games).
     *
     * attacking = (3×goalsNorm + 2×offActionsNorm + 0.6×teamGFNorm) / 5.6
     * control   = (1×saveActionsNorm + 3.5×defActionsNorm + 0.75×teamGAInvNorm) / 5.25
     *
     * A component that was never measured for a player drops out of both the numerator
     * and the denominator, so the rating is a weighted mean of what is actually known.
     *
     * `saveActionsNorm` is the one two-part component: the mean of a rate percentile
     * (saves per session attended) and a volume percentile (season save total), because
     * the data has no per-match keeper skill in it to normalise. See the comment where it
     * is computed, and docs/traits.md.
     *
     * Falls back to team-GF/GA only when no individual stat was ever recorded (legacy data).
     *
     * @param {WorkingRankingsData} enhancedRankings - Enhanced rankings with complete history
     */
    calculateAttackControlRatings(enhancedRankings) {
        const MIN_GAMES_FOR_NORMALIZATION_POOL = 35;

        // Midrank percentile of a value within the established pool. This replaced
        // min-max, which let a single outlier own most of the scale: on right-skewed
        // individual stats the median player normalised to ~0.2 while near-symmetric
        // team stats spread across the full range, so a component's nominal weight
        // stopped predicting its influence on the rating. Percentile rank is monotone,
        // so trait bands — percentiles over these same norms — are unaffected.
        /**
         * @param {number} value
         * @param {number[]} pool
         * @returns {number}
         */
        const norm = (value, pool) => {
            if (!pool || pool.length === 0) return 0.5;
            let below = 0;
            let equal = 0;
            for (const v of pool) {
                if (v < value) below++;
                else if (v === value) equal++;
            }
            return (below + equal / 2) / pool.length;
        };
        /**
         * @param {number} value
         * @param {number[]} pool
         * @returns {number}
         */
        const invNorm = (value, pool) => 1 - norm(value, pool);

        /**
         * Weighted mean over the components that exist. A null component is one that
         * was never measured, not a zero: leaving its weight in the denominator scored
         * the player down for a gap in the data rather than for their play.
         * @param {Array<[number, number|null]>} terms - [weight, normalised value] pairs
         * @returns {number|null}
         */
        const blend = (terms) => {
            let num = 0;
            let den = 0;
            for (const [weight, value] of terms) {
                if (value === null || value === undefined) continue;
                num += weight * value;
                den += weight;
            }
            return den > 0 ? num / den : null;
        };

        // Get all unique dates sorted
        const allDates = new Set();
        Object.values(enhancedRankings.players).forEach((playerData) => {
            Object.keys(playerData.history).forEach((date) => allDates.add(date));
        });
        const sortedDates = Array.from(allDates).sort();

        // First pass: carry forward all per-session averages into non-appearance entries
        /** @type {Array<'goals' | 'offActions' | 'defActions' | 'saveActions'>} */
        const IND_FIELDS = ['goals', 'offActions', 'defActions', 'saveActions'];
        Object.entries(enhancedRankings.players).forEach(([, playerData]) => {
            const dates = Object.keys(playerData.history).sort();
            /** @type {number | null} */
            let lastGFPerSession = null;
            /** @type {number | null} */
            let lastGAPerSession = null;
            /** @type {Record<'goals' | 'offActions' | 'defActions' | 'saveActions', number | null>} */
            const lastInd = { goals: null, offActions: null, defActions: null, saveActions: null };
            /** @type {number | null} */
            let lastSaveTotal = null;

            dates.forEach((date) => {
                const entry = playerData.history[date];
                const r = entry.ratings;
                const gf = r.teamGF?.perSession;
                const ga = r.teamGA?.perSession;
                if (gf != null && ga != null) {
                    lastGFPerSession = gf;
                    lastGAPerSession = ga;
                } else if (lastGFPerSession !== null) {
                    r.teamGF = { perSession: lastGFPerSession, norm: null };
                    r.teamGA = { perSession: lastGAPerSession, norm: null };
                }
                for (const field of IND_FIELDS) {
                    const v = r[field]?.perSession;
                    if (v != null) {
                        lastInd[field] = v;
                    } else if (lastInd[field] !== null) {
                        r[field] = { perSession: lastInd[field], norm: null };
                    }
                }
                // The saves volume half is a cumulative count, so a session the player
                // missed carries the same total forward rather than resetting it. Runs
                // after the loop above, which rebuilds r.saveActions without the field.
                if (r.saveActions?.total != null) {
                    lastSaveTotal = r.saveActions.total;
                } else if (lastSaveTotal !== null && r.saveActions) {
                    r.saveActions.total = lastSaveTotal;
                }
            });
        });

        // Second pass: per date, collect the established players' values as the
        // normalisation pool for that date.
        /** @type {Record<string, RankingNormPools>} */
        const datePools = {};

        sortedDates.forEach((date) => {
            /** @type {RankingNormPools} */
            const established = {
                gf: [],
                ga: [],
                goals: [],
                off: [],
                def: [],
                save: [],
                saveTotal: []
            };

            Object.entries(enhancedRankings.players).forEach(([, playerData]) => {
                const entry = playerData.history[date];
                if (!entry) return;
                const r = entry.ratings;
                const teamGF = r.teamGF?.perSession;
                const teamGA = r.teamGA?.perSession;
                if (teamGF == null || teamGA == null) return;

                const gamesPlayed =
                    (typeof r.eloGames === 'number' ? r.eloGames : r.eloGames?.season) ?? 0;
                if (gamesPlayed >= MIN_GAMES_FOR_NORMALIZATION_POOL) {
                    established.gf.push(teamGF);
                    established.ga.push(teamGA);
                    if (r.goals?.perSession != null) established.goals.push(r.goals.perSession);
                    if (r.offActions?.perSession != null)
                        established.off.push(r.offActions.perSession);
                    if (r.defActions?.perSession != null)
                        established.def.push(r.defActions.perSession);
                    if (r.saveActions?.perSession != null)
                        established.save.push(r.saveActions.perSession);
                    if (r.saveActions?.total != null)
                        established.saveTotal.push(r.saveActions.total);
                }
            });

            if (established.gf.length > 0) {
                datePools[date] = established;
            }
        });

        // Third pass: compute composite ratings per player per date
        Object.entries(enhancedRankings.players).forEach(([, playerData]) => {
            const dates = Object.keys(playerData.history).sort();
            /** @type {number | null} */
            let latestAttackingRating = null;
            /** @type {number | null} */
            let latestControlRating = null;
            /** @type {number | null} */
            let latestGoalsForPerSession = null;
            /** @type {number | null} */
            let latestGoalsAgainstPerSession = null;
            /** @type {number | null} */
            let latestTeamGFNorm = null;
            /** @type {number | null} */
            let latestTeamGANorm = null;
            /** @type {number | null} */
            let latestGoalsNorm = null;
            /** @type {number | null} */
            let latestOffActionsNorm = null;
            /** @type {number | null} */
            let latestDefActionsNorm = null;
            /** @type {number | null} */
            let latestSaveActionsNorm = null;

            dates.forEach((date) => {
                const entry = playerData.history[date];
                const r = entry.ratings;
                const pools = datePools[date];

                const hasTeamData = r.teamGF?.perSession != null && r.teamGA?.perSession != null;

                if (!hasTeamData) {
                    // No goals data yet — leave attacking/control as null
                    return;
                }

                if (!pools) {
                    // No established pool yet — use neutral 0.5
                    r.attacking = 0.5;
                    r.control = 0.5;
                    r.teamGF = { perSession: r.teamGF?.perSession ?? null, norm: null };
                    r.teamGA = { perSession: r.teamGA?.perSession ?? null, norm: null };
                    if (r.goals) r.goals = { perSession: r.goals.perSession, norm: null };
                    if (r.offActions)
                        r.offActions = { perSession: r.offActions.perSession, norm: null };
                    if (r.defActions)
                        r.defActions = { perSession: r.defActions.perSession, norm: null };
                    if (r.saveActions)
                        r.saveActions = {
                            perSession: r.saveActions.perSession,
                            total: r.saveActions.total ?? null,
                            rateNorm: null,
                            volumeNorm: null,
                            norm: null
                        };
                    latestAttackingRating = 0.5;
                    latestControlRating = 0.5;
                    latestGoalsForPerSession = r.teamGF.perSession ?? latestGoalsForPerSession;
                    latestGoalsAgainstPerSession =
                        r.teamGA.perSession ?? latestGoalsAgainstPerSession;
                    return;
                }

                // Normalise team-level GF/GA
                const teamGFNorm = norm(r.teamGF?.perSession ?? 0, pools.gf);
                const teamGAInvNorm = invNorm(r.teamGA?.perSession ?? 0, pools.ga);

                // Normalise individual stats — null when no established player has that
                // stat yet, or when this player has never had it tracked. The second case
                // matters: treating "never measured" as a rate of 0 would otherwise put a
                // phantom zero into the trait bands and understate every bar.
                /**
                 * @param {number[]} pool
                 * @param {number | null | undefined} value
                 * @returns {number | null}
                 */
                const statNorm = (pool, value) =>
                    pool.length > 0 && value != null ? norm(value, pool) : null;
                const goalsN = statNorm(pools.goals, r.goals?.perSession);
                const offN = statNorm(pools.off, r.offActions?.perSession);
                const defN = statNorm(pools.def, r.defActions?.perSession);
                // Shot Stopper is the one stat whose norm has two halves. Per-match save
                // rate carries no player signal at all in this data (ICC 0.05; 458
                // unambiguous keeper-matches permute to p = 0.17), so a save "rate" on its
                // own is mostly a measure of how many matches a player spends in goal. The
                // two things that do carry signal are how often they take the gloves — the
                // rate below — and how much keeping they have done over the season. Averaging
                // the two percentiles scores both, and stops a five-session cameo at a hot
                // rate outranking a keeper with four times the evidence. See docs/traits.md.
                const saveRateN = statNorm(pools.save, r.saveActions?.perSession);
                const saveVolN = statNorm(pools.saveTotal, r.saveActions?.total);
                const saveN =
                    saveRateN !== null && saveVolN !== null
                        ? (saveRateN + saveVolN) / 2
                        : (saveRateN ?? saveVolN);

                // Determine whether meaningful individual data exists
                const hasIndividualData =
                    r.goals?.perSession != null ||
                    r.offActions?.perSession != null ||
                    r.defActions?.perSession != null ||
                    r.saveActions?.perSession != null;

                let attacking, control;
                if (hasIndividualData) {
                    // Composite weighted mean over the components this player actually has.
                    // Team GF/GA are deliberately minor: measured over the season they
                    // explain far less of a player than their own recorded actions do,
                    // and their spread comes mostly from low-appearance players.
                    attacking = blend([
                        [3, goalsN],
                        [2, offN],
                        [0.6, teamGFNorm]
                    ]);
                    control = blend([
                        [1, saveN],
                        [3.5, defN],
                        [0.75, teamGAInvNorm]
                    ]);
                } else {
                    // Fallback: team-level only (preserves legacy behaviour)
                    attacking = teamGFNorm;
                    control = teamGAInvNorm;
                }

                r.attacking = attacking === null ? null : parseFloat(attacking.toFixed(3));
                r.control = control === null ? null : parseFloat(control.toFixed(3));
                r.teamGF = {
                    perSession: r.teamGF?.perSession ?? null,
                    norm: parseFloat(teamGFNorm.toFixed(3))
                };
                r.teamGA = {
                    perSession: r.teamGA?.perSession ?? null,
                    norm: parseFloat(teamGAInvNorm.toFixed(3))
                };
                r.goals = {
                    perSession: r.goals?.perSession ?? null,
                    norm: goalsN !== null ? parseFloat(goalsN.toFixed(3)) : null
                };
                r.offActions = {
                    perSession: r.offActions?.perSession ?? null,
                    norm: offN !== null ? parseFloat(offN.toFixed(3)) : null
                };
                r.defActions = {
                    perSession: r.defActions?.perSession ?? null,
                    norm: defN !== null ? parseFloat(defN.toFixed(3)) : null
                };
                r.saveActions = {
                    perSession: r.saveActions?.perSession ?? null,
                    total: r.saveActions?.total ?? null,
                    rateNorm: saveRateN !== null ? parseFloat(saveRateN.toFixed(3)) : null,
                    volumeNorm: saveVolN !== null ? parseFloat(saveVolN.toFixed(3)) : null,
                    norm: saveN !== null ? parseFloat(saveN.toFixed(3)) : null
                };

                latestAttackingRating = r.attacking;
                latestControlRating = r.control;
                latestGoalsForPerSession = r.teamGF.perSession ?? latestGoalsForPerSession;
                latestGoalsAgainstPerSession = r.teamGA.perSession ?? latestGoalsAgainstPerSession;
                latestTeamGFNorm = r.teamGF.norm;
                latestTeamGANorm = r.teamGA.norm;
                latestGoalsNorm = r.goals.norm;
                latestOffActionsNorm = r.offActions.norm;
                latestDefActionsNorm = r.defActions.norm;
                latestSaveActionsNorm = r.saveActions.norm;
            });

            // Store latest values at player level for convenience / team generator access
            playerData.attackingRating = latestAttackingRating;
            playerData.controlRating = latestControlRating;
            playerData.goalsForPerSession = latestGoalsForPerSession;
            playerData.goalsAgainstPerSession = latestGoalsAgainstPerSession;
            playerData.teamGFNorm = latestTeamGFNorm;
            playerData.teamGANorm = latestTeamGANorm;
            playerData.goalsNorm = latestGoalsNorm;
            playerData.offActionsNorm = latestOffActionsNorm;
            playerData.defActionsNorm = latestDefActionsNorm;
            playerData.saveActionsNorm = latestSaveActionsNorm;
        });
    }

    /**
     * Load rankings and ensure they have enhanced data
     * @param {number} [year] - Year to load rankings for (defaults to current year)
     * @param {Object} [options] - Loading options
     * @param {boolean} [options.fallbackToPreviousYear=false] - If true, falls back to previous year when current year has no data
     * @returns {Promise<RankingsData>} - Enhanced rankings
     */
    async loadEnhancedRankings(year, options = {}) {
        const { fallbackToPreviousYear = false } = options;
        const targetYear = year ?? new Date().getFullYear();
        let rawRankings = await this.loadRankings(targetYear);

        // If current year has no players yet and fallback is enabled, use previous year
        if (
            fallbackToPreviousYear &&
            (!rawRankings.players || Object.keys(rawRankings.players).length === 0)
        ) {
            const previousYear = targetYear - 1;
            rawRankings = await this.loadRankings(previousYear);
        }

        // Check if rankings already have enhanced data
        if (rawRankings.rankingMetadata && rawRankings.players) {
            const firstPlayer = Object.values(rawRankings.players)[0];
            if (firstPlayer && typeof firstPlayer.rankingPoints === 'number') {
                // Already enhanced, return as-is
                return rawRankings;
            }
        }

        // Need to enhance the raw data. The enhancement pass completes every record,
        // which in-place mutation keeps out of the checker's reach.
        return /** @type {RankingsData} */ (
            /** @type {unknown} */ (this.calculateEnhancedRankings(rawRankings))
        );
    }

    /**
     * Get the league winner from session data
     * @param {SessionData} sessionData - Session data containing games and teams
     * @returns {string|null} - Winning team name or null if no winner
     */
    getLeagueWinner(sessionData) {
        if (!sessionData.games?.rounds || !Array.isArray(sessionData.games.rounds)) {
            return null;
        }

        // Flatten rounds to get all matches
        const allMatches = sessionData.games.rounds.flat();

        // Check if we have any completed matches
        const hasCompletedMatches = allMatches.some(
            (match) => match.homeScore !== null && match.awayScore !== null
        );

        if (!hasCompletedMatches) {
            return null;
        }

        try {
            const standingsManager = createStandingsManager();
            const standings = standingsManager.calculateStandings(allMatches);

            // Return the first team (highest points)
            return standings.length > 0 ? standings[0].team : null;
        } catch (error) {
            console.error('Error calculating league winner:', error);
            return null;
        }
    }

    /**
     * Get the cup winner from session data
     * @param {SessionData} sessionData - Session data containing knockout games
     * @returns {string|null} - Winning team name or null if no winner
     */
    getCupWinner(sessionData) {
        if (!sessionData.games?.['knockout-games']?.bracket) {
            return null;
        }

        const bracket = sessionData.games['knockout-games'].bracket;

        // Find the final match
        const finalMatch = bracket.find((match) => match.round === 'final');

        if (!finalMatch || finalMatch.homeScore == null || finalMatch.awayScore == null) {
            return null;
        }

        // Return winner of final match
        if (finalMatch.homeScore > finalMatch.awayScore) return finalMatch.home ?? null;
        if (finalMatch.awayScore > finalMatch.homeScore) return finalMatch.away ?? null;
        if (finalMatch.homePenalties != null && finalMatch.awayPenalties != null) {
            return (
                (finalMatch.homePenalties > finalMatch.awayPenalties
                    ? finalMatch.home
                    : finalMatch.away) ?? null
            );
        }
        return null;
    }

    /**
     * Add championship flags to a ranking detail entry
     * @param {RankingHistoryEntry} historyEntry - History entry to modify
     * @param {SessionData} sessionData - Session data for determining winners
     * @returns {RankingHistoryEntry} - Modified history entry with championship flags
     */
    addChampionshipFlags(historyEntry, sessionData) {
        const leagueWinner = this.getLeagueWinner(sessionData);
        const cupWinner = this.getCupWinner(sessionData);

        if (historyEntry.performance) {
            historyEntry.performance.leagueWinner = historyEntry.team === leagueWinner;
            historyEntry.performance.cupWinner = historyEntry.team === cupWinner;
        }

        return historyEntry;
    }

    /**
     * Count championships from ranking detail entries
     * @param {Record<string, RankingHistoryEntry>} history - Player history object keyed by date
     * @returns {{leagueWins: number, cupWins: number}} - Object with leagueWins and cupWins counts
     */
    countChampionships(history) {
        let leagueWins = 0;
        let cupWins = 0;

        Object.values(history).forEach((entry) => {
            if (entry.performance?.leagueWinner === true) leagueWins++;
            if (entry.performance?.cupWinner === true) cupWins++;
        });

        return { leagueWins, cupWins };
    }

    /**
     * Check if a player name is similar to any existing ranked players (fuzzy matching)
     * @param {string} playerName - Player name to check
     * @param {number} threshold - Similarity threshold (0-100, default 80)
     * @returns {Promise<{hasSimilar: boolean, suggestedPlayer?: string, similarity?: number}>} - Similar player match result
     */
    async checkSimilarRankedPlayer(playerName, threshold = 80) {
        const rankings = await this.loadRankings();
        const rankedPlayerNames = Object.keys(rankings.players || {});

        for (const rankedPlayerName of rankedPlayerNames) {
            // Calculate similarity between the input name and ranked player name
            const similarity = fuzzball.ratio(
                playerName.toLowerCase().trim(),
                rankedPlayerName.toLowerCase().trim()
            );

            // Only suggest if similarity is high but not 100% (exact match)
            // This helps with typos but doesn't suggest for exact matches
            if (similarity >= threshold && similarity < 100) {
                return {
                    hasSimilar: true,
                    suggestedPlayer: rankedPlayerName,
                    similarity: similarity
                };
            }
        }

        return { hasSimilar: false };
    }
}

/**
 * Create a new RankingsManager instance
 * @returns {RankingsManager}
 */
export function createRankingsManager() {
    return new RankingsManager();
}
