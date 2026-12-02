export function normalizeExerciseName(name) {
  return typeof name === 'string'
    ? name.normalize('NFKC').trim().replace(/[‐‑‒–—-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase()
    : '';
}

export function uniqueExercises(exercises) {
  const seenNames = new Set();
  return (Array.isArray(exercises) ? exercises : []).filter(exercise => {
    const name = normalizeExerciseName(exercise?.name);
    if (!name || seenNames.has(name)) return false;
    seenNames.add(name);
    return true;
  });
}
