import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let consultationService;

const { prisma, childrenService, midtransClient, midtransCoreApi } = vi.hoisted(() => {
  const midtransCoreApi = {
    transaction: {
      status: vi.fn(),
    },
  };
  const midtransSnap = {
    createTransaction: vi.fn(),
  };

  function Snap() {
    return midtransSnap;
  }

  function CoreApi() {
    return midtransCoreApi;
  }

  return {
    childrenService: { getGrowthSummary: vi.fn() },
    midtransCoreApi,
    midtransClient: { Snap, CoreApi },
    prisma: {
      profilAhliGizi: {
        findUnique: vi.fn(),
      },
      konsultasi: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      transaksi: {
        update: vi.fn(),
      },
      balita: { findFirst: vi.fn() },
      followUp: { upsert: vi.fn() },
      $transaction: vi.fn(),
    },
  };
});

const specialist = {
  id: 3,
  isAvailable: true,
  biayaVideoCall: 100000,
  biayaChat: 50000,
  jadwal: {
    hari: ['Selasa'],
    waktu: ['09:00', '10:00'],
  },
  user: {
    nama: 'Dr. Gizi',
    email: 'gizi@example.com',
    isActive: true,
    deletedAt: null,
  },
};

const loadService = () => {
  vi.stubEnv('MIDTRANS_SERVER_KEY', 'test-server');
  vi.stubEnv('MIDTRANS_CLIENT_KEY', 'test-client');
  vi.stubEnv('MIDTRANS_IS_PRODUCTION', 'false');

  const databasePath = require.resolve('../../config/database');
  const servicePath = require.resolve('../../services/consultation.service');
  const childrenPath = require.resolve('../../services/children.service');
  const midtransPath = require.resolve('midtrans-client');

  delete require.cache[servicePath];
  require.cache[childrenPath] = {
    id: childrenPath,
    filename: childrenPath,
    loaded: true,
    exports: childrenService,
  };
  require.cache[midtransPath] = {
    id: midtransPath,
    filename: midtransPath,
    loaded: true,
    exports: midtransClient,
  };
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: prisma,
  };

  consultationService = require('../../services/consultation.service');
};

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
  loadService();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('consultationService.getAvailability', () => {
  it('returns unavailable booked slot and available free slot', async () => {
    prisma.profilAhliGizi.findUnique.mockResolvedValue(specialist);
    prisma.konsultasi.findMany.mockResolvedValue([
      { jadwalSesi: new Date('2026-05-26T02:00:00.000Z') },
    ]);

    const result = await consultationService.getAvailability(3, '2026-05-26');

    expect(result).toEqual([
      { time: '09:00', isAvailable: false },
      { time: '10:00', isAvailable: true },
    ]);
  });

  it('rejects unavailable or inactive specialist', async () => {
    prisma.profilAhliGizi.findUnique.mockResolvedValue({
      ...specialist,
      isAvailable: false,
    });

    await expect(consultationService.getAvailability(3, '2026-05-26')).rejects.toMatchObject({
      statusCode: 404,
      message: 'Jadwal spesialis tidak ditemukan',
    });
  });
});

