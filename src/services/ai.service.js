const ort = require('onnxruntime-node');
const path = require('path');
const scaler = require('../utils/scaler-utils');
const disclaimer = require('../utils/screeningDisclaimer');

const MODEL_PATH = path.join(__dirname, '..', 'assets', 'models', 'nutrigrow_stunting.onnx');
const FALLBACK_MOM_HEIGHT = 151.5;

let sessionPromise = null;

// Cache the in-flight initialization too, so concurrent predictions share one session.
const getSession = () => {
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(MODEL_PATH).catch((err) => {
      sessionPromise = null;
      console.error('Failed to load ONNX model:', err);
      throw new Error('AI Model initialization failed');
    });
  }
  return sessionPromise;
};

const readNumber = (value, field, allowZero = false) => {
  if (
    !['number', 'string'].includes(typeof value) ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    throw new Error(`${field} harus berupa angka yang valid`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || (allowZero ? number < 0 : number <= 0)) {
    throw new Error(`${field} harus berupa angka ${allowZero ? 'non-negatif' : 'positif'} yang valid`);
  }
  return number;
};

/**
 * Runs the trained Random Forest as an early-screening aid, not a diagnosis.
 * Features: age, sex (male=0/female=1), child height/weight, mother height.
 */
const predictStunting = async (data) => {
  try {
    if (!['LAKI_LAKI', 'PEREMPUAN'].includes(data?.jenisKelamin)) {
      throw new Error('jenisKelamin harus LAKI_LAKI atau PEREMPUAN');
    }

    const momHeightFallbackUsed =
      data.tinggiBadanIbu === undefined ||
      data.tinggiBadanIbu === null ||
      (typeof data.tinggiBadanIbu === 'string' && data.tinggiBadanIbu.trim() === '');

    const features = [
      readNumber(data.umurBulan, 'umurBulan', true),
      data.jenisKelamin === 'LAKI_LAKI' ? 0 : 1,
      readNumber(data.tinggiBadan, 'tinggiBadan'),
      readNumber(data.beratBadan, 'beratBadan'),
      momHeightFallbackUsed ? FALLBACK_MOM_HEIGHT : readNumber(data.tinggiBadanIbu, 'tinggiBadanIbu'),
    ];

    const scaledFeatures = scaler.transform(features);
    if (!Array.from(scaledFeatures).every(Number.isFinite)) {
      throw new Error('Hasil normalisasi fitur tidak valid');
    }

    const sess = await getSession();
    const feeds = { float_input: new ort.Tensor('float32', scaledFeatures, [1, 5]) };
    const results = await sess.run(feeds);

    const rawPrediction = results?.label?.data?.[0];
    const prediction =
      typeof rawPrediction === 'number' || typeof rawPrediction === 'bigint'
        ? Number(rawPrediction)
        : NaN;
    const probabilities = results?.probabilities?.data;
    const rawNormal = probabilities?.[0];
    const rawStunting = probabilities?.[1];
    const probNormal = typeof rawNormal === 'number' ? rawNormal : NaN;
    const probStunting = typeof rawStunting === 'number' ? rawStunting : NaN;

    if (
      ![0, 1].includes(prediction) ||
      probabilities?.length !== 2 ||
      ![probNormal, probStunting].every((p) => Number.isFinite(p) && p >= 0 && p <= 1) ||
      Math.abs(probNormal + probStunting - 1) > 1e-5
    ) {
      throw new Error('Output probabilitas model tidak valid');
    }

    // Compare at the model's float32 precision, including exact 0.40/0.70 boundaries.
    const riskProbability = Math.fround(probStunting);
    let riskLevel = 'NORMAL';
    let riskLabel = 'Pola Pertumbuhan Optimal';
    if (riskProbability >= Math.fround(0.7)) {
      riskLevel = 'HIGH_ALERT';
      riskLabel = 'Indikator Melambat Signifikan';
    } else if (riskProbability >= Math.fround(0.4)) {
      riskLevel = 'WARNING';
      riskLabel = 'Keyword Warning Terdeteksi';
    }

    return {
      prediction,
      risk_level: riskLevel,
      risk_label: riskLabel,
      confidence: prediction === 1 ? probStunting : probNormal,
      momHeightFallbackUsed,
      probabilities: { normal: probNormal, stunting: probStunting },
      features_used: {
        age_months: features[0],
        sex: features[1],
        height_cm: features[2],
        weight_kg: features[3],
        mom_height_cm: features[4],
      },
      disclaimer,
    };
  } catch (err) {
    console.error('AI Prediction execution error:', err);
    throw new Error(`AI Prediction failed: ${err.message}`);
  }
};

module.exports = { predictStunting };
