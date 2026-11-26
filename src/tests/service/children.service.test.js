import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const disclaimer = require('../../utils/screeningDisclaimer');
let childrenService;

const { prisma, aiService } = vi.hoisted(() => ({
  prisma: {
    balita: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    rekamPertumbuhan: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    pertumbuhanLakiLaki: {
      findUnique: vi.fn(),
    },
    pertumbuhanPerempuan: {
      findUnique: vi.fn(),
    },
    bmi: {
      findMany: vi.fn(),
    },
    logKesehatan: {
      findMany: vi.fn(),
    },
  },
  aiService: {
    predictStunting: vi.fn(),
  },
}));

const child = {
  id: 1,
  userId: 7,
  namaDepan: 'Leo',
  namaAkhir: null,
  tanggalLahir: new Date('2025-01-01T00:00:00.000Z'),
  jenisKelamin: 'LAKI_LAKI',
};

const loadService = () => {
  const databasePath = require.resolve('../../config/database');
  const aiServicePath = require.resolve('../../services/ai.service');
  const servicePath = require.resolve('../../services/children.service');

  delete require.cache[servicePath];
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: prisma,
  };
  require.cache[aiServicePath] = {
    id: aiServicePath,
    filename: aiServicePath,
    loaded: true,
    exports: aiService,
  };

  childrenService = require('../../services/children.service');
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  loadService();
});

afterEach(() => vi.restoreAllMocks());

describe('childrenService.createGrowthRecord', () => {
  it('API-P0-010 creates a growth record with AI prediction for the owner child', async () => {
    const savedRecord = {
      id: 101,
      balitaId: child.id,
      tinggiBadan: 75,
      beratBadan: 9.5,
      tanggalCatat: new Date('2025-12-01T00:00:00.000Z'),
      risikoStuntingMl: 'Normal',
      mlConfidence: 92,
    };

    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.user.findUnique.mockResolvedValue({ tinggiBadanIbu: 158 });
    aiService.predictStunting.mockResolvedValue({
      risk_label: 'Pola Pertumbuhan Optimal',
      risk_level: 'NORMAL',
      confidence: 0.92,
    });
    prisma.rekamPertumbuhan.create.mockResolvedValue(savedRecord);

    await expect(
      childrenService.createGrowthRecord(child.id, 7, {
        tinggiBadan: 75,
        beratBadan: 9.5,
        tanggalCatat: '2025-12-01',
      }),
    ).resolves.toMatchObject(savedRecord);

    expect(aiService.predictStunting).toHaveBeenCalledWith(
      expect.objectContaining({
        jenisKelamin: 'LAKI_LAKI',
        tinggiBadan: 75,
        beratBadan: 9.5,
        tinggiBadanIbu: 158,
      }),
    );
    expect(prisma.rekamPertumbuhan.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        balitaId: child.id,
        tinggiBadan: 75,
        beratBadan: 9.5,
        risikoStuntingMl: 'Pola Pertumbuhan Optimal',
        mlConfidence: 92,
      }),
    });
  });

  it('API-P0-010 rejects growth record for another user child', async () => {
    prisma.balita.findUnique.mockResolvedValue({
      ...child,
      userId: 99,
    });

    await expect(
      childrenService.createGrowthRecord(child.id, 7, {
        tinggiBadan: 75,
        beratBadan: 9.5,
        tanggalCatat: '2025-12-01',
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'Akses tidak diizinkan',
    });
  });

  it('API-P0-010 rejects future measurement date', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);

    await expect(
      childrenService.createGrowthRecord(child.id, 7, {
        tinggiBadan: 75,
        beratBadan: 9.5,
        tanggalCatat: '2999-01-01',
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Tanggal pengukuran tidak boleh di masa depan',
    });

    expect(prisma.rekamPertumbuhan.create).not.toHaveBeenCalled();
  });

  it('API-P0-010 documents missing validation for measurement date before child birth date', async () => {
    const savedRecord = {
      id: 102,
      balitaId: child.id,
      tinggiBadan: 75,
      beratBadan: 9.5,
      tanggalCatat: new Date('2024-12-01T00:00:00.000Z'),
    };

    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.user.findUnique.mockResolvedValue({ tinggiBadanIbu: 158 });
    aiService.predictStunting.mockResolvedValue({
      risk_label: 'Pola Pertumbuhan Optimal',
      risk_level: 'NORMAL',
      confidence: 0.92,
    });
    prisma.rekamPertumbuhan.findFirst.mockResolvedValue(null);
    prisma.rekamPertumbuhan.create.mockResolvedValue(savedRecord);

    await expect(
      childrenService.createGrowthRecord(child.id, 7, {
        tinggiBadan: 75,
        beratBadan: 9.5,
        tanggalCatat: '2024-12-01',
      }),
    ).resolves.toMatchObject(savedRecord);
  });

  it('API-P0-010 rejects duplicate measurement date for the same child', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.rekamPertumbuhan.findFirst.mockResolvedValue({
      id: 100,
      balitaId: child.id,
      tanggalCatat: new Date('2025-12-01T00:00:00.000Z'),
    });

    await expect(
      childrenService.createGrowthRecord(child.id, 7, {
        tinggiBadan: 75,
        beratBadan: 9.5,
        tanggalCatat: '2025-12-01',
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Pertumbuhan anak pada tanggal ini sudah tercatat',
    });

    expect(prisma.rekamPertumbuhan.create).not.toHaveBeenCalled();
  });
});