describe('consultationService.createBooking', () => {
  it('rejects conflicting slot inside transaction', async () => {
    prisma.profilAhliGizi.findUnique.mockResolvedValue(specialist);
    prisma.konsultasi.findFirst = vi.fn().mockResolvedValue({ id: 44 });

    await expect(
      consultationService.createBooking(7, {
        ahliGiziId: 3,
        jadwalSesi: '2026-05-26T02:00:00.000Z',
        metode: 'VIDEO_CALL',
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Jadwal sudah terisi, silakan pilih waktu lain',
    });
  });
});

describe('consultationService ownership actions', () => {
  it('rejects rescheduling another user consultation', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue({
      id: 10,
      userId: 99,
    });

    await expect(
      consultationService.reschedule(10, 7, '2026-05-26T03:00:00.000Z'),
    ).rejects.toMatchObject({
      statusCode: 404,
      message: 'Konsultasi tidak ditemukan',
    });
  });

  it('cancels owner consultation with reason', async () => {
    const cancelled = {
      id: 10,
      status: 'CANCELLED',
      catatanKonsultasi: 'Dibatalkan: Sakit',
    };

    prisma.konsultasi.findUnique.mockResolvedValue({
      id: 10,
      userId: 7,
    });
    prisma.konsultasi.update.mockResolvedValue(cancelled);

    await expect(consultationService.cancel(10, 7, 'Sakit')).resolves.toEqual(cancelled);
    expect(prisma.konsultasi.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        status: 'CANCELLED',
        catatanKonsultasi: 'Dibatalkan: Sakit',
      },
    });
  });

  it('confirms payment only after verifying Midtrans transaction status', async () => {
    const confirmed = { id: 10, status: 'CONFIRMED' };

    prisma.konsultasi.findUnique.mockResolvedValue({
      id: 10,
      userId: 7,
      transaksiId: 22,
      status: 'BOOKED',
      transaksi: {
        id: 22,
        midtransOrderId: 'CONS-10-1234',
        totalHarga: 100000,
        statusBayar: 'PENDING',
      },
    });
    midtransCoreApi.transaction.status.mockResolvedValue({
      transaction_status: 'settlement',
      gross_amount: '100000.00',
    });
    prisma.transaksi.update.mockResolvedValue({ id: 22, statusBayar: 'SUCCESS' });
    prisma.konsultasi.update.mockResolvedValue(confirmed);

    await expect(consultationService.confirmPayment(10, 7)).resolves.toEqual(confirmed);
    expect(midtransCoreApi.transaction.status).toHaveBeenCalledWith('CONS-10-1234');
    expect(prisma.transaksi.update).toHaveBeenCalledWith({
      where: { id: 22 },
      data: expect.objectContaining({
        statusBayar: 'SUCCESS',
        paidAt: expect.any(Date),
      }),
    });
    expect(prisma.konsultasi.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { status: 'CONFIRMED' },
    });
  });

  it('rejects confirmPayment when Midtrans reports transaction is still pending', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue({
      id: 10,
      userId: 7,
      transaksiId: 22,
      status: 'BOOKED',
      transaksi: {
        id: 22,
        midtransOrderId: 'CONS-10-1234',
        totalHarga: 100000,
        statusBayar: 'PENDING',
      },
    });
    midtransCoreApi.transaction.status.mockResolvedValue({
      transaction_status: 'pending',
      gross_amount: '100000.00',
    });

    await expect(consultationService.confirmPayment(10, 7)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(prisma.konsultasi.update).not.toHaveBeenCalled();
  });
});

const followUpBody = {
  nutrition_status_evaluation: 'Evaluasi ahli gizi',
  dietary_recommendations: 'Rekomendasi pola makan',
  next_evaluation_date: '2028-02-29',
  special_notes: 'Catatan tambahan',
};

const completedConsultation = {
  id: 10,
  userId: 7,
  ahliGiziId: 3,
  status: 'DONE',
  jadwalSesi: new Date('2026-05-26T02:00:00.000Z'),
  ahliGizi: { id: 3, gelar: 'Dr.', user: { id: 12, nama: 'Gizi Test' } },
};

const followUpRecord = {
  id: 20,
  konsultasiId: 10,
  nutritionStatusEvaluation: followUpBody.nutrition_status_evaluation,
  dietaryRecommendations: followUpBody.dietary_recommendations,
  nextEvaluationDate: new Date('2028-02-29T00:00:00.000Z'),
  specialNotes: followUpBody.special_notes,
  createdAt: new Date('2026-05-26T03:00:00.000Z'),
  updatedAt: new Date('2026-05-26T03:00:00.000Z'),
};

