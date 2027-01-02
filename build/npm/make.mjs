// Assemble the npm package: node build/npm/make.mjs <linux-x64 binary> <darwin-arm64 binary> <win32-x64 exe> <new output dir>
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [linux, darwin, windows, out] = process.argv.slice(2).map(p => p && resolve(p));
if (!linux || !darwin || !windows || !out) throw new Error("usage: make.mjs <linux-x64 binary> <darwin-arm64 binary> <win32-x64 exe> <new output dir>");
if (existsSync(out)) throw new Error(`output exists: ${out}`);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const version = /^version = "([^"]+)"/m.exec(readFileSync(join(root, "Cargo.toml"), "utf8"))?.[1];
if (!version) throw new Error("no version in Cargo.toml");

for (const [dir, bin] of [["linux-x64", linux], ["darwin-arm64", darwin], ["win32-x64", windows]]) {
  const name = dir === "win32-x64" ? "seamdeck.exe" : "seamdeck";
  mkdirSync(join(out, "bin", dir), { recursive: true });
  copyFileSync(bin, join(out, "bin", dir, name));
  chmodSync(join(out, "bin", dir, name), 0o755);
}
copyFileSync(join(here, "seamdeck.js"), join(out, "bin", "seamdeck.js"));
chmodSync(join(out, "bin", "seamdeck.js"), 0o755);
copyFileSync(join(root, "README.md"), join(out, "README.md"));
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: "seamdeck",
      version,
      description: "Find the code and the decisions behind it. A CLI and MCP server for coding agents.",
      license: "MIT",
      repository: { type: "git", url: "git+https://github.com/LuuKhoaHoc/seamdeck.git" },
      homepage: "https://github.com/LuuKhoaHoc/seamdeck",
      bugs: { url: "https://github.com/LuuKhoaHoc/seamdeck/issues" },
      bin: { seamdeck: "bin/seamdeck.js" },
      os: ["linux", "darwin", "win32"],
      cpu: ["x64", "arm64"],
      files: ["bin", "README.md", "LICENSE"],
      mcpName: "io.github.luukhoahoc/seamdeck",
      publishConfig: { access: "public", registry: "https://registry.npmjs.org/" },
    },
    null,
    2,
  ) + "\n",
);
console.log(`npm package ${version} at ${out}`);
