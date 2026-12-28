import { normalize, tokenize } from './preprocessing.js';
export interface Model {
  schema_version: number; preprocessing_version: number; model_version: string;
  positive_class: number; vocabulary: Record<string, number>; idf: number[];
  weights: number[]; intercept: number; threshold: number;
  ngram_range: number[]; sublinear_tf: boolean; norm: string;
}
export function validate(m: Model): void {
  const indices = Object.values(m.vocabulary);
  const n = indices.length;
  if (m.schema_version !== 1 || m.preprocessing_version !== 1 || m.positive_class !== 1 ||
      typeof m.model_version !== 'string' || !m.model_version || m.ngram_range.join(',') !== '1,2' ||
      m.sublinear_tf !== true || m.norm !== 'l2' || n < 1 || n > 2000 ||
      m.idf.length !== n || m.weights.length !== n || new Set(indices).size !== n ||
      indices.some(i => !Number.isInteger(i) || i < 0 || i >= n) ||
      m.idf.some(x => !Number.isFinite(x) || x <= 0) ||
      m.weights.some(x => !Number.isFinite(x)) || !Number.isFinite(m.intercept) ||
      !Number.isFinite(m.threshold) || m.threshold < .5 || m.threshold > 1)
    throw new Error('Invalid model');
}
export function classify(m: Model, raw: string) {
  validate(m);
  const normalized = normalize(raw);
  if (!normalized) return null;
  const tokens = tokenize(normalized);
  const features = [...tokens, ...tokens.slice(1).map((t,i) => tokens[i] + ' ' + t)];
  const counts = new Map<string,number>();
  for (const f of features) if (Object.hasOwn(m.vocabulary,f)) counts.set(f,(counts.get(f) ?? 0)+1);
  const coverage = [...counts.values()].reduce((a,b)=>a+b,0) / Math.max(1,features.length);
  if (!counts.size || coverage < .1) return null;
  const values = [...counts].map(([feature,count]) => {
    const i = m.vocabulary[feature]!;
    return {feature,i,value:(1+Math.log(count))*m.idf[i]!};
  });
  const norm = Math.hypot(...values.map(v=>v.value));
  if (!Number.isFinite(norm) || norm <= 0) return null;
  const contributions = values.map(v=>({feature:v.feature, contribution:v.value/norm*m.weights[v.i]!}));
  const logit = m.intercept + contributions.reduce((s,v)=>s+v.contribution,0);
  if (!Number.isFinite(logit)) return null;
  const score = logit >= 0 ? 1/(1+Math.exp(-logit)) : Math.exp(logit)/(1+Math.exp(logit));
  return {score, coverage, aboveThreshold:score >= m.threshold,
    contributions:contributions.sort((a,b)=>Math.abs(b.contribution)-Math.abs(a.contribution))};
}
