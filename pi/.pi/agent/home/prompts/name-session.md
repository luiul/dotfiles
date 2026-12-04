---
description: Name this session from its workstream
argument-hint: "[topic hint]"
---
Name the current Pi session from this conversation. Use the set_session_name tool to apply it, not just suggest it.

Use `domain / project / workstream`:
- Use `personal`, `work`, or `mixed` for the domain. This is a display label, not a change to instruction scope.
- Use the actual project or repo, not Home merely because the conversation started here.
- Describe the main goal in a few clear words. Ignore this naming request when identifying the goal.
- Keep the name stable. Leave out dates, progress, closing status, and temporary branch names.
- Keep the full name within 120 characters. Avoid private details because session names appear in overview lists.
- Use the existing conversation only. Do not scan files, other sessions, or external services to choose a name.
- If the conversation has no clear goal, ask for a short topic before renaming.

Optional topic hint: $ARGUMENTS

For example, a personal Obsidian ticket-board workstream could be named `personal / notes / Obsidian task board`.
Rename only the current session, then confirm the applied name briefly. Do not edit recovery records, start work, or create a new session.
