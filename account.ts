// Picks the Claude account that writes a title. bb gives an AI service only the
// prompt, so the thread is found by its first message, which is in the prompt.
// The Workspaces plugin then says which account the thread's project runs on.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const PAGE_SIZE = 500;
// Ends a message that bb cut to fit.
const CUT_MARK = "...";
// bb cuts at 80 columns or more, and a character takes two at most. Anything
// shorter that ends in "..." was typed that way.
const SHORTEST_CUT = 40;
// What bb asks with no thread to find: a commit message, and the sample title
// of the "Test" button in Settings → AI services.
const THREADLESS_PROMPTS = [
  /^Write a concise git commit message for /,
  /^Task:\nThe settings page needs a dark mode toggle, and it should remember each user's choice across devices\.$/m,
];

const workspacesSchema = z.object({
  active: z.string().nullable(),
  defaultWorkspaceId: z.string(),
  projects: z.array(z.object({ id: z.string(), workspace: z.string() })),
});
// The CLAUDE_CONFIG_DIR of each workspace; null is the server's own login.
const accountsSchema = z.object({
  byWorkspace: z.record(z.string(), z.string().nullable()),
});

interface Task {
  text: string;
  /** The commands and skills that bb took out of the text. */
  skills: string[];
}

const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The first message that a title prompt is about. */
function readTask(prompt: string): Task | undefined {
  const text = /^Task:\n(.+)$/m.exec(prompt)?.[1];
  if (text === undefined) return undefined;
  const skills =
    /^The prompt invokes these commands or skills: (.+?)\. They name/m.exec(
      prompt,
    )?.[1];
  return { text, skills: skills?.split(", ") ?? [] };
}

/** Compares two copies of a message, either of which bb may have cut. */
function sameMessage(one: string, other: string): boolean {
  if (one === other) return true;
  const [short, long] =
    one.length < other.length ? [one, other] : [other, one];
  return (
    short.length >= SHORTEST_CUT &&
    short.endsWith(CUT_MARK) &&
    long.startsWith(short.slice(0, -CUT_MARK.length))
  );
}

function isFirstMessage(message: string, task: Task): boolean {
  const withoutSkills = task.skills.reduce(
    (text, skill) => text.replaceAll(skill, ""),
    message,
  );
  // bb leaves the skills in a message that has nothing else.
  return [message, withoutSkills].some((text) =>
    sameMessage(onOneLine(text), task.text),
  );
}

/** The first message of every thread, in each copy bb keeps of it. */
async function* firstMessages(bb: BbPluginApi, signal: AbortSignal) {
  // titleFallback: the beginning of the message the thread was created with.
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const threads = await bb.sdk.threads.list({
      includeHidden: true,
      limit: PAGE_SIZE,
      offset,
      signal,
    });
    for (const { projectId, titleFallback } of threads) {
      if (titleFallback !== null) yield { projectId, message: titleFallback };
    }
    if (threads.length < PAGE_SIZE) break;
  }
  // The prompt history: only messages the user typed, as edited since then.
  const history = bb.sdk.experimental_promptHistory;
  const query = { limit: String(PAGE_SIZE), signal };
  let page = await history.list(query);
  for (;;) {
    for (const { input, projectId, scope } of page.entries) {
      // "project" marks the message that started a thread.
      if (scope !== "project") continue;
      const texts = input.flatMap((part) =>
        part.type === "text" ? [part.text] : [],
      );
      yield { projectId, message: texts.join(" ") };
    }
    if (page.nextCursor === null) return;
    page = await history.list({ ...query, cursor: page.nextCursor });
  }
}

/**
 * The CLAUDE_CONFIG_DIR to answer `prompt` with, or null for the server's own
 * login. Text goes only to the account its thread runs on, so this throws when
 * that is not clear. Threadless prompts follow the workspace open in bb.
 */
export async function claudeAccount(
  bb: BbPluginApi,
  prompt: string,
  signal: AbortSignal,
): Promise<string | null> {
  const askWorkspaces = <T>(method: string, outputSchema: z.ZodType<T>) =>
    bb.sdk.plugins.callRpc({
      pluginId: "workspaces",
      method,
      input: null,
      outputSchema,
      signal,
    });
  const [workspaces, { byWorkspace }] = await Promise.all([
    askWorkspaces("workspaces_state", workspacesSchema),
    askWorkspaces("accounts_state", accountsSchema),
  ]);

  if (THREADLESS_PROMPTS.some((threadless) => threadless.test(prompt))) {
    if (workspaces.active === null) {
      throw new Error(
        "no thread tells which Claude account to use here, so open a workspace first",
      );
    }
    return byWorkspace[workspaces.active] ?? null;
  }

  const task = readTask(prompt);
  const workspaceOf = new Map(
    workspaces.projects.map(({ id, workspace }) => [id, workspace]),
  );
  const accounts = new Set<string | null>();
  for await (const { projectId, message } of firstMessages(bb, signal)) {
    if (task === undefined || !isFirstMessage(message, task)) continue;
    const workspace =
      workspaceOf.get(projectId) ?? workspaces.defaultWorkspaceId;
    accounts.add(byWorkspace[workspace] ?? null);
  }
  const [account] = accounts;
  if (account === undefined || accounts.size > 1) {
    throw new Error(
      "could not tell which Claude account this thread runs on, so nothing was sent to Claude",
    );
  }
  return account;
}
