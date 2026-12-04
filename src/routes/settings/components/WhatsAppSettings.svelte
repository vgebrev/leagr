<script>
    import { Button, Input, Label, Toggle } from 'flowbite-svelte';
    import { api } from '#lib/client/services/api-client.svelte.js';
    import { getEffectiveWhatsAppSettings } from '#lib/shared/defaults.js';

    /**
     * @typedef {Object} WhatsAppSettingsProps
     * @property {LeagueSettings} leagueSettings - The league-wide settings object; whatsapp is backfilled below
     * @property {function(Event): Promise<void>} onSave - The callback function to save the league settings
     */

    /** @type {WhatsAppSettingsProps} */
    let { leagueSettings = $bindable(), onSave } = $props();

    // A league saved before this feature has no whatsapp block, and the page replaces
    // leagueSettings wholesale after loading, so backfill now and whenever it goes missing.
    leagueSettings.whatsapp = getEffectiveWhatsAppSettings(leagueSettings);
    $effect(() => {
        if (!leagueSettings.whatsapp?.notifications) {
            leagueSettings.whatsapp = getEffectiveWhatsAppSettings(leagueSettings);
        }
    });

    const whatsapp = $derived(
        leagueSettings.whatsapp ?? getEffectiveWhatsAppSettings(leagueSettings)
    );
    const hasGroup = $derived(whatsapp.groupName.trim().length > 0);

    /** @type {Array<{key: keyof WhatsAppNotificationToggles, label: string}>} */
    const notifications = [
        { key: 'registrationOpen', label: 'Registration opens (link to sign up)' },
        { key: 'drawReplay', label: 'Team draw (replay video and teams image)' },
        { key: 'playerRemoved', label: 'Player drops out (from the list or a team)' }
    ];

    /** @type {Record<string, {text: string, ok: boolean}>} */
    const CHECK_MESSAGES = {
        valid: { text: 'Group found.', ok: true },
        'not-found': { text: "The announcer number isn't in a group called that.", ok: false },
        ambiguous: { text: 'The announcer is in more than one group with that name.', ok: false },
        'not-connected': { text: 'WhatsApp is not connected right now.', ok: false },
        disabled: { text: 'WhatsApp is not switched on for this server.', ok: false }
    };

    /** @type {{text: string, ok: boolean} | null} */
    let check = $state(null);
    let checking = $state(false);

    async function checkGroup() {
        checking = true;
        check = null;
        try {
            const { result } = await api.postDirect('whatsapp/validate-group', {
                groupName: whatsapp.groupName
            });
            check = CHECK_MESSAGES[result] ?? { text: `Unexpected result: ${result}`, ok: false };
        } catch {
            check = { text: "Couldn't check the group. Please try again.", ok: false };
        } finally {
            checking = false;
        }
    }

    /** @param {Event} event */
    function onGroupNameChange(event) {
        check = null;
        // An enabled league must have a group; blanking it switches announcements off.
        if (!hasGroup) whatsapp.enabled = false;
        onSave(event);
    }
</script>

<div class="flex flex-col gap-2 border-t border-t-gray-300 pt-2 dark:border-t-gray-600">
    <div class="flex flex-col gap-2 text-sm">
        <Label for="whatsapp-group-name">WhatsApp group:</Label>
        <div class="flex items-center gap-2">
            <Input
                id="whatsapp-group-name"
                bind:value={whatsapp.groupName}
                maxlength={100}
                onchange={onGroupNameChange}
                class="!bg-gray-50 dark:!bg-gray-800"
                placeholder="The group's name, exactly as in WhatsApp" />
            <Button
                color="alternative"
                size="sm"
                class="shrink-0"
                disabled={!hasGroup || checking}
                onclick={checkGroup}>
                Check
            </Button>
        </div>
        {#if check}
            <span
                class="text-xs {check.ok
                    ? 'text-green-700 dark:text-green-400'
                    : 'text-red-700 dark:text-red-400'}">
                {check.text}
            </span>
        {/if}
    </div>

    <Toggle
        classes={{ input: 'leagr-toggle-input' }}
        bind:checked={whatsapp.enabled}
        disabled={!hasGroup}
        onchange={onSave}>
        Announce in the group
    </Toggle>

    {#if whatsapp.enabled}
        <div class="flex flex-col gap-2 ps-2">
            {#each notifications as notification (notification.key)}
                <Toggle
                    classes={{ input: 'leagr-toggle-input' }}
                    bind:checked={whatsapp.notifications[notification.key]}
                    onchange={onSave}>
                    {notification.label}
                </Toggle>
            {/each}
        </div>
    {/if}
    <div class="mt-1 text-xs text-gray-600 dark:text-gray-400">
        Add the Leagr announcer number to your league's WhatsApp group, then enter the group's name.
        Links in announcements include the league access code.
    </div>
</div>
