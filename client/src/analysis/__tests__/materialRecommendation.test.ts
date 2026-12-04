import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { recommendMaterials } from '../materialRecommendation';
import { fromThreeBufferGeometry } from '../geometryConversion';
import type { GeometryModel } from '../geometryModel';
import { createScaledWatertightCubeModel } from './testMeshes';

const OVERHANG_WARNING = 'Overhangs may need support';

// A tall cylinder: fromThreeBufferGeometry maps three.js Y-up space to the
// model's Z-up space, so CylinderGeometry (axis along Y) converts to a LYING
// cylinder; rotateX(90deg) first makes it STANDING in model space. Standing it
// has no downward-facing overhang faces; lying, the lower shell overhangs >45deg.
function tallCylinderModel(lying: boolean): GeometryModel {
  const geo = new THREE.CylinderGeometry(5, 5, 40, 24);
  if (!lying) {
    geo.rotateX(Math.PI / 2);
  }
  return fromThreeBufferGeometry(geo);
}

function warningsPerMaterial(model: GeometryModel): { name: string; warnings: string[] }[] {
  return recommendMaterials({ technology: 'fdm', model, topN: 3 }).recommendations
    .map((r) => ({ name: r.material.name, warnings: r.warnings }));
}

describe('recommendMaterials overhang warning', () => {
  it('warns on the lying tall cylinder but not on the standing one', () => {
    const standing = warningsPerMaterial(tallCylinderModel(false));
    const lying = warningsPerMaterial(tallCylinderModel(true));

    for (const { name, warnings } of standing) {
      expect(warnings, `standing cylinder: ${name}`).not.toContain(OVERHANG_WARNING);
    }
    for (const { name, warnings } of lying) {
      expect(warnings, `lying cylinder: ${name}`).toContain(OVERHANG_WARNING);
    }
  });

  it('does not warn on a cube resting on the plate', () => {
    const recs = warningsPerMaterial(createScaledWatertightCubeModel(20));
    for (const { name, warnings } of recs) {
      expect(warnings, `cube: ${name}`).not.toContain(OVERHANG_WARNING);
    }
  });
});

// Copy emitted by the catalog keys mat.reason.costEffective / mat.warn.overhang.
const COPY = {
  en: { cost: 'Cost-effective', overhang: OVERHANG_WARNING },
  ja: { cost: 'コスト効率が良い', overhang: 'オーバーハングにサポートが必要な場合あり' },
  zh: { cost: '性价比高', overhang: '悬垂可能需要支撑' },
} as const;

function recommendIn(language: 'en' | 'ja' | 'zh') {
  return recommendMaterials(
    { technology: 'fdm', model: tallCylinderModel(true), topN: 3 },
    undefined,
    language,
  );
}

function copyOf(result: ReturnType<typeof recommendIn>): string[] {
  return result.recommendations.flatMap((r) => [...r.reasons, ...r.warnings]);
}

describe('recommendMaterials language switching', () => {
  it('keeps count, order, scores and filter decisions identical across en/ja/zh', () => {
    const en = recommendIn('en');
    const ja = recommendIn('ja');
    const zh = recommendIn('zh');

    expect(en.recommendations.length).toBeGreaterThan(0);
    expect(ja.recommendations).toHaveLength(en.recommendations.length);
    expect(zh.recommendations).toHaveLength(en.recommendations.length);

    const names = en.recommendations.map((r) => r.material.name);
    expect(ja.recommendations.map((r) => r.material.name)).toEqual(names);
    expect(zh.recommendations.map((r) => r.material.name)).toEqual(names);

    const scores = en.recommendations.map((r) => r.score);
    expect(ja.recommendations.map((r) => r.score)).toEqual(scores);
    expect(zh.recommendations.map((r) => r.score)).toEqual(scores);

    expect(ja.filters.excludedCount).toBe(en.filters.excludedCount);
    expect(zh.filters.excludedCount).toBe(en.filters.excludedCount);
    expect(ja.filters.technology).toBe(en.filters.technology);
    expect(zh.filters.technology).toBe(en.filters.technology);

    // Same number of reason/warning slots per recommendation — only the copy differs.
    en.recommendations.forEach((rec, i) => {
      expect(ja.recommendations[i].reasons).toHaveLength(rec.reasons.length);
      expect(zh.recommendations[i].reasons).toHaveLength(rec.reasons.length);
      expect(ja.recommendations[i].warnings).toHaveLength(rec.warnings.length);
      expect(zh.recommendations[i].warnings).toHaveLength(rec.warnings.length);
    });
  });

  it('localizes reasons and warnings while leaving no English copy behind', () => {
    for (const language of ['en', 'ja', 'zh'] as const) {
      const copy = copyOf(recommendIn(language));
      expect(copy, language).toContain(COPY[language].cost);
      expect(copy, language).toContain(COPY[language].overhang);
      if (language !== 'en') {
        expect(copy, language).not.toContain(COPY.en.cost);
        expect(copy, language).not.toContain(COPY.en.overhang);
      }
    }

    const en = copyOf(recommendIn('en'));
    expect(copyOf(recommendIn('ja'))).not.toEqual(en);
    expect(copyOf(recommendIn('zh'))).not.toEqual(en);
    expect(copyOf(recommendIn('ja'))).not.toEqual(copyOf(recommendIn('zh')));
  });
});
