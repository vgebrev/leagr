import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PlayerManager, PlayerError } from '#lib/server/playerManager.js';

// Mock the data module
vi.mock('#lib/server/data.js', () => ({
    data: {
        get: vi.fn(),
        set: vi.fn(),
        setMany: vi.fn()
    }
}));

// Mock the settings module
vi.mock('#lib/server/settings.js', () => ({
    getConsolidatedSettings: vi.fn()
}));

describe('PlayerManager', () => {
    let playerManager;
    let mockData;
    let mockGetConsolidatedSettings;

    beforeEach(async () => {
        playerManager = new PlayerManager();

        // Get the mocked modules
        const { data } = await import('#lib/server/data.js');
        const { getConsolidatedSettings } = await import('#lib/server/settings.js');

        mockData = data;
        mockGetConsolidatedSettings = getConsolidatedSettings;

        // Reset all mocks
        vi.clearAllMocks();
    });

    describe('initialization', () => {
        it('should create a PlayerManager instance', () => {
            expect(playerManager).toBeInstanceOf(PlayerManager);
            expect(playerManager.date).toBeNull();
            expect(playerManager.leagueId).toBeNull();
        });

        it('should allow method chaining for setDate and setLeague', () => {
            const result = playerManager.setDate('2025-01-25').setLeague('test-league');
            expect(result).toBe(playerManager);
            expect(playerManager.date).toBe('2025-01-25');
            expect(playerManager.leagueId).toBe('test-league');
        });
    });

    describe('getData', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('should fetch and return game data with default values', async () => {
            // Mock data responses
            mockData.get
                .mockResolvedValueOnce(null) // players
                .mockResolvedValueOnce(null); // teams

            mockGetConsolidatedSettings.mockResolvedValue({
                playerLimit: 24,
                registrationWindow: { enabled: true }
            });

            const result = await playerManager.getData();

            expect(mockData.get).toHaveBeenCalledWith('players', '2025-01-25', 'test-league');
            expect(mockData.get).toHaveBeenCalledWith('teams', '2025-01-25', 'test-league');
            expect(mockGetConsolidatedSettings).toHaveBeenCalledWith('2025-01-25', 'test-league');

            expect(result).toMatchObject({
                players: { available: [], waitingList: [] },
                teams: {},
                settings: expect.objectContaining({
                    playerLimit: 24,
                    registrationWindow: { enabled: true }
                })
            });
        });

        it('should return existing data when available', async () => {
            const mockPlayers = { available: ['John', 'Jane'], waitingList: ['Bob'] };
            const mockTeams = { 'Team A': ['John', null], 'Team B': ['Jane', null] };
            const mockSettings = { playerLimit: 20 };

            mockData.get.mockResolvedValueOnce(mockPlayers).mockResolvedValueOnce(mockTeams);
            mockGetConsolidatedSettings.mockResolvedValue(mockSettings);

            const result = await playerManager.getData();

            expect(result.players).toEqual(mockPlayers);
            expect(result.teams).toEqual(mockTeams);
            expect(result.settings).toEqual(mockSettings);
        });
    });

    describe('addPlayer', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('should add player to available list when under limit', async () => {
            const mockGameData = {
                players: { available: ['John'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.addPlayer('Jane', 'available');

            expect(mockData.setMany).toHaveBeenCalledWith(
                [
                    {
                        key: 'players',
                        value: { available: ['John', 'Jane'], waitingList: [] },
                        defaultValue: { available: [], waitingList: [] },
                        overwrite: true
                    }
                ],
                '2025-01-25',
                'test-league'
            );

            expect(result).toEqual({ available: ['John', 'Jane'], waitingList: [] });
        });

        it('should throw PlayerError when player already exists', async () => {
            const mockGameData = {
                players: { available: ['John'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            await expect(playerManager.addPlayer('John', 'available')).rejects.toThrow(PlayerError);

            await expect(playerManager.addPlayer('John', 'available')).rejects.toThrow(
                'Player John is already registered.'
            );
        });

        it('should redirect to waiting list when player limit reached', async () => {
            const mockGameData = {
                players: {
                    available: Array(24)
                        .fill()
                        .map((_, i) => `Player${i}`),
                    waitingList: []
                },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.addPlayer('NewPlayer', 'available');

            expect(result.waitingList).toContain('NewPlayer');
            expect(result.available).not.toContain('NewPlayer');
        });
    });

    describe('removePlayer', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('should remove player completely from all lists', async () => {
            const mockGameData = {
                players: { available: ['John', 'Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.removePlayer('John');

            expect(mockData.setMany).toHaveBeenCalledWith(
                [
                    {
                        key: 'players',
                        value: { available: ['Jane'], waitingList: [] },
                        defaultValue: { available: [], waitingList: [] },
                        overwrite: true
                    }
                ],
                '2025-01-25',
                'test-league'
            );

            expect(result).toEqual({
                players: { available: ['Jane'], waitingList: [] },
                teams: expect.any(Object),
                previous: { location: 'available', isAssigned: false }
            });
        });

        it('should remove player from team when assigned', async () => {
            const mockGameData = {
                players: { available: ['John', 'Jane'], waitingList: [] },
                teams: { 'Team A': ['John', 'Jane'], 'Team B': [] },
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.removePlayer('John');

            expect(mockData.setMany).toHaveBeenCalledWith(
                [
                    {
                        key: 'players',
                        value: { available: ['Jane'], waitingList: [] },
                        defaultValue: { available: [], waitingList: [] },
                        overwrite: true
                    },
                    {
                        key: 'teams',
                        value: { 'Team A': ['Jane'], 'Team B': [] },
                        defaultValue: {},
                        overwrite: true
                    }
                ],
                '2025-01-25',
                'test-league'
            );
            expect(result).toEqual({
                players: { available: ['Jane'], waitingList: [] },
                teams: expect.any(Object),
                previous: { location: 'available', teamName: 'Team A', isAssigned: true }
            });
        });

        // The DELETE route raises player.removed from this, and cannot see it afterwards.
        it('should report a waiting-list player as previously waiting', async () => {
            vi.spyOn(playerManager, 'getData').mockResolvedValue({
                players: { available: ['Jane'], waitingList: ['John', 'Kim'] },
                teams: {},
                settings: { playerLimit: 1 }
            });
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.removePlayer('John');

            expect(result.previous).toEqual({ location: 'waiting', isAssigned: false });
            expect(result.players.waitingList).toEqual(['Kim']);
        });
    });

    describe('movePlayer', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('should move player from available to waiting list', async () => {
            const mockGameData = {
                players: { available: ['John', 'Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.movePlayer('John', 'available', 'waitingList');

            expect(result).toEqual({ available: ['Jane'], waitingList: ['John'] });
        });

        it('should throw PlayerError when player not in source list', async () => {
            const mockGameData = {
                players: { available: ['Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            await expect(
                playerManager.movePlayer('John', 'available', 'waitingList')
            ).rejects.toThrow(PlayerError);

            // Updated to match PlayerState's more general error message
            await expect(
                playerManager.movePlayer('John', 'available', 'waitingList')
            ).rejects.toThrow('Player John is not registered.');
        });

        it('should throw PlayerError when player limit reached', async () => {
            const mockGameData = {
                players: { available: ['Jane', 'Bob', 'Alice', 'Tom'], waitingList: ['John'] },
                teams: {},
                settings: { playerLimit: 4 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            await expect(
                playerManager.movePlayer('John', 'waitingList', 'available')
            ).rejects.toThrow(PlayerError);
            await expect(
                playerManager.movePlayer('John', 'waitingList', 'available')
            ).rejects.toThrow('Player limit of 4 reached');
        });
    });

    describe('renamePlayer', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('should rename player in available list', async () => {
            const mockGameData = {
                players: { available: ['Jhon', 'Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.renamePlayer('Jhon', 'John');

            expect(mockData.setMany).toHaveBeenCalledWith(
                [
                    {
                        key: 'players',
                        value: { available: ['John', 'Jane'], waitingList: [] },
                        defaultValue: { available: [], waitingList: [] },
                        overwrite: true
                    }
                ],
                '2025-01-25',
                'test-league'
            );

            expect(result).toEqual({ available: ['John', 'Jane'], waitingList: [] });
        });

        it('should rename player in waiting list', async () => {
            const mockGameData = {
                players: { available: ['Jane'], waitingList: ['Jhon'] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.renamePlayer('Jhon', 'John');

            expect(result).toEqual({ available: ['Jane'], waitingList: ['John'] });
        });

        it('should rename player in teams and available list', async () => {
            const mockGameData = {
                players: { available: ['Jhon', 'Jane', 'Bob'], waitingList: [] },
                teams: {
                    'Team A': ['Jhon', 'Jane'],
                    'Team B': ['Bob']
                },
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.renamePlayer('Jhon', 'John');

            expect(mockData.setMany).toHaveBeenCalledWith(
                expect.arrayContaining([
                    {
                        key: 'players',
                        value: { available: ['John', 'Jane', 'Bob'], waitingList: [] },
                        defaultValue: { available: [], waitingList: [] },
                        overwrite: true
                    },
                    {
                        key: 'teams',
                        value: {
                            'Team A': ['John', 'Jane'],
                            'Team B': ['Bob']
                        },
                        defaultValue: {},
                        overwrite: true
                    }
                ]),
                '2025-01-25',
                'test-league'
            );

            expect(result).toEqual({ available: ['John', 'Jane', 'Bob'], waitingList: [] });
        });

        it('should throw PlayerError when old name does not exist', async () => {
            const mockGameData = {
                players: { available: ['Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            await expect(playerManager.renamePlayer('John', 'Johnny')).rejects.toThrow(PlayerError);
            await expect(playerManager.renamePlayer('John', 'Johnny')).rejects.toThrow(
                'Player John is not registered.'
            );
        });

        it('should throw PlayerError when new name already exists', async () => {
            const mockGameData = {
                players: { available: ['John', 'Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            await expect(playerManager.renamePlayer('John', 'Jane')).rejects.toThrow(PlayerError);
            await expect(playerManager.renamePlayer('John', 'Jane')).rejects.toThrow(
                'Player Jane is already registered.'
            );
        });

        it('should update player ownership mapping', async () => {
            const mockGameData = {
                players: { available: ['Jhon', 'Jane'], waitingList: [] },
                teams: {},
                settings: { playerLimit: 24 }
            };

            // Mock the access control and ownership
            const mockAccessControl = {
                deriveOwnerId: vi.fn().mockReturnValue('owner123'),
                isOwner: vi.fn().mockReturnValue(true)
            };

            playerManager.setAccessControl(mockAccessControl);

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);

            // Mock the get for playerOwners to simulate existing ownership
            mockData.get.mockResolvedValueOnce({ Jhon: 'owner123' });
            mockData.setMany.mockResolvedValue({});

            await playerManager.renamePlayer('Jhon', 'John');

            // Verify that setMany was called with playerOwners update
            expect(mockData.setMany).toHaveBeenCalledWith(
                expect.arrayContaining([
                    {
                        key: 'playerOwners',
                        value: { John: 'owner123' },
                        defaultValue: {},
                        overwrite: true
                    }
                ]),
                '2025-01-25',
                'test-league'
            );
        });
    });

    describe('assignManyToTeams', () => {
        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
        });

        it('assigns multiple players to teams atomically in one save', async () => {
            const mockGameData = {
                players: {
                    available: ['A1', 'A2', 'New1', 'New2'],
                    waitingList: []
                },
                teams: {
                    Blue: ['A1', null],
                    White: ['A2', null]
                },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 7 } }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.assignManyToTeams([
                { playerName: 'New1', teamName: 'Blue' },
                { playerName: 'New2', teamName: 'White' }
            ]);

            // Both players filled the empty slots
            expect(result.teams).toEqual({
                Blue: ['A1', 'New1'],
                White: ['A2', 'New2']
            });

            // Single atomic save for the whole batch
            expect(mockData.setMany).toHaveBeenCalledTimes(1);
        });

        it('promotes waiting-list players when assigning them to a team', async () => {
            const mockGameData = {
                players: {
                    available: ['A1', 'A2'],
                    waitingList: ['Wait1']
                },
                teams: {
                    Blue: ['A1', null],
                    White: ['A2']
                },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 7 } }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            const result = await playerManager.assignManyToTeams([
                { playerName: 'Wait1', teamName: 'Blue' }
            ]);

            expect(result.teams.Blue).toEqual(['A1', 'Wait1']);
            expect(result.players.available).toContain('Wait1');
            expect(result.players.waitingList).not.toContain('Wait1');
        });

        it('rejects the whole batch if any assignment is invalid', async () => {
            const mockGameData = {
                players: { available: ['A1'], waitingList: [] },
                teams: { Blue: ['A1', null] },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 7 } }
            };

            vi.spyOn(playerManager, 'getData').mockResolvedValue(mockGameData);
            mockData.setMany.mockResolvedValue({});

            await expect(
                playerManager.assignManyToTeams([{ playerName: 'Ghost', teamName: 'Blue' }])
            ).rejects.toThrow(PlayerError);

            expect(mockData.setMany).not.toHaveBeenCalled();
        });
    });

    // Players present on the day shuffle teams without an admin, so team moves and
    // no-shows are open to everyone; renames and removals stay owner/admin only.
    describe('on-the-day team management by non-owners', () => {
        const notOwner = () => ({
            deriveOwnerId: vi.fn().mockReturnValue('someone-else'),
            isOwner: vi.fn().mockReturnValue(false)
        });

        beforeEach(() => {
            playerManager.setDate('2025-01-25').setLeague('test-league');
            vi.spyOn(playerManager, 'getData').mockResolvedValue({
                players: { available: ['A1', 'A2', 'B1'], waitingList: ['W1'] },
                teams: { Blue: ['A1', 'A2'], White: ['B1', null] },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 3 } }
            });
            mockData.get.mockResolvedValue({ A1: 'owner-a1', W1: 'owner-w1' });
            mockData.setMany.mockResolvedValue({});
            playerManager.setAccessControl(notOwner());
        });

        it('moves an assigned player to another team, removing their old slot', async () => {
            const result = await playerManager.assignPlayerToTeam('White', 'A1');

            expect(result.teams.Blue).toEqual(['A2']);
            expect(result.teams.White).toEqual(['B1', 'A1']);
            expect(result.players.available).toContain('A1');
            expect(mockData.setMany).toHaveBeenCalledTimes(1);
        });

        it('assigns a waiting-list player it does not own to a team', async () => {
            const result = await playerManager.assignPlayerToTeam('White', 'W1');

            expect(result.teams.White).toEqual(['B1', 'W1']);
            expect(result.players.waitingList).not.toContain('W1');
        });

        it('rejects moving a player to the team they are already on', async () => {
            await expect(playerManager.assignPlayerToTeam('Blue', 'A1')).rejects.toThrow(
                'Player A1 is already assigned to team Blue.'
            );
            expect(mockData.setMany).not.toHaveBeenCalled();
        });

        it('rejects moving a player into a full team without changing anything', async () => {
            vi.spyOn(playerManager, 'getData').mockResolvedValue({
                players: { available: ['A1', 'B1', 'B2', 'B3'], waitingList: [] },
                teams: { Blue: ['A1', null], White: ['B1', 'B2', 'B3'] },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 3 } }
            });

            await expect(playerManager.assignPlayerToTeam('White', 'A1')).rejects.toThrow(
                'Team White has reached maximum capacity of 3 players.'
            );
            expect(mockData.setMany).not.toHaveBeenCalled();
        });

        it('marks a player it does not own as a no-show, removing them completely', async () => {
            await playerManager.removePlayerFromTeam('A1', 'Blue', 'no-show');

            const saved = Object.fromEntries(
                mockData.setMany.mock.calls[0][0].map((op) => [op.key, op.value])
            );
            expect(saved.teams.Blue).toEqual(['A2']);
            expect(saved.players.available).not.toContain('A1');
            expect(saved.playerOwners).toEqual({ W1: 'owner-w1' });
        });

        // The teams DELETE route raises player.removed from this, and cannot see it afterwards.
        it('reports where a player removed from a team was before removal', async () => {
            const result = await playerManager.removePlayerFromTeam('A1', 'Blue', 'no-show');

            expect(result.previous).toEqual({
                location: 'available',
                teamName: 'Blue',
                isAssigned: true
            });
            expect(result.teams.Blue).toEqual(['A2']);
        });

        it('rejects a move that takes the old team below the minimum team size', async () => {
            vi.spyOn(playerManager, 'getData').mockResolvedValue({
                players: { available: ['A1', 'A2', 'B1'], waitingList: [] },
                teams: { Blue: ['A1', 'A2'], White: ['B1', null] },
                settings: {
                    playerLimit: 24,
                    teamGeneration: { minPlayersPerTeam: 2, maxPlayersPerTeam: 3 }
                }
            });

            await expect(playerManager.assignPlayerToTeam('White', 'A1')).rejects.toThrow(
                'Team Blue cannot drop below the minimum of 2 players.'
            );
            expect(mockData.setMany).not.toHaveBeenCalled();
        });

        it('rejects filling an empty slot in a team already at maximum size', async () => {
            vi.spyOn(playerManager, 'getData').mockResolvedValue({
                players: { available: ['A1', 'B1', 'B2'], waitingList: [] },
                teams: { Blue: ['A1', null], White: ['B1', 'B2', null] },
                settings: { playerLimit: 24, teamGeneration: { maxPlayersPerTeam: 2 } }
            });

            await expect(playerManager.assignPlayerToTeam('White', 'A1')).rejects.toThrow(
                'Team White has reached maximum capacity of 2 players.'
            );
            expect(mockData.setMany).not.toHaveBeenCalled();
        });

        it('still refuses to remove a player it does not own', async () => {
            await expect(
                playerManager.removePlayerFromTeam('A1', 'Blue', 'remove')
            ).rejects.toThrow('You are not allowed to modify this player.');
            await expect(
                playerManager.removePlayerFromTeam('A1', 'Blue', 'waitingList')
            ).rejects.toThrow('You are not allowed to modify this player.');
            expect(mockData.setMany).not.toHaveBeenCalled();
        });
    });
});

describe('PlayerError', () => {
    it('should create PlayerError with default status code 500', () => {
        const error = new PlayerError('Test error');
        expect(error).toBeInstanceOf(PlayerError);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Test error');
        expect(error.statusCode).toBe(500);
        expect(error.name).toBe('PlayerError');
    });

    it('should create PlayerError with custom status code', () => {
        const error = new PlayerError('Validation error', 400);
        expect(error.message).toBe('Validation error');
        expect(error.statusCode).toBe(400);
    });
});
