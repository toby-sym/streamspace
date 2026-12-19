import test from 'node:test';
import assert from 'node:assert/strict';
import { commitMatrix, commitShasForRun, MAX_MATRIX_COMMITS } from './mobile-commit-matrix.mjs';

const sha = (digit) => digit.repeat(40);

test('a push creates one matrix entry for every pushed commit, in push order', () => {
  const commits = [sha('a'), sha('b'), sha('c')].map((id) => ({ id }));
  const shas = commitShasForRun({ eventName: 'push', event: { commits } });
  assert.deepEqual(shas, [sha('a'), sha('b'), sha('c')]);
  assert.deepEqual(commitMatrix(shas, 10), {
    include: [
      { sha: sha('a'), index: 0, build_number: 2551, version: '0.1.0-aaaaaaaa' },
      { sha: sha('b'), index: 1, build_number: 2552, version: '0.1.0-bbbbbbbb' },
      { sha: sha('c'), index: 2, build_number: 2553, version: '0.1.0-cccccccc' },
    ],
  });
});

test('duplicate push payload SHAs are only processed once', () => {
  assert.deepEqual(
    commitShasForRun({ eventName: 'push', event: { commits: [{ id: sha('a') }, { id: sha('a') }] } }),
    [sha('a')],
  );
});

test('manual dispatch selects the requested SHA or the selected branch head', () => {
  assert.deepEqual(
    commitShasForRun({ eventName: 'workflow_dispatch', event: {}, dispatchSha: sha('b'), fallbackSha: sha('a') }),
    [sha('b')],
  );
  assert.deepEqual(
    commitShasForRun({ eventName: 'workflow_dispatch', event: {}, fallbackSha: sha('a') }),
    [sha('a')],
  );
});

test('branch deletion is a no-op and an incomplete push fails closed', () => {
  assert.deepEqual(commitShasForRun({ eventName: 'push', event: { deleted: true, after: '0'.repeat(40) } }), []);
  assert.throws(
    () => commitShasForRun({ eventName: 'push', event: { commits: [] } }),
    /no build was started/,
  );
});

test('invalid SHAs and matrix overflow fail instead of omitting work', () => {
  assert.throws(
    () => commitShasForRun({ eventName: 'push', event: { commits: [{ id: 'short' }] } }),
    /full 40-character SHA/,
  );
  const commits = Array.from({ length: MAX_MATRIX_COMMITS + 1 }, (_, i) => ({ id: i.toString(16).padStart(40, '0') }));
  assert.throws(
    () => commitShasForRun({ eventName: 'push', event: { commits } }),
    /no commit was silently omitted/,
  );
});
