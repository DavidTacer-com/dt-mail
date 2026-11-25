import { seedAll } from "./seed.js";

const result = await seedAll();
for (const [user, count] of Object.entries(result)) {
  process.stdout.write(`seeded ${user}: ${count} messages\n`);
}
