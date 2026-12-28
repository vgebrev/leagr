<script>
    import { Toggle } from 'flowbite-svelte';
    import { StarSolid, ChevronRightOutline } from 'flowbite-svelte-icons';
    import { slide } from 'svelte/transition';
    import { pushState } from '$app/navigation';
    import { page } from '$app/state';
    import SoccerBootIcon from '#components/Icons/SoccerBootIcon.svelte';
    import BullseyeIcon from '#components/Icons/BullseyeIcon.svelte';
    import ShieldIcon from '#components/Icons/ShieldIcon.svelte';
    import GloveIcon from '#components/Icons/GloveIcon.svelte';
    import Avatar from '#components/avatars/Avatar.svelte';
    import PlayerModal from '#components/PlayerModal.svelte';
    import { teamColours, teamStyles } from '#lib/shared/helpers.js';
    import { RESERVED_SCORER_KEYS } from '#lib/shared/validation.js';

    /** @type {{ leagueGames: any[], knockoutGames: any[], teams: Record<string, any>, date?: string | null }} */
    let { leagueGames = [], knockoutGames = [], teams = {}, date = null } = $props();

    let showPlayerModal = $state(false);
    let selectedPlayer = $state(/** @type {string | null} */ (null));

    $effect(() => {
        const state = page.state.playerModal;
        showPlayerModal = !!state;
        if (state?.playerName) selectedPlayer = state.playerName;
    });

    /** @param {string} playerName */
    function openPlayerModal(playerName) {
        pushState('', { playerModal: { playerName } });
    }

    function handlePlayerModalClose() {
        if (page.state.playerModal) history.back();
    }

    /**
     * @typedef {Object} PlayerStats
     * @property {string} playerName
     * @property {number} goals
     * @property {number} goalsLastAt
     * @property {number} offensiveActions
     * @property {number} offensiveActionsLastAt
     * @property {number} defensiveActions
     * @property {number} defensiveActionsLastAt
     * @property {number} saveActions
     * @property {number} saveActionsLastAt
     * @property {number} mvpScore
     * @property {number} mvpScoreLastAt
     * @property {string | null} teamName
     */

    /**
     * @param {Map<string, PlayerStats>} map
     * @param {string} name
     * @param {string | null} teamName
     */
    function ensurePlayer(map, name, teamName) {
        if (!map.has(name)) {
            map.set(name, {
                playerName: name,
                goals: 0,
                goalsLastAt: -1,
                offensiveActions: 0,
                offensiveActionsLastAt: -1,
                defensiveActions: 0,
                defensiveActionsLastAt: -1,
                saveActions: 0,
                saveActionsLastAt: -1,
                mvpScore: 0,
                mvpScoreLastAt: -1,
                teamName
            });
        } else {
            /** @type {PlayerStats} */ (map.get(name)).teamName = teamName;
        }
    }

    /**
     * @param {Map<string, PlayerStats>} map
     * @param {Record<string, any>} match
     * @param {'home' | 'away'} side
     * @param {number} gameIndex
     */
    function processSide(map, match, side, gameIndex) {
        const teamName = match[side] ?? null;

        const scorers = match[`${side}Scorers`];
        if (scorers) {
            for (const [player, count] of Object.entries(scorers)) {
                if (player === RESERVED_SCORER_KEYS?.OWN_GOAL) continue;
                if (typeof count !== 'number' || count <= 0) continue;
                ensurePlayer(map, player, teamName);
                const s = /** @type {PlayerStats} */ (map.get(player));
                s.goals += count;
                s.goalsLastAt = gameIndex;
                s.mvpScore += count;
                s.mvpScoreLastAt = gameIndex;
            }
        }

        const offActions = match[`${side}OffensiveActions`];
        if (offActions) {
            for (const [player, count] of Object.entries(offActions)) {
                if (typeof count !== 'number' || count <= 0) continue;
                ensurePlayer(map, player, teamName);
                const s = /** @type {PlayerStats} */ (map.get(player));
                s.offensiveActions += count;
                s.offensiveActionsLastAt = gameIndex;
                s.mvpScore += count;
                s.mvpScoreLastAt = gameIndex;
            }
        }

        const defActions = match[`${side}DefensiveActions`];
        if (defActions) {
            for (const [player, count] of Object.entries(defActions)) {
                if (typeof count !== 'number' || count <= 0) continue;
                ensurePlayer(map, player, teamName);
                const s = /** @type {PlayerStats} */ (map.get(player));
                s.defensiveActions += count;
                s.defensiveActionsLastAt = gameIndex;
                s.mvpScore += count;
                s.mvpScoreLastAt = gameIndex;
            }
        }

        const saveActs = match[`${side}SaveActions`];
        if (saveActs) {
            for (const [player, count] of Object.entries(saveActs)) {
                if (typeof count !== 'number' || count <= 0) continue;
                ensurePlayer(map, player, teamName);
                const s = /** @type {PlayerStats} */ (map.get(player));
                s.saveActions += count;
                s.saveActionsLastAt = gameIndex;
                s.mvpScore += count;
                s.mvpScoreLastAt = gameIndex;
            }
        }
    }

    let allStats = $derived.by(() => {
        /** @type {Map<string, PlayerStats>} */
        const map = new Map();
        let gameIndex = 0;

        if (includeLeague && Array.isArray(leagueGames)) {
            for (const round of leagueGames) {
                if (!Array.isArray(round)) continue;
                for (const match of round) {
                    if (!match || match.bye) {
                        gameIndex++;
                        continue;
                    }
                    processSide(map, match, 'home', gameIndex);
                    processSide(map, match, 'away', gameIndex);
                    gameIndex++;
                }
            }
        }

        if (includeCup && Array.isArray(knockoutGames)) {
            for (const match of knockoutGames) {
                if (!match || match.bye) {
                    gameIndex++;
                    continue;
                }
                processSide(map, match, 'home', gameIndex);
                processSide(map, match, 'away', gameIndex);
                gameIndex++;
            }
        }

        return map;
    });

    /**
     * @param {(s: PlayerStats) => number} getter
     * @param {(s: PlayerStats) => number} reachedAtGetter
     * @returns {PlayerStats[]}
     */
    function topPlayers(getter, reachedAtGetter) {
        return Array.from(allStats.values())
            .filter((s) => getter(s) > 0)
            .sort((a, b) => {
                const diff = getter(b) - getter(a);
                if (diff !== 0) return diff;
                return reachedAtGetter(a) - reachedAtGetter(b);
            })
            .slice(0, 3);
    }

    let includeLeague = $state(true);
    let includeCup = $state(true);

    let hasLeagueGames = $derived(
        Array.isArray(leagueGames) &&
            leagueGames.some((r) => Array.isArray(r) && r.some((m) => m && !m.bye))
    );
    let hasKnockoutGames = $derived(
        Array.isArray(knockoutGames) && knockoutGames.some((m) => m && !m.bye)
    );

    let hasRawStats = $derived.by(() => {
        const statKeys = [
            'homeScorers',
            'awayScorers',
            'homeOffensiveActions',
            'awayOffensiveActions',
            'homeDefensiveActions',
            'awayDefensiveActions',
            'homeSaveActions',
            'awaySaveActions'
        ];
        if (Array.isArray(leagueGames)) {
            for (const round of leagueGames) {
                if (!Array.isArray(round)) continue;
                for (const match of round) {
                    if (!match || match.bye) continue;
                    if (statKeys.some((k) => match[k])) return true;
                }
            }
        }
        if (Array.isArray(knockoutGames)) {
            for (const match of knockoutGames) {
                if (!match || match.bye) continue;
                if (statKeys.some((k) => match[k])) return true;
            }
        }
        return false;
    });

    /** @type {Record<string, boolean>} */
    let expanded = $state({});

    let awards = $derived([
        {
            label: 'MVP',
            players: topPlayers(
                (s) => s.mvpScore,
                (s) => s.mvpScoreLastAt
            ),
            icon: StarSolid,
            stat: (/** @type {PlayerStats} */ s) => s.mvpScore,
            statLabel: 'total contributions'
        },
        {
            label: 'Golden Boot',
            players: topPlayers(
                (s) => s.goals,
                (s) => s.goalsLastAt
            ),
            icon: SoccerBootIcon,
            stat: (/** @type {PlayerStats} */ s) => s.goals,
            statLabel: 'goals'
        },
        {
            label: 'Playmaker',
            players: topPlayers(
                (s) => s.offensiveActions,
                (s) => s.offensiveActionsLastAt
            ),
            icon: BullseyeIcon,
            stat: (/** @type {PlayerStats} */ s) => s.offensiveActions,
            statLabel: 'attack contributions'
        },
        {
            label: 'Brick Wall',
            players: topPlayers(
                (s) => s.defensiveActions,
                (s) => s.defensiveActionsLastAt
            ),
            icon: ShieldIcon,
            stat: (/** @type {PlayerStats} */ s) => s.defensiveActions,
            statLabel: 'defence contributions'
        },
        {
            label: 'Golden Glove',
            players: topPlayers(
                (s) => s.saveActions,
                (s) => s.saveActionsLastAt
            ),
            icon: GloveIcon,
            stat: (/** @type {PlayerStats} */ s) => s.saveActions,
            statLabel: 'saves'
        }
    ]);

    /**
     * @param {string | null | undefined} teamName
     * @returns {string}
     */
    function getTeamColorClass(teamName) {
        if (!teamName) return '';
        const firstWord = /** @type {TeamColour} */ (teamName.split(' ')[0].toLowerCase());
        const colour = teamColours.includes(firstWord) ? firstWord : 'blue';
        return /** @type {any} */ (teamStyles)[colour]?.header ?? teamStyles.blue.header;
    }

    /**
     * @param {string | null | undefined} teamName
     * @returns {TeamColour}
     */
    function getTeamColor(teamName) {
        if (!teamName) return 'blue';
        const firstWord = /** @type {TeamColour} */ (teamName.split(' ')[0].toLowerCase());
        return teamColours.includes(firstWord) ? firstWord : 'blue';
    }

    /**
     * @param {string} playerName
     * @returns {string | null}
     */
    function getAvatarUrl(playerName) {
        for (const teamPlayers of Object.values(teams)) {
            if (!Array.isArray(teamPlayers)) continue;
            const player = teamPlayers.find((p) => p?.name === playerName);
            if (player?.avatar) return `/api/rankings/${encodeURIComponent(playerName)}/avatar`;
        }
        return null;
    }
