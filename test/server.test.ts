// The AI service against the fake plugin host, with a stand-in `claude`
// executable that reports what it was given.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../server.js";

const FAKE_CLAUDE = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("1.0.0 (Claude Code)");
  process.exit(0);
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
const answer = (result, is_error = false) =>
  console.log(JSON.stringify({ type: "result", is_error, result }));
process.stdin.on("end", () => {
  if (input.includes("fail")) {
    answer("Not logged in · Please run /login", true);
    process.exit(1);
  }
  if (input.includes("silent")) return answer(" ");
  if (input.includes("crash")) {
    console.error("Segmentation fault");
    process.exit(139);
  }
  if (input.includes("slow")) {
    setTimeout(() => {}, 60_000);
    return;
  }
  if (input.includes("linger")) setTimeout(() => {}, 60_000);
  const env = {};
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CONFIG_DIR"]) {
    env[name] = process.env[name] ?? null;
  }
  answer("  " + JSON.stringify({ args, input, env }) + "  ");
});
`;

let root: string;
let claudePath: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-titles-"));
  claudePath = path.join(root, "claude");
  fs.writeFileSync(claudePath, FAKE_CLAUDE, { mode: 0o755 });
  // As if bb itself ran inside a Claude Code session.
  process.env.CLAUDECODE = "1";
  process.env.CLAUDE_CODE_SESSION_ID = "parent-session";
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  process.env.CLAUDE_CONFIG_DIR = "/accounts/server";
});

afterEach(() => {
  process.env = { ...savedEnv };
  fs.rmSync(root, { recursive: true, force: true });
});

// Two workspaces on different Claude accounts, and one without an account.
const PROJECTS = [
  { id: "proj_ocarina", workspace: "hyrule" },
  { id: "proj_kart", workspace: "mushroom-kingdom" },
  { id: "proj_tetris", workspace: "arcade" },
];
const ACCOUNTS = {
  hyrule: "/accounts/link",
  "mushroom-kingdom": "/accounts/mario",
  arcade: null,
};

interface World {
  /** First messages as bb keeps them in titleFallback, by project. */
  threads?: { projectId: string; titleFallback: string | null }[];
  /** What the user typed, as it reads now; "project" started a thread. */
  history?: { projectId: string; text: string; scope?: "project" | "thread" }[];
  openWorkspace?: string | null;
}

async function setup(
  settings: Record<string, string> = {},
  { threads = [], history = [], openWorkspace = "hyrule" }: World = {},
) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "claude-titles",
    settings: { claudePath, ...settings },
    sdk: {
      threads: {
        list: async ({ limit, offset = 0 }: { limit: number; offset?: number }) =>
          threads
            .map((thread, index) =>
              makeThreadResponse({ id: `thr_${index}`, ...thread }),
            )
            .slice(offset, offset + limit),
      },
      experimental_promptHistory: {
        list: async ({ limit, cursor = "0" }: { limit?: string; cursor?: string } = {}) => {
          const end = Number(cursor) + Number(limit);
          return {
            entries: history
              .slice(Number(cursor), end)
              .map(({ projectId, text, scope = "project" }, index) => ({
                id: `phist_${index}`,
                createdAt: 0,
                threadId: `thr_${index}`,
                projectId,
                scope,
                input: [{ type: "text", text, mentions: [] }],
              })),
            nextCursor: end < history.length ? String(end) : null,
          };
        },
      },
      plugins: {
        callRpc: async ({ method }: { method: string }) =>
          method === "accounts_state"
            ? { byWorkspace: ACCOUNTS }
            : {
                active: openWorkspace,
                defaultWorkspaceId: "mushroom-kingdom",
                projects: PROJECTS,
              },
      },
    },
  });
  await plugin(bb);
  const [service] = harness.inspection.registrations.aiServiceRegistrations;
  if (service === undefined) throw new Error("no AI service registered");
  return { harness, service };
}

const options = () => ({ signal: new AbortController().signal });

/** A thread title request, laid out as bb writes it. */
const titleRequest = (task: string, skills?: string) =>
  [
    "You create concise titles for coding tasks.",
    ...(skills === undefined
      ? []
      : [
          "",
          `The prompt invokes these commands or skills: ${skills}. They name how the work is carried out, so title the work they are applied to.`,
        ]),
    "",
    "Task:",
    task,
    "",
    "Later messages from the user that refine or redirect the task, oldest first. Title the task as it stands after them:",
    "- Now in co-op",
  ].join("\n");

/** A commit message request. It names no thread, so the open workspace's account answers. */
const commitRequest = (patch: string) =>
  `Write a concise git commit message for the working tree.\n\n${patch}`;

describe("claude AI service", { timeout: 20_000 }, () => {
  it("registers one text service named after the model", async () => {
    const { harness, service } = await setup();
    expect(harness.inspection.registrations.aiServiceRegistrations).toHaveLength(1);
    expect(service.id).toBe("claude");
    expect(service.displayName).toBe("Claude (claude-sonnet-5-5)");
    expect(service.complete).toBeTypeOf("function");
    expect(service.transcribe).toBeUndefined();
  });

  it("runs claude --print with the prompt on stdin and returns its trimmed reply", async () => {
    const { service } = await setup({ model: "claude-haiku-5" });
    const prompt = commitRequest("+ the hookshot reaches the ceiling");
    const reply = JSON.parse(await service.complete!(prompt, options()));
    expect(reply.input).toBe(prompt);
    expect(reply.args).toEqual(
      expect.arrayContaining(["--print", "--no-session-persistence", "--disable-slash-commands"]),
    );
    expect(reply.args[reply.args.indexOf("--model") + 1]).toBe("claude-haiku-5");
    expect(reply.args[reply.args.indexOf("--tools") + 1]).toBe("");
    expect(reply.args[reply.args.indexOf("--setting-sources") + 1]).toBe("");
    expect(reply.env).toEqual({
      CLAUDECODE: null,
      CLAUDE_CODE_SESSION_ID: null,
      ANTHROPIC_BASE_URL: null,
      ANTHROPIC_AUTH_TOKEN: null,
      CLAUDE_CONFIG_DIR: "/accounts/link",
    });
  });

  it("answers without waiting for claude to exit", async () => {
    const { service } = await setup();
    const reply = JSON.parse(await service.complete!(commitRequest("linger"), options()));
    expect(reply.input).toContain("linger");
  });

  it("routes through the configured base URL and token", async () => {
    const { service } = await setup({ baseUrl: "http://127.0.0.1:9/pool", authToken: "test-token" });
    const reply = JSON.parse(await service.complete!(commitRequest("+ bombs"), options()));
    expect(reply.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:9/pool");
    expect(reply.env.ANTHROPIC_AUTH_TOKEN).toBe("test-token");
  });

  it("rejects with claude's error and records it in the plugin log", async () => {
    const { harness, service } = await setup();
    await expect(service.complete!(commitRequest("fail"), options())).rejects.toThrow(
      "Not logged in · Please run /login",
    );
    expect(harness.inspection.logEntries).toContainEqual(
      expect.objectContaining({ level: "warn", message: expect.stringContaining("Not logged in") }),
    );
  });

  it("reports what claude printed when it dies without an answer", async () => {
    const { service } = await setup();
    await expect(service.complete!(commitRequest("crash"), options())).rejects.toThrow(
      "claude exited with code 139: Segmentation fault",
    );
  });

  it("rejects an empty answer", async () => {
    const { service } = await setup();
    await expect(service.complete!(commitRequest("silent"), options())).rejects.toThrow(
      "claude answered with no text",
    );
  });

  it("stops claude when bb stops waiting", async () => {
    const { harness, service } = await setup();
    await expect(
      service.complete!(commitRequest("slow"), { signal: AbortSignal.timeout(300) }),
    ).rejects.toThrow();
    expect(harness.inspection.logEntries).toContainEqual(
      expect.objectContaining({ level: "info", message: expect.stringContaining("bb stopped waiting") }),
    );
  });

  it("reports ready only when the claude command runs", async () => {
    expect(await (await setup()).service.status!()).toEqual({ ready: true });
    const missing = path.join(root, "missing-claude");
    expect(await (await setup({ claudePath: missing })).service.status!()).toEqual({
      ready: false,
      message: `Claude Code command "${missing}" was not found on the bb server`,
    });
  });
});

describe("Claude account", { timeout: 20_000 }, () => {
  const LONG_TASK =
    "The water temple door opens before the player finds the small key, so speedrunners skip the boss and the save file breaks";
  // What bb keeps of it: 77 columns and "...".
  const LONG_TASK_FALLBACK =
    "The water temple door opens before the player finds the small key, so speedru...";

  async function accountFor(prompt: string, world: World) {
    const { service } = await setup({}, world);
    return JSON.parse(await service.complete!(prompt, options())).env.CLAUDE_CONFIG_DIR;
  }

  it("is the one of the thread's workspace, whichever workspace is open", async () => {
    const threads = [
      { projectId: "proj_ocarina", titleFallback: LONG_TASK_FALLBACK },
      { projectId: "proj_kart", titleFallback: "Blue shells never hit the leader" },
      { projectId: "proj_kart", titleFallback: null },
    ];
    expect(
      await accountFor(titleRequest(LONG_TASK), { threads, openWorkspace: "mushroom-kingdom" }),
    ).toBe("/accounts/link");
    expect(
      await accountFor(titleRequest("Blue shells never hit the leader"), { threads, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("does not take a whole first message for the start of another", async () => {
    const threads = [
      { projectId: "proj_kart", titleFallback: "The water temple door opens before the player finds the small key" },
      { projectId: "proj_kart", titleFallback: "The water temple..." },
      { projectId: "proj_ocarina", titleFallback: LONG_TASK_FALLBACK },
    ];
    expect(
      await accountFor(titleRequest(LONG_TASK), { threads, openWorkspace: "mushroom-kingdom" }),
    ).toBe("/accounts/link");
  });

  it("finds a thread whose first message invokes a skill", async () => {
    const threads = [
      { projectId: "proj_kart", titleFallback: "Using /speedrun-review, check the ghost data of every track and the time trial..." },
    ];
    const prompt = titleRequest(
      "Using , check the ghost data of every track and the time trial records",
      "/speedrun-review",
    );
    expect(await accountFor(prompt, { threads, openWorkspace: "hyrule" })).toBe("/accounts/mario");
  });

  it("finds a thread whose first message is nothing but a skill", async () => {
    const threads = [{ projectId: "proj_kart", titleFallback: "/speedrun-review" }];
    expect(
      await accountFor(titleRequest("/speedrun-review", "/speedrun-review"), { threads, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("finds a thread past the first page of the list", async () => {
    const threads = [
      ...Array.from({ length: 500 }, (_, index) => ({
        projectId: "proj_ocarina",
        titleFallback: `Level ${index + 1}`,
      })),
      { projectId: "proj_kart", titleFallback: "Blue shells never hit the leader" },
    ];
    expect(
      await accountFor(titleRequest("Blue shells never hit the leader"), { threads, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("is the default workspace's for a thread outside every project", async () => {
    const threads = [{ projectId: "proj_personal", titleFallback: "Where is the warp whistle?" }];
    expect(
      await accountFor(titleRequest("Where is the warp whistle?"), { threads, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("is the server's own login for a workspace without an account", async () => {
    const threads = [{ projectId: "proj_tetris", titleFallback: "The long bar never comes" }];
    expect(
      await accountFor(titleRequest("The long bar never comes"), { threads, openWorkspace: "hyrule" }),
    ).toBe("/accounts/server");
  });

  it("finds a thread whose first message was edited, in the prompt history", async () => {
    const threads = [{ projectId: "proj_kart", titleFallback: "Blue shells hit the leader" }];
    const history = [
      { projectId: "proj_ocarina", text: "Blue shells never hit the leader", scope: "thread" as const },
      ...Array.from({ length: 500 }, (_, index) => ({
        projectId: "proj_ocarina",
        text: `Level ${index + 1}`,
      })),
      { projectId: "proj_kart", text: "Blue shells\n  never hit the leader " },
    ];
    expect(
      await accountFor(titleRequest("Blue shells never hit the leader"), { threads, history, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("finds an edited first message too long for bb to put whole in the prompt", async () => {
    const history = [{ projectId: "proj_kart", text: `${LONG_TASK} and the credits roll early` }];
    expect(
      await accountFor(titleRequest(`${LONG_TASK} and the cre...`), { history, openWorkspace: "hyrule" }),
    ).toBe("/accounts/mario");
  });

  it("refuses a thread it cannot find, even with a workspace open", async () => {
    const { service } = await setup({}, { openWorkspace: "hyrule" });
    await expect(
      service.complete!(titleRequest("Blue shells never hit the leader"), options()),
    ).rejects.toThrow("could not tell which Claude account this thread runs on");
  });

  it("refuses a request laid out in a way it does not know", async () => {
    const threads = [{ projectId: "proj_kart", titleFallback: "Blue shells never hit the leader" }];
    const { service } = await setup({}, { threads, openWorkspace: "hyrule" });
    await expect(
      service.complete!("Name this thread: Blue shells never hit the leader", options()),
    ).rejects.toThrow("could not tell which Claude account this thread runs on");
  });

  it("refuses when threads of two accounts start alike", async () => {
    const threads = [
      { projectId: "proj_ocarina", titleFallback: "What do I say in the daily?" },
      { projectId: "proj_kart", titleFallback: "What do I say in the daily?" },
    ];
    const { service } = await setup({}, { threads, openWorkspace: "hyrule" });
    await expect(
      service.complete!(titleRequest("What do I say in the daily?"), options()),
    ).rejects.toThrow("could not tell which Claude account this thread runs on");
  });

  it("is the open workspace's for text of no thread: bb's sample and commit messages", async () => {
    const world = { openWorkspace: "mushroom-kingdom" };
    const sample = titleRequest("The settings page needs a dark mode toggle, and it should remember each user's choice across devices.");
    expect(await accountFor(sample, world)).toBe("/accounts/mario");
    expect(await accountFor(commitRequest("+ bombs"), world)).toBe("/accounts/mario");
  });

  it("asks for a workspace when text of no thread comes with none open", async () => {
    const { service } = await setup({}, { openWorkspace: null });
    await expect(
      service.complete!(commitRequest("+ bombs"), options()),
    ).rejects.toThrow("open a workspace first");
  });
});
