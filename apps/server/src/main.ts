import { loadConfig } from "./config";
import { startServer } from "./server";

const config = loadConfig();
const server = await startServer(config);

console.log(`Gullymop server listening on http://${config.host}:${server.port}`);
console.log(`  data:   ${config.dataDir}`);
console.log(`  client: ${config.clientDist ?? "(not built; run the client dev server instead)"}`);
console.log(`  rooms expire after ${config.idleDays} idle days`);

const stop = async (): Promise<void> => {
  await server.close();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
