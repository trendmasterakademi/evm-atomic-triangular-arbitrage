const { execSync } = require("child_process");

const list = JSON.parse(execSync("pm2 jlist").toString());
for (const p of list) {
  console.log(`ID: ${String(p.pm_id).padStart(2)} | ${p.name.padEnd(30)} | CWD: ${p.pm2_env.pm_cwd} | SCRIPT: ${p.pm2_env.pm_exec_path}`);
}
process.exit(0);
