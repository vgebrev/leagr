<script>
    import { isLoading, withLoading } from '#lib/client/stores/loading.js';
    import { api } from '#lib/client/services/api-client.svelte.js';
    import { Dropdown, DropdownItem, Button } from 'flowbite-svelte';
    import {
        ChevronDownOutline,
        ChevronLeftOutline,
        ChevronRightOutline,
        VolumeMuteSolid,
        VolumeUpSolid,
        PlaySolid,
        PauseSolid
    } from 'flowbite-svelte-icons';
    import { goto } from '$app/navigation';
    import { resolve } from '$app/paths';
    import { page } from '$app/state';
    import { getYearOptions } from '#lib/shared/yearConfig.js';
    import { fly, fade } from 'svelte/transition';

    import YearOverview from './components/YearOverview.svelte';
    import IronManAward from './components/IronManAward.svelte';
    import MostImproved from './components/MostImproved.svelte';
    import Bottle from './components/Bottle.svelte';
    import StarAward from './components/StarAward.svelte';
    import KingOfKings from './components/KingOfKings.svelte';
    import PlayersFavourite from './components/PlayersFavourite.svelte';
    import PlayerOfYear from './components/PlayerOfYear.svelte';
    import Underdogs from './components/Underdogs.svelte';
    import Invincibles from './components/Invincibles.svelte';
    import TeamOfYear from './components/TeamOfYear.svelte';
    import DreamTeam from './components/DreamTeam.svelte';
    import TrueColours from './components/TrueColours.svelte';
    import FunFacts from './components/FunFacts.svelte';
    import ThankYou from './components/ThankYou.svelte';
    import ConfettiEffect from '#components/ConfettiEffect.svelte';

    /** @type {{ data: import('./$types').PageData }} */
    let { data } = $props();

    let yearRecap = $state(/** @type {YearRecapData | null} */ (null));
    let yearDropdownOpen = $state(false);
    let currentSlide = $state(0);
    /** @type {number | null} */
    let lastLoadedYear = $state(null);
    let slideDirection = $state(1); // 1 for forward, -1 for backward
    /** @type {HTMLAudioElement | null} */
    let audioElement = $state(null);
    let isMuted = $state(true); // Muted by default
    let isPaused = $state(false); // Auto-progress is playing by default
    // Nothing plays until the start screen is tapped: that tap is the user gesture
    // browsers require before audio may play unmuted
    let hasStarted = $state(false);
    let isInitialized = $state(false);
    /** @type {{ trigger: (colors?: string[]) => void } | null} */
    let confettiEffect = $state(null);

    // Auto-progression timing
    let slideStartTime = $state(0);
    let cumulativeElapsed = $state(0); // Total time slide has been shown (excluding paused time)

    // Touch/swipe tracking
    let touchStartX = $state(0);
    let touchEndX = $state(0);

    // Get selected year from URL parameter
    let selectedYear = $derived(parseInt(data.year, 10));

    // Generate year options from config
    let yearOptions = $derived(getYearOptions());

    /**
     * The slides in order. Star award slides only appear for awards someone took that
     * year (none before action stats were tracked). `confetti` celebrates the slide.
     * @type {Array<{ id: string, star?: YearRecapStarAward, confetti?: boolean }>}
     */
    let slides = $derived(
        yearRecap
            ? [
                  { id: 'overview' },
                  { id: 'ironMan' },
                  { id: 'mostImproved' },
                  { id: 'bottle' },
                  ...yearRecap.starAwards
                      .filter((star) => star.top.length > 0)
                      .map((star) => ({ id: star.type, star })),
                  { id: 'kingOfKings' },
                  { id: 'playersFavourite', confetti: true },
                  { id: 'playerOfYear', confetti: true },
                  { id: 'underdogs' },
                  { id: 'invincibles' },
                  { id: 'teamOfYear', confetti: true },
                  { id: 'dreamTeam' },
                  { id: 'trueColours' },
                  { id: 'funFacts' },
                  { id: 'thankYou' }
              ]
            : []
    );

    // Total number of slides
    let totalSlides = $derived(Math.max(slides.length, 1));

    // The slide on screen
    let slide = $derived(slides[currentSlide]);

    /**
     * Update URL with current slide
     */
    function updateUrl() {
        if (!isInitialized) return; // Don't update during initialization
        if (typeof window === 'undefined') return; // SSR guard

        const url = new URL(window.location.href);
        const newSlide = currentSlide.toString();

        // Only update if value actually changed to prevent loops
        if (url.searchParams.get('slide') === newSlide) {
            return;
        }

        url.searchParams.set('slide', newSlide);

        // Use native replaceState to avoid navigation events
        window.history.replaceState(window.history.state, '', url.toString());
    }

    /**
     * Initialize state from URL params
     */
    function initializeFromUrl() {
        const slideParam = page.url.searchParams.get('slide');

        if (slideParam !== null) {
            const slideIndex = parseInt(slideParam, 10);
            if (!isNaN(slideIndex) && slideIndex >= 0 && slideIndex < totalSlides) {
                currentSlide = slideIndex;
            }
        }

        isInitialized = true;
    }

    /**
     * Load year recap data for the selected year
     */
    async function loadYearRecap() {
        await withLoading(async () => {
            yearRecap = await api.get(`year-recap/${selectedYear}`);
            // Years differ in slide count (star awards) - stay within this one's
            currentSlide = Math.min(currentSlide, totalSlides - 1);
        });
    }

    /**
     * Handle year selection
     */
    /** @param {number} year */
    function handleYearChange(year) {
        // Preserve current slide when changing years
        const slideParam = page.url.searchParams.get('slide');
        const basePath = resolve('/year-recap/[year]', { year: String(year) });
        const pathWithQuery = slideParam ? `${basePath}?slide=${slideParam}` : basePath;

        goto(resolve(/** @type {any} */ (pathWithQuery)));
        yearDropdownOpen = false;
    }

    /**
     * Navigate to previous slide
     */
    function prevSlide() {
        slideDirection = -1;
        currentSlide = currentSlide === 0 ? totalSlides - 1 : currentSlide - 1;
        cumulativeElapsed = 0; // Reset timer on manual navigation
    }

    /**
     * Navigate to next slide
     */
    function nextSlide() {
        slideDirection = 1;
        currentSlide = currentSlide === totalSlides - 1 ? 0 : currentSlide + 1;
        cumulativeElapsed = 0; // Reset timer on manual navigation
    }

    /**
     * Go to specific slide
     */
    /** @param {number} index */
    function goToSlide(index) {
        slideDirection = index > currentSlide ? 1 : -1;
        currentSlide = index;
        cumulativeElapsed = 0; // Reset timer on manual navigation
    }

    /**
     * Toggle audio mute/unmute
     */
    function toggleAudio() {
        if (!audioElement) return;

        if (isMuted) {
            // Unmute and play
            audioElement.muted = false;
            audioElement.play().catch((err) => {
                console.error('Error playing audio:', err);
            });
            isMuted = false;
        } else {
            // Mute
            audioElement.muted = true;
            isMuted = true;
        }
    }

    /**
     * Start the recap from the start screen. Audio must be started inside this click
     * handler - it is the user gesture the browser's autoplay policy is waiting for.
     */
    function startRecap() {
        if (audioElement) {
            audioElement.muted = false;
            audioElement.play().catch((err) => {
                console.error('Error playing audio:', err);
            });
        }
        isMuted = false;
        cumulativeElapsed = 0;
        hasStarted = true;
    }

    /**
     * Toggle pause/play for auto-progression
     */
    function togglePause() {
        if (!isPaused) {
            // About to pause - accumulate elapsed time since last resume/start
            cumulativeElapsed += Date.now() - slideStartTime;
        }
        isPaused = !isPaused;
    }

    /**
     * Handle touch start
     */
    /** @param {TouchEvent} event */
    function handleTouchStart(event) {
        touchStartX = event.touches[0].clientX;
    }

    /**
     * Handle touch end and detect swipe
     */
    /** @param {TouchEvent} event */
    function handleTouchEnd(event) {
        touchEndX = event.changedTouches[0].clientX;
        handleSwipe();
    }

    /**
     * Process swipe gesture
     */
    function handleSwipe() {
        const swipeThreshold = 50; // Minimum distance for a swipe
        const swipeDistance = touchStartX - touchEndX;

        if (Math.abs(swipeDistance) > swipeThreshold) {
            if (swipeDistance > 0) {
                // Swiped left - go to next slide
                nextSlide();
            } else {
                // Swiped right - go to previous slide
                prevSlide();
            }
        }
    }

    // Initialize from URL params on mount
    $effect(() => {
        if (yearRecap && !isInitialized) {
            initializeFromUrl();
        }
    });

    // Update URL when slide changes
    $effect(() => {
        // Track dependency
        currentSlide;

        updateUrl();
    });

    // Load data when component mounts or year changes
    $effect(() => {
        if (selectedYear && selectedYear !== lastLoadedYear) {
            lastLoadedYear = selectedYear;
            isInitialized = false; // Reset initialization for new year
            loadYearRecap();
        }
    });

    // A year switch loads a new track - keep playing once the recap has been started
    // (the start tap's activation still allows it)
    $effect(() => {
        if (audioElement && yearRecap && hasStarted) {
            audioElement.play().catch((err) => {
                console.error('Error playing audio:', err);
            });
        }
    });

    // Auto-slide every 10 seconds (resets on manual navigation, disabled when paused)
    $effect(() => {
        if (!yearRecap || !hasStarted || isPaused) return;

        // Track currentSlide to reset interval on any slide change
        currentSlide;

        const slideDuration = 10000; // 10 seconds
        /** @type {ReturnType<typeof setInterval> | null} */
        let intervalId = null;

        // Calculate remaining time based on cumulative elapsed time
        const remainingTime = Math.max(0, slideDuration - cumulativeElapsed);

        // Start tracking from now (for calculating elapsed time if paused again)
        slideStartTime = Date.now();

        // Use remaining time for first timeout (or full duration if starting fresh)
        const initialTimeout = setTimeout(() => {
            nextSlide();

            // After first slide, use regular interval
            intervalId = setInterval(() => {
                nextSlide();
            }, slideDuration);
        }, remainingTime);

        return () => {
            clearTimeout(initialTimeout);
            if (intervalId) clearInterval(intervalId);
        };
    });

    // Trigger confetti on PlayersFavourite, PlayerOfYear and TeamOfYear slides
    $effect(() => {
        if (!yearRecap || !hasStarted || !confettiEffect) return;

        if (slide?.confetti) {
            // Delay confetti to allow slide transition to complete
            setTimeout(() => {
                confettiEffect?.trigger(['#efb100', '#fff085']);
            }, 600);
        }
    });
