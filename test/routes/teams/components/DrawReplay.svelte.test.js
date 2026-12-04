import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';

vi.mock('canvas-confetti', () => ({ default: { create: () => () => {} } }));
vi.mock('#lib/client/services/auth.js', () => ({ getStoredAdminCode: () => null }));
vi.mock('#lib/client/services/api-client.svelte.js', () => ({ getLeagueId: () => 'pirates' }));
vi.mock('#lib/client/services/players.svelte.js', () => ({ playersService: { ownedByMe: [] } }));

const DrawReplay = (await import('../../../../src/routes/teams/components/DrawReplay.svelte'))
    .default;

/** @type {DrawHistoryData} */
const drawHistory = /** @type {any} */ ({
    method: 'seeded',
    initialPots: [
        {
            name: 'Pot 1',
            players: [
                { name: 'Ann', elo: 1100 },
                { name: 'Ben', elo: 1000 }
            ]
        }
    ],
    drawHistory: [
        { player: 'Ann', toTeam: 'blue crabs' },
        { player: 'Ben', toTeam: 'white sparks' }
    ]
});

describe('DrawReplay', () => {
    afterEach(() => vi.useRealTimers());

    it('shows the title and controls normally', () => {
        render(DrawReplay, { drawHistory, open: true, date: '2026-12-05' });
        expect(screen.getByText('Team Draw Replay')).toBeInTheDocument();
        expect(document.querySelector('#play-button')).not.toBeNull();
    });

    // The capture crops to the replay: no title, no player controls in the shared clip.
    it('hides the title and controls in capture mode', () => {
        render(DrawReplay, { drawHistory, open: true, date: '2026-12-05', capture: true });
        expect(screen.queryByText('Team Draw Replay')).toBeNull();
        expect(document.querySelector('#play-button')).toBeNull();
        expect(document.querySelector('[data-capture-clip]')).not.toBeNull();
        expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
    });

    it('plays through when play() is called, then calls onfinish once', async () => {
        vi.useFakeTimers();
        const onfinish = vi.fn();
        const { component } = render(DrawReplay, {
            drawHistory,
            open: true,
            date: '2026-12-05',
            capture: true,
            onfinish
        });

        flushSync(() => component.play());
        await vi.advanceTimersByTimeAsync(30000);

        expect(onfinish).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).toContain('Ann');
    });
});
