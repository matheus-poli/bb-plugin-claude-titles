import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { claudeAccount } from "./account";

const SYSTEM_PROMPT =
  "Follow the user's instructions exactly and reply with only the requested text.";

// Variables a parent Claude Code session sets; a nested one-shot run must not
// inherit them.
const INHERITED_SESSION_VARIABLES = [
  "CLAUDECODE",
  "CLAUDE_API_KEY",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
];

// Stops a claude that hangs after its answer. bb itself waits 8 seconds.
const MAX_RUN_MS = 15_000;
// Enough to read why claude failed in a toast or a log line.
const MAX_ERROR_CHARS = 300;
const MS_PER_SECOND = 1000;

const replySchema = z.object({ is_error: z.boolean(), result: z.string() });

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(
  command: string,
  args: readonly string[],
  options: {
    env: NodeJS.ProcessEnv;
    input?: string;
    signal?: AbortSignal;
    /** Resolve on the first full line of output, leaving the exit behind. */
    firstLine?: boolean;
  },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: tmpdir(),
      env: options.env,
      signal: options.signal,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (options.firstLine && stdout.includes("\n")) {
        resolve({ code: null, stdout, stderr });
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
}

/** The text of claude's JSON answer; throws the failure it reports. */
function readReply({ code, stdout, stderr }: RunResult): string {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  const reply = replySchema.safeParse(json);
  if (!reply.success) {
    const detail = (stderr.trim() || stdout.trim()).slice(0, MAX_ERROR_CHARS);
    throw new Error(
      `claude exited with code ${code}${detail ? `: ${detail}` : ""}`,
    );
  }
  const text = reply.data.result.trim();
  if (reply.data.is_error || text === "") {
    throw new Error(text || "claude answered with no text");
  }
  return text;
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    model: {
      type: "string",
      label: "Model",
      description:
        "Claude model alias or id used for titles and commit messages.",
      default: "haiku",
    },
    claudePath: {
      type: "string",
      label: "Claude Code command",
      description: "The claude executable on the bb server machine.",
      default: "claude",
    },
    baseUrl: {
      type: "string",
      label: "Base URL",
      description:
        "Optional ANTHROPIC_BASE_URL for the claude command, such as the Account Pooler route. Empty uses the machine's own Claude login.",
      default: "",
    },
    authToken: {
      type: "string",
      label: "Auth token",
      description:
        "Optional ANTHROPIC_AUTH_TOKEN sent to the base URL, such as an Account Pooler machine token.",
      secret: true,
    },
  });
  const { model, claudePath, baseUrl, authToken } = await settings.get();

  function environment(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of INHERITED_SESSION_VARIABLES) delete env[name];
    if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl;
    if (authToken) env.ANTHROPIC_AUTH_TOKEN = authToken;
    return env;
  }

  bb.experimental_aiServices.register({
    id: "claude",
    displayName: `Claude (${model})`,
    complete: async (prompt, { signal }) => {
      const startedAt = Date.now();
      const elapsed = () =>
        `${((Date.now() - startedAt) / MS_PER_SECOND).toFixed(1)}s`;
      try {
        const account = await claudeAccount(bb, prompt, signal);
        const env = environment();
        if (account !== null) env.CLAUDE_CONFIG_DIR = account;
        const result = await run(
          claudePath,
          [
            "--print",
            "--output-format",
            "json",
            "--model",
            model,
            "--effort",
            "low",
            "--tools",
            "",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--setting-sources",
            "",
            "--system-prompt",
            SYSTEM_PROMPT,
          ],
          {
            env,
            input: prompt,
            signal: AbortSignal.any([signal, AbortSignal.timeout(MAX_RUN_MS)]),
            // claude takes seconds to exit after it answers.
            firstLine: true,
          },
        );
        const text = readReply(result);
        bb.log.info(
          `answered in ${elapsed()} with ${env.CLAUDE_CONFIG_DIR ?? "the default Claude login"}`,
        );
        return text;
      } catch (error) {
        // bb records AI service failures only in the server log; repeat them
        // here so they show in `bb plugin logs claude-titles`.
        if (signal.aborted) {
          bb.log.info(
            `request stopped after ${elapsed()}: bb stopped waiting (timeout or cancel)`,
          );
        } else {
          bb.log.warn(
            `request failed after ${elapsed()}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        throw error;
      }
    },
    status: async () => {
      try {
        const result = await run(claudePath, ["--version"], {
          env: environment(),
          signal: AbortSignal.timeout(5_000),
        });
        if (result.code === 0) return { ready: true };
        return { ready: false, message: `${claudePath} --version failed` };
      } catch {
        return {
          ready: false,
          message: `Claude Code command "${claudePath}" was not found on the bb server`,
        };
      }
    },
  });

  bb.log.info(`loaded; titles use ${model}`);
}
