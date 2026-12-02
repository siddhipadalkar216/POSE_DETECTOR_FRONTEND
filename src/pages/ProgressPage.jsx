import { useEffect, useMemo, useState } from 'react';
import { fetchLogs } from '../services/api';
import { normalizeExerciseName } from '../utils/exercises';

function readSummary(log) {
  const summary = log?.landmarks;
  return summary && !Array.isArray(summary) && summary.schemaVersion === 1 ? summary : null;
}

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function dayOrdinal(key) {
  const [year, month, day] = key.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function readEntries(logs) {
  return logs.flatMap(log => {
    const date = new Date(log.timestamp);
    const name = String(log.exercise || readSummary(log)?.exerciseName || '').trim();
    if (!Number.isFinite(date.getTime()) || !name) return [];
    const summary = readSummary(log);
    const savedScore = log.score == null ? Number.NaN : Number(log.score);
    const rawScore = Number.isFinite(summary?.averageFormScore)
      ? summary.averageFormScore
      : savedScore;
    return [{
      name,
      key: normalizeExerciseName(name),
      date,
      day: dayKey(date),
      month: monthKey(date),
      movements: Number.isFinite(summary?.completedMovements) ? summary.completedMovements : 0,
      movementLabel: summary?.movementLabel || 'reps',
      score: Number.isFinite(rawScore) ? Math.max(0, Math.min(1, rawScore)) : null,
    }];
  });
}

function calculateStreak(entries, today = new Date()) {
  const sortedDays = [...new Set(entries.map(entry => entry.day))]
    .map(day => ({ day, ordinal: dayOrdinal(day) }))
    .sort((first, second) => first.ordinal - second.ordinal);
  if (!sortedDays.length) return { current: 0, best: 0, lastDay: null };

  let best = 1;
  let run = 1;
  for (let index = 1; index < sortedDays.length; index += 1) {
    run = sortedDays[index].ordinal - sortedDays[index - 1].ordinal === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }

  const todayOrdinal = dayOrdinal(dayKey(today));
  const latest = sortedDays[sortedDays.length - 1];
  let current = 0;
  if (latest.ordinal >= todayOrdinal - 1 && latest.ordinal <= todayOrdinal) {
    let expected = latest.ordinal;
    for (let index = sortedDays.length - 1; index >= 0; index -= 1) {
      if (sortedDays[index].ordinal !== expected) break;
      current += 1;
      expected -= 1;
    }
  }
  return { current, best, lastDay: latest.day };
}

function buildBuckets(entries, range, metric, selectedExercise) {
  const filtered = selectedExercise === 'all'
    ? entries
    : entries.filter(entry => entry.key === selectedExercise);
  const today = new Date();
  const buckets = range === 'week'
    ? Array.from({ length: 7 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
      return { key: dayKey(date), label: date.toLocaleDateString(undefined, { weekday: 'short' }) };
    })
    : Array.from({ length: 6 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - 5 + index, 1);
      return { key: monthKey(date), label: date.toLocaleDateString(undefined, { month: 'short' }) };
    });

  return buckets.map(bucket => {
    const matches = filtered.filter(entry => (range === 'week' ? entry.day : entry.month) === bucket.key);
    let value = 0;
    if (metric === 'movements') value = matches.reduce((total, entry) => total + entry.movements, 0);
    else if (metric === 'sessions') value = matches.length;
    else {
      const scored = matches.filter(entry => Number.isFinite(entry.score));
      value = scored.length
        ? Math.round((scored.reduce((total, entry) => total + entry.score, 0) / scored.length) * 100)
        : 0;
    }
    return { ...bucket, value };
  });
}