</script>

<PlayerModal
    bind:playerName={selectedPlayer}
    bind:open={showPlayerModal}
    {date}
    onclose={handlePlayerModalClose} />

{#if hasRawStats}
    <div class="glass mb-2 w-full rounded-lg border border-gray-200 p-2 pt-1 dark:border-gray-700">
        <h3 class="mb-1 text-center text-base font-medium">Stars of the Day</h3>
        {#if hasLeagueGames || hasKnockoutGames}
            <div
                class="mb-2 flex justify-around gap-4 border-t border-t-gray-200 pt-2 dark:border-t-gray-700">
                {#if hasLeagueGames}
                    <Toggle
                        size="small"
                        class="text-sm font-normal"
                        bind:checked={includeLeague}>
                        League
                    </Toggle>
                {/if}
                {#if hasKnockoutGames}
                    <Toggle
                        size="small"
                        class="text-sm font-normal"
                        bind:checked={includeCup}>
                        Cup
                    </Toggle>
                {/if}
            </div>
        {/if}
        <!-- One shared grid across all awards so every player row uses the same column widths -->
        <div
            class="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 border-t border-t-gray-200 dark:border-t-gray-700">
            {#each awards as award, i (i)}
                {const AwardIcon = $derived(award.icon)}
                {const winner = $derived(award.players[0])}
                {const runner = $derived(award.players.slice(1))}
                {#if winner}
                    <!-- Divider -->
                    {#if i > 0}
                        <div class="col-span-3 border-t border-gray-100 dark:border-gray-700"></div>
                    {/if}

                    <!-- Title row -->
                    <button
                        class="col-span-3 my-1.5 flex items-center gap-1.5 text-sm font-semibold dark:text-white {runner.length >
                        0
                            ? 'cursor-pointer select-none'
                            : ''}"
                        onclick={() =>
                            runner.length > 0 && (expanded[award.label] = !expanded[award.label])}>
                        <span class="text-yellow-400"><AwardIcon class="h-5 w-5" /></span>
                        {award.label}
                        {#if runner.length > 0}
                            <ChevronRightOutline
                                class="ml-auto h-5 w-5 text-gray-400 transition-transform duration-200 dark:text-gray-500 {expanded[
                                    award.label
                                ]
                                    ? 'rotate-90'
                                    : ''}" />
                        {/if}
                    </button>

                    <!-- Winner row -->
                    <div>
                        <Avatar
                            avatarUrl={getAvatarUrl(winner.playerName)}
                            color={getTeamColor(winner.teamName)}
                            size="sm" />
                    </div>
                    <button
                        type="button"
                        onclick={() => openPlayerModal(winner.playerName)}
                        class="{getTeamColorClass(
                            winner.teamName
                        )} mb-2 w-full cursor-pointer self-center overflow-hidden rounded-sm px-2 py-0.5 text-left text-sm font-medium text-nowrap text-ellipsis shadow transition-opacity hover:opacity-80">
                        {winner.playerName}
                    </button>
                    <span class="mb-2 self-center text-sm text-nowrap dark:text-white">
                        <span class="font-bold">{award.stat(winner)}</span>
                        <span class="font-normal text-gray-500 dark:text-gray-400">
                            {award.statLabel}
                        </span>
                    </span>

                    <!-- Runners-up: col-span-3 subgrid slide wrapper -->
                    {#if runner.length > 0 && expanded[award.label]}
                        <div
                            class="col-span-3 grid grid-cols-subgrid items-center gap-x-2"
                            transition:slide={{ duration: 200 }}>
                            {#each runner as player, i (i)}
                                <div>
                                    <Avatar
                                        avatarUrl={getAvatarUrl(player.playerName)}
                                        color={getTeamColor(player.teamName)}
                                        size="sm" />
                                </div>
                                <button
                                    type="button"
                                    onclick={() => openPlayerModal(player.playerName)}
                                    class="{getTeamColorClass(
                                        player.teamName
                                    )} mb-1 w-full cursor-pointer self-center overflow-hidden rounded-sm px-2 py-0.5 text-left text-sm font-medium text-nowrap text-ellipsis shadow transition-opacity hover:opacity-80">
                                    {player.playerName}
                                </button>
                                <span class="mb-1 self-center text-sm text-nowrap dark:text-white">
                                    <span class="font-bold">{award.stat(player)}</span>
                                    <span class="font-normal text-gray-500 dark:text-gray-400">
                                        {award.statLabel}
                                    </span>
                                </span>
                            {/each}
                        </div>
                    {/if}
                {/if}
            {/each}
        </div>
    </div>
{/if}
