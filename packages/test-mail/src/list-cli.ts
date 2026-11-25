import { FIXTURE_USERS } from "./fixtures.js";
import { listFolder } from "./list.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const user = args[0] ?? FIXTURE_USERS[0];
const folder = args[1] ?? "INBOX";
const messages = await listFolder(user, folder);
process.stdout.write(`${user} ${folder}: ${messages.length} messages\n`);
for (const m of messages) {
  process.stdout.write(`${m.uid}\t${m.flags.join(" ") || "-"}\t${m.subject}\n`);
}
