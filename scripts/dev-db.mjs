// Starts a real, persistent PostgreSQL server for local development using the
// `embedded-postgres` binaries (no Docker / system install needed).
// Data lives in ./.pgdata and survives restarts.
//
//   npm run db:start      (leave running in its own terminal)
//
// In production point DATABASE_URL at any hosted Postgres (Neon, Supabase, RDS...).
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";
import path from "node:path";

const dataDir = path.resolve(".pgdata");
const port = Number(process.env.PG_PORT ?? 5433);

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: "prowider",
  password: "prowider",
  port,
  persistent: true,
});

const firstRun = !existsSync(path.join(dataDir, "PG_VERSION"));
if (firstRun) {
  console.log("Initialising new PostgreSQL cluster in", dataDir);
  await pg.initialise();
}
await pg.start();
if (firstRun) {
  await pg.createDatabase("prowider");
}
console.log(`PostgreSQL ready on postgresql://prowider:prowider@localhost:${port}/prowider`);
console.log("Press Ctrl+C to stop.");

const shutdown = async () => {
  console.log("\nStopping PostgreSQL...");
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// keep process alive
setInterval(() => {}, 1 << 30);
