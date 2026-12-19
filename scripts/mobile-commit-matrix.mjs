#!/usr/bin/env node

import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// One job resolves the webhook payload, leaving 255 build jobs under GitHub's
// 256-job workflow-run matrix ceiling.
export const MAX_MATRIX_COMMITS = 255;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const ZERO_SHA = /^0{40}$/;

export function commitShasForRun({ eventName, event, dispatchSha = '', fallbackSha = '' }) {
  if (eventName === 'workflow_dispatch') {
    const selected = dispatchSha.trim() || fallbackSha.trim();
    if (!SHA_PATTERN.test(selected)) {
      throw new Error('Manual runs require a full 40-character commit SHA (or the branch head).');
    }
    return [selected.toLowerCase()];
  }

  if (eventName !== 'push') {
    throw new Error(`Unsupported mobile CI event: ${eventName}`);
  }

  if (event.deleted || ZERO_SHA.test(event.after ?? '')) return [];

  const commits = event.commits;
  if (!Array.isArray(commits) || commits.length === 0) {
    throw new Error(
      'GitHub did not include pushed commit SHAs in this event payload; no build was started. '
      + 'Dispatch a run for each full commit SHA to recover the missing coverage.',
    );
  }

  const shas = [];
  const seen = new Set();
  for (const commit of commits) {
    const sha = commit?.id;
    if (typeof sha !== 'string' || !SHA_PATTERN.test(sha)) {
      throw new Error('The push event contained a commit without a full 40-character SHA.');
    }
    const normalized = sha.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      shas.push(normalized);
    }
  }

  if (shas.length > MAX_MATRIX_COMMITS) {
    throw new Error(
      `This push contains ${shas.length} distinct commits; the supported per-platform `
      + `matrix limit is ${MAX_MATRIX_COMMITS}. Split the push into smaller pushes; `
      + 'no commit was silently omitted.',
    );
  }
  return shas;
}

export function commitMatrix(shas, runNumber = 1) {
  return {
    include: shas.map((sha, index) => ({
      sha,
      index,
      build_number: (runNumber * MAX_MATRIX_COMMITS) + index + 1,
      version: `0.1.0-${sha.slice(0, 8)}`,
    })),
  };
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? '';
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const shas = commitShasForRun({
    eventName,
    event,
    dispatchSha: process.env.MOBILE_COMMIT_SHA ?? '',
    fallbackSha: process.env.GITHUB_SHA ?? '',
  });
  const runNumber = Number(process.env.GITHUB_RUN_NUMBER ?? '1');
  if (!Number.isSafeInteger(runNumber) || runNumber < 1) throw new Error('GITHUB_RUN_NUMBER must be a positive integer.');
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) throw new Error('GITHUB_OUTPUT is missing.');
  appendFileSync(outputPath, `has_commits=${shas.length > 0}\n`);
  const matrix = shas.length > 0
    ? commitMatrix(shas, runNumber)
    : { include: [{ sha: '', index: 0, build_number: runNumber * MAX_MATRIX_COMMITS + 1, version: 'skip' }] };
  appendFileSync(outputPath, `matrix=${JSON.stringify(matrix)}\n`);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath && shas.length > 0) {
    appendFileSync(
      summaryPath,
      `### Per-commit native build coverage\n\nThis run will build ${shas.length} commit SHA(s):\n${shas.map((sha) => `- \`${sha}\``).join('\n')}\n`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
