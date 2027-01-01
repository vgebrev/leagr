import { describe, it, expect, beforeEach } from 'vitest';
import { createRankingsManager } from '#lib/server/rankings.js';

describe('RankingsManager - Knockout Points', () => {
    let rankingsManager;

    beforeEach(() => {
        rankingsManager = createRankingsManager();
    });

    describe('getKnockoutPoints', () => {
        it('should calculate knockout points for winning players', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David'],
                'Green Team': ['Eve', 'Frank'],
                'Yellow Team': ['Grace', 'Henry']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 2,
                    awayScore: 1
                },
                {
                    round: 'semi',
                    match: 2,
                    home: 'Green Team',
                    away: 'Yellow Team',
                    homeScore: 1,
                    awayScore: 3
                },
                {
                    round: 'final',
                    match: 1,
                    home: 'Red Team',
                    away: 'Yellow Team',
                    homeScore: 2,
                    awayScore: 0
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Red Team won 2 matches (semi + final)
            expect(result['Alice']).toBe(2);
            expect(result['Bob']).toBe(2);

            // Yellow Team won 1 match (semi)
            expect(result['Grace']).toBe(1);
            expect(result['Henry']).toBe(1);

            // Blue Team and Green Team didn't win any matches
            expect(result['Charlie']).toBeUndefined();
            expect(result['David']).toBeUndefined();
            expect(result['Eve']).toBeUndefined();
            expect(result['Frank']).toBeUndefined();
        });

        it('should handle incomplete matches', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: null,
                    awayScore: null
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // No points for incomplete matches
            expect(Object.keys(result)).toHaveLength(0);
        });

        it('should handle draws (no winner)', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 1,
                    awayScore: 1
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // No points for draws without penalties
            expect(Object.keys(result)).toHaveLength(0);
        });

        it('should award knockout points to home team when they win on penalties', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 1,
                    awayScore: 1,
                    homePenalties: 4,
                    awayPenalties: 3
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            expect(result['Alice']).toBe(1);
            expect(result['Bob']).toBe(1);
            expect(result['Charlie']).toBeUndefined();
            expect(result['David']).toBeUndefined();
        });

        it('should award knockout points to away team when they win on penalties', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 2,
                    awayScore: 2,
                    homePenalties: 2,
                    awayPenalties: 5
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            expect(result['Charlie']).toBe(1);
            expect(result['David']).toBe(1);
            expect(result['Alice']).toBeUndefined();
            expect(result['Bob']).toBeUndefined();
        });

        it('should award knockout points across multiple rounds including a penalty win', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David'],
                'Green Team': ['Eve', 'Frank']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 1,
                    awayScore: 1,
                    homePenalties: 4,
                    awayPenalties: 3
                },
                {
                    round: 'final',
                    match: 1,
                    home: 'Red Team',
                    away: 'Green Team',
                    homeScore: 2,
                    awayScore: 1
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Red Team won both (semi on penalties + final outright)
            expect(result['Alice']).toBe(2);
            expect(result['Bob']).toBe(2);
            // Blue Team lost the semi
            expect(result['Charlie']).toBeUndefined();
            // Green Team lost the final
            expect(result['Eve']).toBeUndefined();
        });

        it('should handle empty or null knockout bracket', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob']
            };

            expect(rankingsManager.getKnockoutPoints(null, teams)).toEqual({});
            expect(rankingsManager.getKnockoutPoints([], teams)).toEqual({});
            expect(rankingsManager.getKnockoutPoints(undefined, teams)).toEqual({});
        });

        it('should handle missing team data', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Nonexistent Team',
                    homeScore: 2,
                    awayScore: 1
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Only existing team gets points
            expect(result['Alice']).toBe(1);
            expect(result['Bob']).toBe(1);
        });

        it('should handle null/empty players in team', () => {
            const teams = {
                'Red Team': ['Alice', null, '', 'Bob']
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 2,
                    awayScore: 1
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Only valid players get points
            expect(result['Alice']).toBe(1);
            expect(result['Bob']).toBe(1);
            expect(result[null]).toBeUndefined();
            expect(result['']).toBeUndefined();
        });

        it('should award points for bye matches - team vs BYE', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                BYE: []
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    home: 'Red Team',
                    away: 'BYE',
                    bye: true,
                    homeScore: null,
                    awayScore: null
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Red Team players should get knockout points for bye match
            expect(result['Alice']).toBe(1);
            expect(result['Bob']).toBe(1);
        });

        it('should award points for bye matches - BYE vs team', () => {
            const teams = {
                'Blue Team': ['Charlie', 'David'],
                BYE: []
            };

            const knockoutBracket = [
                {
                    round: 'semi',
                    home: 'BYE',
                    away: 'Blue Team',
                    bye: true,
                    homeScore: null,
                    awayScore: null
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Blue Team players should get knockout points for bye match
            expect(result['Charlie']).toBe(1);
            expect(result['David']).toBe(1);
        });

        it('should handle mix of bye matches and regular matches', () => {
            const teams = {
                'Red Team': ['Alice', 'Bob'],
                'Blue Team': ['Charlie', 'David'],
                'Green Team': ['Eve', 'Frank'],
                BYE: []
            };

            const knockoutBracket = [
                // First semi: Red Team gets bye
                {
                    round: 'semi',
                    home: 'Red Team',
                    away: 'BYE',
                    bye: true,
                    homeScore: null,
                    awayScore: null
                },
                // Second semi: Blue Team wins regular match
                {
                    round: 'semi',
                    home: 'Blue Team',
                    away: 'Green Team',
                    homeScore: 2,
                    awayScore: 1
                },
                // Final: Red Team wins
                {
                    round: 'final',
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 3,
                    awayScore: 1
                }
            ];

            const result = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Red Team won 2 matches (bye semi + final)
            expect(result['Alice']).toBe(2);
            expect(result['Bob']).toBe(2);

            // Blue Team won 1 match (semi)
            expect(result['Charlie']).toBe(1);
            expect(result['David']).toBe(1);

            // Green Team won nothing
            expect(result['Eve']).toBeUndefined();
            expect(result['Frank']).toBeUndefined();
        });
    });

    describe('Ranking Detail Structure', () => {
        it('should include history in player data structure', () => {
            const rawRankings = {
                players: {
                    Alice: {
                        points: 6,
                        appearances: 2,
                        history: {
                            '2024-01-01': {
                                team: 'Red Team',
                                points: { appearance: 1, match: 3, bonus: 0, knockout: 0, total: 4 }
                            },
                            '2024-01-02': {
                                team: 'Blue Team',
                                points: { appearance: 1, match: 1, bonus: 0, knockout: 0, total: 2 }
                            }
                        }
                    }
                }
            };

            const enhanced = rankingsManager.calculateEnhancedRankings(rawRankings);

            expect(enhanced.players['Alice'].history).toBeDefined();
            expect(enhanced.players['Alice'].history['2024-01-01']).toEqual({
                team: 'Red Team',
                points: { appearance: 1, match: 3, bonus: 0, knockout: 0, total: 4 }
            });
        });

        it('should preserve ranking detail through enhancement process', () => {
            const rawRankings = {
                players: {
                    Alice: {
                        points: 13,
                        appearances: 1,
                        history: {
                            '2024-01-01': {
                                team: 'Red Team',
                                points: {
                                    appearance: 1,
                                    match: 6,
                                    bonus: 2,
                                    knockout: 4,
                                    total: 13
                                }
                            }
                        }
                    }
                }
            };

            const enhanced = rankingsManager.calculateEnhancedRankings(rawRankings);

            expect(enhanced.players['Alice'].history['2024-01-01'].points.knockout).toBe(4);
            expect(enhanced.players['Alice'].points).toBe(13);
            expect(enhanced.players['Alice'].appearances).toBe(1);
        });
    });

    describe('Points Breakdown Calculation', () => {
        it('should correctly calculate point breakdown components', () => {
            const teams = {
                'Red Team': ['Alice'],
                'Blue Team': ['Bob']
            };

            const knockoutBracket = [
                {
                    round: 'final',
                    match: 1,
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 2,
                    awayScore: 1
                }
            ];

            const playerKnockoutWins = rankingsManager.getKnockoutPoints(knockoutBracket, teams);

            // Alice should have 1 knockout win
            expect(playerKnockoutWins['Alice']).toBe(1);

            // With KNOCKOUT_MULTIPLIER = 4, knockout points should be 4
            const knockoutPoints = playerKnockoutWins['Alice'] * 4;
            expect(knockoutPoints).toBe(4);
        });
    });

    describe('Movement Calculation (Legacy Tests - now using history-based method)', () => {
        it('should calculate correct movement for existing players', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        rank: 1,
                        history: {
                            '2024-01-01': { ranking: { rank: 3 } },
                            '2024-01-02': { ranking: { rank: 1 } }
                        }
                    },
                    Bob: {
                        rank: 2,
                        history: {
                            '2024-01-01': { ranking: { rank: 1 } },
                            '2024-01-02': { ranking: { rank: 2 } }
                        }
                    },
                    Charlie: {
                        rank: 3,
                        history: {
                            '2024-01-01': { ranking: { rank: 2 } },
                            '2024-01-02': { ranking: { rank: 3 } }
                        }
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            // Alice moved up from rank 3 to rank 1 (movement = +2)
            expect(enhancedRankings.players.Alice.rankMovement).toBe(2);
            expect(enhancedRankings.players.Alice.previousRank).toBe(3);
            expect(enhancedRankings.players.Alice.isNew).toBe(false);

            // Bob moved down from rank 1 to rank 2 (movement = -1)
            expect(enhancedRankings.players.Bob.rankMovement).toBe(-1);
            expect(enhancedRankings.players.Bob.previousRank).toBe(1);
            expect(enhancedRankings.players.Bob.isNew).toBe(false);

            // Charlie moved down from rank 2 to rank 3 (movement = -1)
            expect(enhancedRankings.players.Charlie.rankMovement).toBe(-1);
            expect(enhancedRankings.players.Charlie.previousRank).toBe(2);
            expect(enhancedRankings.players.Charlie.isNew).toBe(false);
        });

        it('should mark new players correctly', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        rank: 1,
                        history: {
                            '2024-01-01': { ranking: { rank: 1 } },
                            '2024-01-02': { ranking: { rank: 1 } }
                        }
                    },
                    Bob: {
                        rank: 2,
                        history: {
                            '2024-01-01': { ranking: { rank: 2 } },
                            '2024-01-02': { ranking: { rank: 2 } }
                        }
                    },
                    NewPlayer: {
                        rank: 3,
                        history: {
                            '2024-01-02': { ranking: { rank: 3 } } // Only one entry = new player
                        }
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            expect(enhancedRankings.players.NewPlayer.isNew).toBe(true);
            expect(enhancedRankings.players.NewPlayer.rankMovement).toBe(0);
            expect(enhancedRankings.players.NewPlayer.previousRank).toBeNull();
        });

        it('should handle no previous rankings (empty history)', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        rank: 1,
                        history: {
                            '2024-01-01': { ranking: { rank: 1 } } // Only one entry
                        }
                    },
                    Bob: {
                        rank: 2,
                        history: {
                            '2024-01-01': { ranking: { rank: 2 } } // Only one entry
                        }
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            expect(enhancedRankings.players.Alice.isNew).toBe(true);
            expect(enhancedRankings.players.Alice.rankMovement).toBe(0);
            expect(enhancedRankings.players.Alice.previousRank).toBeNull();

            expect(enhancedRankings.players.Bob.isNew).toBe(true);
            expect(enhancedRankings.players.Bob.rankMovement).toBe(0);
            expect(enhancedRankings.players.Bob.previousRank).toBeNull();
        });

        it('should handle same rank (no movement)', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        rank: 1,
                        history: {
                            '2024-01-01': { ranking: { rank: 1 } },
                            '2024-01-02': { ranking: { rank: 1 } }
                        }
                    },
                    Bob: {
                        rank: 2,
                        history: {
                            '2024-01-01': { ranking: { rank: 2 } },
                            '2024-01-02': { ranking: { rank: 2 } }
                        }
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            expect(enhancedRankings.players.Alice.rankMovement).toBe(0);
            expect(enhancedRankings.players.Bob.rankMovement).toBe(0);
            expect(enhancedRankings.players.Alice.isNew).toBe(false);
            expect(enhancedRankings.players.Bob.isNew).toBe(false);
        });
    });

    describe('Complete Ranking History', () => {
        it('should store rank for every date from first appearance onwards', () => {
            const playerTracker = new Map();

            // Simulate player appearing for first time on date1
            playerTracker.set('Alice', {
                points: 10,
                appearances: 1,
                history: {
                    '2024-01-01': {
                        team: 'Red Team',
                        points: { total: 10 },
                        ranking: { rank: 1, totalPlayers: 2 }
                    }
                }
            });

            playerTracker.set('Bob', {
                points: 5,
                appearances: 1,
                history: {
                    '2024-01-01': {
                        team: 'Blue Team',
                        points: { total: 5 },
                        ranking: { rank: 2, totalPlayers: 2 }
                    }
                }
            });

            // Update for date2 where only Bob appears
            const playersWhoAppeared = new Set(['Bob']);
            rankingsManager.updateRanksForDate('2024-01-02', playerTracker, playersWhoAppeared);

            // Alice should have non-appearance entry for date2
            const aliceDetail = playerTracker.get('Alice').history['2024-01-02'];
            expect('points' in aliceDetail).toBe(false);
            expect(aliceDetail.ranking.rank).toBeDefined();
            expect(aliceDetail.ranking.totalPlayers).toBeDefined();

            // Bob should have appearance entry but team data would be set elsewhere
            const bobDetail = playerTracker.get('Bob').history['2024-01-02'];
            expect(bobDetail.ranking.rank).toBeDefined();
        });

        it('should calculate movement from complete history', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        history: {
                            '2024-01-01': { ranking: { rank: 3 } },
                            '2024-01-02': { ranking: { rank: 1 } }
                        }
                    },
                    Bob: {
                        history: {
                            '2024-01-01': { ranking: { rank: 1 } }
                        }
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            // Alice moved up from rank 3 to rank 1 (+2)
            expect(enhancedRankings.players.Alice.rankMovement).toBe(2);
            expect(enhancedRankings.players.Alice.previousRank).toBe(3);
            expect(enhancedRankings.players.Alice.isNew).toBe(false);

            // Bob only has one entry, so is considered new
            expect(enhancedRankings.players.Bob.isNew).toBe(true);
            expect(enhancedRankings.players.Bob.rankMovement).toBe(0);
        });

        it('should handle empty ranking detail in movement calculation', () => {
            const enhancedRankings = {
                players: {
                    Alice: {
                        history: {}
                    }
                }
            };

            rankingsManager.calculateMovementFromHistory(enhancedRankings);

            expect(enhancedRankings.players.Alice.isNew).toBe(true);
            expect(enhancedRankings.players.Alice.rankMovement).toBe(0);
            expect(enhancedRankings.players.Alice.previousRank).toBeNull();
        });
    });

    describe('hasCompletedGames', () => {
        it('should return true when session has completed league games', () => {
            const sessionData = {
                games: {
                    rounds: [
                        [
                            {
                                home: 'Red Team',
                                away: 'Blue Team',
                                homeScore: 2,
                                awayScore: 1
                            }
                        ]
                    ]
                }
            };

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(true);
        });

        it('should return true when session has completed knockout games', () => {
            const sessionData = {
                games: {
                    rounds: [],
                    'knockout-games': {
                        bracket: [
                            {
                                round: 'final',
                                home: 'Red Team',
                                away: 'Blue Team',
                                homeScore: 1,
                                awayScore: 0
                            }
                        ]
                    }
                }
            };

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(true);
        });

        it('should return false when session has no games at all', () => {
            const sessionData = {
                games: {
                    rounds: []
                }
            };

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(false);
        });

        it('should return false when session has games but no scores', () => {
            const sessionData = {
                games: {
                    rounds: [
                        [
                            {
                                home: 'Red Team',
                                away: 'Blue Team',
                                homeScore: null,
                                awayScore: null
                            }
                        ]
                    ]
                }
            };

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(false);
        });

        it('should return false when session data is empty', () => {
            const sessionData = {};

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(false);
        });

        it('should return false when session has teams but no games structure', () => {
            const sessionData = {
                teams: {
                    'Red Team': ['Alice'],
                    'Blue Team': ['Bob']
                }
            };

            const result = rankingsManager.hasCompletedGames(sessionData);
            expect(result).toBe(false);
        });
    });

    describe('ELO Integration', () => {
        describe('calculateExpectedScore', () => {
            it('should calculate expected scores correctly', () => {
                // Equal ratings should give 0.5 expected score
                expect(rankingsManager.calculateExpectedScore(1000, 1000)).toBeCloseTo(0.5, 2);

                // Higher rating should give >0.5 expected score
                expect(rankingsManager.calculateExpectedScore(1200, 1000)).toBeGreaterThan(0.5);

                // Lower rating should give <0.5 expected score
                expect(rankingsManager.calculateExpectedScore(1000, 1200)).toBeLessThan(0.5);
            });
        });

        describe('calculateActualScore', () => {
            it('should calculate actual scores correctly', () => {
                expect(rankingsManager.calculateActualScore(2, 1)).toBe(1); // Win
                expect(rankingsManager.calculateActualScore(1, 2)).toBe(0); // Loss
                expect(rankingsManager.calculateActualScore(1, 1)).toBe(0.5); // Draw
            });
        });

        describe('calculateMarginMultiplier', () => {
            it('should return 1.0 for draws', () => {
                expect(rankingsManager.calculateMarginMultiplier(0)).toBe(1.0);
            });

            it('should return 1.0 for 1-goal margins', () => {
                expect(rankingsManager.calculateMarginMultiplier(1)).toBe(1.0);
                expect(rankingsManager.calculateMarginMultiplier(-1)).toBe(1.0);
            });

            it('should return 1.15 for 2-goal margins', () => {
                expect(rankingsManager.calculateMarginMultiplier(2)).toBe(1.15);
                expect(rankingsManager.calculateMarginMultiplier(-2)).toBe(1.15);
            });

            it('should return 1.25 for 3-goal margins', () => {
                expect(rankingsManager.calculateMarginMultiplier(3)).toBe(1.25);
                expect(rankingsManager.calculateMarginMultiplier(-3)).toBe(1.25);
            });

            it('should cap at 1.3 for 4+ goal margins', () => {
                expect(rankingsManager.calculateMarginMultiplier(4)).toBe(1.3);
                expect(rankingsManager.calculateMarginMultiplier(5)).toBe(1.3);
                expect(rankingsManager.calculateMarginMultiplier(10)).toBe(1.3);
                expect(rankingsManager.calculateMarginMultiplier(-4)).toBe(1.3);
                expect(rankingsManager.calculateMarginMultiplier(-10)).toBe(1.3);
            });
        });

        describe('calculateTeamEloRating', () => {
            it('should calculate team average ELO rating', () => {
                const players = ['Alice', 'Bob'];
                const playerRatings = {
                    Alice: { elo: { rating: 1200 } },
                    Bob: { elo: { rating: 1000 } }
                };

                const teamRating = rankingsManager.calculateTeamEloRating(players, playerRatings);
                expect(teamRating).toBe(1100); // (1200 + 1000) / 2
            });

            it('should handle missing ELO data with baseline rating', () => {
                const players = ['Alice', 'Bob'];
                const playerRatings = {
                    Alice: { elo: { rating: 1200 } },
                    Bob: {} // No ELO data
                };

                const teamRating = rankingsManager.calculateTeamEloRating(players, playerRatings);
                expect(teamRating).toBe(1100); // (1200 + 1000) / 2
            });

            it('should filter out null players', () => {
                const players = ['Alice', null, 'Bob'];
                const playerRatings = {
                    Alice: { elo: { rating: 1200 } },
                    Bob: { elo: { rating: 1000 } }
                };

                const teamRating = rankingsManager.calculateTeamEloRating(players, playerRatings);
                expect(teamRating).toBe(1100); // Still (1200 + 1000) / 2
            });
        });

        describe('applyEloDecay', () => {
            it('should apply weekly decay correctly', () => {
                const originalRating = 1200;
                const weeksElapsed = 2;

                const newRating = rankingsManager.applyEloDecay(originalRating, weeksElapsed);

                // Should decay toward baseline (1000)
                expect(newRating).toBeLessThan(originalRating);
                expect(newRating).toBeGreaterThan(1000);

                // More precise calculation: 1000 + (1200-1000) * (0.98^2) with 2% decay
                const expectedRating = 1000 + (1200 - 1000) * Math.pow(0.98, 2);
                expect(newRating).toBeCloseTo(expectedRating, 2);
            });

            it('should not decay if no weeks elapsed', () => {
                const originalRating = 1200;
                const weeksElapsed = 0;

                const newRating = rankingsManager.applyEloDecay(originalRating, weeksElapsed);
                expect(newRating).toBe(originalRating);
            });

            it('should handle negative weeks', () => {
                const originalRating = 1200;
                const weeksElapsed = -1;

                const newRating = rankingsManager.applyEloDecay(originalRating, weeksElapsed);
                expect(newRating).toBe(originalRating);
            });
        });

        describe('applyEloDecayToAllPlayers', () => {
            it('should use first session date as baseline for initial decay', () => {
                const playerTracker = new Map();
                playerTracker.set('Alice', {
                    points: 10,
                    appearances: 2,
                    history: {
                        '2024-01-01': { points: { total: 5 } },
                        '2024-01-08': { points: { total: 5 } }
                    },
                    elo: {
                        rating: 1200,
                        lastDecayAt: null, // Never decayed
                        gamesPlayed: 2
                    }
                });

                // Process session 2 weeks after first session
                rankingsManager.applyEloDecayToAllPlayers(playerTracker, '2024-01-15');

                const alice = playerTracker.get('Alice');

                // Should have decayed from first session date (2024-01-01)
                expect(alice.elo.rating).toBeLessThan(1200);
                expect(alice.elo.lastDecayAt).toBe('2024-01-15');

                // Calculate expected rating: 2 weeks from 2024-01-01 to 2024-01-15 with 2% decay
                const expectedRating = 1000 + (1200 - 1000) * Math.pow(0.98, 2);
                expect(alice.elo.rating).toBeCloseTo(expectedRating, 2);
            });

            it('should not decay on same date as last decay', () => {
                const playerTracker = new Map();
                playerTracker.set('Alice', {
                    points: 10,
                    appearances: 1,
                    history: {
                        '2024-01-01': { points: { total: 10 } }
                    },
                    elo: {
                        rating: 1200,
                        lastDecayAt: '2024-01-01',
                        gamesPlayed: 1
                    }
                });

                // Process same session date
                rankingsManager.applyEloDecayToAllPlayers(playerTracker, '2024-01-01');

                const alice = playerTracker.get('Alice');
                expect(alice.elo.rating).toBe(1200); // No decay
                expect(alice.elo.lastDecayAt).toBe('2024-01-01'); // Unchanged
            });
        });

        describe('calculateWeeksElapsed', () => {
            it('should calculate weeks elapsed correctly', () => {
                const fromDate = '2024-01-01';
                const toDate = '2024-01-15'; // 14 days = 2 weeks

                const weeks = rankingsManager.calculateWeeksElapsed(fromDate, toDate);
                expect(weeks).toBe(2);
            });

            it('should handle partial weeks', () => {
                const fromDate = '2024-01-01';
                const toDate = '2024-01-10'; // 9 days = 1 week (floored)

                const weeks = rankingsManager.calculateWeeksElapsed(fromDate, toDate);
                expect(weeks).toBe(1);
            });
        });

        describe('updateEloRatingsForGame', () => {
            it('should update ELO ratings after a game', () => {
                const playerTracker = new Map();

                // Initialize players
                playerTracker.set('Alice', { elo: { rating: 1000, gamesPlayed: 0 } });
                playerTracker.set('Bob', { elo: { rating: 1000, gamesPlayed: 0 } });

                const homeTeam = ['Alice'];
                const awayTeam = ['Bob'];

                rankingsManager.updateEloRatingsForGame(
                    playerTracker,
                    homeTeam,
                    awayTeam,
                    2,
                    0,
                    'league'
                );

                // Winner should gain points, loser should lose points
                const alice = playerTracker.get('Alice');
                const bob = playerTracker.get('Bob');

                expect(alice.elo.rating).toBeGreaterThan(1000);
                expect(bob.elo.rating).toBeLessThan(1000);
                expect(alice.elo.gamesPlayed).toBe(1);
                expect(bob.elo.gamesPlayed).toBe(1);
            });

            it('should initialize ELO data for new players', () => {
                const playerTracker = new Map();

                // Player without ELO data
                playerTracker.set('Alice', { points: 10, appearances: 1 });

                const homeTeam = ['Alice'];
                const awayTeam = ['Bob']; // Bob doesn't exist yet

                // This should initialize both players
                rankingsManager.updateEloRatingsForGame(
                    playerTracker,
                    homeTeam,
                    awayTeam,
                    1,
                    1,
                    'league'
                );

                const alice = playerTracker.get('Alice');
                expect(alice.elo).toBeDefined();
                expect(alice.elo.rating).toBe(1000); // Should start at baseline due to draw
                expect(alice.elo.gamesPlayed).toBe(1);
            });
        });

        describe('ELO rating in ranking detail', () => {
            it('should include ELO rating in ranking detail for appearances', () => {
                const playerTracker = new Map();
                playerTracker.set('Alice', {
                    points: 0,
                    appearances: 0,
                    history: {},
                    elo: { rating: 1150, gamesPlayed: 5 }
                });

                const playersWhoAppeared = new Set(['Alice']);
                rankingsManager.updateRanksForDate('2024-01-01', playerTracker, playersWhoAppeared);

                const alice = playerTracker.get('Alice');
                expect(alice.history['2024-01-01'].ratings.elo).toBe(1150);
            });

            it('should include ELO rating in ranking detail for non-appearances', () => {
                const playerTracker = new Map();
                playerTracker.set('Alice', {
                    points: 10,
                    appearances: 1,
                    history: {},
                    elo: { rating: 1150, gamesPlayed: 5 }
                });

                const playersWhoAppeared = new Set(); // Alice didn't appear
                rankingsManager.updateRanksForDate('2024-01-02', playerTracker, playersWhoAppeared);

                const alice = playerTracker.get('Alice');
                expect(alice.history['2024-01-02'].ratings.elo).toBe(1150);
                expect('points' in alice.history['2024-01-02']).toBe(false);
            });

            it('should use baseline rating when no ELO data exists', () => {
                const playerTracker = new Map();
                playerTracker.set('Alice', {
                    points: 0,
                    appearances: 0,
                    history: {}
                    // No ELO data
                });

                const playersWhoAppeared = new Set(['Alice']);
                rankingsManager.updateRanksForDate('2024-01-01', playerTracker, playersWhoAppeared);

                const alice = playerTracker.get('Alice');
                expect(alice.history['2024-01-01'].ratings.elo).toBe(1000);
            });
        });

        describe('ELO object in enhanced rankings', () => {
            it('should include ELO object in enhanced player data', () => {
                const rawRankings = {
                    players: {
                        Alice: {
                            points: 10,
                            appearances: 1,
                            history: {},
                            elo: {
                                rating: 1150,
                                lastDecayAt: '2024-01-01',
                                gamesPlayed: 5
                            }
                        },
                        Bob: {
                            points: 8,
                            appearances: 1,
                            history: {}
                            // No ELO data
                        }
                    }
                };

                const enhanced = rankingsManager.calculateEnhancedRankings(rawRankings);

                // Alice should have ELO data
                expect(enhanced.players.Alice.elo).toBeDefined();
                expect(enhanced.players.Alice.elo.rating).toBe(1150);
                expect(enhanced.players.Alice.elo.lastDecayAt).toBe('2024-01-01');
                expect(enhanced.players.Alice.elo.gamesPlayed).toBe(5);

                // Bob should have null ELO data
                expect(enhanced.players.Bob.elo).toBeNull();
            });
        });

        describe('ELO processing with knockout bye matches', () => {
            it('should skip ELO processing for bye matches', () => {
                const playerTracker = new Map();

                // Initialize players with baseline ratings
                playerTracker.set('Alice', {
                    elo: { rating: 1000, gamesPlayed: 0, lastDecayAt: null }
                });
                playerTracker.set('Bob', {
                    elo: { rating: 1000, gamesPlayed: 0, lastDecayAt: null }
                });

                const teams = {
                    'Red Team': ['Alice', 'Bob'],
                    'Blue Team': ['Charlie', 'David']
                };

                const knockoutBracket = [
                    // Bye match - should not affect ELO
                    {
                        round: 'semi',
                        home: 'Red Team',
                        away: 'BYE',
                        bye: true,
                        homeScore: null,
                        awayScore: null
                    },
                    // Regular match - should affect ELO
                    {
                        round: 'semi',
                        home: 'Blue Team',
                        away: 'Green Team',
                        homeScore: 2,
                        awayScore: 1
                    }
                ];

                // Process ELO for knockout matches
                rankingsManager.processEloRatings(
                    playerTracker,
                    teams,
                    [],
                    knockoutBracket,
                    '2024-01-01'
                );

                // Red Team players should have unchanged ELO (bye match)
                const alice = playerTracker.get('Alice');
                const bob = playerTracker.get('Bob');
                expect(alice.elo.rating).toBe(1000); // Unchanged
                expect(alice.elo.gamesPlayed).toBe(0); // No game played
                expect(bob.elo.rating).toBe(1000); // Unchanged
                expect(bob.elo.gamesPlayed).toBe(0); // No game played
            });
        });
    });
});

