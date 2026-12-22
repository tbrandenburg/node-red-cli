"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateAudit } = require("../../scripts/audit");

const advisoryId = "GHSA-3g3m-2fjr-6pw4";
const installedPath = "node_modules/npm/node_modules/glob";
const expiry = "2027-01-21T00:00:00.000Z";
const now = new Date("2026-12-22T00:00:00.000Z");

function fixture() {
  const direct = {
    name: "glob",
    dependency: "glob",
    url: `https://github.com/advisories/${advisoryId}`,
    severity: "moderate"
  };
  const lock = {
    packages: {
      [installedPath]: { version: "13.0.6", inBundle: true },
      "node_modules/npm": { version: "11.21.3" }
    }
  };
  const policy = [
    {
      package: "glob",
      path: installedPath,
      version: "13.0.6",
      expires: expiry,
      reason: "Bundled dependency; upstream fix pending.",
      upstream: "https://github.com/npm/cli/issues/10299",
      advisories: [{ id: advisoryId, severity: "moderate" }]
    }
  ];
  const report = {
    auditReportVersion: 2,
    vulnerabilities: {
      glob: { name: "glob", severity: "moderate", nodes: [installedPath], via: [direct] },
      npm: { name: "npm", severity: "moderate", nodes: ["node_modules/npm"], via: ["glob"] }
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 2, high: 0, critical: 0, total: 2 } }
  };
  return { report, lock, policy };
}

function check({ report, lock, policy }, time = now) {
  return evaluateAudit(report, lock, policy, time);
}

test("audit accepts only an exact, unexpired bundled advisory and its propagated finding", () => {
  const result = check(fixture());
  assert.deepEqual(result.failures, []);
  assert.equal(result.accepted.length, 1);
  assert.deepEqual(result.unused, []);
});

test("audit rejects a new advisory even on an already accepted package", () => {
  const f = fixture();
  f.report.vulnerabilities.glob.via.push({
    ...f.report.vulnerabilities.glob.via[0],
    url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc"
  });
  assert.match(check(f).failures.join("\n"), /Unapproved advisory/);
});

test("audit rejects an expired exception exactly at the expiry deadline", () => {
  assert.match(check(fixture(), new Date(expiry)).failures.join("\n"), /Expired exception/);
});

test("audit rejects a changed version, severity, or an extra non-bundled copy", () => {
  const version = fixture();
  version.lock.packages[installedPath].version = "13.0.7";
  assert.match(check(version).failures.join("\n"), /Exception scope/);
  const severity = fixture();
  severity.report.vulnerabilities.glob.via[0].severity = "high";
  assert.match(check(severity).failures.join("\n"), /Exception scope/);
  const location = fixture();
  location.report.vulnerabilities.glob.nodes.push("node_modules/glob");
  location.lock.packages["node_modules/glob"] = { version: "13.0.6" };
  assert.match(check(location).failures.join("\n"), /Unexpected vulnerable package location/);
  assert.match(check(location).failures.join("\n"), /Exception scope/);
});

test("audit fails closed on registry errors, inconsistent counts and unknown graph references", () => {
  const error = fixture();
  error.report = { error: { code: "E503" } };
  assert.match(check(error).failures.join("\n"), /invalid npm audit/);
  const count = fixture();
  count.report.metadata.vulnerabilities.total = 0;
  assert.match(check(count).failures.join("\n"), /counts do not match/);
  const missing = fixture();
  missing.report.vulnerabilities.npm.via.push("missing");
  assert.match(check(missing).failures.join("\n"), /Missing audit dependency reference/);
  const cycle = fixture();
  cycle.report.vulnerabilities.glob.via = ["npm"];
  assert.match(check(cycle).failures.join("\n"), /No direct advisory found/);
});

test("audit flags unused exceptions when a clean report replaces old findings", () => {
  const f = fixture();
  f.report.vulnerabilities = {};
  f.report.metadata.vulnerabilities.moderate = 0;
  f.report.metadata.vulnerabilities.total = 0;
  const result = check(f, new Date(expiry));
  assert.deepEqual(result.failures, []);
  assert.equal(result.accepted.length, 0);
  assert.deepEqual(result.unused, [`glob:${advisoryId}`]);
});

test("audit rejects malformed or duplicated policy entries", () => {
  const invalidDate = fixture();
  invalidDate.policy[0].expires = "2027-02-31T00:00:00.000Z";
  assert.match(check(invalidDate).failures.join("\n"), /Invalid audit exception/);
  const duplicate = fixture();
  duplicate.policy.push(duplicate.policy[0]);
  assert.match(check(duplicate).failures.join("\n"), /Duplicate exception/);
});
