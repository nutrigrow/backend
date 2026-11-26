import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let aiService;

const { ort, scaler, session } = vi.hoisted(() => {
  const session = {
    run: vi.fn(),
  };

  function Tensor(type, data, dims) {
    this.type = type;
    this.data = data;
    this.dims = dims;
  }

  return {
    session,
    ort: {
      InferenceSession: {
        create: vi.fn(),
      },
      Tensor: vi.fn(Tensor),
    },
    scaler: {
      transform: vi.fn(),
    },
  };
});

const loadService = () => {
  const ortPath = require.resolve('onnxruntime-node');
  const scalerPath = require.resolve('../../utils/scaler-utils');
  const servicePath = require.resolve('../../services/ai.service');

  delete require.cache[servicePath];
  require.cache[ortPath] = {
    id: ortPath,
    filename: ortPath,
    loaded: true,
    exports: ort,
  };
  require.cache[scalerPath] = {
    id: scalerPath,
    filename: scalerPath,
    loaded: true,
    exports: scaler,
  };

  aiService = require('../../services/ai.service');
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ort.InferenceSession.create.mockResolvedValue(session);
  scaler.transform.mockReturnValue(new Float32Array([1, 2, 3, 4, 5]));
  session.run.mockResolvedValue({
    label: { data: [1] },
    probabilities: { data: new Float32Array([0.1, 0.9]) },
  });
  loadService();
});

afterEach(() => vi.restoreAllMocks());

const validInput = {
  umurBulan: 24,
  jenisKelamin: 'LAKI_LAKI',
  tinggiBadan: 80,
  beratBadan: 10,
  tinggiBadanIbu: 158,
};

