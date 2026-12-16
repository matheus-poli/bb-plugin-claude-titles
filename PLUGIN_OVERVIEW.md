Pick a Claude model as the writer of your thread titles and commit messages,
and keep that work on the Claude account of each workspace.

## What you get

- A new choice in Settings → AI services, named after the model, such as
  "Claude (claude-sonnet-5-5)". Use it for thread titles, commit messages, or
  both, or leave a task on Automatic.
- bb sends its own title and commit message prompts to it, and the model you
  set (Claude Sonnet 5.5 by default) answers.
- The service shows as not ready when the `claude` command cannot be found.
- Failed requests, such as a missing login or an unknown model, are written to
  the plugin's log (`bb plugin logs claude-titles`).

## How it works

Each request runs Claude Code once on the machine that runs your bb server:
`claude --print` with no tools, no MCP servers, no project or user settings,
no saved session and low effort. The prompt goes in on stdin and the reply
comes back as the title or commit message. bb waits eight seconds for an
answer and drops a slower one. Settings (model, `claude` path, Base URL, Auth
token) are read when the plugin loads; reload it after a change.

## Requirements

- The Claude Code CLI (`claude`) installed on the bb server machine and
  signed in, or configured with an Anthropic API key. Claude Code is a
  separate install.
- A Claude account or Anthropic API usage: every title and commit message is
  one Claude request and counts against that account's limits or bill.
- Optional: a Base URL and auth token to send the requests through another
  route that serves Claude Code, such as bb's Account Pooler.
