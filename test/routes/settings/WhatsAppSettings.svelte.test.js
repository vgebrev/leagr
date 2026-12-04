import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';

const postDirect = vi.fn();
vi.mock('#lib/client/services/api-client.svelte.js', () => ({
    api: { postDirect: (/** @type {any[]} */ ...a) => postDirect(...a) }
}));

const WhatsAppSettings = (
    await import('../../../src/routes/settings/components/WhatsAppSettings.svelte')
).default;

/** @param {Record<string, unknown>} [whatsapp] */
function renderWith(whatsapp) {
    const leagueSettings = /** @type {any} */ (whatsapp ? { whatsapp } : {});
    const onSave = vi.fn(async () => {});
    render(WhatsAppSettings, { leagueSettings, onSave });
    return { leagueSettings, onSave };
}

describe('WhatsAppSettings', () => {
    beforeEach(() => vi.clearAllMocks());

    it('backfills the defaults for a league without a block', () => {
        const { leagueSettings } = renderWith();
        expect(leagueSettings.whatsapp).toEqual({
            enabled: false,
            groupName: '',
            notifications: { registrationOpen: true, drawReplay: true, playerRemoved: true }
        });
    });

    it('cannot be enabled until a group name is entered', () => {
        renderWith();
        expect(screen.getByLabelText(/announce in the group/i)).toBeDisabled();
    });

    it('shows the per-event toggles only when enabled', () => {
        renderWith({ enabled: true, groupName: 'Saturday 5s' });
        expect(screen.getByLabelText(/registration opens/i)).toBeChecked();
        expect(screen.getByLabelText(/team draw/i)).toBeChecked();
        expect(screen.getByLabelText(/player drops out/i)).toBeChecked();
    });

    it('hides them when disabled', () => {
        renderWith({ enabled: false, groupName: 'Saturday 5s' });
        expect(screen.queryByLabelText(/registration opens/i)).toBeNull();
    });

    it('saves when a notification is switched off', async () => {
        const { leagueSettings, onSave } = renderWith({ enabled: true, groupName: 'Saturday 5s' });
        await fireEvent.click(screen.getByLabelText(/player drops out/i));
        expect(onSave).toHaveBeenCalled();
        expect(leagueSettings.whatsapp.notifications.playerRemoved).toBe(false);
    });

    it.each([
        ['valid', /found/i],
        ['not-found', /isn't in a group called/i],
        ['ambiguous', /more than one group/i],
        ['not-connected', /not connected/i],
        ['disabled', /not switched on/i]
    ])('reports a %s group check', async (result, message) => {
        postDirect.mockResolvedValueOnce({ result });
        renderWith({ enabled: false, groupName: 'Saturday 5s' });

        await fireEvent.click(screen.getByRole('button', { name: /check/i }));

        expect(postDirect).toHaveBeenCalledWith('whatsapp/validate-group', {
            groupName: 'Saturday 5s'
        });
        await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());
    });

    it('reports a failed check', async () => {
        postDirect.mockRejectedValueOnce(new Error('boom'));
        renderWith({ enabled: false, groupName: 'Saturday 5s' });
        await fireEvent.click(screen.getByRole('button', { name: /check/i }));
        await waitFor(() => expect(screen.getByText(/couldn't check/i)).toBeInTheDocument());
    });
});
