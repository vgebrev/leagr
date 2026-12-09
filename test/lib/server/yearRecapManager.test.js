import { describe, it, expect, beforeEach, vi } from 'vitest';
import { YearRecapManager, createYearRecapManager } from '#lib/server/yearRecapManager.js';
import { createRankingsManager } from '#lib/server/rankings.js';
import { createAvatarManager } from '#lib/server/avatarManager.js';
import fs from 'fs/promises';

// Mock dependencies
vi.mock('fs/promises');
vi.mock('#lib/server/rankings.js', () => ({
    createRankingsManager: vi.fn()
}));
vi.mock('#lib/server/avatarManager.js', () => ({
    createAvatarManager: vi.fn()
}));

describe('YearRecapManager', () => {
    let manager;
    let mockRankingsManager;
    let mockAvatarManager;

    beforeEach(() => {
        vi.clearAllMocks();
        manager = createYearRecapManager();
        manager.setLeague('test-league');

        // Mock rankings manager
        mockRankingsManager = {
            setLeague: vi.fn().mockReturnThis(),
            loadEnhancedRankings: vi.fn(),
            filterSessionFilesByYear: vi.fn((files, year) =>
                files.filter((f) => f.startsWith(`${year}-`))
            )
        };
        createRankingsManager.mockReturnValue(mockRankingsManager);

        // Mock avatar manager
        mockAvatarManager = {
            setLeague: vi.fn().mockReturnThis(),
            loadAvatars: vi.fn().mockResolvedValue({})
        };
        createAvatarManager.mockReturnValue(mockAvatarManager);
    });

    describe('Factory function', () => {
        it('should create a new YearRecapManager instance', () => {
            const newManager = createYearRecapManager();
            expect(newManager).toBeInstanceOf(YearRecapManager);
        });
    });

    describe('Fluent interface', () => {
        it('should allow method chaining with setLeague', () => {
            const result = manager.setLeague('another-league');
            expect(result).toBe(manager);
        });

        it('should store league ID correctly', () => {
            manager.setLeague('my-league');
            expect(manager.leagueId).toBe('my-league');
        });
    });

    describe('calculateOverview', () => {
        it('should calculate overview statistics correctly', () => {
            const sessionDates = ['2025-01-01', '2025-01-08', '2025-01-15'];
            const sessions = [
                {
                    games: {
                        rounds: [
                            [
                                { home: 'red', away: 'blue', homeScore: 3, awayScore: 2 },
                                { home: 'green', away: 'yellow', homeScore: 1, awayScore: 1 }
                            ]
                        ]
                    }
                },
                {
                    games: {
                        rounds: [[{ home: 'red', away: 'green', homeScore: 2, awayScore: 0 }]]
                    }
                }
            ];
            const players = {
                Alice: { saveActions: 4, offActions: 10, defActions: 2 },
                Bob: { saveActions: null, offActions: 5, defActions: 3 },
                Charlie: {}
            };

            const result = manager.calculateOverview(sessionDates, sessions, players);

            expect(result).toEqual({
                totalSessions: 3,
                totalMatches: 3,
                totalPlayers: 3,
                totalGoals: 9, // 3+2+1+1+2+0 = 9
                totalSaves: 4,
                totalAttackActions: 15,
                totalDefenseActions: 5,
                firstSession: '2025-01-01',
                lastSession: '2025-01-15'
            });
        });

        it('should handle empty sessions', () => {
            const result = manager.calculateOverview([], [], {});
            expect(result.totalSessions).toBe(0);
            expect(result.totalMatches).toBe(0);
            expect(result.totalGoals).toBe(0);
        });
    });

    describe('calculateIronManAward', () => {
        it('should return top 3 players by appearances', async () => {
            const players = {
                Alice: { appearances: 10, rankingPoints: 100 },
                Bob: { appearances: 8, rankingPoints: 90 },
                Charlie: { appearances: 12, rankingPoints: 110 },
                Dave: { appearances: 5, rankingPoints: 50 }
            };

            const result = await manager.calculateIronManAward(players);

            expect(result).toHaveLength(3);
            expect(result[0].name).toBe('Charlie');
            expect(result[0].appearances).toBe(12);
            expect(result[1].name).toBe('Alice');
            expect(result[2].name).toBe('Bob');
        });

        it('should use total games as tiebreaker', async () => {
            const players = {
                Alice: { appearances: 10, rankingPoints: 100 },
                Bob: { appearances: 10, rankingPoints: 90 }
            };

            const result = await manager.calculateIronManAward(players);

            expect(result).toHaveLength(2);
            // Both have same appearances, so totalGames (appearances * 3) is same
            // Order should be stable
            expect(result[0].appearances).toBe(10);
            expect(result[1].appearances).toBe(10);
        });
    });

    describe('calculateMostImproved', () => {
        it('should calculate improvement from lowest rank to current rank', async () => {
            const players = {
                Alice: {
                    rank: 3,
                    rankingPoints: 100,
                    appearances: 10,
                    history: {
                        '2025-01-01': { ranking: { rank: 8 } }, // Started at 8
                        '2025-03-01': { ranking: { rank: 12 } }, // Dropped to 12 (lowest)
                        '2025-06-01': { ranking: { rank: 7 } },
                        '2025-12-31': { ranking: { rank: 3 } } // Ended at 3
                    }
                },
                Bob: {
                    rank: 1,
                    rankingPoints: 120,
                    appearances: 10,
                    history: {
                        '2025-01-01': { ranking: { rank: 5 } }, // Started at 5
                        '2025-03-01': { ranking: { rank: 8 } }, // Dropped to 8 (lowest)
                        '2025-12-31': { ranking: { rank: 1 } } // Ended at 1
                    }
                },
                Charlie: {
                    rank: 6,
                    rankingPoints: 80,
                    appearances: 10,
                    history: {
                        '2025-01-01': { ranking: { rank: 6 } },
                        '2025-12-31': { ranking: { rank: 6 } } // No change
                    }
                }
            };
            const result = await manager.calculateMostImproved(players);

            expect(result).toHaveLength(2); // Only Alice and Bob improved
            expect(result[0].name).toBe('Alice'); // 12 -> 3 = +9
            expect(result[0].startingRank).toBe(8);
            expect(result[0].lowestRank).toBe(12);
            expect(result[0].currentRank).toBe(3);
            expect(result[0].rankImprovement).toBe(9);
            expect(result[1].name).toBe('Bob'); // 8 -> 1 = +7
            expect(result[1].startingRank).toBe(5);
            expect(result[1].lowestRank).toBe(8);
            expect(result[1].currentRank).toBe(1);
            expect(result[1].rankImprovement).toBe(7);
        });

        it('should only include players with full confidence (66%+ appearances)', async () => {
            const players = {
                Alice: {
                    rank: 3,
                    rankingPoints: 100,
                    appearances: 10, // Full confidence
                    history: {
                        '2025-01-01': { ranking: { rank: 10 } },
                        '2025-12-31': { ranking: { rank: 3 } }
                    }
                },
                Bob: {
                    rank: 5,
                    rankingPoints: 80,
                    appearances: 5, // Below confidence threshold (66% of 10 = 7)
                    history: {
                        '2025-01-01': { ranking: { rank: 15 } },
                        '2025-12-31': { ranking: { rank: 5 } }
                    }
                }
            };
            const result = await manager.calculateMostImproved(players);

            expect(result).toHaveLength(1); // Only Alice has full confidence
            expect(result[0].name).toBe('Alice');
        });

        it('should measure from the previous year final rank when that year was ranked', async () => {
            const players = {
                Alice: {
                    rank: 3,
                    rankingPoints: 100,
                    appearances: 10,
                    history: {
                        '2026-01-01': { ranking: { rank: 5 } },
                        '2026-06-01': { ranking: { rank: 9 } },
                        '2026-12-31': { ranking: { rank: 3 } }
                    }
                },
                Bob: {
                    rank: 2,
                    rankingPoints: 110,
                    appearances: 10,
                    history: {
                        '2026-01-01': { ranking: { rank: 4 } },
                        '2026-06-01': { ranking: { rank: 30 } }, // big low - irrelevant now
                        '2026-12-31': { ranking: { rank: 2 } }
                    }
                },
                Newcomer: {
                    rank: 1,
                    rankingPoints: 120,
                    appearances: 10,
                    history: {
                        '2026-01-01': { ranking: { rank: 40 } },
                        '2026-12-31': { ranking: { rank: 1 } }
                    }
                }
            };
            const previousPlayers = { Alice: { rank: 20 }, Bob: { rank: 6 } };

            const result = await manager.calculateMostImproved(players, previousPlayers);

            expect(result.map((p) => p.name)).toEqual(['Alice', 'Bob']); // Newcomer not eligible
            expect(result[0].previousYearRank).toBe(20);
            expect(result[0].rankImprovement).toBe(17);
            expect(result[1].previousYearRank).toBe(6);
            expect(result[1].rankImprovement).toBe(4);
        });

        it('should fall back to the lowest rank when the previous year has no rankings', async () => {
            const players = {
                Alice: {
                    rank: 3,
                    rankingPoints: 100,
                    appearances: 10,
                    history: {
                        '2025-01-01': { ranking: { rank: 8 } },
                        '2025-12-31': { ranking: { rank: 3 } }
                    }
                }
            };

            const result = await manager.calculateMostImproved(players, {});

            expect(result[0].previousYearRank).toBeNull();
            expect(result[0].rankImprovement).toBe(5);
        });

        it('should exclude players who did not improve', async () => {
            const players = {
                Alice: {
                    rank: 10,
                    rankingPoints: 50,
                    appearances: 10,
                    history: {
                        '2025-01-01': { ranking: { rank: 3 } }, // Started better
                        '2025-12-31': { ranking: { rank: 10 } } // Ended worse
                    }
                }
            };

            const result = await manager.calculateMostImproved(players);

            expect(result).toHaveLength(0);
        });
    });

    describe('calculateKingOfKings', () => {
        it('should return top 3 players with most trophies', async () => {
            const players = {
                Alice: { leagueWins: 3, cupWins: 2, rankingPoints: 100 },
                Bob: { leagueWins: 1, cupWins: 1, rankingPoints: 90 },
                Charlie: { leagueWins: 4, cupWins: 1, rankingPoints: 110 },
                Dave: { leagueWins: 0, cupWins: 0, rankingPoints: 50 }
            };

            const result = await manager.calculateKingOfKings(players);

            expect(result).toHaveLength(3);
            expect(result[0].name).toBe('Alice');
            expect(result[0].totalTrophies).toBe(5);
            expect(result[1].name).toBe('Charlie');
            expect(result[1].totalTrophies).toBe(5);
            expect(result[2].name).toBe('Bob');
            expect(result[2].totalTrophies).toBe(2);
        });

        it('should exclude players with no trophies', async () => {
            const players = {
                Alice: { leagueWins: 0, cupWins: 0, rankingPoints: 100 },
                Bob: { rankingPoints: 90 }
            };

            const result = await manager.calculateKingOfKings(players);

            expect(result).toHaveLength(0);
        });
    });

    describe('calculatePlayersFavourite', () => {
        it('should share places between tied players without skipping the next place', async () => {
            manager.currentYear = 2026;
            fs.readFile.mockResolvedValue(
                JSON.stringify([
                    { Veli: 7 },
                    { Lunathi: 6 },
                    { Dan: 7 },
                    { Princelinho: 6 },
                    { Jay: 4 },
                    { Bobinho: 2 }
                ])
            );

            const result = await manager.calculatePlayersFavourite();

            expect(result.topThree.map((p) => [p.name, p.votes, p.place])).toEqual([
                ['Dan', 7, 1],
                ['Veli', 7, 1],
                ['Lunathi', 6, 2],
                ['Princelinho', 6, 2],
                ['Jay', 4, 3]
            ]);
            expect(result.otherNominations.map((p) => [p.name, p.place])).toEqual([['Bobinho', 4]]);
        });

        it('should return null when there is no votes file', async () => {
            manager.currentYear = 2026;
            fs.readFile.mockRejectedValue(new Error('ENOENT'));

            expect(await manager.calculatePlayersFavourite()).toBeNull();
        });
    });

    describe('calculatePlayerOfYear', () => {
        it('should return top 3 players by ranking points', async () => {
            const players = {
                Alice: { rankingPoints: 100, rank: 2, appearances: 10 },
                Bob: { rankingPoints: 120, rank: 1, appearances: 12 },
                Charlie: { rankingPoints: 90, rank: 3, appearances: 8 }
            };

            const result = await manager.calculatePlayerOfYear(players);

            expect(result).toHaveLength(3);
            expect(result[0].name).toBe('Bob');
            expect(result[0].rankingPoints).toBe(120);
            expect(result[1].name).toBe('Alice');
            expect(result[2].name).toBe('Charlie');
        });
    });

    describe('calculateTeamOfYear', () => {
        // A past year: regulars are judged at 31 Dec, so 2+ apps and seen since 31 Oct
        const regular = { appearances: 10, lastAppearance: '2025-12-20' };

        beforeEach(() => {
            manager.currentYear = 2025;
        });

        it('should return top 6 players by ranking points', async () => {
            const players = {
                P1: { rankingPoints: 100, rank: 1, ...regular },
                P2: { rankingPoints: 95, rank: 2, ...regular },
                P3: { rankingPoints: 90, rank: 3, ...regular },
                P4: { rankingPoints: 85, rank: 4, ...regular },
                P5: { rankingPoints: 80, rank: 5, ...regular },
                P6: { rankingPoints: 75, rank: 6, ...regular },
                P7: { rankingPoints: 70, rank: 7, ...regular }
            };

            const result = await manager.calculateTeamOfYear(players);

            expect(result).toHaveLength(6);
            expect(result[0].name).toBe('P1');
            expect(result[5].name).toBe('P6');
        });

        it('should only include regular players', async () => {
            const players = {
                Regular: { rankingPoints: 50, rank: 3, ...regular },
                Lapsed: {
                    rankingPoints: 100,
                    rank: 1,
                    appearances: 10,
                    lastAppearance: '2025-09-01'
                },
                OneOff: { rankingPoints: 90, rank: 2, appearances: 1, lastAppearance: '2025-12-20' }
            };

            const result = await manager.calculateTeamOfYear(players);

            expect(result.map((p) => p.name)).toEqual(['Regular']);
        });
    });

    describe('calculateDreamTeam', () => {
        it('should only include regular players, by ELO', async () => {
            manager.currentYear = 2025;
            const players = {
                A: { elo: { rating: 1100 }, appearances: 5, lastAppearance: '2025-12-27' },
                B: { elo: { rating: 1300 }, appearances: 5, lastAppearance: '2025-06-01' },
                C: { elo: { rating: 1200 }, appearances: 5, lastAppearance: '2025-11-15' }
            };

            const result = await manager.calculateDreamTeam(players);

            expect(result.map((p) => p.name)).toEqual(['C', 'A']);
        });
    });

    describe('calculateTeamStats', () => {
        it('should identify best and worst teams per session', async () => {
            const sessions = [
                {
                    date: '2025-01-01',
                    teams: {
                        'red lions': ['Alice', 'Bob'],
                        'blue eagles': ['Charlie', 'Dave']
                    },
                    games: {
                        rounds: [
                            [{ home: 'red lions', away: 'blue eagles', homeScore: 3, awayScore: 0 }]
                        ]
                    }
                },
                {
                    date: '2025-01-08',
                    teams: {
                        'red lions': ['Eve', 'Frank'],
                        'blue eagles': ['George', 'Helen']
                    },
                    games: {
                        rounds: [
                            [{ home: 'red lions', away: 'blue eagles', homeScore: 2, awayScore: 1 }]
                        ]
                    }
                }
            ];

            const result = await manager.calculateTeamStats(sessions);

            expect(result.bestTeam).toBeDefined();
            expect(result.bestTeam.teamName).toBe('red lions');
            expect(result.bestTeam.wins).toBe(1);
            expect(result.bestTeam.sessionDate).toBe('2025-01-01'); // Best single team
            expect(result.bestTeam.goalDifference).toBe(3); // 3-0 in that session

            expect(result.worstTeam).toBeDefined();
            expect(result.worstTeam.teamName).toBe('blue eagles');
            expect(result.worstTeam.losses).toBe(1);
            // Either session could be worst, both have 1 loss
        });
    });

    describe('calculateTeamStats - penalties and unfilled slots', () => {
        it('should count a cup tie won on penalties as a win, not a draw', async () => {
            const sessions = [
                {
                    date: '2026-06-27',
                    teams: { 'green brutes': ['A'], 'blue x': ['B'] },
                    games: {
                        rounds: [
                            [{ home: 'green brutes', away: 'blue x', homeScore: 2, awayScore: 1 }]
                        ],
                        'knockout-games': {
                            bracket: [
                                {
                                    round: 'final',
                                    home: 'green brutes',
                                    away: 'blue x',
                                    homeScore: 1,
                                    awayScore: 1,
                                    homePenalties: 1,
                                    awayPenalties: 3
                                }
                            ]
                        }
                    }
                },
                {
                    date: '2026-07-25',
                    teams: { 'green wizards': ['C', null], 'white y': ['D'] },
                    games: {
                        rounds: [
                            [{ home: 'green wizards', away: 'white y', homeScore: 1, awayScore: 0 }]
                        ],
                        'knockout-games': {
                            bracket: [
                                {
                                    round: 'final',
                                    home: 'white y',
                                    away: 'green wizards',
                                    homeScore: 0,
                                    awayScore: 0,
                                    homePenalties: 1,
                                    awayPenalties: 2
                                }
                            ]
                        }
                    }
                }
            ];

            const { bestTeam } = await manager.calculateTeamStats(sessions);

            expect(bestTeam.teamName).toBe('green wizards');
            expect(bestTeam.cupRecord).toMatchObject({ wins: 1, draws: 0, losses: 0 });
            expect(bestTeam.pointsPercentage).toBe(100);
            // The null slot gets no card
            expect(bestTeam.players.map((p) => p.name)).toEqual(['C']);
        });

        it('should drop unfilled (null) slots from the Underdogs players', async () => {
            const sessions = [
                {
                    date: '2026-06-20',
                    teams: { 'blue hailstorms': [null, 'A', 'B'], 'red z': ['C'] },
                    games: {
                        rounds: [
                            [{ home: 'blue hailstorms', away: 'red z', homeScore: 0, awayScore: 4 }]
                        ]
                    }
                }
            ];

            const { worstTeam } = await manager.calculateTeamStats(sessions);

            expect(worstTeam.players.map((p) => p.name)).toEqual(['A', 'B']);
        });
    });

    describe('calculateStarAwards', () => {
        /** A played session's history entry with the given stats. */
        const played = (stats) => ({ points: { total: 1 }, stats });

        it("should rank by season total, with each player's awards and longest streak", async () => {
            const players = {
                Alice: {
                    history: {
                        '2026-03-01': played({ goals: 3, saveActions: 5 }),
                        '2026-03-08': played({ goals: 2, saveActions: 1 }),
                        '2026-03-15': {}, // missed - doesn't break a streak
                        '2026-03-22': played({ goals: 4, saveActions: 0 })
                    }
                },
                Bob: {
                    history: {
                        '2026-03-01': played({ goals: 1, saveActions: 2 }),
                        '2026-03-08': played({ goals: 2, saveActions: 6 }),
                        '2026-03-22': played({ goals: 1, saveActions: 3 })
                    }
                },
                // One huge session: most goals overall, but only one Golden Boot
                Carol: {
                    history: {
                        '2026-03-15': played({ goals: 12, saveActions: 0 })
                    }
                }
            };

            const result = await manager.calculateStarAwards(players);

            expect(result.map((a) => a.type)).toEqual([
                'goldenGlove',
                'playmaker',
                'brickWall',
                'goldenBoot',
                'mvp'
            ]);

            const boot = result.find((a) => a.type === 'goldenBoot');
            // Alice tops 03-01, 03-08 (shared with Bob) and 03-22; Carol tops 03-15
            expect(boot.top.map((p) => [p.name, p.total, p.awards, p.longestStreak])).toEqual([
                ['Carol', 12, 1, 1],
                ['Alice', 9, 3, 3],
                ['Bob', 4, 1, 1]
            ]);

            const glove = result.find((a) => a.type === 'goldenGlove');
            // Alice tops 03-01; Bob tops 03-08 and 03-22; Carol saved nothing
            expect(glove.top.map((p) => [p.name, p.total, p.awards, p.longestStreak])).toEqual([
                ['Bob', 11, 2, 2],
                ['Alice', 6, 1, 1]
            ]);

            // Untracked categories list no one
            expect(result.find((a) => a.type === 'brickWall').top).toEqual([]);
        });
    });

    describe('calculateFunFacts', () => {
        it('should identify highest scoring match', () => {
            const sessions = [
                {
                    date: '2025-01-01',
                    games: {
                        rounds: [
                            [
                                { home: 'red', away: 'blue', homeScore: 5, awayScore: 4 },
                                { home: 'green', away: 'yellow', homeScore: 1, awayScore: 1 }
                            ]
                        ]
                    }
                }
            ];

            const result = manager.calculateFunFacts(sessions);

            expect(result.highestScoringMatch).toBeDefined();
            expect(result.highestScoringMatch.totalGoals).toBe(9);
            expect(result.highestScoringMatch.homeScore).toBe(5);
            expect(result.highestScoringMatch.awayScore).toBe(4);
        });

        it('should identify biggest margin win', () => {
            const sessions = [
                {
                    date: '2025-01-01',
                    games: {
                        rounds: [
                            [
                                { home: 'red', away: 'blue', homeScore: 6, awayScore: 0 },
                                { home: 'green', away: 'yellow', homeScore: 2, awayScore: 1 }
                            ]
                        ]
                    }
                }
            ];

            const result = manager.calculateFunFacts(sessions);

            expect(result.biggestMarginWin).toBeDefined();
            expect(result.biggestMarginWin.margin).toBe(6);
        });

        it('should track most and fewest goals in a session', () => {
            const sessions = [
                {
                    date: '2025-01-01',
                    games: {
                        rounds: [[{ home: 'red', away: 'blue', homeScore: 5, awayScore: 5 }]]
                    }
                },
                {
                    date: '2025-01-08',
                    games: {
                        rounds: [[{ home: 'red', away: 'blue', homeScore: 1, awayScore: 0 }]]
                    }
                }
            ];

            const result = manager.calculateFunFacts(sessions);

            expect(result.mostGoalsSession.goals).toBe(10);
            expect(result.mostGoalsSession.date).toBe('2025-01-01');
            expect(result.fewestGoalsSession.goals).toBe(1);
            expect(result.fewestGoalsSession.date).toBe('2025-01-08');
        });

        it('should skip sessions with no completed games', () => {
            const sessions = [
                {
                    date: '2025-01-01',
                    games: {
                        rounds: [[{ home: 'red', away: 'blue', homeScore: 5, awayScore: 5 }]]
                    }
                },
                {
                    date: '2025-01-08',
                    games: {
                        rounds: [[{ home: 'red', away: 'blue', homeScore: null, awayScore: null }]]
                    }
                },
                {
                    date: '2025-01-15',
                    games: {
                        rounds: [[{ home: 'red', away: 'blue', homeScore: 2, awayScore: 1 }]]
                    }
                }
            ];

            const result = manager.calculateFunFacts(sessions);

            // Should not count the session with null scores (2025-01-08)
            expect(result.fewestGoalsSession.goals).toBe(3); // 2025-01-15
            expect(result.fewestGoalsSession.date).toBe('2025-01-15');
            expect(result.mostGoalsSession.goals).toBe(10); // 2025-01-01
        });
    });

    describe('generateYearRecap', () => {
        it('should throw error when no data available', async () => {
            mockRankingsManager.loadEnhancedRankings.mockResolvedValue({
                calculatedDates: [],
                players: {}
            });

            await expect(manager.generateYearRecap(2025)).rejects.toThrow(
                'No data available for this year'
            );
        });

        it('should generate complete year in review statistics', async () => {
            const mockRankingsData = {
                calculatedDates: ['2025-01-01'],
                players: {
                    Alice: {
                        rank: 1,
                        rankingPoints: 100,
                        appearances: 10,
                        leagueWins: 2,
                        cupWins: 1,
                        history: {}
                    }
                }
            };

            mockRankingsManager.loadEnhancedRankings.mockResolvedValueOnce(mockRankingsData);
            mockRankingsManager.loadEnhancedRankings.mockResolvedValueOnce(null); // No previous year

            fs.readdir.mockResolvedValue(['2025-01-01.json']);
            fs.readFile.mockResolvedValue(
                JSON.stringify({
                    teams: { red: ['Alice'] },
                    games: { rounds: [[{ home: 'red', away: 'blue', homeScore: 2, awayScore: 1 }]] }
                })
            );

            const result = await manager.generateYearRecap(2025);

            expect(result).toHaveProperty('overview');
            expect(result).toHaveProperty('ironManAward');
            expect(result).toHaveProperty('mostImproved');
            expect(result).toHaveProperty('kingOfKings');
            expect(result).toHaveProperty('playerOfYear');
            expect(result).toHaveProperty('teamOfYear');
            expect(result).toHaveProperty('invincibles');
            expect(result).toHaveProperty('underdogs');
            expect(result).toHaveProperty('funFacts');
            expect(result).toHaveProperty('starAwards');
            expect(mockRankingsManager.loadEnhancedRankings).toHaveBeenCalledWith(2024);
        });
    });
});