</script>

<!-- Use min-h to ensure full viewport coverage minus navbars and padding -->
<div class="flex min-h-[calc(100dvh-9rem)] flex-col">
    <!-- Header with Year Selector -->
    <div class="mb-2 flex shrink-0 items-start justify-between">
        <div>
            <h5 class="text-lg font-bold">Year Recap</h5>
            <p class="text-sm text-gray-400">
                Highlights and statistics from {selectedYear}
            </p>
        </div>

        <!-- Year Selector -->
        <div class="flex items-center gap-1">
            <span class="text-xs">Year</span>
            <Button
                color="light"
                size="xs"
                class="flex items-center gap-1">
                {yearOptions.find((opt) => opt.value === selectedYear)?.name || selectedYear}
                <ChevronDownOutline class="h-4 w-4" />
            </Button>
            <Dropdown
                simple
                class="w-20 border border-gray-200 dark:border-gray-700 dark:bg-gray-800"
                bind:isOpen={yearDropdownOpen}>
                {#each yearOptions as option, i (i)}
                    <DropdownItem
                        onclick={() => handleYearChange(option.value)}
                        class={`w-full py-1 text-sm dark:bg-gray-800 dark:hover:bg-gray-700 ${
                            selectedYear === option.value
                                ? 'text-primary-600 w-full bg-gray-100 dark:bg-gray-700'
                                : ''
                        }`}>
                        {option.name}
                    </DropdownItem>
                {/each}
            </Dropdown>
        </div>
    </div>

    {#if $isLoading}
        <div class="flex flex-1 items-center justify-center">
            <div class="text-gray-500 dark:text-gray-400">Loading...</div>
        </div>
    {:else if yearRecap && !hasStarted}
        <!-- Start screen: the tap starts the music along with the slides -->
        <button
            onclick={startRecap}
            class="glass-weak group relative flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-gray-200 dark:border-gray-700"
            aria-label="Play the {selectedYear} recap">
            <div
                class="bg-primary-400/20 dark:bg-primary-600/20 pointer-events-none absolute top-1/4 left-1/2 h-48 w-48 -translate-x-1/2 rounded-full blur-3xl md:h-64 md:w-64">
            </div>
            <div class="text-5xl font-bold text-gray-900 md:text-7xl dark:text-white">
                {selectedYear}
            </div>
            <div class="text-lg text-gray-600 md:text-xl dark:text-gray-300">
                The Year in Review
            </div>
            <div
                class="bg-primary-600 dark:bg-primary-500 mt-4 rounded-full p-5 shadow-lg transition-transform group-hover:scale-110 md:p-6">
                <PlaySolid class="h-10 w-10 text-white md:h-12 md:w-12" />
            </div>
            <div class="flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400">
                <VolumeUpSolid class="h-4 w-4" />
                Tap to play, sound on
            </div>
        </button>
    {:else if yearRecap}
        <!-- Carousel Container with relative positioning for absolute children -->
        <div
            class="relative flex min-h-0 flex-1 flex-col"
            role="group"
            aria-roledescription="carousel"
            aria-label="Year in review slides"
            ontouchstart={handleTouchStart}
            ontouchend={handleTouchEnd}>
            <!-- Slides Container with absolute positioning for smooth transitions -->
            <div class="relative z-10 flex-1">
                {#key currentSlide}
                    <!-- Background decorative elements - fade during transitions to counter brightening -->
                    <div
                        class="bg-primary-400/20 dark:bg-primary-600/20 pointer-events-none absolute top-0 left-1/2 z-0 h-48 w-48 -translate-x-1/2 rounded-full blur-3xl md:h-64 md:w-64"
                        in:fade={{ duration: 400 }}
                        out:fade={{ duration: 400 }}>
                    </div>
                    <div
                        class="pointer-events-none absolute bottom-16 left-0 z-0 h-40 w-40 rounded-full bg-blue-400/15 blur-3xl md:bottom-20 md:h-56 md:w-56 dark:bg-blue-600/15"
                        in:fade={{ duration: 400 }}
                        out:fade={{ duration: 400 }}>
                    </div>
                    <div
                        class="pointer-events-none absolute right-0 bottom-16 z-0 h-40 w-40 rounded-full bg-purple-400/15 blur-3xl md:bottom-20 md:h-56 md:w-56 dark:bg-purple-600/15"
                        in:fade={{ duration: 400 }}
                        out:fade={{ duration: 400 }}>
                    </div>

                    <div
                        class="glass-weak absolute inset-0 rounded-lg"
                        in:fly={{ x: slideDirection * 300, duration: 400 }}
                        out:fly={{ x: slideDirection * -300, duration: 400 }}>
                        <!-- Progress indicator inside card -->
                        <div
                            class="absolute top-[1px] right-[3px] left-[3px] z-20 h-0.5 overflow-hidden rounded-t-3xl bg-gray-200/50 dark:bg-gray-700/50">
                            <div
                                class={[
                                    'progress-bar bg-primary-500 h-full opacity-75',
                                    { paused: isPaused }
                                ]}>
                            </div>
                        </div>
                        {#if slide?.star}
                            <StarAward data={slide.star} />
                        {:else if slide?.id === 'overview'}
                            <YearOverview data={yearRecap.overview} />
                        {:else if slide?.id === 'ironMan'}
                            <IronManAward data={yearRecap.ironManAward} />
                        {:else if slide?.id === 'mostImproved'}
                            <MostImproved
                                data={yearRecap.mostImproved}
                                year={selectedYear} />
                        {:else if slide?.id === 'bottle'}
                            <Bottle data={yearRecap.bottle} />
                        {:else if slide?.id === 'kingOfKings'}
                            <KingOfKings data={yearRecap.kingOfKings} />
                        {:else if slide?.id === 'playersFavourite'}
                            <PlayersFavourite data={yearRecap.playersFavourite} />
                        {:else if slide?.id === 'playerOfYear'}
                            <PlayerOfYear data={yearRecap.playerOfYear} />
                        {:else if slide?.id === 'underdogs'}
                            <Underdogs data={yearRecap.underdogs} />
                        {:else if slide?.id === 'invincibles'}
                            <Invincibles data={yearRecap.invincibles} />
                        {:else if slide?.id === 'teamOfYear'}
                            <TeamOfYear data={yearRecap.teamOfYear} />
                        {:else if slide?.id === 'dreamTeam'}
                            <DreamTeam data={yearRecap.dreamTeam} />
                        {:else if slide?.id === 'trueColours'}
                            <TrueColours data={yearRecap.trueColours} />
                        {:else if slide?.id === 'funFacts'}
                            <FunFacts data={yearRecap.funFacts} />
                        {:else if slide?.id === 'thankYou'}
                            <ThankYou />
                        {/if}
                    </div>
                {/key}
            </div>

            <!-- Navigation Buttons - positioned relative to carousel container -->
            <button
                onclick={prevSlide}
                class="glass-weak absolute top-7 left-2 z-10 -translate-y-1/2 rounded-full border border-gray-200 p-2 shadow-lg transition-all hover:scale-110 hover:bg-gray-50/20 hover:shadow-md hover:backdrop-blur-lg md:top-8 md:p-3 dark:border-gray-700 dark:hover:bg-gray-800/20"
                aria-label="Previous slide">
                <ChevronLeftOutline class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
            </button>

            <button
                onclick={nextSlide}
                class="glass-weak absolute top-7 right-2 z-10 -translate-y-1/2 rounded-full border border-gray-200 p-2 shadow-lg transition-all hover:scale-110 hover:bg-gray-50/20 hover:shadow-md hover:backdrop-blur-lg md:top-8 md:p-3 dark:border-gray-700 dark:hover:bg-gray-800/20"
                aria-label="Next slide">
                <ChevronRightOutline class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
            </button>

            <!-- Indicators - positioned relative to carousel container -->
            <!-- One line between the pause/mute buttons, centred on them. Each dot's button
                 grows to share that width (the current slide's takes a double share for its
                 pill), so the whole strip is tappable; caps keep wide screens from spreading. -->
            <div
                class="absolute inset-x-12 bottom-2 z-10 flex flex-nowrap items-center justify-center md:inset-x-16 md:bottom-5">
                <!-- eslint-disable-next-line no-unused-vars -->
                {#each Array(totalSlides) as _, index (index)}
                    <button
                        onclick={() => goToSlide(index)}
                        class="group flex min-w-0 justify-center py-3 md:py-2 {currentSlide ===
                        index
                            ? 'max-w-12 flex-[2]'
                            : 'max-w-6 flex-1'}"
                        aria-label="Go to slide {index + 1}">
                        <span
                            class="block h-2 shrink-0 rounded-full backdrop-blur-sm transition-all md:h-2.5 {currentSlide ===
                            index
                                ? 'bg-primary-600 group-hover:bg-primary-700 dark:bg-primary-500 dark:group-hover:bg-primary-600 w-5 md:w-7'
                                : 'w-2 bg-gray-400/80 group-hover:bg-gray-500 md:w-2.5 dark:bg-gray-500/80 dark:group-hover:bg-gray-400'}">
                        </span>
                    </button>
                {/each}
            </div>

            <!-- Pause/Play Toggle Button - positioned in bottom left -->
            <button
                onclick={togglePause}
                class="glass-weak absolute bottom-2 left-2 z-10 rounded-full border border-gray-200 p-2 shadow-lg transition-all hover:scale-110 hover:bg-gray-50/20 hover:shadow-md hover:backdrop-blur-lg md:p-3 dark:border-gray-700 dark:hover:bg-gray-800/20"
                aria-label={isPaused ? 'Resume auto-progression' : 'Pause auto-progression'}>
                {#if isPaused}
                    <PlaySolid class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
                {:else}
                    <PauseSolid class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
                {/if}
            </button>

            <!-- Audio Toggle Button - positioned in bottom right -->
            <button
                onclick={toggleAudio}
                class="glass-weak absolute right-2 bottom-2 z-10 rounded-full border border-gray-200 p-2 shadow-lg transition-all hover:scale-110 hover:bg-gray-50/20 hover:shadow-md hover:backdrop-blur-lg md:p-3 dark:border-gray-700 dark:hover:bg-gray-800/20"
                aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}>
                {#if isMuted}
                    <VolumeMuteSolid class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
                {:else}
                    <VolumeUpSolid class="h-5 w-5 text-gray-900 md:h-6 md:w-6 dark:text-white" />
                {/if}
            </button>
        </div>
    {:else}
        <div class="flex flex-1 items-center justify-center">
            <div class="text-gray-500 dark:text-gray-400">
                No data available for {selectedYear}
            </div>
        </div>
    {/if}

    <!-- Background Audio - dynamic based on selected year -->
    <audio
        bind:this={audioElement}
        src="/year-recap-{selectedYear}.mp3"
        loop
        muted={isMuted}
        preload="auto">
    </audio>

    <!-- Confetti Effect -->
    <ConfettiEffect bind:this={confettiEffect} />
</div>

<style>
    .progress-bar {
        width: 0;
        transform-origin: left;
        animation: progress 10s linear forwards;
    }

    .progress-bar.paused {
        animation-play-state: paused;
    }

    @keyframes progress {
        from {
            width: 0;
        }
        to {
            width: 100%;
        }
    }
</style>