function formatLastTrained(day) {
  if (!day) return 'No sessions yet';
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

export default function ProgressPage() {
  const [logs, setLogs] = useState([]);
  const [range, setRange] = useState('week');
  const [metric, setMetric] = useState('movements');
  const [selectedExercise, setSelectedExercise] = useState('all');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    if (!token) {
      setLogs([]);
      setLoading(false);
      return;
    }
    fetchLogs(token)
      .then(rows => setLogs(Array.isArray(rows) ? rows : []))
      .catch(() => setLogs([]))
      .finally(() => setLoading(false));
  }, []);

  const entries = useMemo(() => readEntries(logs), [logs]);
  const exercises = useMemo(() => {
    const grouped = new Map();
    entries.forEach(entry => {
      const previous = grouped.get(entry.key) || { key: entry.key, name: entry.name, entries: [] };
      previous.entries.push(entry);
      if (entry.name.length > previous.name.length) previous.name = entry.name;
      grouped.set(entry.key, previous);
    });
    return [...grouped.values()].map(exercise => ({
      ...exercise,
      sessions: exercise.entries.length,
      movements: exercise.entries.reduce((total, entry) => total + entry.movements, 0),
      streak: calculateStreak(exercise.entries),
    })).sort((first, second) => second.streak.current - first.streak.current
      || second.sessions - first.sessions
      || first.name.localeCompare(second.name));
  }, [entries]);

  const chart = useMemo(
    () => buildBuckets(entries, range, metric, selectedExercise),
    [entries, range, metric, selectedExercise],
  );
  const chartMax = metric === 'form'
    ? 100
    : Math.max(1, ...chart.map(bucket => bucket.value));
  const todayOrdinal = dayOrdinal(dayKey(new Date()));
  const thisWeekEntries = entries.filter(entry => {
    const age = todayOrdinal - dayOrdinal(entry.day);
    return age >= 0 && age < 7;
  });
  const totalMovements = entries.reduce((total, entry) => total + entry.movements, 0);
  const bestStreak = Math.max(0, ...exercises.map(exercise => exercise.streak.best));
  const metricLabel = metric === 'movements' ? 'reps / holds' : metric === 'sessions' ? 'workouts' : 'form score';

  return (
    <div className="neo-page progress-page">
      <header>
        <p className="eyebrow">YOUR TRAINING DATA</p>
        <h1>Progress & streaks</h1>
        <p>See how your reps and form change over time. Each exercise keeps its own day streak.</p>
      </header>

      <section className="progress-stat-grid" aria-label="Overall training summary">
        <article><span>Saved workouts</span><strong>{entries.length}</strong></article>
        <article><span>Workouts this week</span><strong>{thisWeekEntries.length}</strong></article>
        <article><span>Reps & holds recorded</span><strong>{totalMovements}</strong></article>
        <article><span>Longest exercise streak</span><strong>{bestStreak} <small>days</small></strong></article>
      </section>

      <section className="progress-panel" aria-labelledby="progress-chart-title">
        <div className="progress-panel-heading">
          <div>
            <p className="eyebrow">PERFORMANCE</p>
            <h2 id="progress-chart-title">Movement progress</h2>
          </div>
          <label>
            Exercise
            <select value={selectedExercise} onChange={event => setSelectedExercise(event.target.value)}>
              <option value="all">All exercises</option>
              {exercises.map(exercise => <option key={exercise.key} value={exercise.key}>{exercise.name}</option>)}
            </select>
          </label>
        </div>

        <div className="progress-chart-controls">
          <div className="progress-toggle" role="group" aria-label="Chart time range">
            <button type="button" className={range === 'week' ? 'is-active' : ''} aria-pressed={range === 'week'} onClick={() => setRange('week')}>Week</button>
            <button type="button" className={range === 'month' ? 'is-active' : ''} aria-pressed={range === 'month'} onClick={() => setRange('month')}>Month</button>
          </div>
          <label>
            Measure
            <select value={metric} onChange={event => setMetric(event.target.value)}>
              <option value="movements">Reps / holds</option>
              <option value="sessions">Workouts</option>
              <option value="form">Average form</option>
            </select>
          </label>
        </div>

        <div className="progress-chart" role="img" aria-label={`${metricLabel} by ${range === 'week' ? 'day for the last 7 days' : 'month for the last 6 months'}`}>
          {chart.map(bucket => {
            const height = bucket.value > 0 ? Math.max(4, (bucket.value / chartMax) * 100) : 0;
            const shownValue = metric === 'form' ? `${bucket.value}%` : bucket.value;
            return (
              <div className="progress-bar-group" key={bucket.key}>
                <span className="progress-bar-value">{shownValue}</span>
                <div className="progress-bar-track">
                  <span className="progress-bar-fill" style={{ height: `${height}%` }} />
                </div>
                <span className="progress-bar-label">{bucket.label}</span>
              </div>
            );
          })}
        </div>
        <p className="progress-chart-caption">
          {range === 'week' ? 'One bar per day · last 7 days' : 'One bar per month · last 6 months'} · {metricLabel}
        </p>
        {metric === 'movements' && entries.length > 0 && totalMovements === 0 && (
          <p className="progress-empty-note">Older saved workouts may not include rep counts. New camera sessions will add them here.</p>
        )}
      </section>

      <section className="progress-panel" aria-labelledby="exercise-streaks-title">
        <div className="progress-panel-heading">
          <div>
            <p className="eyebrow">CONSISTENCY</p>
            <h2 id="exercise-streaks-title">Streaks by exercise</h2>
            <p>Each streak advances only on days you train that specific movement.</p>
          </div>
        </div>
        {loading ? (
          <p className="progress-empty-note">Loading your exercise history…</p>
        ) : exercises.length ? (
          <div className="exercise-streak-grid">
            {exercises.map(exercise => (
              <button
                className="exercise-streak-card"
                type="button"
                key={exercise.key}
                onClick={() => setSelectedExercise(exercise.key)}
                aria-label={`Show chart for ${exercise.name}`}
              >
                <span className="exercise-streak-name">{exercise.name}</span>
                <span className="exercise-streak-current">{exercise.streak.current} <small>day streak</small></span>
                <span className="exercise-streak-meta">Best {exercise.streak.best} days · {exercise.sessions} workouts</span>
                <span className="exercise-streak-meta">Last trained: {formatLastTrained(exercise.streak.lastDay)}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="progress-empty-note">No saved exercise history yet. Complete and save a camera session to start your streaks.</p>
        )}
      </section>
    </div>
  );
}
