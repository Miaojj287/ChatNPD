# ChatNPD local development resources

The retained Sites plugin is version `1.1.2`. Its templates, preparation helper,
13 lifecycle scripts and pnpm metadata are installed with this skill. They came
from that version's plugin package and were checked against its integrity
manifest. They are plugin resources, not members of the fixed desktop ASAR.

`<sites-root>` is the directory containing this `SKILL.md` and `templates/`.
For these installed resources, `<plugin-root>` means `<sites-root>/plugin`.
The three lifecycle helper references to the original plugin's `skills/sites/`
layout were adapted to reach the retained `templates/` and `scripts/` here.
All templates and the other original scripts retain their source bytes.

## Worker ESM site, with no dependency installation

Create a new empty subdirectory in the user's workspace and run these commands
from that directory, replacing `<sites-root>` with its absolute installed path:

```text
node <sites-root>/plugin/scripts/project-setup.mjs --starter worker-esm
node <sites-root>/plugin/scripts/build-site.mjs
node scripts/validate-artifact.mjs
node <sites-root>/scripts/local-preview.mjs
```

Edit `worker/index.js`, then repeat build and validation. The preview prints its
loopback URL and remains running until stopped. Pass `--port 4173` to request a
specific port. The preview executes the built `default.fetch` handler; the
starter's browser interactions work normally. It supplies an empty environment
and supports no Cloudflare bindings or hosted authentication.

For a buildless static site, prepare `dist/index.html` and assets, and declare
`{"static":{"directory":"dist"}}` in `.openai/hosting.json`. Use the same
local preview command. No Site ID is required for either local-only workflow.

To create a local archive after a successful build:

```text
node <sites-root>/plugin/scripts/package-site.mjs <absolute-site-directory> <absolute-output-archive.tar.gz>
```

Keep the archive outside the checkout or in ignored `outputs/`. Packaging does
not register, synchronize, or deploy a Site. Leave `project_id` empty for
local-only work. Do not invent a hosted ID or deployment result.

## Vinext

The default project setup copies the complete Vinext starter and selects the
portable profile on ordinary macOS, Windows and Linux hosts. It requires
Node.js `>=22.13.0`, the exact locked npm dependencies, and its own development
runtime. Run `install-dependencies.mjs` only in the selected new site checkout;
do not run it in the ChatNPD source tree. The Worker/static preview helper above
explicitly rejects the Vinext runtime; use `npm run dev` as documented by the
[Vinext README](../templates/vinext-starter/README.md).

## Hosted work

Hosted registration, source credentials, storage, account integrations,
save/deploy, and remix require their actual native Sites tools and authorized
account access. The local files do not supply those services. When a required
tool is unavailable, retain local source and report the missing hosting step.
Only execute source synchronization and publication when those operations are
within the user's requested task.
