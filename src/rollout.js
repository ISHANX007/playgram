// Pure helpers for staged rollouts. No network here, so it is easy to test.

const EPS = 1e-9;

export const releaseKey = (release) => [...(release?.versionCodes || [])].map(String).sort().join(',');

export function percent(fraction) {
  if (fraction === undefined || fraction === null) return '100%';
  const p = fraction * 100;
  return `${Number.isInteger(Math.round(p * 100) / 100) ? Math.round(p) : (Math.round(p * 100) / 100).toString()}%`;
}

/** The staged release of a track: inProgress or halted. */
export function stagedRelease(track) {
  return (track?.releases || []).find((r) => r.status === 'inProgress' || r.status === 'halted') || null;
}

export function liveRelease(track) {
  return (track?.releases || []).find((r) => r.status === 'completed') || null;
}

/** Fraction currently reached by a release (completed = 1). */
export function currentFraction(release) {
  if (!release) return 0;
  if (release.status === 'completed') return 1;
  return Number(release.userFraction) || 0;
}

/** Next autopilot step above the current fraction. `stepsPercent` like [1, 5, 20, 100]. */
export function nextStep(fraction, stepsPercent) {
  for (const p of stepsPercent) {
    const f = p / 100;
    if (f > fraction + EPS) return f >= 1 - EPS ? 1 : f;
  }
  return null;
}

function pickFields(release) {
  const out = { versionCodes: (release.versionCodes || []).map(String) };
  if (release.name) out.name = release.name;
  if (release.releaseNotes) out.releaseNotes = release.releaseNotes;
  if (release.inAppUpdatePriority !== undefined) out.inAppUpdatePriority = release.inAppUpdatePriority;
  if (release.countryTargeting) out.countryTargeting = release.countryTargeting;
  return out;
}

export class RolloutError extends Error {}

/**
 * Build the body that changes a staged release.
 * @param {object} track current track from the API
 * @param {object} change { action: 'set'|'halt'|'resume', fraction, expectKey }
 */
export function buildRolloutUpdate(track, { action, fraction, expectKey }) {
  const release = stagedRelease(track);
  if (!release) throw new RolloutError(`There is no staged rollout on the ${track.track} track right now.`);
  if (expectKey && releaseKey(release) !== expectKey) {
    throw new RolloutError(`The release on ${track.track} changed since you opened this (now version ${releaseKey(release)}). Nothing was changed.`);
  }
  const base = pickFields(release);
  if (action === 'halt') {
    if (release.status === 'halted') throw new RolloutError('This rollout is already halted.');
    return { releases: [{ ...base, status: 'halted', userFraction: release.userFraction }] };
  }
  if (action === 'resume') {
    if (release.status !== 'halted') throw new RolloutError('This rollout is not halted.');
    return { releases: [{ ...base, status: 'inProgress', userFraction: release.userFraction }] };
  }
  if (action === 'set') {
    if (!(fraction > 0 && fraction <= 1)) throw new RolloutError('Rollout must be between 0% and 100%.');
    if (release.status === 'halted') throw new RolloutError('This rollout is halted. Resume it first.');
    if (fraction < currentFraction(release) - EPS) throw new RolloutError(`Google does not allow lowering a rollout (now ${percent(release.userFraction)}). Halt it instead.`);
    if (Math.abs(fraction - currentFraction(release)) < EPS) throw new RolloutError(`The rollout is already at ${percent(fraction)}.`);
    if (fraction >= 1 - EPS) return { releases: [{ ...base, status: 'completed' }] };
    return { releases: [{ ...base, status: 'inProgress', userFraction: Number(fraction.toFixed(6)) }] };
  }
  throw new RolloutError(`Unknown rollout action ${action}`);
}

/** Copy a release from one track to another as a new staged (or full) release. */
export function buildPromoteUpdate(sourceRelease, { fraction = 0.01 } = {}) {
  if (!sourceRelease) throw new RolloutError('Nothing to promote.');
  const base = pickFields(sourceRelease);
  if (fraction >= 1 - EPS) return { releases: [{ ...base, status: 'completed' }] };
  return { releases: [{ ...base, status: 'inProgress', userFraction: fraction }] };
}

/** A short human summary of a track. */
export function summarizeTrack(track) {
  const releases = track?.releases || [];
  if (releases.length === 0) return 'no releases';
  return releases
    .map((r) => {
      const name = r.name || releaseKey(r) || 'draft';
      if (r.status === 'inProgress') return `${name}: rolling out to ${percent(r.userFraction)}`;
      if (r.status === 'halted') return `${name}: halted at ${percent(r.userFraction)}`;
      if (r.status === 'completed') return `${name}: live for everyone`;
      return `${name}: ${r.status}`;
    })
    .join('\n');
}
