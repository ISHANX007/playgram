import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPromoteUpdate, buildRolloutUpdate, nextStep, percent, releaseKey, RolloutError, stagedRelease, summarizeTrack } from '../../src/rollout.js';

const track = (releases) => ({ track: 'production', releases });
const staged = (extra = {}) => ({ name: '2.0', versionCodes: ['20'], status: 'inProgress', userFraction: 0.1, releaseNotes: [{ language: 'en-US', text: 'hi' }], ...extra });
const live = { name: '1.0', versionCodes: ['10'], status: 'completed' };

test('percent formats fractions', () => {
  assert.equal(percent(0.05), '5%');
  assert.equal(percent(0.015), '1.5%');
  assert.equal(percent(1), '100%');
  assert.equal(percent(undefined), '100%');
});

test('nextStep picks the next percentage above the current fraction', () => {
  assert.equal(nextStep(0.01, [1, 5, 20, 100]), 0.05);
  assert.equal(nextStep(0.05, [1, 5, 20, 100]), 0.2);
  assert.equal(nextStep(0.2, [1, 5, 20, 100]), 1);
  assert.equal(nextStep(1, [1, 5, 20, 100]), null);
  assert.equal(nextStep(0.07, [1, 5, 20]), 0.2);
});

test('releaseKey sorts version codes', () => {
  assert.equal(releaseKey({ versionCodes: [31, '30'] }), '30,31');
});

test('set sends only the staged release with new fraction and keeps notes', () => {
  const body = buildRolloutUpdate(track([staged(), live]), { action: 'set', fraction: 0.5 });
  assert.deepEqual(body, { releases: [{ versionCodes: ['20'], name: '2.0', releaseNotes: [{ language: 'en-US', text: 'hi' }], status: 'inProgress', userFraction: 0.5 }] });
});

test('set to 100% completes the release without userFraction', () => {
  const body = buildRolloutUpdate(track([staged(), live]), { action: 'set', fraction: 1 });
  assert.equal(body.releases[0].status, 'completed');
  assert.equal('userFraction' in body.releases[0], false);
});

test('halt and resume keep the fraction', () => {
  const halted = buildRolloutUpdate(track([staged()]), { action: 'halt' });
  assert.deepEqual([halted.releases[0].status, halted.releases[0].userFraction], ['halted', 0.1]);
  const resumed = buildRolloutUpdate(track([staged({ status: 'halted' })]), { action: 'resume' });
  assert.deepEqual([resumed.releases[0].status, resumed.releases[0].userFraction], ['inProgress', 0.1]);
});

test('refuses unsafe or impossible changes', () => {
  const t = track([staged(), live]);
  assert.throws(() => buildRolloutUpdate(t, { action: 'set', fraction: 0.05 }), /lowering/);
  assert.throws(() => buildRolloutUpdate(t, { action: 'set', fraction: 0.1 }), /already at 10%/);
  assert.throws(() => buildRolloutUpdate(t, { action: 'set', fraction: 1.5 }), RolloutError);
  assert.throws(() => buildRolloutUpdate(t, { action: 'resume' }), /not halted/);
  assert.throws(() => buildRolloutUpdate(t, { action: 'set', fraction: 0.5, expectKey: '99' }), /changed since/);
  assert.throws(() => buildRolloutUpdate(track([staged({ status: 'halted' })]), { action: 'set', fraction: 0.5 }), /Resume it first/);
  assert.throws(() => buildRolloutUpdate(track([live]), { action: 'halt' }), /no staged rollout/);
  assert.throws(() => buildRolloutUpdate(track([staged({ status: 'halted' })]), { action: 'halt' }), /already halted/);
});

test('promote builds a staged release from a testing release', () => {
  const body = buildPromoteUpdate({ name: '3.0', versionCodes: ['30'], status: 'completed' }, { fraction: 0.01 });
  assert.deepEqual(body, { releases: [{ versionCodes: ['30'], name: '3.0', status: 'inProgress', userFraction: 0.01 }] });
  assert.equal(buildPromoteUpdate(live, { fraction: 1 }).releases[0].status, 'completed');
});

test('summarizeTrack and stagedRelease', () => {
  const t = track([staged(), live]);
  assert.equal(stagedRelease(t).name, '2.0');
  assert.equal(summarizeTrack(t), '2.0: rolling out to 10%\n1.0: live for everyone');
  assert.equal(summarizeTrack(track([])), 'no releases');
});