describe('RankingsManager - Yearly Rankings', () => {
    let rankingsManager;

    beforeEach(() => {
        rankingsManager = createRankingsManager();
    });

    describe('getRankingsPath', () => {
        it('should return path with year when year is specified', () => {
            rankingsManager.setLeague('test-league');
            const path = rankingsManager.getRankingsPath(2025);
            expect(path).toContain('rankings-2025.json');
        });

        it('should return path with current year when year is not specified', () => {
            rankingsManager.setLeague('test-league');
            const currentYear = new Date().getFullYear();
            const path = rankingsManager.getRankingsPath();
            expect(path).toContain(`rankings-${currentYear}.json`);
        });

        it('should handle different years correctly', () => {
            rankingsManager.setLeague('test-league');
            const path2024 = rankingsManager.getRankingsPath(2024);
            const path2025 = rankingsManager.getRankingsPath(2025);
            expect(path2024).toContain('rankings-2024.json');
            expect(path2025).toContain('rankings-2025.json');
        });
    });

    describe('filterSessionFilesByYear', () => {
        it('should filter files to only include specified year', () => {
            const files = [
                '2024-05-24.json',
                '2024-06-07.json',
                '2025-01-15.json',
                '2025-03-22.json',
                '2025-12-31.json',
                '2026-01-01.json'
            ];

            const filtered2024 = rankingsManager.filterSessionFilesByYear(files, 2024);
            expect(filtered2024).toEqual(['2024-05-24.json', '2024-06-07.json']);

            const filtered2025 = rankingsManager.filterSessionFilesByYear(files, 2025);
            expect(filtered2025).toEqual(['2025-01-15.json', '2025-03-22.json', '2025-12-31.json']);
        });

        it('should return empty array when no files match year', () => {
            const files = ['2024-05-24.json', '2024-06-07.json'];
            const filtered = rankingsManager.filterSessionFilesByYear(files, 2025);
            expect(filtered).toEqual([]);
        });

        it('should handle empty file list', () => {
            const filtered = rankingsManager.filterSessionFilesByYear([], 2025);
            expect(filtered).toEqual([]);
        });
    });

    describe('loadPreviousYearElo', () => {
        it('should extract ELO ratings from previous year rankings', () => {
            const previousRankings = {
                players: {
                    Alice: {
                        elo: {
                            rating: 1050,
                            lastDecayAt: '2024-12-31',
                            gamesPlayed: 10
                        },
                        history: {
                            '2024-12-07': { team: 'Blue', points: { total: 5 } },
                            '2024-12-14': { team: 'White', points: { total: 6 } },
                            '2024-12-21': { team: 'Blue', points: { total: 7 } }
                        }
                    },
                    Bob: {
                        elo: {
                            rating: 980,
                            lastDecayAt: '2024-12-31',
                            gamesPlayed: 8
                        },
                        history: {
                            '2024-12-07': { team: 'White', points: { total: 4 } },
                            '2024-12-21': { team: 'Blue', points: { total: 5 } }
                        }
                    },
                    Charlie: {
                        elo: {
                            rating: 1120,
                            lastDecayAt: '2024-12-31',
                            gamesPlayed: 15
                        },
                        history: {
                            '2024-12-14': { team: 'Blue', points: { total: 8 } },
                            '2024-12-28': { team: 'White', points: { total: 9 } }
                        }
                    }
                }
            };

            const eloCarryOver = rankingsManager.loadPreviousYearElo(previousRankings);

            expect(eloCarryOver).toEqual({
                Alice: { rating: 1050, gamesPlayed: 10, lastDecayAt: '2024-12-31' },
                Bob: { rating: 980, gamesPlayed: 8, lastDecayAt: '2024-12-31' },
                Charlie: { rating: 1120, gamesPlayed: 15, lastDecayAt: '2024-12-31' }
            });
        });

        it('should fall back to the last appearance when last year never decayed the player', () => {
            const eloCarryOver = rankingsManager.loadPreviousYearElo({
                players: {
                    Alice: {
                        elo: { rating: 1050, lastDecayAt: null, gamesPlayed: 4 },
                        history: { '2024-12-28': { team: 'Blue', points: { total: 7 } } }
                    }
                }
            });
            expect(eloCarryOver).toEqual({
                Alice: { rating: 1050, gamesPlayed: 4, lastDecayAt: '2024-12-28' }
            });
        });

        it('should return empty object when no previous rankings', () => {
            const eloCarryOver = rankingsManager.loadPreviousYearElo(null);
            expect(eloCarryOver).toEqual({});
        });

        it('should return empty object when previous rankings has no players', () => {
            const previousRankings = {
                players: {}
            };
            const eloCarryOver = rankingsManager.loadPreviousYearElo(previousRankings);
            expect(eloCarryOver).toEqual({});
        });

        it('should handle players without ELO data', () => {
            const previousRankings = {
                players: {
                    Alice: {
                        elo: {
                            rating: 1050,
                            lastDecayAt: '2024-12-31',
                            gamesPlayed: 10
                        },
                        history: {
                            '2024-12-21': { team: 'Blue', points: { total: 7 } }
                        }
                    },
                    Bob: {
                        // No ELO data
                    }
                }
            };

            const eloCarryOver = rankingsManager.loadPreviousYearElo(previousRankings);

            expect(eloCarryOver).toEqual({
                Alice: { rating: 1050, gamesPlayed: 10, lastDecayAt: '2024-12-31' }
            });
        });
    });

    describe('initializePlayerWithCarryOverElo', () => {
        it('should initialize player with carried-over ELO', () => {
            const eloCarryOver = {
                Alice: { rating: 1050, gamesPlayed: 10, lastDecayAt: '2024-12-31' },
                Bob: { rating: 980, gamesPlayed: 8, lastDecayAt: '2024-12-31' }
            };

            const playerData = rankingsManager.initializePlayerWithCarryOverElo(
                'Alice',
                eloCarryOver
            );

            expect(playerData.elo.rating).toBe(1050);
            expect(playerData.elo.gamesPlayed).toBe(10); // Carry over games played
            expect(playerData.elo.lastDecayAt).toBe('2024-12-31'); // Decay resumes from where last year's stopped
            expect(playerData.points).toBe(0);
            expect(playerData.appearances).toBe(0);
        });

        it('should initialize player with baseline ELO when not in carry-over', () => {
            const eloCarryOver = {
                Alice: { rating: 1050, gamesPlayed: 10 }
            };

            const playerData = rankingsManager.initializePlayerWithCarryOverElo(
                'Bob',
                eloCarryOver
            );

            expect(playerData.elo.rating).toBe(1000); // ELO_BASELINE_RATING
            expect(playerData.elo.gamesPlayed).toBe(0);
            expect(playerData.elo.lastDecayAt).toBeNull();
        });

        it('should initialize player with baseline ELO when carry-over is empty', () => {
            const playerData = rankingsManager.initializePlayerWithCarryOverElo('Alice', {});

            expect(playerData.elo.rating).toBe(1000); // ELO_BASELINE_RATING
            expect(playerData.elo.gamesPlayed).toBe(0);
        });
    });

    describe('Performance Tracking', () => {
        describe('getLeaguePositions', () => {
            it('should convert 0-indexed standings to 1-indexed positions', () => {
                const standings = {
                    'Red Team': 0,
                    'Blue Team': 1,
                    'Green Team': 2,
                    'Yellow Team': 3
                };

                const positions = rankingsManager.getLeaguePositions(standings);

                expect(positions['Red Team']).toBe(1);
                expect(positions['Blue Team']).toBe(2);
                expect(positions['Green Team']).toBe(3);
                expect(positions['Yellow Team']).toBe(4);
            });

            it('should handle empty standings', () => {
                const positions = rankingsManager.getLeaguePositions({});
                expect(positions).toEqual({});
            });

            it('should handle single team', () => {
                const standings = { 'Red Team': 0 };
                const positions = rankingsManager.getLeaguePositions(standings);
                expect(positions['Red Team']).toBe(1);
            });
        });

        describe('getTeamCupProgress', () => {
            it('should identify cup winner', () => {
                const bracket = [
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 2,
                        awayScore: 1
                    },
                    {
                        round: 'semi',
                        match: 2,
                        home: 'Green Team',
                        away: 'Yellow Team',
                        homeScore: 3,
                        awayScore: 1
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Red Team',
                        away: 'Green Team',
                        homeScore: 2,
                        awayScore: 1
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                expect(progress['Red Team']).toBe('winner');
                expect(progress['Green Team']).toBe('final');
                expect(progress['Blue Team']).toBe('semi');
                expect(progress['Yellow Team']).toBe('semi');
            });

            it('should handle teams eliminated in different rounds', () => {
                const bracket = [
                    {
                        round: 'quarter',
                        match: 1,
                        home: 'Team A',
                        away: 'Team B',
                        homeScore: 2,
                        awayScore: 1
                    },
                    {
                        round: 'quarter',
                        match: 2,
                        home: 'Team C',
                        away: 'Team D',
                        homeScore: 1,
                        awayScore: 0
                    },
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Team A',
                        away: 'Team C',
                        homeScore: 3,
                        awayScore: 2
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Team A',
                        away: 'Other Team',
                        homeScore: 1,
                        awayScore: 2
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                expect(progress['Team A']).toBe('final');
                expect(progress['Team C']).toBe('semi');
                expect(progress['Team B']).toBe('quarter');
                expect(progress['Team D']).toBe('quarter');
                expect(progress['Other Team']).toBe('winner');
            });

            it('should handle round-of-16 and other named rounds', () => {
                const bracket = [
                    {
                        round: 'round-of-16',
                        match: 1,
                        home: 'Team A',
                        away: 'Team B',
                        homeScore: 2,
                        awayScore: 0
                    },
                    {
                        round: 'quarter',
                        match: 1,
                        home: 'Team A',
                        away: 'Team C',
                        homeScore: 1,
                        awayScore: 2
                    },
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Team C',
                        away: 'Team D',
                        homeScore: 2,
                        awayScore: 1
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Team C',
                        away: 'Team E',
                        homeScore: 3,
                        awayScore: 1
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                expect(progress['Team A']).toBe('quarter');
                expect(progress['Team B']).toBe('round-of-16');
                expect(progress['Team C']).toBe('winner');
                expect(progress['Team D']).toBe('semi');
                expect(progress['Team E']).toBe('final');
            });

            it('should handle round-of-32 format', () => {
                const bracket = [
                    {
                        round: 'round-of-32',
                        match: 1,
                        home: 'Team A',
                        away: 'Team B',
                        homeScore: 2,
                        awayScore: 1
                    },
                    {
                        round: 'round-of-16',
                        match: 1,
                        home: 'Team A',
                        away: 'Team C',
                        homeScore: 0,
                        awayScore: 1
                    },
                    {
                        round: 'quarter',
                        match: 1,
                        home: 'Team C',
                        away: 'Team D',
                        homeScore: 2,
                        awayScore: 0
                    },
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Team C',
                        away: 'Team E',
                        homeScore: 1,
                        awayScore: 0
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Team C',
                        away: 'Team F',
                        homeScore: 2,
                        awayScore: 1
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                expect(progress['Team A']).toBe('round-of-16');
                expect(progress['Team B']).toBe('round-of-32');
                expect(progress['Team C']).toBe('winner');
                expect(progress['Team D']).toBe('quarter');
                expect(progress['Team E']).toBe('semi');
                expect(progress['Team F']).toBe('final');
            });

            it('should return empty object when bracket is null', () => {
                const progress = rankingsManager.getTeamCupProgress(null);
                expect(progress).toEqual({});
            });

            it('should return empty object when bracket is undefined', () => {
                const progress = rankingsManager.getTeamCupProgress(undefined);
                expect(progress).toEqual({});
            });

            it('should return empty object when no completed matches', () => {
                const bracket = [
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: null,
                        awayScore: null
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);
                expect(progress).toEqual({});
            });

            it('should ignore incomplete matches but process complete ones', () => {
                const bracket = [
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 2,
                        awayScore: 1
                    },
                    {
                        round: 'semi',
                        match: 2,
                        home: 'Green Team',
                        away: 'Yellow Team',
                        homeScore: null,
                        awayScore: null
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Red Team',
                        away: 'TBD',
                        homeScore: null,
                        awayScore: null
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                expect(progress['Red Team']).toBe('semi');
                expect(progress['Blue Team']).toBe('semi');
                expect(progress['Green Team']).toBeUndefined();
                expect(progress['Yellow Team']).toBeUndefined();
            });

            it('should track furthest round when team plays multiple rounds', () => {
                const bracket = [
                    {
                        round: 'quarter',
                        match: 1,
                        home: 'Team A',
                        away: 'Team B',
                        homeScore: 2,
                        awayScore: 0
                    },
                    {
                        round: 'semi',
                        match: 1,
                        home: 'Team A',
                        away: 'Team C',
                        homeScore: 3,
                        awayScore: 1
                    },
                    {
                        round: 'final',
                        match: 1,
                        home: 'Team A',
                        away: 'Team D',
                        homeScore: 0,
                        awayScore: 1
                    }
                ];

                const progress = rankingsManager.getTeamCupProgress(bracket);

                // Team A reached final but didn't win
                expect(progress['Team A']).toBe('final');
                // Team D won the cup
                expect(progress['Team D']).toBe('winner');
            });
        });
    });
});

// ---------------------------------------------------------------------------
// Individual stats collection & composite attack/control ratings
// ---------------------------------------------------------------------------

describe('RankingsManager - Individual stats & composite ratings', () => {
    let rankingsManager;

    beforeEach(() => {
        rankingsManager = createRankingsManager();
    });

    // -------------------------------------------------------------------------
    // collectIndividualStatsForSession
    // -------------------------------------------------------------------------
    describe('collectIndividualStatsForSession', () => {
        const teams = {
            'Red Team': ['Alice', 'Bob'],
            'Blue Team': ['Charlie', 'David']
        };

        it('extracts goals from homeScorers and awayScorers', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 2,
                        awayScore: 1,
                        homeScorers: { Alice: 2 },
                        awayScorers: { Charlie: 1 }
                    }
                ]
            ];
            const { stats, tracked } = rankingsManager.collectIndividualStatsForSession(
                rounds,
                null,
                teams
            );
            expect(stats.Alice.goals).toBe(2);
            expect(stats.Charlie.goals).toBe(1);
            expect(stats.Bob.goals).toBe(0);
            expect(stats.David.goals).toBe(0);
            expect(tracked.goals).toBe(true);
            expect(tracked.offActions).toBe(false);
        });

        it('extracts offensive, defensive and save actions', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 1,
                        awayScore: 1,
                        homeOffensiveActions: { Alice: 3 },
                        homeDefensiveActions: { Bob: 2 },
                        awaySaveActions: { David: 4 },
                        awayDefensiveActions: { Charlie: 1 }
                    }
                ]
            ];
            const { stats, tracked } = rankingsManager.collectIndividualStatsForSession(
                rounds,
                null,
                teams
            );
            expect(stats.Alice.offensiveActions).toBe(3);
            expect(stats.Bob.defensiveActions).toBe(2);
            expect(stats.David.saveActions).toBe(4);
            expect(stats.Charlie.defensiveActions).toBe(1);
            expect(tracked.offActions).toBe(true);
            expect(tracked.defActions).toBe(true);
            expect(tracked.saveActions).toBe(true);
        });

        it('accumulates stats across multiple matches and rounds', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 1,
                        awayScore: 0,
                        homeScorers: { Alice: 1 },
                        homeOffensiveActions: { Alice: 1 }
                    }
                ],
                [
                    {
                        home: 'Blue Team',
                        away: 'Red Team',
                        homeScore: 0,
                        awayScore: 2,
                        awayScorers: { Alice: 2 }
                    }
                ]
            ];
            const { stats } = rankingsManager.collectIndividualStatsForSession(rounds, null, teams);
            expect(stats.Alice.goals).toBe(3);
            expect(stats.Alice.offensiveActions).toBe(1);
        });

        it('accumulates stats from knockout bracket', () => {
            const rounds = [];
            const knockoutBracket = [
                {
                    home: 'Red Team',
                    away: 'Blue Team',
                    homeScore: 2,
                    awayScore: 0,
                    homeScorers: { Bob: 2 },
                    homeSaveActions: { Bob: 1 }
                }
            ];
            const { stats } = rankingsManager.collectIndividualStatsForSession(
                rounds,
                knockoutBracket,
                teams
            );
            expect(stats.Bob.goals).toBe(2);
            expect(stats.Bob.saveActions).toBe(1);
        });

        it('skips reserved scorer keys (__ownGoal__, __unassigned__)', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 2,
                        awayScore: 0,
                        homeScorers: { Alice: 1, __ownGoal__: 1, __unassigned__: 1 }
                    }
                ]
            ];
            const { stats } = rankingsManager.collectIndividualStatsForSession(rounds, null, teams);
            expect(stats.Alice.goals).toBe(1);
            expect(stats['__ownGoal__']).toBeUndefined();
            expect(stats['__unassigned__']).toBeUndefined();
        });

        it('handles missing action maps gracefully (null / undefined)', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 1,
                        awayScore: 0
                        // no scorers or action fields at all
                    }
                ]
            ];
            expect(() =>
                rankingsManager.collectIndividualStatsForSession(rounds, null, teams)
            ).not.toThrow();
            const { stats, tracked } = rankingsManager.collectIndividualStatsForSession(
                rounds,
                null,
                teams
            );
            expect(stats.Alice.goals).toBe(0);
            expect(tracked.goals).toBe(false);
            expect(tracked.offActions).toBe(false);
        });

        it('initialises zero stats for every player in teams regardless of contributions', () => {
            const rounds = [
                [
                    {
                        home: 'Red Team',
                        away: 'Blue Team',
                        homeScore: 1,
                        awayScore: 0,
                        homeScorers: { Alice: 1 }
                    }
                ]
            ];
            const { stats } = rankingsManager.collectIndividualStatsForSession(rounds, null, teams);
            // Bob scored nothing — should still be present with 0s
            expect(stats.Bob).toBeDefined();
            expect(stats.Bob.goals).toBe(0);
            expect(stats.Bob.offensiveActions).toBe(0);
            expect(stats.Bob.defensiveActions).toBe(0);
            expect(stats.Bob.saveActions).toBe(0);
        });
    });

    // -------------------------------------------------------------------------
    // calculateAttackControlRatings — composite formula
    // -------------------------------------------------------------------------
    describe('calculateAttackControlRatings — composite with individual stats', () => {
        /**
         * Build a minimal enhancedRankings object with two players for a single date.
         * Alice is high-goals/high-offActions; Bob is high-saves/high-defActions.
         */
        function buildRankings({ aliceStats, bobStats }) {
            const mkEntry = (stats, seasonEloGames = 40) => ({
                team: 'Red Team',
                points: { total: 5 },
                ratings: {
                    elo: 1000,
                    eloGames: { allTime: seasonEloGames, season: seasonEloGames },
                    attacking: null,
                    control: null,
                    teamGF: { perSession: stats.gf },
                    teamGA: { perSession: stats.ga },
                    goals: { perSession: stats.goals },
                    offActions: { perSession: stats.off },
                    defActions: { perSession: stats.def },
                    saveActions: { perSession: stats.save }
                },
                ranking: { rank: 1, totalPlayers: 2, rankingPoints: 10 }
            });

            return {
                players: {
                    Alice: {
                        history: { '2026-01-10': mkEntry(aliceStats) },
                        elo: { gamesPlayed: 40 }
                    },
                    Bob: { history: { '2026-01-10': mkEntry(bobStats) }, elo: { gamesPlayed: 40 } }
                }
            };
        }

        it('attackingRating is higher for the player with more individual goals on same team', () => {
            const rankings = buildRankings({
                aliceStats: { gf: 10, ga: 8, goals: 3, off: 2, def: 0, save: 0 },
                bobStats: { gf: 10, ga: 8, goals: 0, off: 0, def: 2, save: 3 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);
            expect(rankings.players.Alice.attackingRating).toBeGreaterThan(
                rankings.players.Bob.attackingRating
            );
        });

        it('controlRating is higher for the player with more saves/defActions', () => {
            const rankings = buildRankings({
                aliceStats: { gf: 10, ga: 8, goals: 3, off: 2, def: 0, save: 0 },
                bobStats: { gf: 10, ga: 8, goals: 0, off: 0, def: 3, save: 2 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);
            expect(rankings.players.Bob.controlRating).toBeGreaterThan(
                rankings.players.Alice.controlRating
            );
        });

        it('falls back to team-GF/GA only when all individual stats are zero', () => {
            // Two players on different teams: Alice on high-GF team, Bob on low-GF team
            // Both have zero individual stats — result should mirror the old team-only formula
            const mkEntry = (gf, ga, eloGames = 40) => ({
                team: 'X',
                points: { total: 5 },
                ratings: {
                    elo: 1000,
                    eloGames: { allTime: eloGames, season: eloGames },
                    attacking: null,
                    control: null,
                    teamGF: { perSession: gf },
                    teamGA: { perSession: ga },
                    goals: { perSession: 0 },
                    offActions: { perSession: 0 },
                    defActions: { perSession: 0 },
                    saveActions: { perSession: 0 }
                },
                ranking: { rank: 1, totalPlayers: 2, rankingPoints: 10 }
            });
            const rankings = {
                players: {
                    Alice: { history: { '2026-01-10': mkEntry(10, 5) }, elo: { gamesPlayed: 40 } },
                    Bob: { history: { '2026-01-10': mkEntry(5, 10) }, elo: { gamesPlayed: 40 } }
                }
            };
            rankingsManager.calculateAttackControlRatings(rankings);
            // Alice (high GF) should have higher attacking than Bob
            expect(rankings.players.Alice.attackingRating).toBeGreaterThan(
                rankings.players.Bob.attackingRating
            );
            // Bob (high GA) should have lower control than Alice
            expect(rankings.players.Alice.controlRating).toBeGreaterThan(
                rankings.players.Bob.controlRating
            );
        });

        it('stores individual normalised values on history entry', () => {
            const rankings = buildRankings({
                aliceStats: { gf: 10, ga: 5, goals: 3, off: 2, def: 0, save: 0 },
                bobStats: { gf: 8, ga: 8, goals: 0, off: 1, def: 2, save: 3 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);
            const entry = rankings.players.Alice.history['2026-01-10'].ratings;
            expect(entry.goals).toHaveProperty('norm');
            expect(entry.offActions).toHaveProperty('norm');
            expect(entry.defActions).toHaveProperty('norm');
            expect(entry.saveActions).toHaveProperty('norm');
            expect(entry.goals.norm).toBeGreaterThanOrEqual(0);
            expect(entry.goals.norm).toBeLessThanOrEqual(1);
        });

        it('produces ratings in [0, 1] range', () => {
            const rankings = buildRankings({
                aliceStats: { gf: 12, ga: 4, goals: 4, off: 3, def: 0, save: 0 },
                bobStats: { gf: 6, ga: 9, goals: 0, off: 0, def: 3, save: 4 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);
            for (const p of Object.values(rankings.players)) {
                if (p.attackingRating !== null) {
                    expect(p.attackingRating).toBeGreaterThanOrEqual(0);
                    expect(p.attackingRating).toBeLessThanOrEqual(1);
                }
                if (p.controlRating !== null) {
                    expect(p.controlRating).toBeGreaterThanOrEqual(0);
                    expect(p.controlRating).toBeLessThanOrEqual(1);
                }
            }
        });

        /**
         * Build a single-date pool of established players from
         * `{ name: { gf, ga, goals, off, def, save } }`. A stat set to null means
         * "never measured" — it stays out of both the normalisation pool and the
         * composite, rather than being treated as a rate of zero.
         */
        function buildPool(spec, date = '2026-01-10') {
            const players = {};
            for (const [name, s] of Object.entries(spec)) {
                players[name] = {
                    history: {
                        [date]: {
                            team: 'X',
                            points: { total: 5 },
                            ratings: {
                                elo: 1000,
                                eloGames: { allTime: 40, season: 40 },
                                attacking: null,
                                control: null,
                                teamGF: { perSession: s.gf },
                                teamGA: { perSession: s.ga },
                                goals: { perSession: s.goals },
                                offActions: { perSession: s.off },
                                defActions: { perSession: s.def },
                                saveActions: { perSession: s.save, total: s.saveTotal ?? null }
                            },
                            ranking: { rank: 1, totalPlayers: 4, rankingPoints: 10 }
                        }
                    },
                    elo: { gamesPlayed: 40 }
                };
            }
            return { players };
        }

        const spread = {
            Ann: { gf: 9, ga: 6, goals: 3, off: 4, def: 2, save: 1 },
            Ben: { gf: 8, ga: 7, goals: 2, off: 3, def: 3, save: 2 },
            Cid: { gf: 7, ga: 8, goals: 1, off: 2, def: 4, save: 3 }
        };

        it('drops a never-measured component from the denominator instead of scoring it zero', () => {
            // Dot has goals recorded but no offensive actions. Scoring the missing
            // component as 0 against a fixed denominator of 6 penalised her for never
            // having been measured; the weight should leave the denominator with it.
            const rankings = buildPool({
                ...spread,
                Dot: { gf: 8, ga: 7, goals: 2, off: null, def: 3, save: 2 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);

            const r = rankings.players.Dot.history['2026-01-10'].ratings;
            expect(r.offActions.norm).toBeNull();
            expect(rankings.players.Dot.attackingRating).toBeCloseTo(
                (3 * r.goals.norm + 0.6 * r.teamGF.norm) / 3.6,
                2
            );
        });

        it('normalises by percentile rank, so a single outlier no longer owns the scale', () => {
            // Goals per session 1, 2, 3, 4, 50. Min-max put the median player at 0.04
            // because the outlier stretched the range; the midrank percentile puts
            // them at 0.5, where the distribution says they belong.
            const rankings = buildPool({
                A: { gf: 8, ga: 8, goals: 1, off: 1, def: 1, save: 1 },
                B: { gf: 8, ga: 8, goals: 2, off: 1, def: 1, save: 1 },
                C: { gf: 8, ga: 8, goals: 3, off: 1, def: 1, save: 1 },
                D: { gf: 8, ga: 8, goals: 4, off: 1, def: 1, save: 1 },
                E: { gf: 8, ga: 8, goals: 50, off: 1, def: 1, save: 1 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);

            const normOf = (name) =>
                rankings.players[name].history['2026-01-10'].ratings.goals.norm;
            expect(normOf('C')).toBeCloseTo(0.5, 3);
            expect(normOf('E')).toBeCloseTo(0.9, 3);
            // Every player ties on a stat with no variation, so all sit mid-scale.
            expect(rankings.players.C.history['2026-01-10'].ratings.offActions.norm).toBeCloseTo(
                0.5,
                3
            );
        });

        it('weights Attack as goals 3, offensive actions 2, team GF 0.6', () => {
            const rankings = buildPool(spread);
            rankingsManager.calculateAttackControlRatings(rankings);

            const r = rankings.players.Ben.history['2026-01-10'].ratings;
            expect(rankings.players.Ben.attackingRating).toBeCloseTo(
                (3 * r.goals.norm + 2 * r.offActions.norm + 0.6 * r.teamGF.norm) / 5.6,
                2
            );
        });

        it('averages the save rate and save volume percentiles into one norm', () => {
            // Per-match save rate carries no player signal in real data, so a save rate on
            // its own mostly measures time in goal. The norm therefore scores the rate and
            // the season total together. Here Ann has the best rate on the least keeping
            // and Cid the reverse, so neither half decides it alone.
            const rankings = buildPool({
                Ann: { gf: 8, ga: 8, goals: 1, off: 1, def: 1, save: 6, saveTotal: 12 },
                Ben: { gf: 8, ga: 8, goals: 1, off: 1, def: 1, save: 4, saveTotal: 40 },
                Cid: { gf: 8, ga: 8, goals: 1, off: 1, def: 1, save: 2, saveTotal: 60 }
            });
            rankingsManager.calculateAttackControlRatings(rankings);

            const r = (name) => rankings.players[name].history['2026-01-10'].ratings.saveActions;

            // Rate ladder 2/4/6 and volume ladder 12/40/60 both run bottom to top, so the
            // midrank percentiles are 1/6, 1/2, 5/6 on each half.
            expect(r('Ann').rateNorm).toBeCloseTo(5 / 6, 3);
            expect(r('Ann').volumeNorm).toBeCloseTo(1 / 6, 3);
            expect(r('Ann').norm).toBeCloseTo(0.5, 3);

            expect(r('Cid').rateNorm).toBeCloseTo(1 / 6, 3);
            expect(r('Cid').volumeNorm).toBeCloseTo(5 / 6, 3);
            expect(r('Cid').norm).toBeCloseTo(0.5, 3);

            // Ben is mid on both, so the two halves cannot separate the three of them —
            // which is the point: volume alone would have ranked them exactly backwards.
            expect(r('Ben').norm).toBeCloseTo(0.5, 3);
        });

        it('falls back to the rate half alone when no volume was recorded', () => {
            // Legacy history entries predate the volume half. A missing total must not
            // pull the norm toward the middle; the rate is simply the whole of it.
            const rankings = buildPool(spread);
            rankingsManager.calculateAttackControlRatings(rankings);

            const r = rankings.players.Ann.history['2026-01-10'].ratings.saveActions;
            expect(r.volumeNorm).toBeNull();
            expect(r.norm).toBe(r.rateNorm);
        });

        it('weights Defence as saves 1, defensive actions 3.5, team GA 0.75', () => {
            const rankings = buildPool(spread);
            rankingsManager.calculateAttackControlRatings(rankings);

            // teamGA.norm is stored already inverted (low goals against = high value).
            const r = rankings.players.Ben.history['2026-01-10'].ratings;
            expect(rankings.players.Ben.controlRating).toBeCloseTo(
                (1 * r.saveActions.norm + 3.5 * r.defActions.norm + 0.75 * r.teamGA.norm) / 5.25,
                2
            );
        });
    });

    // -------------------------------------------------------------------------
    // calculatePlayerProfiles — trait assignment
    // -------------------------------------------------------------------------
    describe('calculatePlayerProfiles', () => {
        /**
         * Build minimal enhancedRankings where each player carries the latest
         * normalised stats on their top-level data.
         *
         * Entry shape: { g, o, d, s, sg, sessions }. Defaults are sg = 35 (established)
         * and sessions = 5, so a player is eligible on every stat unless a test says
         * otherwise.
         */
        function buildWithNorms(players) {
            const result = { players: {} };
            for (const [name, n] of Object.entries(players)) {
                const sessions = n.sessions ?? 5;
                result.players[name] = {
                    goalsNorm: n.g ?? 0,
                    offActionsNorm: n.o ?? 0,
                    defActionsNorm: n.d ?? 0,
                    saveActionsNorm: n.s ?? 0,
                    seasonEloGames: n.sg ?? 35,
                    sessionsWithGoals: n.sessionsWithGoals ?? sessions,
                    sessionsWithOffActions: n.sessionsWithOffActions ?? sessions,
                    sessionsWithDefActions: n.sessionsWithDefActions ?? sessions,
                    sessionsInGoal: n.sessionsInGoal ?? sessions,
                    history: {}
                };
            }
            return result;
        }

        /**
         * Nine filler players forming a 0.0 … 0.8 ladder on every stat, plus one subject
         * in the tenth slot. With ten eligible players the nearest-rank bands land on
         * sorted[4] (base, 45th percentile) and sorted[8] (Elite, 85th percentile) — so
         * for a subject at 0.9 the bars are 0.4 and 0.8. A ten-player pool cannot tell
         * a 0.45 base bar from a 0.5 one (both round to the same rank); the twenty-player
         * case below exists to pin that difference.
         */
        function ladderWith(name, stats, extra = {}) {
            const players = {};
            for (let i = 0; i < 9; i++) {
                const v = i / 10;
                players[`P${i}`] = { g: v, o: v, d: v, s: v };
            }
            players[name] = stats;
            return buildWithNorms({ ...players, ...extra });
        }

        // -- bands ----------------------------------------------------------------

        it('awards a base trait above the base bar and reports tier 1', () => {
            // g pool sorted: 0,.1,.2,.3,.4,.5,.5,.6,.7,.8 → base 0.4, Elite 0.7
            const r = ladderWith('Alice', { g: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(true);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(1);
        });

        it('awards Elite (tier 2) at or above the 85th percentile', () => {
            const r = ladderWith('Alice', { g: 0.9 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(true);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(2);
        });

        it('awards nothing below the base bar', () => {
            const r = ladderWith('Alice', { g: 0.0 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(false);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(0);
        });

        // Pins BASE_PERCENTILE at 0.45 rather than 0.5 in awarding behaviour, not just as a
        // constant. Twenty eligible players on a 0.00 … 0.95 ladder put the nearest-rank base
        // bar on sorted[8] = 0.40 at 0.45, and on sorted[9] = 0.45 at 0.5 — so the player
        // sitting on 0.40 is exactly the one the two settings disagree about.
        it('places the base bar just below the median of the eligible pool', () => {
            const players = {};
            for (let i = 0; i < 20; i++) players[`P${i}`] = { g: i / 20 };
            const r = buildWithNorms(players);
            rankingsManager.calculatePlayerProfiles(r);

            expect(r.players.P8.goalsNorm).toBe(0.4);
            expect(r.players.P8.traitTiers.isFinisher).toBe(1);
            // The rank below stays out, so the bar has moved one place and not collapsed.
            expect(r.players.P7.traitTiers.isFinisher).toBe(0);
        });

        it('bands each stat independently', () => {
            const r = ladderWith('Alice', { g: 0.9, o: 0.5, d: 0.0 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(2);
            expect(r.players.Alice.traitTiers.isAttacker).toBe(1);
            expect(r.players.Alice.traitTiers.isDefender).toBe(0);
        });

        it('assigns each of the four traits from its own stat', () => {
            const cases = [
                ['g', 'isFinisher'],
                ['o', 'isAttacker'],
                ['d', 'isDefender'],
                ['s', 'isShotStopper']
            ];
            for (const [stat, trait] of cases) {
                const r = ladderWith('Alice', { [stat]: 0.9 });
                rankingsManager.calculatePlayerProfiles(r);
                expect(r.players.Alice.traits[trait]).toBe(true);
                expect(r.players.P0.traits[trait]).toBe(false);
            }
        });

        // -- eligibility gate -----------------------------------------------------

        it('awards nothing below the season ELO games threshold, even at a perfect norm', () => {
            const r = ladderWith('Alice', { g: 1.0, o: 1.0, d: 1.0, s: 1.0, sg: 34 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(false);
            expect(r.players.Alice.traits.isShotStopper).toBe(false);
            expect(r.players.Alice.playerProfile).toEqual([]);
        });

        it('awards nothing with fewer than 5 tracked sessions of that stat', () => {
            const r = ladderWith('Alice', { g: 1.0, o: 1.0, sessions: 4 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(false);
            expect(r.players.Alice.traits.isAttacker).toBe(false);
        });

        it('gates shot stopper on sessions in goal, not sessions attended', () => {
            // sessionsInGoal is the saves denominator: a regular who kept goal four times
            // is not measured often enough, however good those four were.
            const r = ladderWith('Alice', { s: 0.9, sessionsInGoal: 4 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isShotStopper).toBe(false);

            const enough = ladderWith('Alice', { s: 0.9, sessionsInGoal: 5 });
            rankingsManager.calculatePlayerProfiles(enough);
            expect(enough.players.Alice.traitTiers.isShotStopper).toBe(2);
        });

        // Shot Stopper bands at 0.75 where the other three band at 0.85, because its
        // eligible pool is roughly half the size and a flat bar made it the scarcest
        // trait for a reason unrelated to the standard. Twenty players on an identical
        // ladder for both stats isolate the band: nearest-rank puts Elite on sorted[16]
        // at 0.85 (four holders) and sorted[14] at 0.75 (six).
        it('bands Shot Stopper Elite wider than the outfield traits', () => {
            const players = {};
            for (let i = 0; i < 20; i++) players[`P${i}`] = { g: i / 20, s: i / 20 };
            const r = buildWithNorms(players);
            rankingsManager.calculatePlayerProfiles(r);

            const elite = (trait) =>
                Object.values(r.players).filter((p) => p.traitTiers[trait] === 2).length;

            expect(elite('isFinisher')).toBe(4);
            expect(elite('isShotStopper')).toBe(6);

            // The two players the bands disagree about are the ones on 0.70 and 0.75.
            expect(r.players.P14.traitTiers.isFinisher).toBe(1);
            expect(r.players.P14.traitTiers.isShotStopper).toBe(2);
        });

        it('gates per stat — a stat measured often enough still awards', () => {
            // Plenty of goals data, barely any defensive data.
            const r = ladderWith('Alice', {
                g: 0.9,
                d: 0.9,
                sessionsWithGoals: 12,
                sessionsWithDefActions: 2
            });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(true);
            expect(r.players.Alice.traits.isDefender).toBe(false);
        });

        it('ineligible players do not move the bands', () => {
            const baseline = ladderWith('Alice', { g: 0.5 });
            rankingsManager.calculatePlayerProfiles(baseline);

            // Same pool plus provisional and barely-measured players at extreme norms.
            const withNoise = ladderWith(
                'Alice',
                { g: 0.5 },
                {
                    Rookie: { g: 1.0, sg: 7 },
                    Cameo: { g: 1.0, sessions: 1 },
                    Ghost: { g: 0.0, sg: 0 }
                }
            );
            rankingsManager.calculatePlayerProfiles(withNoise);

            expect(withNoise.players.Alice.traitTiers.isFinisher).toBe(
                baseline.players.Alice.traitTiers.isFinisher
            );
            expect(withNoise.players.Rookie.traits.isFinisher).toBe(false);
            expect(withNoise.players.Cameo.traits.isFinisher).toBe(false);
        });

        it('treats a null norm as no trait', () => {
            const r = ladderWith('Alice', { g: 0.9 });
            r.players.Alice.goalsNorm = null;
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traits.isFinisher).toBe(false);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(0);
        });

        // -- badges (ids, tier-aware, full qualification set) ----------------------
        // The lattice itself is exercised exhaustively in test/lib/shared/badges.test.js.
        // These tests cover the wiring: that awarding runs off the tiers this method
        // computes, and that what lands in playerProfile is the full qualification set.

        it('Finisher + Attacker = danger-man', () => {
            const r = ladderWith('Alice', { g: 0.5, o: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('danger-man');
        });

        it('Defender + Attacker = engine', () => {
            const r = ladderWith('Alice', { d: 0.5, o: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('engine');
        });

        it('Defender + Shot Stopper = sentinel', () => {
            const r = ladderWith('Alice', { d: 0.5, s: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('sentinel');
        });

        it('Finisher + Shot Stopper = utility-hero', () => {
            const r = ladderWith('Alice', { g: 0.5, s: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('utility-hero');
        });

        it('three base traits = all-rounder, and no mastery badge', () => {
            const r = ladderWith('Alice', { g: 0.5, o: 0.5, d: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            const badges = r.players.Alice.playerProfile;
            expect(badges).toContain('all-rounder');
            expect(badges).toContain('danger-man');
            expect(badges).toContain('engine');
            expect(badges).not.toContain('complete-player');
            expect(badges).not.toContain('true-baller');
        });

        it('four base traits = true-baller, not G.O.A.T.', () => {
            const r = ladderWith('Alice', { g: 0.5, o: 0.5, d: 0.5, s: 0.5 });
            rankingsManager.calculatePlayerProfiles(r);
            const badges = r.players.Alice.playerProfile;
            expect(r.players.Alice.traitTiers).toEqual({
                isFinisher: 1,
                isAttacker: 1,
                isDefender: 1,
                isShotStopper: 1
            });
            expect(badges).toContain('true-baller');
            expect(badges).toContain('all-rounder');
            expect(badges).not.toContain('goat');
            expect(badges).not.toContain('complete-player');
        });

        it('two Elite traits upgrade the archetype', () => {
            const r = ladderWith('Alice', { g: 0.9, o: 0.9 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.traitTiers.isFinisher).toBe(2);
            expect(r.players.Alice.traitTiers.isAttacker).toBe(2);
            // Both the Gold upgrade and the Silver qualification it supersedes are stored.
            expect(r.players.Alice.playerProfile).toContain('sniper');
            expect(r.players.Alice.playerProfile).toContain('danger-man');
        });

        it('three Elite traits = complete-player', () => {
            const r = ladderWith('Alice', { g: 0.9, o: 0.9, d: 0.9 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('complete-player');
            expect(r.players.Alice.playerProfile).not.toContain('goat');
        });

        it('four Elite traits = goat', () => {
            const r = ladderWith('Alice', { g: 0.9, o: 0.9, d: 0.9, s: 0.9 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toContain('goat');
            expect(r.players.Alice.playerProfile).toContain('complete-player');
            expect(r.players.Alice.playerProfile).toContain('true-baller');
        });

        // Inverts the pre-ADR guarantee. Excellence is now its own route through the
        // lattice, so tier changes what a player earns rather than only how it renders.
        it('an Elite player earns strictly more than a base one', () => {
            const elite = ladderWith('Alice', { g: 0.9, o: 0.9 });
            rankingsManager.calculatePlayerProfiles(elite);
            const base = ladderWith('Alice', { g: 0.5, o: 0.5 });
            rankingsManager.calculatePlayerProfiles(base);

            expect(elite.players.Alice.traitTiers.isFinisher).toBe(2);
            expect(base.players.Alice.traitTiers.isFinisher).toBe(1);

            const baseBadges = base.players.Alice.playerProfile;
            const eliteBadges = elite.players.Alice.playerProfile;
            expect(baseBadges).not.toEqual(eliteBadges);
            expect(baseBadges.every((id) => eliteBadges.includes(id))).toBe(true);
            expect(eliteBadges).toContain('sniper');
            expect(baseBadges).not.toContain('sniper');
        });

        it('stores trait badges nowhere — traitTiers already describes them', () => {
            const r = ladderWith('Alice', { g: 0.9, o: 0.9, d: 0.9, s: 0.9 });
            rankingsManager.calculatePlayerProfiles(r);
            for (const id of ['finisher', 'elite-finisher', 'attacker', 'shot-stopper']) {
                expect(r.players.Alice.playerProfile).not.toContain(id);
            }
        });

        it('no individual stats = empty badge array', () => {
            const r = ladderWith('Alice', { g: 0.0, o: 0.0, d: 0.0, s: 0.0 });
            rankingsManager.calculatePlayerProfiles(r);
            expect(r.players.Alice.playerProfile).toEqual([]);
        });
    });
});
