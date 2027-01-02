"use strict";

const { execSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

function runCi(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const read = options.readFileSync ?? readFileSync;
  const exec = options.execSync ?? execSync;
  const { checkCommand, formalCommand } = JSON.parse(read(join(cwd, ".agents/project.json"), "utf8"));
  if (typeof checkCommand !== "string" || !checkCommand.trim()) {
    throw new Error("Set checkCommand in .agents/project.json before merging");
  }
  exec(checkCommand, { cwd, stdio: "inherit" });
  if (formalCommand != null) {
    if (typeof formalCommand !== "string" || !formalCommand.trim()) {
      throw new Error("Expected a non-empty string or null for formalCommand");
    }
    exec(formalCommand, { cwd, stdio: "inherit" });
  }
}

module.exports = { runCi };

if (require.main === module) {
  runCi();
}
