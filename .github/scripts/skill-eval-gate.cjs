"use strict";

const nodeFs = require("node:fs");
const { execFileSync: nodeExecFileSync } = require("node:child_process");
const { isAbsolute, join } = require("node:path");

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runSkillEvalGate({
  github,
  context,
  cwd = process.cwd(),
  env = process.env,
  fs = nodeFs,
  execFileSync = nodeExecFileSync,
  sleep = defaultSleep,
} = {}) {
  const { pull_request, merge_group } = context.payload;
  const base = pull_request?.base.sha ?? merge_group.base_sha;
  const sha = pull_request?.head.sha ?? merge_group.head_sha;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", cwd });
  const at = (path) => join(cwd, path);
  // Include removals and both sides of renames under instruction paths.
  const localSkill = (path) => /^skills\/[^/]+\/skill\.md$/i.test(path);
  const paths = git(
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "HEAD",
    "--",
    "AGENTS.md",
    "CLAUDE.md",
    ".claude",
    ".agents/skills",
    ".agents/evals",
    ":(icase)skills",
  )
    .split("\0")
    .filter(Boolean);
  const tracked = git("ls-files", "-z", "--", ".agents/skills", ":(icase)skills").split("\0").filter(Boolean);

  const lstat = (path) => {
    try {
      return fs.lstatSync(at(path));
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw err;
    }
  };
  const assertRealDir = (path) => {
    const stat = lstat(path);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`${path} must be a real directory`);
    }
  };
  const assertRealFile = (path) => {
    const stat = fs.lstatSync(at(path));
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Expected a file at ${path}`);
  };
  const read = (path) => {
    assertRealFile(path);
    return fs.readFileSync(at(path), "utf8");
  };
  // Case-sensitive CI must also catch paths that alias a skill on other checkouts.
  const hasSkillsRoot = tracked.some((path) => path === "skills" || path.startsWith("skills/"));
  for (const path of tracked) {
    if (!/^skills(?:\/|$)/i.test(path)) continue;
    const [root, , file, nested] = path.split("/");
    const isSkillFile = file?.toLowerCase() === "skill.md";
    if (root !== "skills" && (isSkillFile || hasSkillsRoot || lstat(root)?.isSymbolicLink())) {
      throw new Error(`${path} collides with skills`);
    }
    if (isSkillFile && (file !== "SKILL.md" || nested !== undefined)) {
      throw new Error(`${path} collides with SKILL.md`);
    }
  }

  // A new directory link has no SKILL.md in the diff. Never follow it to decide whether it contains one.
  const local = tracked.filter(localSkill);
  const root = lstat("skills");
  if (root?.isSymbolicLink() || root?.isDirectory() || local.length) {
    assertRealDir("skills");
    const parents = new Set(local.map((path) => path.slice(0, path.lastIndexOf("/"))));
    for (const name of fs.readdirSync(at("skills"))) {
      const entry = `skills/${name}`;
      if (lstat(entry)?.isSymbolicLink()) parents.add(entry);
    }
    for (const parent of parents) assertRealDir(parent);
  }
  const changes = paths.filter((path) => !/^skills(?:\/|$)/i.test(path) || localSkill(path));
  if (!changes.length) {
    // A tracked link can point at a changed file outside the paths covered by the diff.
    for (const path of local) assertRealFile(path);
    return;
  }

  const agentsMd = lstat("AGENTS.md");
  if (agentsMd && (agentsMd.isSymbolicLink() || !agentsMd.isFile())) {
    throw new Error("AGENTS.md must be a regular file");
  }
  assertRealDir(".agents");
  assertRealDir(".agents/skills");
  for (const entry of fs.readdirSync(at(".agents/skills"))) {
    assertRealDir(`.agents/skills/${entry}`);
  }
  const skills = tracked.filter((path) => path.startsWith(".agents/skills/") && path.endsWith("/SKILL.md"));
  skills.push(...local);
  if (!skills.length) throw new Error("No skills found");
  for (const path of skills) {
    const text = read(path).replace(/\r\n/g, "\n");
    if (!/^---\n[\s\S]+?\n---(?:\n|$)/.test(text) || text.replace(/\n$/, "").split("\n").length > 120) {
      throw new Error(`${path} needs YAML frontmatter and at most 120 lines`);
    }
  }

  assertRealDir(".agents/evals");
  const files = fs.readdirSync(at(".agents/evals")).filter((file) => file.endsWith(".json"));
  if (!files.length) throw new Error("No eval JSON found");
  const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
  for (const file of files) {
    const data = JSON.parse(read(`.agents/evals/${file}`));
    const cases = Array.isArray(data) ? data : data?.cases;
    if (!Array.isArray(cases) || !cases.length) throw new Error(`No cases in ${file}`);
    for (const item of cases) {
      if (
        !["id", "title", "prompt", "targetSkill"].every((key) => nonempty(item?.[key])) ||
        !Array.isArray(item.rubric) ||
        !item.rubric.length ||
        !item.rubric.every(nonempty) ||
        (item.verificationCommand !== undefined && typeof item.verificationCommand !== "string")
      ) {
        throw new Error(`Invalid eval case in ${file}`);
      }
    }
  }

  const instructionChanged = changes.some(
    (path) =>
      path === "AGENTS.md" ||
      path === "CLAUDE.md" ||
      path === ".claude" ||
      path.startsWith(".claude/") ||
      path.startsWith(".agents/skills/") ||
      localSkill(path),
  );
  if (!instructionChanged) return;

  const claudeMd = lstat("CLAUDE.md");
  if (claudeMd) {
    if (!claudeMd.isFile() || claudeMd.isSymbolicLink()) throw new Error("CLAUDE.md must be a regular file");
    const pointer = read("CLAUDE.md").replace(/\r\n/g, "\n");
    if (!pointer.includes("AGENTS.md")) throw new Error("CLAUDE.md must point at AGENTS.md");
    if (pointer.replace(/\n$/, "").split("\n").length > 120) throw new Error("CLAUDE.md exceeds 120 lines");
  } else if (changes.includes("CLAUDE.md") || lstat(".claude")) {
    throw new Error("Expected a file at CLAUDE.md");
  }

  const claudeDir = lstat(".claude");
  if (claudeDir) {
    if (claudeDir.isSymbolicLink() || !claudeDir.isDirectory()) {
      throw new Error(".claude must be a real directory");
    }
    const skillsDir = lstat(".claude/skills");
    if (skillsDir) {
      if (skillsDir.isSymbolicLink() || !skillsDir.isDirectory()) {
        throw new Error(".claude/skills must be a real directory");
      }
      for (const name of fs.readdirSync(at(".claude/skills"))) {
        const entry = `.claude/skills/${name}`;
        const stat = fs.lstatSync(at(entry));
        const expected = `../../.agents/skills/${name}`;
        const rawTarget = stat.isSymbolicLink() ? fs.readlinkSync(at(entry)) : "";
        const target = process.platform === "win32" ? rawTarget.replaceAll("\\", "/") : rawTarget;
        if (!stat.isSymbolicLink() || isAbsolute(target) || target !== expected) {
          throw new Error(`${entry} must be a relative symlink to ${expected}`);
        }
        assertRealDir(`.agents/skills/${name}`);
        const canonical = lstat(`.agents/skills/${name}/SKILL.md`);
        if (!canonical || canonical.isSymbolicLink() || !canonical.isFile()) {
          throw new Error(`Missing canonical skill at .agents/skills/${name}/SKILL.md`);
        }
      }
    }
  }

  const app_id = Number(env.EVAL_APP_ID);
  if (!Number.isSafeInteger(app_id) || app_id <= 0) {
    if (env.SKILL_EVAL_MODE === "structural") return;
    if (!["blinded", "status"].includes(env.SKILL_EVAL_MODE)) {
      throw new Error("Set EVAL_APP_ID, SKILL_EVAL_MODE=blinded, or SKILL_EVAL_MODE=structural");
    }
    const trustedCreator = (env.EVAL_STATUS_CREATOR || context.repo.owner || "").trim().toLowerCase();
    if (!trustedCreator) throw new Error("A trusted status creator is required");
    const trustedStatus = async (ref) => {
      const { data } = await github.rest.repos.listCommitStatusesForRef({ ...context.repo, ref, per_page: 100 });
      // The API lists newest first. A pending result supersedes older successes.
      return data.find((s) => s.context === "blinded-skill-eval" && s.creator?.login?.toLowerCase() === trustedCreator);
    };
    const queued = !pull_request && merge_group?.head_ref?.match(/^refs\/heads\/gh-readonly-queue\/.*\/pr-(\d+)-/);
    for (let attempt = 0; attempt < 40; attempt++) {
      let status = await trustedStatus(sha);
      if (!status && queued) {
        const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: Number(queued[1]) });
        git("merge-base", "--is-ancestor", pr.head.sha, "HEAD");
        status = await trustedStatus(pr.head.sha);
      }
      if (status?.state === "success") return;
      if (status?.state === "failure" || status?.state === "error")
        throw new Error(`Blinded skill eval failed for ${sha}`);
      if (attempt < 39) await sleep(15000);
    }
    throw new Error(`No passing blinded-skill-eval status for ${sha}`);
  }
  // The judge and this gate can start together, especially on merge groups.
  for (let attempt = 0; attempt < 40; attempt++) {
    const { data } = await github.rest.checks.listForRef({
      ...context.repo,
      ref: sha,
      app_id,
      check_name: "blinded-skill-eval",
      filter: "latest",
    });
    const run = data.check_runs[0];
    if (run?.status === "completed") {
      if (run.app?.id === app_id && run.head_sha === sha && run.conclusion === "success") return;
      break;
    }
    await sleep(15000);
  }
  throw new Error(`No passing blinded-skill-eval for ${sha}`);
}

module.exports = { runSkillEvalGate };
