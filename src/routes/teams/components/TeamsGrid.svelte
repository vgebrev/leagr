<script>
    import TeamTable from './TeamTable.svelte';

    /**
     * The drawable colour a team name starts with.
     * @param {string} teamName
     * @returns {TeamColour}
     */
    const colourOf = (teamName) => /** @type {TeamColour} */ (teamName.split(' ')[0].toLowerCase());

    let {
        teams,
        waitingList,
        unassignedPlayers,
        canModifyList,
        onremove,
        onassign,
        onAutoAssign,
        onrename,
        onPlayerClick,
        onTeamClick,
        showPlayerRankings = false,
        date = null,
        capture = false
    } = $props();

    // Combine all assignable players for dropdown selection
    const assignablePlayers = $derived([...unassignedPlayers, ...waitingList]);
</script>

<!-- data-capture-clip: the teams screenshot is cropped to this grid (see #lib/client/capture.js) -->
<div
    class="grid grid-cols-2 gap-2"
    data-capture-clip={capture ? '' : undefined}>
    {#each Object.entries(teams) as [teamName, team], i (i)}
        <TeamTable
            {team}
            {teamName}
            color={colourOf(teamName)}
            {canModifyList}
            allTeams={teams}
            {onassign}
            {onAutoAssign}
            {onremove}
            {onrename}
            {onPlayerClick}
            {onTeamClick}
            {assignablePlayers}
            {showPlayerRankings}
            {date} />
    {/each}
    {#if (unassignedPlayers?.length > 0 || waitingList?.length > 0) && Object.entries(teams).length > 0}
        <div class="flex flex-col gap-2">
            {#if unassignedPlayers?.length > 0}
                <TeamTable
                    team={unassignedPlayers}
                    color="gray"
                    teamName="Unassigned Players"
                    {canModifyList}
                    allTeams={teams}
                    {onassign}
                    {onAutoAssign}
                    {onremove}
                    {onrename}
                    {onPlayerClick}
                    {showPlayerRankings}
                    {date} />
            {/if}
            {#if waitingList?.length > 0}
                <TeamTable
                    team={waitingList}
                    color="gray"
                    teamName="Waiting List"
                    {canModifyList}
                    allTeams={teams}
                    {onassign}
                    {onAutoAssign}
                    {onremove}
                    {onrename}
                    {onPlayerClick}
                    {showPlayerRankings}
                    {date} />
            {/if}
        </div>
    {/if}
</div>
