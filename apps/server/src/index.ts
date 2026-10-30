import { createApp } from "./app.js";
import { openLocalStore } from "./storage/local-store.js";

const store = openLocalStore();
store.recoverInterruptedScans(new Date().toISOString());
const app = createApp({ store });
const port = Number(process.env.PORT ?? 3001);

try {
  await app.listen({ host: "127.0.0.1", port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
