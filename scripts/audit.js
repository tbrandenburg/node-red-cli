"use strict";

const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const severities = ["info", "low", "moderate", "high", "critical"];
const advisoryUrl = /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/;
const rootPaths = new Set([
  "node_modules/npm",
  "node_modules/node-red",
  "node_modules/@node-red/registry",
  "node_modules/@node-red/runtime"
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A report can contain both direct advisories and string-valued references to
// vulnerable dependencies (meta-vulnerabilities). Validate every direct
// advisory and its exact installed location; never whitelist parent names.
function evaluateAudit(report, lock, policy, now = new Date()) {
  const failures = [];
  const accepted = [];
  const unused = [];
  const exceptions = new Map();
  const used = new Set();
  const reject = (message) => failures.push(message);

  if (!Array.isArray(policy) || !isRecord(lock?.packages) || !Number.isFinite(now.getTime())) {
    return { failures: ["Invalid audit policy, lockfile or clock"], accepted, unused };
  }
  for (const rule of policy) {
    const validExpiry =
      typeof rule?.expires === "string" &&
      /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(rule.expires) &&
      Number.isFinite(Date.parse(rule.expires)) &&
      new Date(rule.expires).toISOString() === rule.expires;
    if (
      !isRecord(rule) ||
      typeof rule.package !== "string" ||
      rule.path !== `node_modules/npm/node_modules/${rule.package}` ||
      typeof rule.version !== "string" ||
      !rule.version ||
      !validExpiry ||
      typeof rule.reason !== "string" ||
      !rule.reason.trim() ||
      typeof rule.upstream !== "string" ||
      !rule.upstream.startsWith("https://github.com/") ||
      !Array.isArray(rule.advisories) ||
      !rule.advisories.length
    ) {
      reject("Invalid audit exception rule");
      continue;
    }
    for (const advisory of rule.advisories) {
      if (
        !isRecord(advisory) ||
        typeof advisory.id !== "string" ||
        !advisoryUrl.test(`https://github.com/advisories/${advisory.id}`) ||
        !severities.includes(advisory.severity)
      ) {
        reject(`Invalid advisory exception for ${rule.package}`);
        continue;
      }
      const key = `${rule.package}:${advisory.id}`;
      if (exceptions.has(key)) reject(`Duplicate exception: ${key}`);
      exceptions.set(key, { ...rule, severity: advisory.severity });
    }
  }

  const findings = report?.vulnerabilities;
  const totals = report?.metadata?.vulnerabilities;
  if (report?.error || report?.auditReportVersion !== 2 || !isRecord(findings) || !isRecord(totals)) {
    reject("Missing or invalid npm audit v2 report");
    return { failures, accepted, unused };
  }
  const entries = Object.entries(findings);
  const direct = new Set();
  const references = new Map();
  const counts = Object.fromEntries(severities.map((severity) => [severity, 0]));
  for (const [name, finding] of entries) {
    if (
      !isRecord(finding) ||
      finding.name !== name ||
      !severities.includes(finding.severity) ||
      !Array.isArray(finding.via) ||
      !finding.via.length ||
      !Array.isArray(finding.nodes) ||
      !finding.nodes.length
    ) {
      reject(`Malformed audit entry: ${name}`);
      continue;
    }
    counts[finding.severity]++;
    const parents = [];
    references.set(name, parents);
    for (const node of finding.nodes) {
      const installed = lock.packages[node];
      const bundled = node === `node_modules/npm/node_modules/${name}` && installed?.inBundle === true;
      const approvedRoot = node === `node_modules/${name}` && rootPaths.has(node) && installed;
      if (!bundled && !approvedRoot) reject(`Unexpected vulnerable package location: ${name} (${node})`);
    }
    for (const via of finding.via) {
      if (typeof via === "string") {
        if (!Object.hasOwn(findings, via)) reject(`Missing audit dependency reference: ${name} -> ${via}`);
        parents.push(via);
        continue;
      }
      direct.add(name);
      const id = typeof via?.url === "string" && via.url.match(advisoryUrl)?.[1];
      if (!isRecord(via) || via.name !== name || via.dependency !== name || !id) {
        reject(`Unknown or malformed advisory for ${name}`);
        continue;
      }
      const key = `${name}:${id}`;
      const exception = exceptions.get(key);
      if (!exception) {
        reject(`Unapproved advisory: ${key}`);
        continue;
      }
      used.add(key);
      const installed = lock.packages[exception.path];
      if (now.getTime() >= Date.parse(exception.expires)) {
        reject(`Expired exception: ${key} (${exception.expires})`);
      } else if (
        finding.nodes.length !== 1 ||
        finding.nodes[0] !== exception.path ||
        installed?.inBundle !== true ||
        installed.version !== exception.version ||
        via.severity !== exception.severity
      ) {
        reject(`Exception scope or severity changed: ${key}`);
      } else {
        accepted.push(`${key} (${exception.version}; expires ${exception.expires})`);
      }
    }
  }

  // Fail closed on incomplete or unrecognised dependency graphs. Cycles are
  // allowed only when there is a path to an actual advisory.
  for (const [name] of entries) {
    const pending = [name];
    const visited = new Set();
    let hasDirect = false;
    while (pending.length) {
      const current = pending.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      if (direct.has(current)) hasDirect = true;
      pending.push(...(references.get(current) || []));
    }
    if (!hasDirect) reject(`No direct advisory found for ${name}`);
  }
  if (
    totals.total !== entries.length ||
    severities.some((severity) => totals[severity] !== counts[severity])
  ) {
    reject("Audit report counts do not match its findings");
  }
  for (const key of exceptions.keys()) {
    if (!used.has(key)) unused.push(key);
  }
  return { failures, accepted, unused };
}

function main() {
  // npm run sets npm_execpath on all platforms, including Windows; do not
  // depend on shell command resolution or silently use a different npm.
  if (!process.env.npm_execpath) throw new Error("Run this check via npm run audit:policy");
  const root = path.resolve(__dirname, "..");
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const policy = JSON.parse(readFileSync(path.join(__dirname, "audit-exceptions.json"), "utf8"));
  const result = spawnSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "audit",
      "--json",
      "--audit-level=info",
      "--include=dev",
      "--include=optional",
      "--include=peer"
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 180_000 }
  );
  // Always print the complete unfiltered report, even when exceptions apply.
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || result.signal || ![0, 1].includes(result.status)) {
    throw new Error(
      `npm audit did not complete successfully: ${result.error?.message || result.signal || result.status}`
    );
  }
  const report = JSON.parse(result.stdout);
  if (result.status !== (report.metadata?.vulnerabilities?.total === 0 ? 0 : 1)) {
    throw new Error("npm audit exit status does not match the report");
  }
  const { failures, accepted, unused } = evaluateAudit(report, lock, policy);
  for (const entry of accepted) console.warn(`TEMPORARILY ACCEPTED: ${entry}`);
  for (const entry of unused) console.warn(`Unused exception; review/remove: ${entry}`);
  for (const entry of failures) console.error(`AUDIT BLOCKED: ${entry}`);
  if (accepted.length && process.env.GITHUB_ACTIONS === "true") {
    console.warn(
      `::warning title=Dependency audit::${accepted.length} time-limited advisory exceptions remain; see the full report.`
    );
  }
  if (failures.length) process.exitCode = 1;
  else if (accepted.length) {
    console.log(`Audit policy passed; ${accepted.length} known advisory exceptions remain (not fixed).`);
  } else console.log("Audit policy passed; no vulnerabilities reported.");
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`AUDIT BLOCKED: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { evaluateAudit };
