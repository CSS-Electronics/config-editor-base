---
name: new-canedge-firmware-revision
description: Checklist for adding a new CANedge firmware revision (new config-XX.YY / schema-XX.YY / uischema-XX.YY files) to the editor stack - config-editor-base, config-editor-tools, CANcloud (incl. OTA batch manager), the offline config-editor and the CANedge Intro. Use when Martin shares new firmware zips / release schemas (e.g. "FW 01.11.01 release schemas"), asks to "support FW XX.YY in the editor/CANcloud", or asks what must change for a new CANedge firmware revision.
---

# Add a new CANedge firmware revision to the editor stack

Repos (under `C:\Users\marti\Documents\canedge\software\` unless noted): `config-editor-base`, `config-editor-tools`, `cancloud`, `config-editor`, plus `C:\Users\marti\Documents\canedge\canedge-intro-v2`. Read each repo's `CLAUDE.md` first. Reference implementation: the FW 01.10 change (base 4.1.0 / tools 2.1.0 / CANcloud 07.01.00).

## Inputs

- Per device `firmware-XX.YY.ZZ.zip` (canedge1, canedge1_gnss, canedge2, canedge2_gnss, canedge3_gnss), each with `firmware.bin`, `config-`, `schema-`, `uischema-XX.YY.json`.
- Martin writes firmware versions as `FW XX.YY.XX+` in user-facing text (e.g. `FW 01.10.XX+`).
- Optional: FW source for new features (e.g. `cMsgPrescaling/*.c`), new internal DBC (`can9-database-XX.YY.dbc`), release notes.

## 1. Analyse the diff first (report to Martin before editing)

- Structural diff of each `schema-XX.YY.json` vs the previous revision in `config-editor-base/dist/schema/<device>/` (new properties/enums, changed patterns/limits, `x-encrypted` fields, maxLength changes). Ignore pure title/description wording.
- Diff the default `config-XX.YY.json` files (new internal CAN messages show up only here, in `can_internal.filter.id`).
- Diff the FW uischema vs the previous FW uischema. The CE3G variant only differs by `connect.protocol: ui:disabled` - always build from the CE1/CE2 variant.
- New features need decisions from Martin: migration behavior, tool defaults, UI exposure. Ask, do not guess.

## 2. config-editor-base (minor bump)

1. Copy each `schema-XX.YY.json` into `dist/schema/<CANedge1|CANedge1 GNSS|CANedge2|CANedge2 GNSS|CANedge3 GNSS>/` (no plain CANedge3 folder, by design) and the CE3G default config into `dist/schema/DemoConfig/`.
2. `node scripts/build-uischemas.mjs <ce2 uischema-XX.YY.json>` -> `dist/schema/Advanced|Simple/uischema-XX.YY.json`. Simple = Advanced + `scripts/uischema-simple-overlay.json`; if the new FW uischema adds sections Simple should hide, extend the overlay. (`--text-datetime` only if the native `alt-datetime` widget ever breaks.)
3. Demo: `demoConfig` in `src/editorBase/utils.js` + inline demo content/filename in `publicUiSchemaFiles` (`src/editorBase/actions.js`); validate the inline demo against the new schema.
4. Tools gate on `revisionAtLeast()` (no list edits). Add revision-specific files only when defaults change:
   - `src/editorBaseTools/filterBuilder/canedge-default-filters[-gps]-XX.YY.json` (internal filter list = new GNSS default config), selected in `FilterBuilderTool.js` `onReset`.
   - `src/editorBaseTools/obd/control-signal-internal-gps-XX.YY.json`, selected in `OBDTool.js` (if it triggers on a new internal message, make sure the merge also enables that message, cf. `obd/ensureGnssMovementFilter.js`).
   - New prescaler type: `filterEvaluator.js` `applyPrescaler` (mirror the FW C code exactly, add a vitest case in `filterEvaluator.test.js`) + `prescalerOptions` / `generateFilterConfig` / min-revision gate in `FilterBuilderTool.js`.
5. `example/src/editor/Editor.js`: add `schema-XX.YY.json | <5 devices>` to `schemaAry`; `uiSchemaAry.CANedge` = only the new Simple (first = default) + Advanced.
6. Point `rjsfUpstreamFixes.test.js` / `rjsfNestedSanitize.test.js` "latest schema" refs at the new revision. `npm test`, `npm run build`, bump version.
7. Browser check (`cd example && npx vite --port 3005`, port 3000 may be Grafana): upload each device's config -> right schema + Simple UIschema; Advanced RTC manual time widget; Filter Builder (CSV from e.g. `canedge-ai-skills/TEMP/**/*_CAN.csv`) merge + filtered summary; OBD tool merge; previous-revision config still loads.

## 3. config-editor-tools (minor bump, peer `config-editor-base ^<new>`)

1. `AUTO_ENCRYPTION_SUPPORTED_REVISIONS` in `src/encryption/encryptionFields.js` (also drives CANcloud OTA `SUPPORTED_REVISIONS` and migration hop order).
2. Encrypted length limits: `getEncryptedMaxLength(revision)`; the `x-encrypted` guard test in `encryptionFields.test.js` fails if schema fields/limits drift.
3. Migration: add `migrateXXYYToXXZZ` + `MIGRATION_STEPS` entry in `src/migration/migrationFuncs.js` (even if it is a no-op - no step = "No migration path") and export it in `src/migration/index.js`. Handle: new internal messages (add unless a filter with the same `f1` exists, as in canedge_manager's 01.08 -> 01.09) and patterns that became stricter (clamp). Keep user choices (filter names, prescalers etc.); do not port cosmetic default changes such as renamed filters.
4. Fixtures: `test/fixtures/migration/test_XX_YY/<code>-<prev>-default.json` + `<code>-<new>-default.json`; real bins in gitignored `test/fixtures/firmware/<CE1|CE1G|CE2|CE2G|CE3G>/firmware-XX.YY.ZZ/firmware.bin`. Extend `migrateConfig.test.js` (`evaluateMigration`/`buildHopPath` guards, FW_KNOWN) and `firmwareParser.test.js` FW_CASES.
5. `example/src/editor/Editor.js` lists as in base. Pre-publish tests need the unpublished base: junction `node_modules/config-editor-base` -> `..\config-editor-base` (PowerShell `New-Item -ItemType Junction`), never a tarball; `npm install` restores it after publish.

## 4. Publish (Martin runs `npm publish`)

Order: base -> tools -> consumers. npm only, no tarballs. Version bumps, consumer updates, the five web builds (incl. the config editor and CANcloud demo variants) and the deploy to canlogger.csselectronics.com: follow the `release-editor-stack` skill.

## 5. Consumers

- CANcloud: `npm install config-editor-base@X config-editor-tools@Y --save`; `src/browser/js/editorNew/Editor.js` lists; OTA tests: `MATRIX_REVISIONS` (`otaBatch/__fixtures__/otaTestKit.js`), `tlsGate.test.js`, firmwareGate/firmwareEvaluate cases, `scripts/seed-perf-fleet.js` cohort; ask FW team about new mandatory update steps (`otaBatch/fwPaths.js` `MANDATORY_FW_STEPS`). `npm test`, then dev server + `TEMP/e2e-ota.js` against the test bucket.
- Offline `config-editor`: `src/browser/js/editor/Editor.js` lists + dependency bump.

## 6. Docs and other assets

- CANedge Intro (`grep -rn "01\.YY\|can9-database" source` for the previous revision):
  - `source/conf.py` `release`/`version` = `FW XX.YY.ZZ`.
  - Internal DBC: replace `source/_static/files/dbc-files/can9-database-<prev>.dbc` with the new one (host only the latest) and update every reference (`internal-gnss-imu.rst`, `log-file-tools/intro.rst`, `device-dbc-files.rst`, `automation-json-files/dbc-groups.json`).
  - Partial configs (`source/_static/files/record/...`: control signals, RTC sync): validate them merged into the new default config, then bump the `FW XX.YY` download labels (`reduce-file-size.rst`, `canmod.rst`, `internal-gnss-imu.rst`).
  - S3 test configs `source/_static/files/transfer/troubleshooting/<ce2|ce2-gnss|ce3-gnss>/`: migrate `config-<prev>.json` with the tools' `migrateConfig` (keep indent/EOL), keep only the latest two revisions, update `wifi-troubleshooting.rst` / `lte-troubleshooting.rst`.
  - Build the ce2 and ce3 variants and run the `check-line-wraps` skill.
- User skill `canedge-canmod-config-check`: copy the new schemas into `assets/schema-files/<device>/`.
- Internal DBC copies (e.g. `process-log-files` skill) if `can9-database` changed.
