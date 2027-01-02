# Changesets

Every player-visible change ships with a changeset: run `npm run changeset`, pick `leadfall`, choose
patch or minor, and describe the change the way a player reads release notes. A pull request that
changes nothing a player would notice adds an empty one (`npm run changeset -- --empty`).

Merged changesets collect in a "Release" pull request (`.github/workflows/version.yml`) that bumps
`package.json` and writes `CHANGELOG.md`. Merging that pull request tags `vX.Y.Z`, and
`.github/workflows/release.yml` builds the game and publishes `leadfall-web.zip` from the tag.

Write for players: "Jumps forgive late presses", not "add coyote counter to the body".
