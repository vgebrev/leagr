<script>
    import SlideCard from './SlideCard.svelte';
    import AnimatedIn from './AnimatedIn.svelte';
    import Avatar from '#components/avatars/Avatar.svelte';

    /** @type {{ data: YearRecapPlayersFavourite | null, initialDelay?: number, duration?: number }} */
    let { data, initialDelay = 400, duration = 400 } = $props();

    const medals = ['🥇', '🥈', '🥉'];
    const itemStagger = 200; // Delay increment per medal

    // Players sharing a place share one card: group the podium by place (it arrives sorted)
    const podium = $derived.by(() => {
        /** @type {Array<{ place: number, votes: number, players: YearRecapPlayerVotesEntry[] }>} */
        const groups = [];
        for (const player of data?.topThree ?? []) {
            const last = groups.at(-1);
            if (last && last.place === player.place) last.players.push(player);
            else groups.push({ place: player.place, votes: player.votes, players: [player] });
        }
        return groups;
    });

    const jointWinners = $derived(podium[0]?.players.length > 1);

    /** "Dan & Veli", "A, B & C" @param {YearRecapPlayerVotesEntry[]} players */
    function joinNames(players) {
        const names = players.map((player) => player.name);
        return names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names.at(-1)}` : names[0];
    }
</script>

<SlideCard
    icon="❤️"
    heading="Players' Player of the Year"
    description={jointWinners ? 'Joint Winners, Voted by the Players' : 'Voted by the Players'}>
    <div class="mt-4 space-y-3">
        {#if data && data.topThree && data.topThree.length > 0}
            {#each podium as group, index (group.place)}
                <AnimatedIn
                    delay={initialDelay + index * itemStagger}
                    type="scale"
                    {duration}>
                    <div
                        class="glass flex items-center justify-between rounded-lg border border-gray-200 px-2 py-3 md:py-4 dark:border-gray-700">
                        <div class="flex min-w-0 items-center gap-2 md:gap-3">
                            <span class="text-2xl md:text-3xl">{medals[group.place - 1]}</span>
                            <!-- Shared places overlap their avatars -->
                            <div class="mr-1 flex shrink-0 -space-x-3 leading-[0] md:mr-2">
                                {#each group.players as player (player.name)}
                                    <div class="[&>div]:block">
                                        <Avatar
                                            avatarUrl={player.avatarUrl}
                                            size="md" />
                                    </div>
                                {/each}
                            </div>
                            <div
                                class="min-w-0 text-left text-base font-bold text-gray-900 md:text-xl dark:text-white">
                                {joinNames(group.players)}
                            </div>
                        </div>
                        <div class="shrink-0 pl-2 text-right">
                            <div
                                class="text-primary-600 dark:text-primary-500 text-2xl font-bold md:text-3xl">
                                {group.votes}
                            </div>
                            <div class="text-xs text-gray-600 md:text-sm dark:text-gray-400">
                                {group.votes === 1 ? 'Vote' : 'Votes'}{group.players.length > 1
                                    ? ' each'
                                    : ''}
                            </div>
                        </div>
                    </div>
                </AnimatedIn>
            {/each}

            {#if data.otherNominations && data.otherNominations.length > 0}
                <AnimatedIn
                    delay={initialDelay + podium.length * itemStagger}
                    type="fade"
                    {duration}>
                    <div
                        class="mt-4 rounded-lg border border-gray-200 bg-gray-50/50 px-3 py-2 dark:border-gray-700 dark:bg-gray-800/30">
                        <div class="mb-1 text-xs font-semibold text-gray-600 dark:text-gray-400">
                            Other Nominations:
                        </div>
                        <div class="text-xs text-gray-600 dark:text-gray-400">
                            {data.otherNominations.map((p) => `${p.name} (${p.votes})`).join(', ')}
                        </div>
                    </div>
                </AnimatedIn>
            {/if}
        {:else}
            <div class="py-8 text-gray-500 dark:text-gray-400">No voting data available</div>
        {/if}
    </div>
</SlideCard>
