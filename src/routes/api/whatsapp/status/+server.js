import { error, json } from '@sveltejs/kit';
import { getWhatsApp } from '#lib/server/whatsapp.js';

/**
 * Admin-only: the deployment's WhatsApp connection status, for the settings page.
 * The connection is shared by every league; `account` is the paired number when connected.
 */
export const GET = async ({ locals }) => {
    if (!locals.isAdmin) {
        return error(403, 'Admin privileges required.');
    }
    return json(getWhatsApp().getStatus());
};
