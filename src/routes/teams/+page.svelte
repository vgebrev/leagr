<script>
    import { onMount } from 'svelte';
    import { pushState } from '$app/navigation';
    import { page } from '$app/state';
    import { Button, Toggle } from 'flowbite-svelte';
    import { UsersGroupOutline } from 'flowbite-svelte-icons';
    import { teamsService } from '#lib/client/services/teams.svelte.js';
    import { playersService } from '#lib/client/services/players.svelte.js';
    import { getLeagueId } from '#lib/client/services/api-client.svelte.js';
    import { getStoredAdminCode } from '#lib/client/services/auth.js';
    import PlayerSummary from './components/PlayerSummary.svelte';
    import TeamGeneration from './components/TeamGeneration.svelte';
    import TeamsGrid from './components/TeamsGrid.svelte';
    import DrawReplay from './components/DrawReplay.svelte';
    import PlayerModal from '#components/PlayerModal.svelte';
    import TeamModal from '#components/TeamModal.svelte';
    import {
        getCaptureMode,
        setCaptureState,
        finishCaptureAfter,
        FINAL_TEAMS_HOLD_MS,
        teamLogoUrls,
        preloadImages,
        CAPTURE_START_EVENT
    } from '#lib/client/capture.js';

    let { data } = $props();
    const date = $derived(data.date);
    let showPlayerModal = $state(false);
    let selectedPlayer = $state(/** @type {string | null} */ (null));
    let showTeamModal = $state(false);
    let selectedTeam = $state(/** @type {string | null} */ (null));

    $effect(() => {
        const state = page.state.teamModal;
        showTeamModal = !!state;
        if (state?.teamName) selectedTeam = state.teamName;
    });

    $effect(() => {
        const state = page.state.playerModal;
        showPlayerModal = !!state;
        if (state?.playerName) selectedPlayer = state.playerName;
    });

    /** @param {string} player */
    function handlePlayerClick(player) {
        pushState('', { playerModal: { playerName: player } });
    }

    function handlePlayerModalClose() {
        if (page.state.playerModal) history.back();
    }

    /** @param {string} teamName */
    function handleTeamClick(teamName) {
        pushState('', { teamModal: { teamName } });
    }

    function handleTeamModalClose() {
        if (page.state.teamModal) history.back();
    }

    /**
     * @param {string} oldName
     * @param {string} newName
     */
    async function handleRename(oldName, newName) {
        await playersService.renamePlayer(oldName, newName);
        // Reload teams data to show updated name
        await teamsService.loadTeams(date);
    }

    // Use the Teams service for all team-related data and operations
    let teams = $derived(teamsService.teams);
    let teamConfig = $derived(teamsService.teamConfig);
    let drawHistory = $derived(teamsService.drawHistory);

    // Use enhanced player data with ELO when available, fallback to legacy format
    let waitingList = $derived(
        teamsService.waitingListWithElo.length > 0
            ? teamsService.waitingListWithElo
            : playersService.waitingList
    );
    let unassignedPlayers = $derived(
        teamsService.unassignedPlayersWithElo.length > 0
            ? teamsService.unassignedPlayersWithElo
            : teamsService.unassignedPlayers
    );
    let canModifyList = $derived(playersService.canModifyList);

    const leagueId = $derived(getLeagueId());
    const isAdmin = $derived(Boolean(getStoredAdminCode(leagueId)));

    // Candidates available for bulk auto-assign (unassigned + waiting list)
    let hasAssignableCandidates = $derived(
        (unassignedPlayers?.length || 0) + (waitingList?.length || 0) > 0
    );
    let canAutoAssignAll = $derived(
        isAdmin &&
            !teamsService.isLocked() &&
            Object.keys(teams).length > 0 &&
            hasAssignableCandidates
    );

    // Get summary data
    let playerSummary = $derived(teamsService.playerSummary);

    /**
     * Generate teams based on the current configuration and player data.
     * @param {Object} options
     */
    async function generateTeams(options) {
        await teamsService.generateTeams(options);
    }

    let showReplay = $state(false);
    let replayData = $state(/** @type {DrawHistoryData | null} */ (null));
    let showPlayerRankings = $state(false);

    /** @param {DrawHistoryData} history */
    function handleReplay(history) {
        replayData = history;
        showReplay = true;
    }

    // Capture mode: opened by the capture service to record the replay or screenshot the teams
    const captureMode = getCaptureMode(page.url);
    /** @type {{play: () => void} | undefined} */
    let replay = $state();

    onMount(async () => {
        await teamsService.loadTeams(date);
        if (captureMode) await prepareCapture();
    });

    async function prepareCapture() {
        const teamNames = Object.keys(teamsService.teams);
        const history = teamsService.drawHistory;
        if (teamNames.length === 0 || (captureMode === 'replay' && !history)) {
            setCaptureState('unavailable');
            return;
        }

        await preloadImages(teamLogoUrls(teamNames, date));
        await document.fonts.ready;

        if (captureMode === 'replay' && history) {
            window.addEventListener(CAPTURE_START_EVENT, () => replay?.play(), { once: true });
            handleReplay(history);
            // Let the modal's open transition finish so the first recorded frame is settled
            await new Promise((resolve) => setTimeout(resolve, 600));
        }
        setCaptureState('ready');
    }
</script>

<div class="flex flex-col gap-2">
    <PlayerSummary {playerSummary} />
    <TeamGeneration
        {teamConfig}
        {playerSummary}
        {drawHistory}
        date={teamsService.currentDate}
        canGenerateTeams={teamsService.canGenerateTeams}
        hasExistingTeams={teamsService.hasExistingTeams}
        ongenerate={generateTeams}
        onreplay={handleReplay} />

    {#if Object.keys(teams).length > 0}
        <div class="mb-2 flex items-center gap-2">
            <Toggle
                bind:checked={showPlayerRankings}
                size="small">
                Show ELO
            </Toggle>
            {#if canAutoAssignAll}
                <Button
                    size="xs"
                    color="alternative"
                    class="ms-auto"
                    onclick={() => teamsService.autoAssignAll()}>
                    <UsersGroupOutline class="me-2 h-4 w-4" />
                    Auto-Assign All
                </Button>
            {/if}
        </div>
    {/if}

    <TeamsGrid
        capture={captureMode === 'teams'}
        {teams}
        {waitingList}
        {unassignedPlayers}
        {canModifyList}
        {showPlayerRankings}
        {date}
        onremove={teamsService.removePlayer.bind(teamsService)}
        onassign={teamsService.assignPlayerToTeam.bind(teamsService)}
        onAutoAssign={teamsService.autoAssignPlayer.bind(teamsService)}
        onrename={handleRename}
        onPlayerClick={handlePlayerClick}
        onTeamClick={handleTeamClick} />

    {#if replayData}
        <DrawReplay
            bind:this={replay}
            drawHistory={replayData}
            {date}
            capture={captureMode === 'replay'}
            onfinish={captureMode === 'replay'
                ? () => finishCaptureAfter(FINAL_TEAMS_HOLD_MS)
                : undefined}
            bind:open={showReplay} />
    {/if}
</div>

<PlayerModal
    bind:playerName={selectedPlayer}
    bind:open={showPlayerModal}
    {date}
    onclose={handlePlayerModalClose} />

<TeamModal
    bind:teamName={selectedTeam}
    {date}
    bind:open={showTeamModal}
    onclose={handleTeamModalClose} />