describe('aiService.predictStunting', () => {
  it('returns standardized prediction and uses mother height fallback when missing', async () => {
    const result = await aiService.predictStunting({
      umurBulan: 24,
      jenisKelamin: 'PEREMPUAN',
      tinggiBadan: 80,
      beratBadan: 10,
    });

    expect(result).toMatchObject({
      prediction: 1,
      risk_level: 'HIGH_ALERT',
      risk_label: 'Indikator Melambat Signifikan',
      confidence: expect.closeTo(0.9),
      momHeightFallbackUsed: true,
      disclaimer: expect.stringContaining('bukan diagnosis medis'),
      probabilities: {
        normal: expect.closeTo(0.1),
        stunting: expect.closeTo(0.9),
      },
      features_used: {
        age_months: 24,
        sex: 1,
        height_cm: 80,
        weight_kg: 10,
        mom_height_cm: 151.5,
      },
    });
    expect(scaler.transform).toHaveBeenCalledWith([24, 1, 80, 10, 151.5]);
    expect(session.run).toHaveBeenCalledWith({
      float_input: expect.objectContaining({
        type: 'float32',
        dims: [1, 5],
      }),
    });
  });

  it('returns NORMAL risk for low stunting probability', async () => {
    session.run.mockResolvedValue({
      label: { data: [0] },
      probabilities: { data: new Float32Array([0.85, 0.15]) },
    });

    const result = await aiService.predictStunting({
      umurBulan: 18,
      jenisKelamin: 'LAKI_LAKI',
      tinggiBadan: 78,
      beratBadan: 9,
      tinggiBadanIbu: 158,
    });

    expect(result.risk_level).toBe('NORMAL');
    expect(result.risk_label).toBe('Pola Pertumbuhan Optimal');
  });

  it('returns WARNING risk for moderate stunting probability', async () => {
    session.run.mockResolvedValue({
      label: { data: [1] },
      probabilities: { data: new Float32Array([0.48, 0.52]) },
    });

    const result = await aiService.predictStunting({
      umurBulan: 18,
      jenisKelamin: 'LAKI_LAKI',
      tinggiBadan: 78,
      beratBadan: 9,
      tinggiBadanIbu: 158,
    });

    expect(result.risk_level).toBe('WARNING');
    expect(result.risk_label).toBe('Keyword Warning Terdeteksi');
  });

  it.each([undefined, null, '', ' \t '])('uses the declared fallback only for missing mother height: %j', async (height) => {
    const result = await aiService.predictStunting({ ...validInput, tinggiBadanIbu: height });
    expect(result.momHeightFallbackUsed).toBe(true);
    expect(result.features_used.mom_height_cm).toBe(151.5);
    expect(scaler.transform).toHaveBeenCalledWith([24, 0, 80, 10, 151.5]);
  });

  it.each([158, '158', 151.5])('preserves a supplied mother height: %j', async (height) => {
    const result = await aiService.predictStunting({ ...validInput, tinggiBadanIbu: height });
    expect(result.momHeightFallbackUsed).toBe(false);
    expect(result.features_used.mom_height_cm).toBe(Number(height));
  });

  it.each([0, -1, NaN, Infinity, 'abc', '0', '158cm', false, [], {}])('rejects invalid mother height rather than silently imputing it: %j', async (height) => {
    await expect(aiService.predictStunting({ ...validInput, tinggiBadanIbu: height })).rejects.toThrow('tinggiBadanIbu');
    expect(ort.InferenceSession.create).not.toHaveBeenCalled();
    expect(session.run).not.toHaveBeenCalled();
  });

  it.each([
    ['umurBulan', -1], ['umurBulan', null], ['umurBulan', Infinity],
    ['tinggiBadan', 0], ['tinggiBadan', '80cm'], ['tinggiBadan', NaN],
    ['beratBadan', -2], ['beratBadan', ''], ['beratBadan', false],
    ['jenisKelamin', 'unknown'],
  ])('rejects an invalid feature %s=%j before inference', async (field, value) => {
    await expect(aiService.predictStunting({ ...validInput, [field]: value })).rejects.toThrow(field);
    expect(session.run).not.toHaveBeenCalled();
  });

  it('accepts age zero without treating it as missing', async () => {
    const result = await aiService.predictStunting({ ...validInput, umurBulan: 0 });
    expect(result.features_used.age_months).toBe(0);
  });

  it.each([
    [0.3999, 'NORMAL'], [0.4, 'WARNING'], [0.4001, 'WARNING'],
    [0.6999, 'WARNING'], [0.7, 'HIGH_ALERT'], [0.7001, 'HIGH_ALERT'],
    [0, 'NORMAL'], [1, 'HIGH_ALERT'],
  ])('maps float32 stunting probability %s to %s', async (p, risk) => {
    session.run.mockResolvedValue({
      label: { data: [p >= 0.5 ? 1n : 0n] },
      probabilities: { data: new Float32Array([1 - p, p]) },
    });
    const result = await aiService.predictStunting(validInput);
    expect(result.risk_level).toBe(risk);
    expect(result.confidence).toBeCloseTo(Math.max(p, 1 - p), 5);
  });

  it.each([
    {},
    { label: { data: [2] }, probabilities: { data: [0.2, 0.8] } },
    { label: { data: [0] }, probabilities: { data: [NaN, 0.8] } },
    { label: { data: [0] }, probabilities: { data: [-0.1, 1.1] } },
    { label: { data: [0] }, probabilities: { data: [0.4, 0.4] } },
    { label: { data: [0] }, probabilities: { data: [0.4] } },
    { label: { data: [null] }, probabilities: { data: [0.2, 0.8] } },
    { label: { data: [0] }, probabilities: { data: [null, 1] } },
    { label: { data: [0] }, probabilities: { data: ['0.2', '0.8'] } },
  ])('rejects malformed model output instead of returning a normal result: %j', async (output) => {
    session.run.mockResolvedValue(output);
    await expect(aiService.predictStunting(validInput)).rejects.toThrow('Output probabilitas model tidak valid');
  });

  it('rejects non-finite normalized features before creating a session', async () => {
    scaler.transform.mockReturnValue(new Float32Array([1, 2, Infinity, 4, 5]));
    await expect(aiService.predictStunting(validInput)).rejects.toThrow('normalisasi');
    expect(session.run).not.toHaveBeenCalled();
  });

  it('shares initialization between simultaneous and repeated predictions', async () => {
    await Promise.all([aiService.predictStunting(validInput), aiService.predictStunting(validInput)]);
    await aiService.predictStunting(validInput);
    expect(ort.InferenceSession.create).toHaveBeenCalledTimes(1);
    expect(session.run).toHaveBeenCalledTimes(3);
  });

  it('allows initialization to be retried after loading fails', async () => {
    ort.InferenceSession.create.mockRejectedValueOnce(new Error('model missing'));
    await expect(aiService.predictStunting(validInput)).rejects.toThrow('AI Model initialization failed');
    await expect(aiService.predictStunting(validInput)).resolves.toHaveProperty('risk_level');
    expect(ort.InferenceSession.create).toHaveBeenCalledTimes(2);
  });

  it('throws an error when model execution fails', async () => {
    session.run.mockRejectedValue(new Error('model failed'));

    await expect(
      aiService.predictStunting({
        umurBulan: 24,
        jenisKelamin: 'LAKI_LAKI',
        tinggiBadan: 80,
        beratBadan: 10,
        tinggiBadanIbu: 158,
      }),
    ).rejects.toThrow('AI Prediction failed: model failed');
  });
});

