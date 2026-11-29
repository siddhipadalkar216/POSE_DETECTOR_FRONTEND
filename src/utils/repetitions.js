const STATIC_HOLD_EXERCISES = ['warrior', 'tree'];
const HOLD_TARGET_MS = 3000;
const PHASE_DWELL_MS = 180;
const REP_COOLDOWN_MS = 700;

function exerciseKey(exerciseName = '') {
  const name = exerciseName.toLowerCase();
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
  };
}

export function getCounterLabel(exerciseName = '') {
  return STATIC_HOLD_EXERCISES.includes(exerciseKey(exerciseName)) ? 'holds' : 'reps';
}

export function updateExerciseCounter(exerciseName, evaluation, counter, timestamp = Date.now()) {
  const key = exerciseKey(exerciseName);
  const current = counter?.exercise === key ? counter : createExerciseCounter(exerciseName);
  if (!evaluation?.detected) {
    current.targetSince = null;
    current.returnSince = null;
    current.holdSince = null;
    return current;
  }

  if (STATIC_HOLD_EXERCISES.includes(key)) {
    if (evaluation.phase !== 'hold') {
      current.holdSince = null;
      current.holdCounted = false;
      return current;
    }
    current.holdSince ??= timestamp;
    if (!current.holdCounted && timestamp - current.holdSince >= HOLD_TARGET_MS) {
      current.count += 1;
      current.lastCountAt = timestamp;
      current.holdCounted = true;
    }
    return current;
  }

  const isPushup = key === 'pushup';
  const targetPhase = isPushup ? 'bottom' : 'depth';
  const returnPhase = isPushup ? 'top' : 'setup';

  if (evaluation.phase === targetPhase) {
    current.targetSince ??= timestamp;
    current.returnSince = null;
    if (timestamp - current.targetSince >= PHASE_DWELL_MS) current.reachedTarget = true;
    return current;
  }

  current.targetSince = null;
  if (evaluation.phase === returnPhase && current.reachedTarget) {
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
