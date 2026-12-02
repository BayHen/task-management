import { config } from "dotenv";
import { parseEnv } from "./config";
import { createApp } from "./app";
config({ path: "../../.env", quiet: true });
async function main() {
  const env = parseEnv(process.env);
  const app = await createApp(env);
  await app.listen(env.PORT, "0.0.0.0");
}
main().catch(() => {
  console.error(
    "API startup failed. Check environment configuration and database availability.",
  );
  process.exitCode = 1;
});
