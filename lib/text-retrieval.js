'use strict';

const { embeddingScores } = require('./embedding-retrieval');

const DEFAULT_PROJECT_TOP_K = 8;
const PROJECT_PREFILTER_THRESHOLD = 10;
const RECIPROCAL_RANK_K = 60;
const KEYWORD_WEIGHT = 0.6;
const SEMANTIC_WEIGHT = 0.4;
const MIN_SEMANTIC_SCORE = 0.5;
// 语义重排只作用于关键词 Top N：NLEmbedding 约 100ms/条，全量重排会让每次新消息的启动
// 多等 1-3 秒；而最终只取 MAX_HITS_PER_READ(12) 条，Top 32 足够覆盖关键词命中与语义补位。
const MAX_EMBED_CANDIDATES = 32;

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

async function rankLinesHybrid(query, lines, options = {}) {
  const keywordRanked = rankLines(query, lines);
  if (!query || !Array.isArray(lines) || !lines.length) return keywordRanked;
  const maxCandidates = options.maxCandidates || MAX_EMBED_CANDIDATES;
  const candidateIndices = lines.length > maxCandidates
    ? keywordRanked.slice(0, maxCandidates).map((item) => item.index)
    : null;
  const candidateTexts = candidateIndices ? candidateIndices.map((index) => lines[index]) : lines;
  const scores = await (options.embeddingScores || embeddingScores)(query, candidateTexts);
  if (!scores) return keywordRanked;

  const scoreByIndex = new Map();
  if (candidateIndices) candidateIndices.forEach((index, position) => scoreByIndex.set(index, scores[position]));
  else lines.forEach((line, index) => scoreByIndex.set(index, scores[index]));

  const keywordRanks = new Map();
  keywordRanked.filter((item) => item.score > 0).forEach((item, rank) => keywordRanks.set(item.index, rank + 1));
  const keywordScores = new Map(keywordRanked.map((item) => [item.index, item.score]));
  const semanticRanked = [...scoreByIndex.entries()]
    .map(([index, score]) => ({ index, score }))
    .filter((item) => Number.isFinite(item.score) && item.score >= MIN_SEMANTIC_SCORE)
    .sort((left, right) => right.score - left.score || left.index - right.index);
  if (!semanticRanked.length) return keywordRanked;
  const semanticRanks = new Map(semanticRanked.map((item, rank) => [item.index, rank + 1]));
  const bestPossibleScore = (KEYWORD_WEIGHT + SEMANTIC_WEIGHT) / (RECIPROCAL_RANK_K + 1);

  return lines.map((line, index) => {
    const keywordRank = keywordRanks.get(index) || null;
    const semanticRank = semanticRanks.get(index) || null;
    const keywordScore = keywordScores.get(index) || 0;
    const rawSemanticScore = scoreByIndex.get(index);
    const semanticScore = Number.isFinite(rawSemanticScore) ? rawSemanticScore : null;
    const fusedScore = (keywordRank ? KEYWORD_WEIGHT / (RECIPROCAL_RANK_K + keywordRank) : 0)
      + (semanticRank ? SEMANTIC_WEIGHT / (RECIPROCAL_RANK_K + semanticRank) : 0);
    return {
      line,
      index,
      score: fusedScore / bestPossibleScore,
      keywordScore,
      semanticScore,
      keywordRank,
      semanticRank,
    };
  }).sort((left, right) => right.score - left.score || left.index - right.index);
}

module.exports = {
  DEFAULT_PROJECT_TOP_K,
  PROJECT_PREFILTER_THRESHOLD,
  normalizeText,
  rankProjects,
  rankLines,
  rankLinesHybrid,
};
