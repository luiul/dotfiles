# Hub session naming

These resources load only through Hub's local links. They do not load as global commands. The shared module path stays `~/.pi/agent/home`.

`/name-session` asks Pi to infer `domain / project / workstream` from the current conversation and apply it with `set_session_name`. An optional topic hint narrows the name, for example `/name-session Obsidian task board`. A session without a clear goal needs a topic first.

The tool uses Pi's current-session naming API and checks the applied name. It changes display metadata only. Session IDs, history, recovery records, and terminal title matching stay unchanged. The command does not read other sessions or start a separate model call. The prompt runs as a normal Pi turn with the current model.

In the trusted `~/projects/hub` checkout, link these files:

- `.pi/prompts/name-session.md` to `~/.pi/agent/home/prompts/name-session.md`.
- `.pi/extensions/name-session.ts` to `~/.pi/agent/home/extensions/name-session.ts`.

Stow the `pi` package before making the Hub links. Existing Pi sessions need `/reload`.

Run the focused checks from the Dotfiles root:

```sh
node --test scripts/test-home-session-name.mjs
node scripts/test-home-session-name-live.mjs --live
```

Unit checks cover naming, input validation, the current-session API, and readback errors. The opt-in live check uses real Hub settings and one configured-model turn through RPC. It verifies project discovery, trust and memory controls, the tool call, the unchanged session ID, and the applied name. It shuts down its child and preserves evidence under `~/.local/state/hub/session-name-*/`, outside the Hub checkout. The evidence directory is created when needed; Hub does not need a `.local/` directory. It does not test terminal rendering or a name inferred from a long conversation.
