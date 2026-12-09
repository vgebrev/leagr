<script>
    import SlideCard from './SlideCard.svelte';
    import AnimatedIn from './AnimatedIn.svelte';
    import Avatar from '#components/avatars/Avatar.svelte';
    import StarAwardIcon from '#components/StarAwardIcon.svelte';
    import { STAR_AWARD_LABELS } from '#lib/shared/starAwards.js';

    /** @type {{ data: YearRecapStarAward, initialDelay?: number, duration?: number }} */
    let { data, initialDelay = 400, duration = 400 } = $props();

    /** Slide subtitle and the label of the season total each card leads with. */
    /** @type {Record<BallerAwardType, { description: string, statLabel: string }>} */
    const COPY = {
        goldenGlove: { description: 'Most Saves', statLabel: 'Saves' },
        playmaker: { description: 'Most Attack Contributions', statLabel: 'Contributions' },
        brickWall: { description: 'Most Defence Contributions', statLabel: 'Contributions' },
        goldenBoot: { description: 'Most Goals', statLabel: 'Goals' },
        mvp: { description: 'Most Total Contributions', statLabel: 'Contributions' }
    };

    const medals = ['🥇', '🥈', '🥉'];
    const itemStagger = 200; // Delay increment per medal
    const copy = $derived(COPY[data.type]);
</script>

<SlideCard
    heading={STAR_AWARD_LABELS[data.type]}
    description={copy.description}>
    {#snippet glyph()}
        <StarAwardIcon
            award={data.type}
            class="h-8 w-8 text-yellow-400 md:h-16 md:w-16" />
    {/snippet}
    <div class="mt-4 space-y-3">
        {#each data.top as player, index (player.name)}
            <AnimatedIn
                delay={initialDelay + index * itemStagger}
                type="scale"
                {duration}>
                <div
                    class="glass flex items-center justify-between rounded-lg border border-gray-200 px-2 py-3 md:py-4 dark:border-gray-700">
                    <div class="flex items-center gap-2 md:gap-3">
                        <span class="text-2xl md:text-3xl">{medals[index]}</span>
                        <div class="mr-1 shrink-0 leading-[0] md:mr-2 [&>div]:block">
                            <Avatar
                                avatarUrl={player.avatarUrl}
                                size="md" />
                        </div>
                        <div class="text-left">
                            <div
                                class="text-base font-bold text-gray-900 md:text-xl dark:text-white">
                                {player.name}
                            </div>
                            <div
                                class="flex items-center gap-1 text-xs text-gray-500 md:text-sm dark:text-gray-400">
                                <StarAwardIcon
                                    award={data.type}
                                    class="h-3 w-3 shrink-0 text-yellow-400 md:h-4 md:w-4" />
                                {player.awards}
                                {player.awards === 1 ? 'award' : 'awards'}
                                {#if player.longestStreak > 1}
                                    • {player.longestStreak} in a row
                                {/if}
                            </div>
                        </div>
                    </div>
                    <div class="text-right">
                        <div
                            class="text-primary-600 dark:text-primary-500 text-2xl font-bold md:text-3xl">
                            {player.total}
                        </div>
                        <div class="text-xs text-gray-600 md:text-sm dark:text-gray-400">
                            {copy.statLabel}
                        </div>
                    </div>
                </div>
            </AnimatedIn>
        {/each}
    </div>
</SlideCard>
