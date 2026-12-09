<script>
    import SlideCard from './SlideCard.svelte';
    import AnimatedIn from './AnimatedIn.svelte';

    /** @type {{ data: YearRecapOverview | null, initialDelay?: number, duration?: number }} */
    let { data, initialDelay = 400, duration = 400 } = $props();

    const stagger = 200;

    const headline = $derived([
        { label: 'Sessions', value: data?.totalSessions || 0 },
        { label: 'Matches', value: data?.totalMatches || 0 },
        { label: 'Players', value: data?.totalPlayers || 0 },
        { label: 'Goals', value: data?.totalGoals || 0 }
    ]);

    // Action stats only exist once tracking started - hide any the year never recorded
    const actions = $derived(
        [
            { label: 'Saves', short: 'Saves', value: data?.totalSaves || 0 },
            { label: 'Attack Actions', short: 'Att Actions', value: data?.totalAttackActions || 0 },
            {
                label: 'Defence Actions',
                short: 'Def Actions',
                value: data?.totalDefenseActions || 0
            }
        ].filter((stat) => stat.value > 0)
    );
</script>

<SlideCard
    icon="📊"
    heading="Year by Numbers"
    description={`${data?.firstSession} to ${data?.lastSession}`}>
    <div class="flex flex-col items-center justify-center gap-3 md:gap-4">
        <div class="grid grid-cols-2 gap-3 md:gap-4">
            {#each headline as stat, index (stat.label)}
                <AnimatedIn
                    delay={initialDelay + index * stagger}
                    type="scale"
                    {duration}>
                    <div
                        class="glass rounded-lg border border-gray-200 bg-gray-700 p-4 text-center md:p-6 dark:border-gray-700 dark:bg-gray-700">
                        <div
                            class="text-primary-600 dark:text-primary-500 mb-1 text-3xl font-bold md:mb-2 md:text-5xl">
                            {stat.value}
                        </div>
                        <div
                            class="text-sm font-medium text-gray-700 md:text-base dark:text-gray-300">
                            {stat.label}
                        </div>
                    </div>
                </AnimatedIn>
            {/each}
        </div>

        {#if actions.length > 0}
            <div
                class="grid gap-2 md:gap-3"
                style:grid-template-columns={`repeat(${actions.length}, minmax(0, 1fr))`}>
                {#each actions as stat, index (stat.label)}
                    <AnimatedIn
                        delay={initialDelay + (headline.length + index) * stagger}
                        type="scale"
                        {duration}>
                        <div
                            class="glass rounded-lg border border-gray-200 bg-gray-700 px-3 py-2 text-center md:p-4 dark:border-gray-700 dark:bg-gray-700">
                            <div
                                class="text-primary-600 dark:text-primary-500 text-xl font-bold md:text-3xl">
                                {stat.value}
                            </div>
                            <div
                                class="text-xs font-medium whitespace-nowrap text-gray-700 md:text-sm dark:text-gray-300">
                                <span class="md:hidden">{stat.short}</span>
                                <span class="hidden md:inline">{stat.label}</span>
                            </div>
                        </div>
                    </AnimatedIn>
                {/each}
            </div>
        {/if}
    </div>
</SlideCard>
