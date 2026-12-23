import { createInterface } from "node:readline";
import { isSshSession, openBrowser } from "../accounts/browser-sign-in.mjs";
import { WORDS } from "../words/results.mjs";
import { statusDetails } from "../words/status.mjs";

export const print = (...lines) => void process.stdout.write(`${lines.flat().join("\n")}\n`);

/** Without a terminal nobody can type one: the browser's answer has to come by itself. */
function readLine(question, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("aborted"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    if (!process.stdin.isTTY) return;
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    signal.addEventListener("abort", () => lines.close(), { once: true });
    lines.question(question, (answer) => {
      lines.close();
      resolve(answer);
    });
  });
}

/** @type {import("../commands/types.d.mts").Front} */
export const TERMINAL = {
  notes: [],
  statusText: statusDetails,

  say(text, level) {
    print(text);
    if (level === "error") process.exitCode = 1;
  },

  /** Whoever typed the whole command meant it. */
  confirm: async () => true,

  signInPrompt(label, { browser, several }) {
    const isRemote = isSshSession();
    return {
      approve(request) {
        print(WORDS.approve(label, request));
        if (browser && !isRemote && !openBrowser(request.url))
          print(`[${label}] Could not open a browser; open the URL above manually.`);
        if (isRemote)
          print(
            `[${label}] SSH session: open the URL on your local machine, approve access, then paste the redirected http://127.0.0.1:... URL below.`,
          );
      },
      redirected: several
        ? undefined
        : (signal) =>
            readLine(
              `[${label}] Waiting for the browser callback (or paste the redirected URL and press Enter): `,
              signal,
            ),
    };
  },
};