describe('childrenService.getLatestGrowth', () => {
  it('API-P1-017 returns null data when child has no growth record', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.rekamPertumbuhan.findFirst.mockResolvedValue(null);

    await expect(childrenService.getLatestGrowth(child.id, 7)).resolves.toEqual({
      message: 'Belum ada data pertumbuhan anak. Silakan input data pertama!',
      data: null,
    });
  });
});

describe('screening safety and disclaimer', () => {
  const measurement = { tinggiBadan: 75, beratBadan: 9.5, tanggalCatat: '2025-12-01' };

  it.each([null, 158])('passes the stored mother height (%j) to inference and exposes fallback metadata', async (height) => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.user.findUnique.mockResolvedValue({ tinggiBadanIbu: height });
    aiService.predictStunting.mockResolvedValue({
      risk_label: 'Pola Pertumbuhan Optimal', risk_level: 'NORMAL', confidence: 0.92,
      momHeightFallbackUsed: height === null,
    });
    prisma.rekamPertumbuhan.create.mockResolvedValue({ id: 101 });

    const result = await childrenService.createGrowthRecord(1, 7, measurement);
    expect(aiService.predictStunting).toHaveBeenCalledWith(expect.objectContaining({ tinggiBadanIbu: height }));
    expect(result).toMatchObject({ id: 101, momHeightFallbackUsed: height === null, disclaimer });
    expect(prisma.rekamPertumbuhan.create.mock.calls[0][0].data).not.toHaveProperty('disclaimer');
  });

  it('saves a measurement without a normal assessment when inference fails', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.user.findUnique.mockResolvedValue({ tinggiBadanIbu: null });
    aiService.predictStunting.mockRejectedValue(new Error('runtime unavailable'));
    prisma.rekamPertumbuhan.create.mockImplementation(async ({ data }) => ({ id: 101, ...data }));

    const result = await childrenService.createGrowthRecord(1, 7, measurement);
    expect(result).toMatchObject({
      id: 101, risikoStuntingMl: null, mlConfidence: null, statusGizi: null,
      momHeightFallbackUsed: null, disclaimer,
    });
  });

  it('clears the previous assessment when inference fails after editing measurements', async () => {
    prisma.rekamPertumbuhan.findUnique.mockResolvedValue({
      id: 101, balitaId: 1, risikoStuntingMl: 'Pola Pertumbuhan Optimal',
      mlConfidence: 92, statusGizi: 'NORMAL', balita: { ...child, user: { tinggiBadanIbu: 158 } },
    });
    aiService.predictStunting.mockRejectedValue(new Error('runtime unavailable'));
    prisma.rekamPertumbuhan.update.mockImplementation(async ({ data }) => ({ id: 101, ...data }));

    const result = await childrenService.updateGrowthRecord(101, 7, measurement);
    expect(result).toMatchObject({ risikoStuntingMl: null, mlConfidence: null, statusGizi: null, disclaimer });
    expect(prisma.rekamPertumbuhan.update.mock.calls[0][0].data).toMatchObject({
      risikoStuntingMl: null, mlConfidence: null, statusGizi: null,
    });
  });

  it('returns fresh fallback metadata after a successful update', async () => {
    prisma.rekamPertumbuhan.findUnique.mockResolvedValue({
      id: 101, balitaId: 1, balita: { ...child, user: { tinggiBadanIbu: null } },
    });
    aiService.predictStunting.mockResolvedValue({
      risk_label: 'Keyword Warning Terdeteksi', risk_level: 'WARNING', confidence: 0.55,
      momHeightFallbackUsed: true,
    });
    prisma.rekamPertumbuhan.update.mockImplementation(async ({ data }) => ({ id: 101, ...data }));
    const result = await childrenService.updateGrowthRecord(101, 7, measurement);
    expect(result).toMatchObject({
      risikoStuntingMl: 'Keyword Warning Terdeteksi', mlConfidence: expect.closeTo(55),
      momHeightFallbackUsed: true, disclaimer,
    });
  });

  it('includes the disclaimer in the latest stored assessment', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.rekamPertumbuhan.findFirst.mockResolvedValue({ risikoStuntingMl: 'Pola Pertumbuhan Optimal' });
    const result = await childrenService.getLatestGrowth(1, 7);
    expect(result.data.disclaimer).toBe(disclaimer);
  });

  it.each([
    [null, null], ['unexpected label', null],
    ['Pola Pertumbuhan Optimal', 'NORMAL'], ['Normal', 'NORMAL'],
    ['Keyword Warning Terdeteksi', 'WARNING'], ['Indikator Melambat Signifikan', 'HIGH_ALERT'],
  ])('summarizes assessment %j as %j without inventing normal results', async (label, risk) => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.rekamPertumbuhan.findMany.mockResolvedValue([{
      ...measurement, tanggalCatat: new Date(measurement.tanggalCatat),
      risikoStuntingMl: label, zScoreTbU: null, zScoreBbU: null,
    }]);
    prisma.logKesehatan.findMany.mockResolvedValue([]);
    const result = await childrenService.getGrowthSummary(1, 7);
    expect(result.ai_assessment.risk_level).toBe(risk);
    if (risk === null) expect(result.ai_assessment.risk_label).toBe('Penilaian AI belum tersedia');
    expect(result.disclaimer).toBe(disclaimer);
  });

  it('returns an unassessed summary and disclaimer when no measurements exist', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.rekamPertumbuhan.findMany.mockResolvedValue([]);
    prisma.logKesehatan.findMany.mockResolvedValue([]);
    const result = await childrenService.getGrowthSummary(1, 7);
    expect(result.ai_assessment.risk_level).toBeNull();
    expect(result.child_info.latest_anthropometry).toBeNull();
    expect(result.disclaimer).toContain('bukan diagnosis medis');
  });
});

describe('childrenService.deleteChild', () => {
  it('API-P0-009 deletes owner child', async () => {
    prisma.balita.findUnique.mockResolvedValue(child);
    prisma.balita.delete.mockResolvedValue(child);

    await expect(childrenService.deleteChild(child.id, 7)).resolves.toEqual(child);

    expect(prisma.balita.delete).toHaveBeenCalledWith({
      where: { id: child.id },
    });
  });

  it('API-P0-009 rejects deleting another user child', async () => {
    prisma.balita.findUnique.mockResolvedValue({
      ...child,
      userId: 99,
    });

    await expect(childrenService.deleteChild(child.id, 7)).rejects.toMatchObject({
      statusCode: 403,
      message: 'Akses tidak diizinkan',
    });

    expect(prisma.balita.delete).not.toHaveBeenCalled();
  });
});
