const STATIC_HOLD_EXERCISES = ['warrior', 'tree'];
const HOLD_TARGET_MS = 3000;
const HOLD_RELEASE_DWELL_MS = 350;
const PHASE_DWELL_MS = 100;
const REP_COOLDOWN_MS = 250;

function exerciseKey(exerciseName = '') {
  const name = exerciseName.toLowerCase();
  if (name.includes('jumping jack')) return 'jumpingjack';
  if (name.includes('shoulder press')) return 'shoulderpress';
  if (name.includes('curl')) return 'curl';
  if (name.includes('dip')) return 'dip';
  if (name.includes('push')) return 'pushup';
  if (name.includes('lunge')) return 'lunge';
  if (name.includes('chair')) return 'chair';
  if (name.includes('squat')) return 'squat';
  if (name.includes('warrior')) return 'warrior';
  if (name.includes('tree')) return 'tree';
  return name;
}

export function createExerciseCounter(exerciseName = '') {
  return {
    exercise: exerciseKey(exerciseName),
    count: 0,
    targetSince: null,
    returnSince: null,
    reachedTarget: false,
    lastCountAt: null,
    holdSince: null,
    holdCounted: false,
    holdReleaseSince: null,
  };
}

export function getCounterLabel(exerciseName = '') {
  return STATIC_HOLD_EXERCISES.includes(exerciseKey(exerciseName)) ? 'holds' : 'reps';
}

export function updateExerciseCounter(exerciseName, evaluation, counter, timestamp = Date.now()) {
  const key = exerciseKey(exerciseName);
  const current = counter?.exercise === key ? counter : createExerciseCounter(exerciseName);
  if (STATIC_HOLD_EXERCISES.includes(key)) {
    if (!evaluation?.detected || evaluation.phase !== 'hold') {
      current.holdReleaseSince ??= timestamp;
      if (timestamp - current.holdReleaseSince >= HOLD_RELEASE_DWELL_MS) {
        current.holdSince = null;
        current.holdCounted = false;
        current.holdReleaseSince = null;
      }
      return current;
    }
    current.holdReleaseSince = null;
    current.holdSince ??= timestamp;
    if (!current.holdCounted && timestamp - current.holdSince >= HOLD_TARGET_MS) {
      current.count += 1;
      current.lastCountAt = timestamp;
      current.holdCounted = true;
    }
    return current;
  }

  if (!evaluation?.detected) {
    current.targetSince = null;
    current.returnSince = null;
    return current;
  }

  const phases = {
    pushup: { target: 'bottom', return: 'top' },
    dip: { target: 'bottom', return: 'top' },
    curl: { target: 'flexed', return: 'extended' },
    shoulderpress: { target: 'overhead', return: 'bottom' },
    jumpingjack: { target: 'open', return: 'closed' },
  }[key] || { target: 'depth', return: 'setup' };

  if (evaluation.phase === phases.target) {
    current.targetSince ??= timestamp;
    current.returnSince = null;
    if (timestamp - current.targetSince >= PHASE_DWELL_MS) current.reachedTarget = true;
    return current;
  }

  current.targetSince = null;
  if (evaluation.phase === phases.return && current.reachedTarget) {
    current.returnSince ??= timestamp;
    const cooldownComplete = current.lastCountAt == null
      || timestamp - current.lastCountAt >= REP_COOLDOWN_MS;
    if (timestamp - current.returnSince >= PHASE_DWELL_MS && cooldownComplete) {
      current.count += 1;
      current.lastCountAt = timestamp;
      current.reachedTarget = false;
      current.returnSince = null;
    }
    return current;
  }

  current.returnSince = null;
  return current;
}
