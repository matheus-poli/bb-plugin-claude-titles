# Changelog

## This copy, on top of 0.2.1

- Reply as soon as `claude` answers, without waiting for it to exit.
- Answer on the Claude account of the thread's workspace, taken from the
  Workspaces plugin, and refuse when the thread cannot be told. Log the account
  and the time of each answer.
- Use Claude Haiku by default.

## 0.2.1 - 2026-12-04

- README and marketplace listing in the shared plugin schema; screenshots of
  Settings → AI services and the plugin settings.

## 0.2.0 - 2026-12-02

- Require bb 0.51 and `@get-bb/plugin-sdk` 0.6.216.
- Write failed title and commit message requests to the plugin log
  (`bb plugin logs claude-titles`); bb itself records them only in the server
  log. Requests bb stopped waiting for are logged too.
- bb now waits eight seconds (was five) for a title or commit message.
- Add tests, `typecheck`/`build`/`test` scripts, a changelog and an MIT
  license; prepare the marketplace listing.

## 0.1.0

- First version: an AI service that writes thread titles and commit messages
  with a Claude model through `claude --print`.
