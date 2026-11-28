import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { AdminStore, MIN_PASSWORD_LENGTH } from "./admins";

/**
 * Admin accounts, from the server's shell:
 *   pnpm --filter @gullymop/server admin add <username>      (adds, or changes the password)
 *   pnpm --filter @gullymop/server admin remove <username>
 *   pnpm --filter @gullymop/server admin list
 * The password is asked for without echo, or read from a single line on stdin when piped.
 */

const dataDir = resolve(process.env["GULLYMOP_DATA_DIR"] ?? "data");
const store = new AdminStore(dataDir);

function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return new Promise((res) => {
      const rl = createInterface({ input: process.stdin });
      rl.once("line", (line) => {
        res(line); // before close(), whose handler resolves with an empty string
        rl.close();
      });
      rl.once("close", () => res(""));
    });
  }
  return new Promise((res) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          res(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const [command, username] = process.argv.slice(2);
  switch (command) {
    case "list": {
      const admins = store.list();
      if (admins.length === 0) console.log("No admins yet. Add one with: admin add <username>");
      for (const a of admins) console.log(`${a.username}  (created ${new Date(a.createdAt).toISOString()})`);
      return;
    }
    case "add":
    case "passwd": {
      if (!username) throw new Error("Usage: admin add <username>");
      const first = await readSecret(`Password for ${username} (at least ${MIN_PASSWORD_LENGTH} characters): `);
      if (process.stdin.isTTY) {
        const second = await readSecret("Again: ");
        if (first !== second) throw new Error("The passwords did not match.");
      }
      const result = store.set(username, first);
      console.log(`Admin ${username.toLowerCase()} ${result}.`);
      return;
    }
    case "remove": {
      if (!username) throw new Error("Usage: admin remove <username>");
      console.log(store.remove(username) ? `Removed ${username.toLowerCase()}.` : `No admin named ${username}.`);
      return;
    }
    default:
      console.log("Usage: admin <add|passwd|remove|list> [username]");
      process.exitCode = command ? 1 : 0;
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
