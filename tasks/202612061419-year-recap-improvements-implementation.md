# Year Recap Improvements

## Overview

Changes to the year recap (`/year-recap/[year]`), followed by a round of review changes
(items 7-10):

1. **Year by Numbers** gains Saves, Attack and Defence totals (a row of three smaller tiles
   under the original four). A total that is 0 is hidden, because the year never tracked it
   (all of 2025).
2. **Most Improved** measures from the player's **final rank the previous year** when that
   year has rankings. Otherwise it falls back to the old baseline, the lowest rank this year.
   So 2025 is unchanged and 2026 now compares against 2025. With a previous year, players
   who weren't ranked in it are not eligible. The 66% confidence threshold is unchanged.
3. **Underdogs / Invincibles** drop `null` team slots, so unfilled slots no longer render
   empty cards.
4. **Invincibles / Underdogs records** count a cup tie decided on penalties as a win for the
   shootout winner and a loss for the loser, not a draw. On 2026 data this moves the
   Invincibles from Green Brutes (2026-06-27) to Green Wizards (2026-07-25, 87.5%).
5. **Team of the Year and Dream Team** only consider regular players, using the Rankings
   page rule: 2+ appearances and a last appearance within 2 months of the reference date
   (today for the current year, 31 Dec for a past year).
6. **Five new star-award slides** (Golden Glove, Playmaker, Brick Wall, Golden Boot, MVP),
   between The Bottle and King of Kings. Each shows the top 3 by the stat's season total
   (the big number). Under each name are the times they took the Star of the Day award and
   their longest run in a row (only shown when it is longer than 1).
7. **Tap-to-start screen**: the recap opens on a title card with a play button. That tap is
   the user gesture browsers require for unmuted audio, so music, slides, the timer and
   confetti all start from it. After a year switch the music keeps playing without another tap.
8. **Slide dots**: one line between the pause and mute buttons. Each dot's button grows to
   share that width (the current slide's pill takes a double share), so the whole strip is
   tappable. `SlideCard` bodies have bottom padding so the last item can scroll clear of the
   controls.
9. **Players' Player of the Year ties**: places use dense ranking (1, 2, 2, 3), so a tie never
   costs the podium its bronze. Players sharing a place share one card ("Dan & Veli", "7 Votes each"), and the subtitle says "Joint
   Winners" when first place is shared. How votes are counted (one vote per mention, names
   mapped to the rankings) is recorded in Claude's project memory. The 2026 votes file is
   in `data/` (gitignored) and will be regenerated when the form closes.
10. **Players page banner**: `YearRecapCard` is back on `/players`, with `year={2026}` pinned
    so it doesn't roll over to 2027 on 1 January.

## Architecture decisions

- **Star awards reuse the Stars of the Day machinery.** `deriveBallerTops` and
  `ballerAwards` (momentum.js) decide each session's winners, and `awardTotals` and
  `longestAwardStreaks` (shared/starAwards.js) count them. The recap therefore agrees with
  the session board, the player page and the news feed. As everywhere else, co-winners all
  take the award, and a missed session doesn't break a streak.
- **Star top-3 ranking**: by season total, then number of awards, then name. Anyone with a
  total above zero is eligible, even with no awards.
- **Star slides are skipped when nobody took the award** (any year before action stats were
  tracked). This is why the page now builds a `slides` list instead of hard-coding 14
  indices. Confetti is a per-slide flag rather than index numbers. `currentSlide` is clamped
  when a year loads, because years can have different slide counts.
- **Glyphs**: the star slides use `StarAwardIcon` (the awards' identity glyphs), including
  on the streak row. 🔥 was avoided because Fun Facts already uses it. `SlideCard` gained an
  optional `glyph` snippet for this.
- **Regular-player rule extracted** to `src/lib/shared/regularPlayers.js`. The Rankings page
  now imports it too, so the two can't drift apart.

## Files

- `src/lib/server/yearRecapManager.js`: loads the previous year's rankings; adds overview
  action totals, the Most Improved baseline, the penalty-aware match outcome, null-slot
  filtering, the `#regularsOnly` filter and `calculateStarAwards`.
- `src/lib/shared/regularPlayers.js` (new): `isRegularPlayer`, `regularsReferenceDate`.
- `src/lib/shared/starAwards.js`: param types widened to `Pick<PlayerSessionDetail, ...>`.
- `src/lib/shared/domain.d.ts`: overview totals, `previousYearRank`, `YearRecapStarAward`,
  `YearRecapData.starAwards`.
- `src/routes/rankings/+page.svelte`: uses the shared regular-player helper.
- `src/routes/year-recap/[year]/+page.svelte`: slide list, star slides, confetti flag,
  start screen, dot strip.
- `components/StarAward.svelte` (new), `SlideCard.svelte` (glyph snippet, bottom padding),
  `MostImproved.svelte` (baseline label), `YearOverview.svelte` (action tiles),
  `PlayersFavourite.svelte` (shared places on one card).
- `src/routes/players/+page.svelte`: year recap banner.

## Testing

- `test/lib/server/yearRecapManager.test.js` adds tests for the overview totals, the
  previous-year baseline and its fallback, regulars-only Team of the Year and Dream Team,
  the penalty win, null slots, and star awards (ranking, tiebreak, streak across a missed
  session, untracked category), and the Players' Player shared places.
- `test/lib/shared/regularPlayers.test.js` (new).
- Smoke-tested against the pirates 2025 and 2026 data. Drove the dev app in headless
  Chrome over CDP at 360/375/1024px: start screen, audio unmuted by the tap, the dots on one
  row with none covered by the controls, the joint-winner card, and the banner link.

## Limitations

- Previous-year rank is the raw final rank. Years with different player counts make rank
  numbers only roughly comparable.
- Players who weren't ranked the previous year can't be Most Improved in years that have a
  previous year (by design: they have no baseline).
