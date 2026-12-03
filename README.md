# PostPlus

Describe the ad research, brand context, or creative generation result you want. Your agent selects the specific skill, uses the evidence and inputs you provide, and returns a usable result. You do not need to learn skill names or read a shared rulebook first.

## Install and start

Ask your agent to follow the [official installation guide](https://postplus.io/postplus-agent-install.md).
The installer prepares PostPlus and its dedicated runtime automatically.
You do not need to install or upgrade Node.js or npm, and your system Node is not changed.

After installation, the agent uses the command path returned by the installer
for the current session, then continues your original task. New shells use the
registered `postplus` command.

The CLI includes its matching skills and verifies actual installed content.
After a change, your agent reads the updated instructions needed for your task
and continues in the current conversation. You do not need to open a new chat.
Correct installations are reused; do not run a separate skills installer.
Use `postplus install --current-directory` for a project-only installation.

Ask your agent for a concrete result, with relevant links or files and the
output you want. For example: “Find active skincare video ads running 30+ days with a question hook, then generate three image variants.”
Explore current capabilities and examples with `postplus list`; use
`postplus install --help` for installation options. The CLI derives available
skills from its bundled catalog, so this page does not maintain another list.
If you are unsure where to start, tell your agent the result you want; it can
ask one useful question and select the relevant skill. After an update, continue
your original task rather than repeating this introduction.

Cloud tasks require a connected account. Run `postplus auth login` when the CLI
requests it, and approve the real browser connection yourself. Never share
credentials with the agent. Requested image and video generation uses your Top-Up PostPlus credits within your authorization.
Estimate-only requests do not execute.

## Core v2.0 commands

- **Ads search & analytics**: `postplus ads search`, `postplus ads similar`, `postplus ads show`, `postplus ads taxonomy`, `postplus ads stats`
- **Brand Kit context**: `postplus brand preview`, `postplus brand list`, `postplus brand show`, `postplus brand save`
- **Media generation & files**: `postplus media generate-image`, `postplus media generate-video`, `postplus media estimate`, `postplus media upload`, `postplus media download`, `postplus media poll`, `postplus media schema`
- **Account & runs**: `postplus account`, `postplus workspace`, `postplus runs list`, `postplus runs show`

## Saved results

Generated images and videos use the saved-file backend. `--wait` waits for saving as well as final settlement. An interrupted operation resumes on the original run handle or checkpoint without submitting duplicate work. Keep `postplus-media://` references to retrieve owned artifacts with `postplus media download`.

## Maintenance

Your agent continues the task while the CLI handles a required compatible update.
You can also run `postplus update` to update the CLI and its matching skills.
Official skill names are managed by PostPlus: local changes are overwritten and
retired skills are removed without prompts or backups. Keep custom skills under
separate names. Correct installations are reused.
After a successful update, continue the original task in the current conversation.
If the update fails, follow its reported action; do not repeat maintenance blindly.

```bash
postplus status
postplus skills verify
```

`status` reports installation and account state; `skills verify` verifies skill
content. `postplus doctor --help` explains readiness checks and their limits.
Hosted diagnostics check configuration, not live provider access or whether a
specific source can be downloaded. Those are verified when the request runs.
No disk check proves a running agent has loaded newly installed instructions.

## Repository navigation

- Each concrete `SKILL.md` is the entry for its task.
- Read local references only when the task enters their documented branch.
- `skills/catalog.json` is generated release metadata, not a second authoring source.
- CLI help/schema owns executable fields, typed actions, and command discovery.

## Product direction

<!-- BEGIN POSTPLUS PRODUCT BRIEF -->
PostPlus helps your AI agent research high-performing ads, analyze creative patterns, manage shared team Brand Kits, and generate images and Seedance 2.5 videos.

Search and analyze Meta Ad Library creatives: run hybrid visual and 145-field taxonomy search (`postplus ads search`), find visually similar ads (`postplus ads similar`), inspect full creative and landing-page details (`postplus ads show`), and aggregate category/brand trends and Winner Lift (`postplus ads stats`).

Maintain shared team Brand Kits: preview official websites (`postplus brand preview`), browse workspace brands (`postplus brand list`, `postplus brand show`), and save revision-checked updates (`postplus brand save`).

Generate creative assets: produce images across supported image models (`postplus media generate-image`) and Seedance 2.5 videos (`postplus media generate-video`) using your Top-Up credit balance (`postplus account`).
<!-- END POSTPLUS PRODUCT BRIEF -->

## License

PostPlus CLI and PostPlus Skills are source-available under the PolyForm Shield
License 1.0.0.

You may use PostPlus, including for commercial work, to create your own
marketing research, strategy, media, reports, outreach lists, and other
deliverables.

You may not sell, host, distribute, repackage, rename, or provide PostPlus or a
competing product or service as a substitute for PostPlus.

Every copy or distribution must include the license terms and the Required
Notice lines provided with this repository. Contact RealProductStudio for a
separate commercial license if you need rights outside the public license.

## CLI development

In the `postplus-cli` repository, `pnpm test` builds once and runs the full source-level and compiled-command test suite with at most two test files in parallel. Existing offline, account-state, recovery and installer assertions remain.

For an individual command test file, run `pnpm build` first, then `pnpm exec tsx --test src/<name>.test.ts`. Rebuild after source changes so command tests exercise the current code.
