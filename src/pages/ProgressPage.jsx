import { useEffect, useMemo, useState } from 'react';
import {
  fetchWorkoutHistory,
  hideAllWorkouts,
  restoreHiddenWorkouts,
} from '../services/api';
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
  let buckets;
  if (range === 'week') {
    buckets = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
      return {
        key: dayKey(date),
        label: date.toLocaleDateString(undefined, { weekday: 'short' }),
        fullLabel: date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
      };
    });
  } else if (range === 'month') {
    buckets = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - 5 + index, 1);
      return {
        key: monthKey(date),
        label: date.toLocaleDateString(undefined, { month: 'short' }),
        fullLabel: date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
      };
    });
  } else {
    const firstDate = filtered.length
      ? new Date(Math.min(...filtered.map(entry => entry.date.getTime())))
      : new Date(today.getFullYear(), today.getMonth() - 5, 1);
    const firstMonth = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
    const monthCount = Math.max(1, (today.getFullYear() - firstMonth.getFullYear()) * 12 + today.getMonth() - firstMonth.getMonth() + 1);
    const labelStep = Math.max(1, Math.ceil(monthCount / 12));
    buckets = Array.from({ length: monthCount }, (_, index) => {
      const date = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + index, 1);
      return {
        key: monthKey(date),
        label: index % labelStep === 0 || index === monthCount - 1
          ? date.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })
          : '',
        fullLabel: date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
      };
    });
  }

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
  const [range, setRange] = useState('all');
  const [metric, setMetric] = useState('movements');
  const [chartType, setChartType] = useState('line');
  const [selectedExercise, setSelectedExercise] = useState('all');
  const [loading, setLoading] = useState(true);
  const [hiddenWorkoutCount, setHiddenWorkoutCount] = useState(0);
  const [historyAction, setHistoryAction] = useState('');
  const [historyMessage, setHistoryMessage] = useState('');
  const [highlightedBucket, setHighlightedBucket] = useState(null);

  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    if (!token) {
      setLogs([]);
      setLoading(false);
      return;
    }
    fetchWorkoutHistory(token)
      .then(history => {
        setLogs(history.logs);
        setHiddenWorkoutCount(history.hiddenCount);
      })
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
      movementLabel: [...new Set(exercise.entries.map(entry => entry.movementLabel))].length === 1
        ? exercise.entries[0].movementLabel
        : 'reps / holds',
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
  const selectedMovement = exercises.find(exercise => exercise.key === selectedExercise);
  const metricLabel = metric === 'movements'
    ? selectedExercise === 'all' ? 'reps / holds' : selectedMovement?.movementLabel || 'reps'
    : metric === 'sessions' ? 'workouts' : 'form score';
  const chartMaxWidth = Math.max(700, chart.length * 72 + 80);
  const plotLeft = 48;
  const plotRight = chartMaxWidth - 20;
  const plotTop = 18;
  const plotBottom = 218;
  const linePoints = chart.map((bucket, index) => {
    const x = chart.length < 2
      ? (plotLeft + plotRight) / 2
      : plotLeft + (index / (chart.length - 1)) * (plotRight - plotLeft);
    const y = plotBottom - (bucket.value / chartMax) * (plotBottom - plotTop);
    return { ...bucket, x, y };
  });
  const linePath = linePoints.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
  const yTickCount = Math.min(5, Math.max(2, Math.floor(chartMax) + 1));
  const yTicks = Array.from({ length: yTickCount }, (_, index) => chartMax - (chartMax * index) / (yTickCount - 1));

  async function handleHideAllWorkouts() {
    const token = localStorage.getItem('auth_token');
    if (!token || !logs.length || historyAction) return;
    setHistoryAction('hide');
    setHistoryMessage('');
    try {
      const result = await hideAllWorkouts(token);
      const refreshed = await fetchWorkoutHistory(token);
      setLogs(refreshed.logs);
      setHiddenWorkoutCount(refreshed.hiddenCount);
      setSelectedExercise('all');
      setHighlightedBucket(null);
      setHistoryMessage(`${result.hidden_count || 0} workouts moved out of active history. You can restore them later.`);
    } catch (error) {
      setHistoryMessage(error?.message || 'Workouts could not be hidden. Try again.');
    } finally {
      setHistoryAction('');
    }
  }

  async function handleRestoreWorkouts() {
    const token = localStorage.getItem('auth_token');
    if (!token || !hiddenWorkoutCount || historyAction) return;
    setHistoryAction('restore');
    setHistoryMessage('');
    try {
      const result = await restoreHiddenWorkouts(token);
      const refreshed = await fetchWorkoutHistory(token);
      setLogs(refreshed.logs);
      setHiddenWorkoutCount(refreshed.hiddenCount);
      setHistoryMessage(`${result.restored_count || 0} workouts restored to active history.`);
    } catch (error) {
      setHistoryMessage(error?.message || 'Hidden workouts could not be restored. Try again.');
    } finally {
      setHistoryAction('');
    }
  }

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
            <button type="button" className={range === 'week' ? 'is-active' : ''} aria-pressed={range === 'week'} onClick={() => { setRange('week'); setHighlightedBucket(null); }}>Week</button>
            <button type="button" className={range === 'month' ? 'is-active' : ''} aria-pressed={range === 'month'} onClick={() => { setRange('month'); setHighlightedBucket(null); }}>6 months</button>
            <button type="button" className={range === 'all' ? 'is-active' : ''} aria-pressed={range === 'all'} onClick={() => { setRange('all'); setHighlightedBucket(null); }}>All time</button>
          </div>
          <div className="progress-toggle" role="group" aria-label="Chart type">
            <button type="button" className={chartType === 'bar' ? 'is-active' : ''} aria-pressed={chartType === 'bar'} onClick={() => setChartType('bar')}>Bar</button>
            <button type="button" className={chartType === 'line' ? 'is-active' : ''} aria-pressed={chartType === 'line'} onClick={() => setChartType('line')}>Line</button>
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

        {chartType === 'bar' ? (
          <div className="progress-chart-viewport">
            <div className="progress-chart" role="group" aria-label={`${metricLabel} by ${range === 'week' ? 'day for the last 7 days' : range === 'month' ? 'month for the last 6 months' : 'month for all saved history'}`} style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(52px, 1fr))`, minWidth: `${Math.max(100, chart.length * 64)}px` }}>
              {chart.map(bucket => {
                const height = bucket.value > 0 ? Math.max(4, (bucket.value / chartMax) * 100) : 0;
                const shownValue = metric === 'form' ? `${bucket.value}%` : bucket.value;
                const valueLabel = metric === 'form' ? `${bucket.value}% average form` : `${bucket.value} ${metricLabel}`;
                return (
                  <div className="progress-bar-group" key={bucket.key} title={`${bucket.fullLabel}: ${valueLabel}`}>
                    <span className="progress-bar-value">{shownValue}</span>
                    <div className="progress-bar-track">
                      <span className="progress-bar-fill" style={{ height: `${height}%` }} />
                    </div>
                    <span className="progress-bar-label">{bucket.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="progress-line-viewport">
            <svg
              className="progress-line-chart"
              viewBox={`0 0 ${chartMaxWidth} 270`}
              style={{ width: '100%', minWidth: `${chartMaxWidth}px` }}
              role="group"
              aria-label={`${metricLabel} line chart. Focus a dot to read its value.`}
            >
              {yTicks.map((tick, index) => {
                const y = plotTop + (index / (yTicks.length - 1)) * (plotBottom - plotTop);
                return (
                  <g key={`${tick}-${index}`}>
                    <line x1={plotLeft} y1={y} x2={plotRight} y2={y} className="progress-line-grid" />
                    <text x={plotLeft - 9} y={y + 4} textAnchor="end" className="progress-line-axis-label">
                      {metric === 'form' ? `${Math.round(tick)}%` : Number.isInteger(tick) ? tick : tick.toFixed(1)}
                    </text>
                  </g>
                );
              })}
              <path d={linePath} className="progress-line-path" />
              {linePoints.map(point => {
                const valueLabel = metric === 'form'
                  ? `${point.value}% average form`
                  : `${point.value} ${metricLabel}`;
                return (
                  <g key={point.key}>
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r="5"
                      className="progress-line-dot"
                      role="button"
                      tabIndex="0"
                      aria-label={`${point.fullLabel}: ${valueLabel}`}
                      onFocus={() => setHighlightedBucket(point)}
                      onBlur={() => setHighlightedBucket(null)}
                      onMouseEnter={() => setHighlightedBucket(point)}
                      onMouseLeave={() => setHighlightedBucket(null)}
                    >
                      <title>{point.fullLabel}: {valueLabel}</title>
                    </circle>
                    {point.label && (
                      <text x={point.x} y="253" textAnchor="middle" className="progress-line-axis-label">
                        {point.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            <p className="progress-line-tooltip" role="status" aria-live="polite">
              {highlightedBucket
                ? `${highlightedBucket.fullLabel}: ${metric === 'form' ? `${highlightedBucket.value}% average form` : `${highlightedBucket.value} ${metricLabel}`}`
                : 'Focus or point to a dot to see its count.'}
            </p>
          </div>
        )}
        <p className="progress-chart-caption">
          {range === 'week' ? 'Daily totals · last 7 days' : range === 'month' ? 'Monthly totals · last 6 months' : 'Monthly totals · all saved history'} · {metricLabel}
        </p>
        {metric === 'movements' && entries.length > 0 && totalMovements === 0 && (
          <p className="progress-empty-note">Older saved workouts may not include rep counts. New camera sessions will add them here.</p>
        )}
      </section>

      <section className="progress-panel" aria-labelledby="exercise-streaks-title">
        <div className="progress-panel-heading progress-streaks-heading">
          <div>
            <p className="eyebrow">CONSISTENCY</p>
            <h2 id="exercise-streaks-title">Streaks by exercise</h2>
            <p>Each streak advances only on days you train that specific movement.</p>
          </div>
          <div className="progress-history-actions">
            {hiddenWorkoutCount > 0 && (
              <button
                type="button"
                className="progress-history-button is-restore"
                onClick={handleRestoreWorkouts}
                disabled={Boolean(historyAction)}
              >
                {historyAction === 'restore' ? 'Restoring…' : `Restore hidden (${hiddenWorkoutCount})`}
              </button>
            )}
            <button
              type="button"
              className="progress-history-button"
              onClick={handleHideAllWorkouts}
              disabled={!logs.length || Boolean(historyAction)}
            >
              {historyAction === 'hide' ? 'Removing…' : 'Remove all workouts'}
            </button>
          </div>
        </div>
        <p className="progress-history-note">Removing workouts hides them from active history. They stay saved and can be restored.</p>
        {historyMessage && <p className="progress-history-message" role="status">{historyMessage}</p>}
        {loading ? (
          <p className="progress-empty-note">Loading your exercise history…</p>
        ) : exercises.length ? (
          <div className="exercise-streak-grid">
            {exercises.map(exercise => (
              <button
                className="exercise-streak-card"
                type="button"
                key={exercise.key}
                onClick={() => { setSelectedExercise(exercise.key); setRange('all'); setHighlightedBucket(null); }}
                aria-label={`Show chart for ${exercise.name}`}
              >
                <span className="exercise-streak-name">{exercise.name}</span>
                <span className="exercise-streak-current">{exercise.streak.current} <small>day streak</small></span>
                <span className="exercise-streak-meta">Best {exercise.streak.best} days · {exercise.sessions} workouts</span>
                <span className="exercise-streak-meta">{exercise.movements} {exercise.movementLabel} · last trained {formatLastTrained(exercise.streak.lastDay)}</span>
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
