# Claude Titles

> Personal copy of [erikmay/bb-plugin-claude-titles](https://github.com/erikmay/bb-plugin-claude-titles)
> 0.2.1 that answers on the Claude account of each workspace. See
> [What this copy changes](#what-this-copy-changes).

Have a Claude model name your threads and write your commit messages through Claude Code on your bb server.

![The Claude service from this plugin selected for thread titles in Settings → AI services](screenshots/ai-services.png)

The plugin adds an AI service, "Claude (<model>)", that bb can use for thread
titles and commit messages. bb sends its own prompts to it, and the Claude
model you set (Claude Sonnet 5.5 by default) writes the answer through the
Claude Code CLI on the machine that runs your bb server.

## What this copy changes

- **The account of the thread's workspace.** The Workspaces plugin
  (`workspaces`) runs the Claude threads of each workspace on their own
  account. The original sends every title to the account the bb server started
  with. bb gives an AI service the prompt text and no thread id, so this copy
  finds the thread by its first message and answers on the account that thread
  runs on.
- **It refuses instead of guessing.** Nothing goes to Claude, and the thread
  keeps its title, when no thread matches or when threads of two accounts start
  with the same text. Commit messages and the **Test** button in Settings → AI
  services name no thread: they use the account of the workspace open in bb.
- **Faster answers.** The plugin replies as soon as `claude` prints its answer.
  The command takes 1 to 4 seconds more to exit, and bb waits eight in all.

## What you get

- **A new AI service:** "Claude (claude-sonnet-5-5)" in Settings → AI
  services, for thread titles, commit messages, or both.
- **Your own Claude accounts:** requests use the Claude Code login of the
  thread's workspace, or a route such as bb's Account Pooler.
- **Any Claude model:** set the model id in the plugin settings.
- **Readiness check:** the AI services page shows the service as not ready
  when the `claude` command cannot be found.
- **Failures in the plugin log:** failed requests and requests bb stopped
  waiting for show in `bb plugin logs claude-titles`.

## Requirements

- bb ≥ 0.51.
- The Workspaces plugin, installed and running. A workspace without a Claude
  account uses the login the bb server started with.
- The Claude Code CLI (`claude`) installed on the bb server machine, signed in
  to a Claude account or configured with an Anthropic API key. Claude Code is
  a separate install.
- Every title and commit message is one Claude request and counts against
  that account's usage or API bill.
- Optional: a Base URL and auth token for another route that serves Claude
  Code, such as bb's Account Pooler.

## Install

From a clone of this repository:

    npm install
    bb plugin install path:/path/to/bb-plugin-claude-titles --yes

Then pick "Claude (claude-sonnet-5-5)" for Thread titles and Commit messages
in Settings → AI services, or from the CLI:

    bb settings ai-services set thread-title claude --plugin claude-titles
    bb settings ai-services set commit-message claude --plugin claude-titles
    bb settings ai-services test thread-title

With a task set to Automatic, bb uses the first ready service, starting with
bb cloud.

## Settings

![The plugin's settings page with the auth token stored as a secret](screenshots/settings.png)

| Setting | Default | Meaning |
| --- | --- | --- |
| `model` | `claude-sonnet-5-5` | Claude model id passed to `claude --model` |
| `claudePath` | `claude` | The Claude Code executable on the bb server machine |
| `baseUrl` | empty | Optional `ANTHROPIC_BASE_URL`, such as the Account Pooler route; empty uses the Claude login of the workspace |
| `authToken` | – | Optional `ANTHROPIC_AUTH_TOKEN` for that base URL (secret) |

    bb plugin config claude-titles set model claude-haiku-5-5
    bb plugin reload claude-titles

Settings are read when the plugin loads; reload it after a change. The
service name includes the model, so it changes after a reload.

## How it works

Each request runs `claude --print` once, in a temporary directory, with no
tools, no MCP servers, no slash commands, no project or user settings, no
saved session and low effort. `CLAUDE_CONFIG_DIR` is the account of the
workspace. bb's prompt goes in on stdin, and the trimmed reply comes back as
the title or commit message. The answer is one line of JSON, so the plugin
reads it without waiting for the exit. An error that Claude reports, an empty
reply, or an exit without an answer counts as a failure.

Variables of a surrounding Claude Code session (such as `CLAUDECODE` and
`CLAUDE_CODE_SESSION_ID`) are removed, so the run is independent of any
session bb itself runs in. When set, `baseUrl` and `authToken` are passed as
`ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`.

bb waits eight seconds for a title or commit message and drops a slower
answer. bb records failed AI service requests only in its server log, so the
plugin writes them to its own log too, along with the account and the time of
each answer:

    bb plugin logs claude-titles

## Notes

- Built on bb's experimental AI services API, which may change.
- The readiness check runs `claude --version`; it does not check the login.
  Use `bb settings ai-services test thread-title` to try a real request.

## Development

    npm install
    npm run typecheck
    npm test
    bb plugin build
    bb plugin install . --yes

`npm test` runs the plugin against the SDK's fake plugin host with a stand-in
`claude` executable.

## License

MIT © Erik May
