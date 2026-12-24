/** `npm run build`: Next.js everywhere, and on Cloudflare's build machines also the Worker around it */
import { spawnSync } from "node:child_process";

const command = process.env.WORKERS_CI ? "npx opennextjs-cloudflare build" : "npx next build";
process.exit(spawnSync(command, { stdio: "inherit", shell: true }).status ?? 1);
