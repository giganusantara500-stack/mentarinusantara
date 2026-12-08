import { spawn } from "node:child_process";

const child = spawn("npx", ["vite", "build"], {
  stdio: "inherit",
  shell: true,
  env: {
    ...process.env,
    VITE_API_BASE: "https://mentarininusantara.giganusantara500.workers.dev",
  },
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
