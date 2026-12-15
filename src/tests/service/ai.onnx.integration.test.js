import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const modulePaths = [
  require.resolve('onnxruntime-node'),
  require.resolve('../../utils/scaler-utils'),
  require.resolve('../../services/ai.service'),
];
const previousModules = new Map();
let aiService;

beforeAll(() => {
  // Unit suites inject CommonJS mocks into require.cache; this suite must use the real runtime.
  for (const path of modulePaths) {
    previousModules.set(path, require.cache[path]);
    delete require.cache[path];
  }
  aiService = require('../../services/ai.service');
});

afterAll(() => {
  for (const path of modulePaths) {
    delete require.cache[path];
    if (previousModules.get(path)) require.cache[path] = previousModules.get(path);
  }
});

const input = {
  umurBulan: 24,
  jenisKelamin: 'LAKI_LAKI',
  tinggiBadan: 84,
  beratBadan: 11,
  tinggiBadanIbu: 158,
};

describe('real ONNX artifact and scaler (technical smoke test, not clinical validation)', () => {
  it.each(['LAKI_LAKI', 'PEREMPUAN'])('runs the actual model for %s and returns a valid screening contract', async (sex) => {
    const result = await aiService.predictStunting({ ...input, jenisKelamin: sex });
    expect([0, 1]).toContain(result.prediction);
    expect(['NORMAL', 'WARNING', 'HIGH_ALERT']).toContain(result.risk_level);
    expect(result.probabilities.normal).toBeGreaterThanOrEqual(0);
    expect(result.probabilities.stunting).toBeGreaterThanOrEqual(0);
    expect(result.probabilities.normal).toBeLessThanOrEqual(1);
    expect(result.probabilities.stunting).toBeLessThanOrEqual(1);
    expect(result.probabilities.normal + result.probabilities.stunting).toBeCloseTo(1, 5);
    expect(result.confidence).toBe(result.prediction === 1 ? result.probabilities.stunting : result.probabilities.normal);
    expect(result.features_used).toEqual({
      age_months: 24,
      sex: sex === 'LAKI_LAKI' ? 0 : 1,
      height_cm: 84,
      weight_kg: 11,
      mom_height_cm: 158,
    });
    expect(result.momHeightFallbackUsed).toBe(false);
    expect(result.disclaimer).toContain('bukan diagnosis medis');
  }, 30000);

  it('matches explicit 151.5 cm inference when mother height is absent, null, or blank', async () => {
    const reference = await aiService.predictStunting({ ...input, tinggiBadanIbu: 151.5 });
    expect(reference.momHeightFallbackUsed).toBe(false);
    for (const height of [undefined, null, '', '   ']) {
      const result = await aiService.predictStunting({ ...input, tinggiBadanIbu: height });
      expect(result.momHeightFallbackUsed).toBe(true);
      expect(result.features_used.mom_height_cm).toBe(151.5);
      expect(result.probabilities).toEqual(reference.probabilities);
      expect(result.risk_level).toBe(reference.risk_level);
    }
  }, 30000);
});
