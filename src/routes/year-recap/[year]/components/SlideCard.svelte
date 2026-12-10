<script>
    /**
     * `icon` is an emoji; `glyph` renders an icon component in its place, for awards
     * that already have an identity glyph elsewhere in the app.
     * @type {{ children: import('svelte').Snippet, icon?: string, glyph?: import('svelte').Snippet, heading: string, description: string }}
     */
    let { children, icon = '', glyph, heading, description } = $props();
</script>

<div
    class="flex h-full w-full flex-col overflow-hidden rounded-lg border border-gray-200 dark:border-gray-700">
    <!-- Header section - fixed at top -->
    <div class="shrink-0 px-4 py-2 text-center md:px-6 md:py-8">
        <div class="mb-2 flex justify-center text-3xl md:mb-4 md:text-6xl">
            {#if glyph}{@render glyph()}{:else}{icon}{/if}
        </div>
        <h2 class="mb-1 text-2xl font-bold text-gray-900 md:mb-2 md:text-4xl dark:text-white">
            {heading}
        </h2>
        <p class="text-sm text-gray-600 md:text-base dark:text-gray-400">{description}</p>
    </div>

    <!-- Content section - scrollable; bottom padding lets the last item clear the dots and controls -->
    <div class="min-h-0 flex-1 overflow-y-auto px-3 pb-14 md:pb-20">
        {@render children()}
    </div>
</div>
