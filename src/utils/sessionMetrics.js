const ISSUE_LABELS = {
  knee_depth: 'Limited knee bend during chair pose',
  knee_asymmetry: 'Uneven bend between the knees',
  torso_lean: 'Torso leaning forward',
  deep_knee_bend: 'Very deep knee bend',
  front_knee_depth: 'Front knee stayed relatively straight',
  rear_leg_bend: 'Rear leg stayed bent',
  deep_front_knee_bend: 'Very deep front knee bend',
  arm_alignment: 'Arms below shoulder height',
  stance_width: 'Narrow Warrior II stance',
  balance_alignment: 'Shoulders or hips tilted during balance',
  plank_alignment: 'Body line changed during push-ups',
  deep_elbow_bend: 'Very deep elbow bend',
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function createSessionMetrics(exerciseId, exerciseName) {
  return {
    exerciseId,
    exerciseName,
    startedAt: Date.now(),
    lastSampleAt: null,
    sampleCount: 0,
    totalFrames: 0,
    scoreTotal: 0,
    movementCount: 0,
    movementLabel: 'reps',
    lowFormMs: 0,
    angleRanges: {},
    issueTotals: {},
    issueStreaks: {},
    unavailableFrames: 0,
    unavailableMs: 0,
    unavailableReasonTotals: {},
    riskEvents: [],
    lastRiskEvent: null,
  };
}

function recordRiskEvent(session, risk, timestamp) {
  if (!risk || risk.level === 'low') return;
  const key = `${risk.level}:${risk.eventKey || 'form_attention'}`;
  const previous = session.lastRiskEvent;
  if (previous && timestamp - previous.timestamp < 15000
    && !(risk.level === 'elevated' && previous.level !== 'elevated')) return;

  const existing = session.riskEvents.find(event => event.key === key);
  if (existing) {
    existing.occurrences += 1;
    existing.lastSeenSeconds = Math.max(0, Math.round((timestamp - session.startedAt) / 1000));
  } else {
    session.riskEvents.push({
      key,
      level: risk.level,
      label: risk.label,
      message: risk.message,
      action: risk.action,
      firstSeenSeconds: Math.max(0, Math.round((timestamp - session.startedAt) / 1000)),
      lastSeenSeconds: Math.max(0, Math.round((timestamp - session.startedAt) / 1000)),
      occurrences: 1,
    });
  }
  session.lastRiskEvent = { key, level: risk.level, timestamp };
}

export function recordSessionSample(session, evaluation, timestamp = Date.now()) {
  if (!session || !evaluation) return;
  const elapsed = session.lastSampleAt == null
    ? 0
    : clamp(timestamp - session.lastSampleAt, 0, 2000);
  session.lastSampleAt = timestamp;
  session.totalFrames = (session.totalFrames || 0) + 1;

  if (!evaluation.detected || !Number.isFinite(evaluation.score)) {
    session.unavailableFrames += 1;
    session.unavailableMs += elapsed;
    const reasonKey = evaluation.issueKeys?.[0]
      || (evaluation.poseMismatch ? 'different_exercise' : 'pose_not_detected');
    const reasonLabel = evaluation.suggestions?.[0] || 'The selected movement was not detected.';
    const reason = session.unavailableReasonTotals[reasonKey] || { label: reasonLabel, count: 0, durationMs: 0 };
    reason.label = reasonLabel;
    reason.count += 1;
    reason.durationMs += elapsed;
    session.unavailableReasonTotals[reasonKey] = reason;
    for (const streak of Object.values(session.issueStreaks)) streak.currentMs = 0;
    recordRiskEvent(session, getSessionRisk(session), timestamp);
    return;
  }
  session.sampleCount += 1;
  session.scoreTotal += clamp(evaluation.score, 0, 1);
  if (evaluation.score < 0.45 && evaluation.phase && !['setup', 'standing'].includes(evaluation.phase)) {
    session.lowFormMs += elapsed;
  }

  for (const [key, rawValue] of Object.entries(evaluation.angles || {})) {
    const value = Number(rawValue);
    if (!Number.isFinite(value)) continue;
    const range = session.angleRanges[key] || { min: value, max: value, samples: 0 };
    range.min = Math.min(range.min, value);
    range.max = Math.max(range.max, value);
    range.samples += 1;
    session.angleRanges[key] = range;
  }

  const activeIssues = new Set(evaluation.issueKeys || []);
  const issueKeys = new Set([
    ...Object.keys(session.issueStreaks),
    ...activeIssues,
  ]);
  for (const key of issueKeys) {
    const streak = session.issueStreaks[key] || { currentMs: 0, longestMs: 0 };
    if (activeIssues.has(key)) {
      const issue = session.issueTotals[key] || { count: 0, durationMs: 0 };
      issue.count += 1;
      issue.durationMs += elapsed;
      session.issueTotals[key] = issue;
      streak.currentMs += elapsed;
      streak.longestMs = Math.max(streak.longestMs, streak.currentMs);
    } else {
      streak.currentMs = 0;
    }
    session.issueStreaks[key] = streak;
  }
  recordRiskEvent(session, getSessionRisk(session), timestamp);
}

export function getSessionRisk(session) {
  if (!session) {
    return {
      level: 'low',
      label: 'No repeated form signal',
      message: 'No sustained form pattern detected.',
      action: 'Keep the movement controlled and stay within a comfortable range.',
    };
  }
  const leadingIssue = Object.entries(session.issueTotals || {})
    .sort((first, second) => (second[1].durationMs || 0) - (first[1].durationMs || 0))[0];
  const longestIssueMs = Math.max(0, ...Object.values(session.issueStreaks || {}).map(issue => issue.currentMs || 0));
  const repeatedIssueMs = leadingIssue?.[1]?.durationMs || 0;
  const lowFormMs = session.lowFormMs || 0;
  const elapsedMs = Math.max(0, (session.lastSampleAt || Date.now()) - session.startedAt);
  const trackingCoverage = session.totalFrames
    ? (session.sampleCount || 0) / session.totalFrames
    : 1;
  const differentExerciseMs = session.unavailableReasonTotals?.different_exercise?.durationMs || 0;

  if (longestIssueMs >= 7000 || repeatedIssueMs >= 12000 || lowFormMs >= 9000) {
    return {
      level: 'elevated',
      label: 'Elevated strain-risk warning',
      eventKey: leadingIssue?.[0] || 'persistent_form',
      message: leadingIssue
        ? 'Repeated form issue persisted: ' + (ISSUE_LABELS[leadingIssue[0]] || leadingIssue[0].replaceAll('_', ' ')) + '. Pause, reset and use a smaller comfortable range.'
        : 'Form deviations are persisting. Pause, reset and use a smaller comfortable range.',
      action: 'Pause this set and reset your position. Use a smaller, comfortable range; stop if you feel pain, dizziness, or unusual discomfort.',
    };
  }

  if (differentExerciseMs >= 2000) {
    return {
      level: 'watch',
      label: 'Different exercise detected',
      eventKey: 'different_exercise',
      message: session.unavailableReasonTotals.different_exercise.label,
      action: 'Switch to the detected exercise or return to the exercise you selected before continuing.',
    };
  }

  if (elapsedMs >= 5000 && session.totalFrames >= 20 && trackingCoverage < 0.35) {
    return {
      level: 'watch',
      label: 'Limited movement tracking',
      eventKey: 'limited_tracking',
      message: 'The camera could not track the selected movement consistently. This can happen when joints leave the frame, lighting is poor, or the view is blocked.',
      action: 'Reposition the camera, improve the light, and keep the joints for this exercise visible. This signal does not mean you cannot do the movement.',
    };
  }

  if (elapsedMs >= 15000 && trackingCoverage >= 0.55 && !session.movementCount) {
    return {
      level: 'watch',
      label: 'No complete movement observed yet',
      eventKey: 'no_completed_movement',
      message: 'The camera has not observed a complete rep or hold yet.',
      action: 'Review the reference pose and try a smaller, comfortable range or a supported variation. If movement feels painful or unsafe, stop.',
    };
  }

  if (longestIssueMs >= 3000 || repeatedIssueMs >= 5000 || lowFormMs >= 5000) {
    return {
      level: 'watch',
      label: 'Possible strain-risk warning',
      eventKey: leadingIssue?.[0] || 'repeated_form',
      message: 'Form is drifting repeatedly. Slow down and reset your position.',
      action: 'Pause briefly, check the reference, and return to a comfortable range before continuing.',
    };
  }
  return {
    level: 'low',
    label: 'No repeated form signal',
    message: 'No sustained form pattern detected.',
    action: 'Keep the movement controlled and stay within a comfortable range.',
  };
}

export function buildSessionSummary(session, endedAt = Date.now()) {
  if (!session) return null;
  const risk = getSessionRisk(session);
  const angleRanges = Object.fromEntries(
    Object.entries(session.angleRanges || {})
      .filter(([, range]) => range.samples >= 4)
      .map(([key, range]) => [key, {
        min: Math.round(range.min * 10) / 10,
        max: Math.round(range.max * 10) / 10,
        samples: range.samples,
      }]),
  );
  const formIssues = Object.entries(session.issueTotals || {})
    .filter(([, issue]) => issue.count > 0)
    .map(([key, issue]) => ({
      key,
      label: ISSUE_LABELS[key] || key.replaceAll('_', ' '),
      observations: issue.count,
      durationSeconds: Math.round((issue.durationMs / 1000) * 10) / 10,
    }))
    .sort((first, second) => second.durationSeconds - first.durationSeconds);
  const unavailableReasons = Object.entries(session.unavailableReasonTotals || {})
    .filter(([, reason]) => reason.count > 0)
    .map(([key, reason]) => ({
      key,
      label: reason.label,
      observations: reason.count,
      durationSeconds: Math.round((reason.durationMs / 1000) * 10) / 10,
    }))
    .sort((first, second) => second.durationSeconds - first.durationSeconds);
  const durationSeconds = Math.max(0, Math.round((endedAt - session.startedAt) / 1000));
  const trackingCoveragePercent = session.totalFrames
    ? Math.round((session.sampleCount / session.totalFrames) * 100)
    : 0;
  const completedMovements = session.movementCount || 0;
  const averageFormScore = session.sampleCount
    ? Math.round((session.scoreTotal / session.sampleCount) * 100) / 100
    : null;
  let review;
  if (durationSeconds >= 5 && trackingCoveragePercent < 40) {
    review = {
      kind: 'limited_tracking',
      title: 'The selected movement was not tracked consistently',
      message: 'The camera missed much of the session. This is often caused by framing, lighting, or blocked joints, so it cannot tell whether the movement itself was difficult.',
      action: 'For the next session, set the camera farther back, improve lighting, and keep the required joints in view.',
    };
  } else if (durationSeconds >= 10 && completedMovements === 0) {
    review = {
      kind: 'no_completed_movement',
      title: 'No complete rep or hold was observed',
      message: 'The camera saw enough of the session but did not recognize a complete movement cycle. This may reflect setup, movement range, camera angle, or the exercise counter thresholds.',
      action: 'Review the reference and try a smaller, comfortable range or a supported variation. Stop if you feel pain or unusual discomfort.',
    };
  } else if (risk.level !== 'low') {
    review = {
      kind: 'form_attention',
      title: risk.label,
      message: risk.message,
      action: risk.action,
    };
  } else if (formIssues.length) {
    review = {
      kind: 'form_cues',
      title: 'Form cues were recorded',
      message: 'Review the repeated cues below and use them to guide your next session.',
      action: 'Move within a comfortable range and use support if needed.',
    };
  } else {
    review = {
      kind: 'clear',
      title: 'No repeated issue was flagged',
      message: 'The camera did not find a sustained form signal during this session.',
      action: 'Keep progressing gradually and stop if you feel pain or unusual discomfort.',
    };
  }

  return {
    schemaVersion: 1,
    exerciseName: session.exerciseName,
    durationSeconds,
    validSamples: session.sampleCount,
    analyzedFrames: session.totalFrames || 0,
    unavailableFrames: session.unavailableFrames || 0,
    unavailableReasons,
    trackingCoveragePercent,
    completedMovements,
    movementLabel: session.movementLabel || 'reps',
    averageFormScore,
    rangeOfMotion: angleRanges,
    formIssues,
    review,
    riskEvents: [...(session.riskEvents || [])],
    risk: {
      level: risk.level,
      label: risk.label,
      message: risk.message,
      action: risk.action,
    },
  };
}

function getRange(summary, keys, bound = 'min') {
  const ranges = summary?.rangeOfMotion || {};
  const values = keys.map(key => ranges[key]?.[bound]).filter(Number.isFinite);
  return values.length ? Math[bound === 'max' ? 'max' : 'min'](...values) : null;
}

function degreeText(value) {
  return String(Math.round(value)) + '°';
}

export function getMobilityInsight(exerciseName, summary) {
  const name = (exerciseName || summary?.exerciseName || '').toLowerCase();
  if (!summary?.validSamples || summary.validSamples < 8) {
    return {
      title: 'More movement data needed',
      detail: 'Try another short session with your full body in frame for a clearer range-of-motion summary.',
      exercises: [],
    };
  }

  const deepestKnee = name.includes('lunge') || name.includes('warrior')
    ? getRange(summary, ['front_knee', 'left_knee', 'right_knee'])
    : getRange(summary, ['knee_average', 'front_knee', 'left_knee', 'right_knee']);
  if (name.includes('tree')) {
    return {
      title: 'Hip rotation and balance need separate attention',
      detail: 'A camera view cannot reliably separate hip mobility from balance in Tree Pose. Use support and stay within a comfortable range.',
      exercises: ['Supported figure-four stretch', 'Gentle hip circles'],
    };
  }
  if ((name.includes('squat') || name.includes('chair')) && Number.isFinite(deepestKnee)) {
    if (deepestKnee > 125) {
      return {
        title: 'Knee and ankle range may be limiting squat depth',
        detail: 'The deepest camera-observed knee bend was about ' + degreeText(deepestKnee) + '. Strength, balance and camera angle can also affect this reading.',
        exercises: ['Knee-to-wall ankle rocks', 'Supported squat holds', 'Gentle hip-flexor stretch'],
      };
    }
    if (deepestKnee > 108) {
      return {
        title: 'Build comfortable squat depth gradually',
        detail: 'The deepest camera-observed knee bend was about ' + degreeText(deepestKnee) + '. Keep the range pain-free and supported.',
        exercises: ['Knee-to-wall ankle rocks', 'Supported squat holds'],
      };
    }
    return {
      title: 'Comfortable squat range recorded',
      detail: 'Your session reached a camera-observed knee bend near ' + degreeText(deepestKnee) + '. Keep building control gradually.',
      exercises: ['Supported squat holds', 'Ankle rocks'],
    };
  }
  if ((name.includes('lunge') || name.includes('warrior')) && Number.isFinite(deepestKnee)) {
    if (deepestKnee > 125) {
      return {
        title: 'Ankle and hip range may need gradual work',
        detail: 'The deepest front-knee bend observed was about ' + degreeText(deepestKnee) + '. Camera angle and balance also affect this estimate.',
        exercises: ['Supported split-squat holds', 'Knee-to-wall ankle rocks', 'Half-kneeling hip-flexor stretch'],
      };
    }
    return {
      title: 'Comfortable lunge range recorded',
      detail: 'Your session reached a front-knee bend near ' + degreeText(deepestKnee) + '. Continue gradually and stay pain-free.',
      exercises: ['Supported split-squat holds', 'Gentle calf stretch'],
    };
  }
  if (name.includes('push')) {
    return {
      title: 'No clear flexibility estimate for this movement',
      detail: 'Push-up range is more affected by setup and strength than the camera can separate reliably.',
      exercises: ['Wall push-ups', 'Gentle chest-opening stretch'],
    };
  }

  return {
    title: 'No clear range-of-motion limitation found',
    detail: 'This session did not capture enough of a specific joint range to suggest a targeted mobility focus.',
    exercises: [],
  };
}

