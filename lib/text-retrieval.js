'use strict';

const DEFAULT_PROJECT_TOP_K = 8;
const PROJECT_PREFILTER_THRESHOLD = 10;

function normalizeText(value) {
  return String(value || '').toLowerCase().normalize('NFKC');
}

function tokens(value) {
  const text = normalizeText(value);
  const words = text.match(/[a-z0-9][a-z0-9._/-]*/g) || [];
  const chinese = (text.match(/[\u3400-\u9fff]+/g) || []).flatMap((part) => {
    const chars = [...part];
    return [part, ...chars.slice(0, -1).map((char, index) => char + chars[index + 1])];
  });
  return words.concat(chinese);
}

function vectorize(value) {
  const vector = new Map();
  for (const token of tokens(value)) vector.set(token, (vector.get(token) || 0) + 1);
  return vector;
}

function cosine(left, right) {
  if (!left.size || !right.size) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (const count of left.values()) leftNorm += count * count;
  for (const count of right.values()) rightNorm += count * count;
  for (const [token, count] of left) dot += count * (right.get(token) || 0);
  return dot / Math.sqrt(leftNorm * rightNorm);
}

function projectText(project) {
  const keywords = Array.isArray(project.keywords) ? project.keywords : [project.keywords];
  return [project.id, project.description, project.path, ...keywords].filter(Boolean).join(' ');
}

function rankProjects(message, projects, topK = DEFAULT_PROJECT_TOP_K) {
  if (!Array.isArray(projects) || projects.length <= PROJECT_PREFILTER_THRESHOLD) return projects || [];
  const query = normalizeText(message);
  const queryVector = vectorize(query);
  const ranked = projects.map((project, index) => {
    const keywords = Array.isArray(project.keywords) ? project.keywords : [project.keywords];
    const fields = [project.id, ...keywords].filter(Boolean).map(normalizeText);
    const exact = fields.some((field) => field && query.includes(field));
    return { project, index, exact, score: cosine(queryVector, vectorize(projectText(project))) };
  });
  ranked.sort((left, right) => Number(right.exact) - Number(left.exact) || right.score - left.score || left.index - right.index);
  if (!ranked[0].exact && ranked[0].score === 0) return projects;
  return ranked.slice(0, Math.max(1, topK)).map((item) => item.project);
}

function rankLines(query, lines) {
  if (!query || !Array.isArray(lines)) return (lines || []).map((line, index) => ({ line, index, score: 0 }));
  const queryVector = vectorize(query);
  return lines.map((line, index) => ({ line, index, score: cosine(queryVector, vectorize(line)) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
}

module.exports = {
  DEFAULT_PROJECT_TOP_K,
  PROJECT_PREFILTER_THRESHOLD,
  normalizeText,
  rankProjects,
  rankLines,
};