describe('consultationService.createFollowUp', () => {
  beforeEach(() => {
    prisma.konsultasi.findUnique.mockResolvedValue(completedConsultation);
    prisma.followUp.upsert.mockResolvedValue(followUpRecord);
  });

  it('saves trimmed text for the assigned nutritionist using their user ID', async () => {
    const result = await consultationService.createFollowUp('10', '12', {
      ...followUpBody,
      nutrition_status_evaluation: '  Evaluasi ahli gizi  ',
      dietary_recommendations: '\tRekomendasi pola makan\n',
      special_notes: ' Catatan tambahan ',
    });

    const expectedData = {
      nutritionStatusEvaluation: followUpBody.nutrition_status_evaluation,
      dietaryRecommendations: followUpBody.dietary_recommendations,
      nextEvaluationDate: new Date('2028-02-29T00:00:00.000Z'),
      specialNotes: followUpBody.special_notes,
    };
    expect(result).toEqual(followUpRecord);
    expect(prisma.konsultasi.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 10 },
    }));
    expect(prisma.followUp.upsert).toHaveBeenCalledWith({
      where: { konsultasiId: 10 },
      update: expectedData,
      create: { konsultasiId: 10, ...expectedData },
    });
    expect(prisma.konsultasi.update).not.toHaveBeenCalled();
    expect(prisma.transaksi.update).not.toHaveBeenCalled();
  });

  it('corrects one existing note and exposes the correction to its patient owner', async () => {
    let storedNote;
    const correctedAt = new Date('2026-05-27T03:00:00.000Z');
    prisma.followUp.upsert.mockImplementation(async ({ where, create, update }) => {
      expect(where).toEqual({ konsultasiId: 10 });
      storedNote = storedNote
        ? { ...storedNote, ...update, updatedAt: correctedAt }
        : { ...followUpRecord, ...create };
      return storedNote;
    });
    prisma.konsultasi.findUnique.mockImplementation(async () => ({
      ...completedConsultation,
      followUp: storedNote,
    }));

    const original = await consultationService.createFollowUp(10, 12, followUpBody);
    const corrected = await consultationService.createFollowUp(10, 12, {
      ...followUpBody,
      dietary_recommendations: ' Rekomendasi yang dikoreksi ',
      special_notes: null,
    });
    const patientResult = await consultationService.getUserFollowUp(10, 7);

    expect(corrected.id).toBe(original.id);
    expect(corrected.createdAt).toEqual(original.createdAt);
    expect(corrected.updatedAt).toEqual(correctedAt);
    expect(prisma.followUp.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.followUp.upsert.mock.calls[1][0].update).toMatchObject({
      dietaryRecommendations: 'Rekomendasi yang dikoreksi',
      specialNotes: null,
    });
    expect(patientResult).toMatchObject({
      follow_up_id: '20',
      updated_at: correctedAt,
      evaluation_summary: { recommendations: 'Rekomendasi yang dikoreksi', special_notes: null },
    });
    expect(prisma.konsultasi.update).not.toHaveBeenCalled();
    expect(prisma.transaksi.update).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', ' \t '])('stores absent or blank optional notes as null: %j', async (notes) => {
    const body = { ...followUpBody };
    if (notes === undefined) delete body.special_notes;
    else body.special_notes = notes;

    await consultationService.createFollowUp(10, 12, body);

    expect(prisma.followUp.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ specialNotes: null }),
      create: expect.objectContaining({ specialNotes: null }),
    }));
  });

  it.each(['2000-02-29', '2020-01-01', '2999-01-01'])('accepts real dates without a new past/future policy: %s', async (date) => {
    await consultationService.createFollowUp(10, 12, { ...followUpBody, next_evaluation_date: date });

    expect(prisma.followUp.upsert.mock.calls[0][0].create.nextEvaluationDate)
      .toEqual(new Date(`${date}T00:00:00.000Z`));
  });

  it.each([3, 7, 99])('rejects actor %i rather than confusing profile and user ownership', async (actorId) => {
    await expect(consultationService.createFollowUp(10, actorId, followUpBody)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  it.each(['BOOKED', 'CONFIRMED', 'IN_PROGRESS', 'CANCELLED'])('requires DONE, not %s', async (status) => {
    prisma.konsultasi.findUnique.mockResolvedValue({ ...completedConsultation, status });

    await expect(consultationService.createFollowUp(10, 12, followUpBody)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Follow-up hanya dapat dibuat setelah sesi konsultasi selesai',
    });
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  it('rejects missing consultations', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue(null);

    await expect(consultationService.createFollowUp(10, 12, followUpBody)).rejects.toMatchObject({
      statusCode: 404,
      message: 'Konsultasi tidak ditemukan',
    });
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  it.each([undefined, null, [], 'note', 5].map((value) => [value]))('rejects a non-object or missing body: %j', async (body) => {
    await expect(consultationService.createFollowUp(10, 12, body)).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.konsultasi.findUnique).not.toHaveBeenCalled();
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  describe.each(['nutrition_status_evaluation', 'dietary_recommendations'])('%s validation', (field) => {
    it.each([undefined, null, '', ' \t\n', 1, true, [], {}].map((value) => [value]))('rejects empty or non-text values: %j', async (value) => {
      await expect(consultationService.createFollowUp(10, 12, {
        ...followUpBody,
        [field]: value,
      })).rejects.toMatchObject({ statusCode: 400 });
      expect(prisma.konsultasi.findUnique).not.toHaveBeenCalled();
      expect(prisma.followUp.upsert).not.toHaveBeenCalled();
    });
  });

  it.each([
    undefined, null, 20280229, new Date('2028-02-29'), '', 'not-a-date',
    '2026-02-29', '1900-02-29', '2028-02-30', '2026-04-31', '2026-13-01',
    '2026-00-01', '2026-01-00', '0000-01-01', '2028-2-29', ' 2028-02-29 ',
    '2028-02-29T00:00:00.000Z',
  ])('rejects invalid or non-date-only evaluation dates: %j', async (date) => {
    await expect(consultationService.createFollowUp(10, 12, {
      ...followUpBody,
      next_evaluation_date: date,
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.konsultasi.findUnique).not.toHaveBeenCalled();
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  it.each([0, false, [], {}].map((value) => [value]))('rejects non-text optional notes: %j', async (notes) => {
    await expect(consultationService.createFollowUp(10, 12, {
      ...followUpBody,
      special_notes: notes,
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });
});

describe('consultationService.getUserFollowUp', () => {
  it.each(['Dr.', null])('returns the note to its patient owner, with title %j', async (gelar) => {
    prisma.konsultasi.findUnique.mockResolvedValue({
      ...completedConsultation,
      ahliGizi: { ...completedConsultation.ahliGizi, gelar },
      followUp: followUpRecord,
    });

    await expect(consultationService.getUserFollowUp('10', '7')).resolves.toEqual({
      follow_up_id: '20',
      consultation_id: '10',
      nutritionist_name: gelar ? 'Dr. Gizi Test' : 'Gizi Test',
      consultation_date: '2026-05-26',
      updated_at: followUpRecord.updatedAt,
      evaluation_summary: {
        status_label: followUpBody.nutrition_status_evaluation,
        recommendations: followUpBody.dietary_recommendations,
        next_evaluation_date: followUpRecord.nextEvaluationDate,
        special_notes: followUpBody.special_notes,
      },
    });
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });

  it('rejects a different patient even when a note exists', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue({
      ...completedConsultation,
      followUp: followUpRecord,
    });

    await expect(consultationService.getUserFollowUp(10, 99)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('checks patient ownership before revealing whether a note exists', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue({ ...completedConsultation, followUp: null });

    await expect(consultationService.getUserFollowUp(10, 99)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('returns 404 when the consultation does not exist', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue(null);

    await expect(consultationService.getUserFollowUp(10, 7)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('returns 404 when the owner has no follow-up yet', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue({ ...completedConsultation, followUp: null });

    await expect(consultationService.getUserFollowUp(10, 7)).rejects.toMatchObject({
      statusCode: 404,
      message: 'Belum ada catatan follow-up untuk konsultasi ini',
    });
  });
});

describe('consultationService.getConsultationUserSummary', () => {
  it('uses the patient-owned growth summary and passes through its shared disclaimer', async () => {
    const summary = {
      child_info: {
        child_id: '4', name: 'Anak Test', age_months: 18, gender: 'male',
        latest_anthropometry: { height_cm: 80 },
      },
      ai_assessment: { status: 'screening' },
      recent_health_logs: { entries: [] },
      disclaimer: 'Shared screening disclaimer from children service',
    };
    prisma.konsultasi.findUnique.mockResolvedValue(completedConsultation);
    prisma.balita.findFirst.mockResolvedValue({ id: 4 });
    childrenService.getGrowthSummary.mockResolvedValue(summary);

    const result = await consultationService.getConsultationUserSummary('10', '12');

    expect(prisma.balita.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 7 }, orderBy: { createdAt: 'asc' },
    }));
    expect(childrenService.getGrowthSummary).toHaveBeenCalledWith(4, 7);
    expect(result).toEqual({
      consultation_id: '10',
      child_name: 'Anak Test',
      child_info: summary.child_info,
      ai_assessment: summary.ai_assessment,
      recent_health_logs: summary.recent_health_logs,
      disclaimer: summary.disclaimer,
    });
  });

  it.each([3, 7, 99])('denies unassigned actor %i before reading child data', async (actorId) => {
    prisma.konsultasi.findUnique.mockResolvedValue(completedConsultation);

    await expect(consultationService.getConsultationUserSummary(10, actorId)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(prisma.balita.findFirst).not.toHaveBeenCalled();
    expect(childrenService.getGrowthSummary).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing consultation', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue(null);

    await expect(consultationService.getConsultationUserSummary(10, 12)).rejects.toMatchObject({ statusCode: 404 });
    expect(childrenService.getGrowthSummary).not.toHaveBeenCalled();
  });

  it('returns 404 when the patient has no child data', async () => {
    prisma.konsultasi.findUnique.mockResolvedValue(completedConsultation);
    prisma.balita.findFirst.mockResolvedValue(null);

    await expect(consultationService.getConsultationUserSummary(10, 12)).rejects.toMatchObject({
      statusCode: 404,
      message: 'Data anak tidak ditemukan',
    });
    expect(childrenService.getGrowthSummary).not.toHaveBeenCalled();
  });
});

describe.each(['createFollowUp', 'getUserFollowUp', 'getConsultationUserSummary'])('%s service-boundary ID validation', (method) => {
  it.each([
    0, -1, 1.5, NaN, Infinity, 2147483648, '', ' ', '10\n', '1.5', '1e1', '0xA', '+10',
    '-1', '0', 'abc', null, undefined, true, [10], {},
  ].map((value) => [value]))('rejects invalid consultation and actor IDs before querying Prisma: %j', async (id) => {
    await expect(consultationService[method](id, 12, followUpBody)).rejects.toMatchObject({ statusCode: 400 });
    await expect(consultationService[method](10, id, followUpBody)).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.konsultasi.findUnique).not.toHaveBeenCalled();
    expect(prisma.followUp.upsert).not.toHaveBeenCalled();
  });
});

