import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError, bearer, createApiTestContext } from '../helpers/apiTestUtils.js';

const nutritionistPath = '/api/consultations/nutritionist/consultations';
const patientPath = '/api/consultations/user/consultations';
const validPayload = {
  nutrition_status_evaluation: 'Evaluasi ahli gizi',
  dietary_recommendations: 'Rekomendasi pola makan',
  next_evaluation_date: '2028-02-29',
  special_notes: 'Catatan tambahan',
};
const savedNote = {
  id: 20,
  konsultasiId: 10,
  createdAt: new Date('2026-05-26T03:00:00.000Z'),
  updatedAt: new Date('2026-05-26T03:00:00.000Z'),
};
const endpoints = [
  { method: 'get', path: `${nutritionistPath}/10/user-summary`, service: 'getConsultationUserSummary', token: 'nutritionistToken' },
  { method: 'post', path: `${nutritionistPath}/10/follow-up`, service: 'createFollowUp', token: 'nutritionistToken' },
  { method: 'get', path: `${patientPath}/10/follow-up`, service: 'getUserFollowUp', token: 'userToken' },
];

const callEndpoint = (ctx, endpoint, token) => {
  const req = ctx.request[endpoint.method](endpoint.path);
  if (token) req.set('Authorization', bearer(token));
  return endpoint.method === 'post' ? req.send(validPayload) : req;
};

describe('Consultation follow-up API', () => {
  let ctx;

  beforeEach(() => {
    ctx = createApiTestContext();
  });

  it.each(endpoints)('requires authentication for $method $path', async (endpoint) => {
    const res = await callEndpoint(ctx, endpoint);

    expect(res.status).toBe(401);
    expect(ctx.services.consultation[endpoint.service]).not.toHaveBeenCalled();
  });

  it('rejects an invalid access token', async () => {
    const res = await callEndpoint(ctx, endpoints[1], 'invalid-token');

    expect(res.status).toBe(401);
    expect(ctx.services.consultation.createFollowUp).not.toHaveBeenCalled();
  });

  it('rejects an inactive account before the follow-up service runs', async () => {
    const res = await callEndpoint(ctx, endpoints[2], ctx.inactiveToken);

    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Akun tidak aktif');
    expect(ctx.services.consultation.getUserFollowUp).not.toHaveBeenCalled();
  });

  it.each([
    { ...endpoints[0], deniedToken: 'userToken' },
    { ...endpoints[0], deniedToken: 'adminToken' },
    { ...endpoints[1], deniedToken: 'userToken' },
    { ...endpoints[1], deniedToken: 'adminToken' },
    { ...endpoints[2], deniedToken: 'nutritionistToken' },
    { ...endpoints[2], deniedToken: 'adminToken' },
  ])('denies $deniedToken on $method $path', async (endpoint) => {
    const res = await callEndpoint(ctx, endpoint, ctx[endpoint.deniedToken]);

    expect(res.status).toBe(403);
    expect(ctx.services.consultation[endpoint.service]).not.toHaveBeenCalled();
  });

  it('POST saves trimmed follow-up text with 201, without claiming notification delivery', async () => {
    ctx.services.consultation.createFollowUp.mockResolvedValue(savedNote);

    const res = await ctx.request
      .post(`${nutritionistPath}/10/follow-up`)
      .set('Authorization', bearer(ctx.nutritionistToken))
      .send({
        ...validPayload,
        nutrition_status_evaluation: '  Evaluasi ahli gizi  ',
        dietary_recommendations: '\tRekomendasi pola makan\n',
        special_notes: ' Catatan tambahan ',
      });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      status: 'success',
      message: 'Catatan follow-up berhasil disimpan.',
      data: {
        follow_up_id: '20',
        consultation_id: '10',
        created_at: savedNote.createdAt.toISOString(),
        updated_at: savedNote.updatedAt.toISOString(),
      },
    });
    expect(ctx.services.consultation.createFollowUp).toHaveBeenCalledWith('10', 12, validPayload);
  });

  it('POST corrections retain the 201 contract and expose the updated timestamp', async () => {
    const updatedAt = new Date('2026-05-27T03:00:00.000Z');
    ctx.services.consultation.createFollowUp
      .mockResolvedValueOnce(savedNote)
      .mockResolvedValueOnce({ ...savedNote, updatedAt });

    const initial = await callEndpoint(ctx, endpoints[1], ctx.nutritionistToken);
    const corrected = await ctx.request
      .post(`${nutritionistPath}/10/follow-up`)
      .set('Authorization', bearer(ctx.nutritionistToken))
      .send({ ...validPayload, dietary_recommendations: 'Rekomendasi yang dikoreksi' });

    expect(initial.status).toBe(201);
    expect(corrected.status).toBe(201);
    expect(corrected.body.data).toEqual({
      ...initial.body.data,
      updated_at: updatedAt.toISOString(),
    });
    expect(ctx.services.consultation.createFollowUp).toHaveBeenLastCalledWith('10', 12, {
      ...validPayload,
      dietary_recommendations: 'Rekomendasi yang dikoreksi',
    });
  });

  it('GET returns the authenticated patient owner\'s follow-up', async () => {
    const followUp = {
      follow_up_id: '20',
      consultation_id: '10',
      nutritionist_name: 'Dr. Gizi Test',
      consultation_date: '2026-05-26',
      updated_at: savedNote.updatedAt.toISOString(),
      evaluation_summary: {
        status_label: validPayload.nutrition_status_evaluation,
        recommendations: validPayload.dietary_recommendations,
        next_evaluation_date: '2028-02-29T00:00:00.000Z',
        special_notes: validPayload.special_notes,
      },
    };
    ctx.services.consultation.getUserFollowUp.mockResolvedValue(followUp);

    const res = await callEndpoint(ctx, endpoints[2], ctx.userToken);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(followUp);
    expect(ctx.services.consultation.getUserFollowUp).toHaveBeenCalledWith('10', 7);
  });

  it('GET nutritionist summary preserves the shared screening disclaimer', async () => {
    const summary = {
      consultation_id: '10',
      child_name: 'Anak Test',
      child_info: { child_id: '4', name: 'Anak Test' },
      ai_assessment: null,
      recent_health_logs: [],
      disclaimer: 'Shared screening disclaimer from children service',
    };
    ctx.services.consultation.getConsultationUserSummary.mockResolvedValue(summary);

    const res = await callEndpoint(ctx, endpoints[0], ctx.nutritionistToken);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(summary);
    expect(ctx.services.consultation.getConsultationUserSummary).toHaveBeenCalledWith('10', 12);
  });

  describe.each(endpoints)('$method $path validation', (endpoint) => {
    it.each(['0', '-1', '1.5', 'abc', '1e1', '2147483648'])('rejects invalid consultation ID %s before the service call', async (id) => {
      const res = await callEndpoint(ctx, {
        ...endpoint,
        path: endpoint.path.replace('/10/', `/${id}/`),
      }, ctx[endpoint.token]);

      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: 'consultationId', location: 'params' }),
      ]));
      expect(ctx.services.consultation[endpoint.service]).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['nutrition_status_evaluation', undefined],
    ['nutrition_status_evaluation', ' \t '],
    ['nutrition_status_evaluation', 5],
    ['nutrition_status_evaluation', {}],
    ['dietary_recommendations', undefined],
    ['dietary_recommendations', ''],
    ['dietary_recommendations', ' \n '],
    ['dietary_recommendations', false],
    ['dietary_recommendations', []],
    ['next_evaluation_date', undefined],
    ['next_evaluation_date', null],
    ['next_evaluation_date', 20280229],
    ['next_evaluation_date', '2026-02-29'],
    ['next_evaluation_date', '1900-02-29'],
    ['next_evaluation_date', '2028-02-30'],
    ['next_evaluation_date', '2026-04-31'],
    ['next_evaluation_date', '2026-13-01'],
    ['next_evaluation_date', '0000-01-01'],
    ['next_evaluation_date', '2028-2-29'],
    ['next_evaluation_date', '2028-02-29T00:00:00.000Z'],
    ['special_notes', 5],
    ['special_notes', false],
    ['special_notes', {}],
    ['special_notes', []],
  ])('rejects invalid %s = %j before the follow-up service call', async (field, value) => {
    const res = await ctx.request
      .post(`${nutritionistPath}/10/follow-up`)
      .set('Authorization', bearer(ctx.nutritionistToken))
      .send({ ...validPayload, [field]: value });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ field, location: 'body' }),
    ]));
    expect(ctx.services.consultation.createFollowUp).not.toHaveBeenCalled();
  });

  it('rejects a missing follow-up body with 400', async () => {
    const res = await ctx.request
      .post(`${nutritionistPath}/10/follow-up`)
      .set('Authorization', bearer(ctx.nutritionistToken));

    expect(res.status).toBe(400);
    expect(ctx.services.consultation.createFollowUp).not.toHaveBeenCalled();
  });

  it.each([undefined, null, ''])('accepts optional notes %j without inventing a required field', async (notes) => {
    ctx.services.consultation.createFollowUp.mockResolvedValue(savedNote);
    const payload = { ...validPayload, special_notes: notes };
    if (notes === undefined) delete payload.special_notes;

    const res = await ctx.request
      .post(`${nutritionistPath}/10/follow-up`)
      .set('Authorization', bearer(ctx.nutritionistToken))
      .send(payload);

    expect(res.status).toBe(201);
    expect(ctx.services.consultation.createFollowUp).toHaveBeenCalledWith('10', 12, payload);
  });

  it.each([
    { ...endpoints[1], status: 403, message: 'Anda tidak memiliki akses ke konsultasi ini' },
    { ...endpoints[1], status: 404, message: 'Konsultasi tidak ditemukan' },
    { ...endpoints[1], status: 400, message: 'Follow-up hanya dapat dibuat setelah sesi konsultasi selesai' },
    { ...endpoints[2], status: 403, message: 'Anda tidak memiliki akses ke konsultasi ini' },
    { ...endpoints[2], status: 404, message: 'Konsultasi tidak ditemukan' },
    { ...endpoints[2], status: 404, message: 'Belum ada catatan follow-up untuk konsultasi ini' },
    { ...endpoints[0], status: 403, message: 'Anda tidak memiliki akses ke konsultasi ini' },
    { ...endpoints[0], status: 404, message: 'Data anak tidak ditemukan' },
  ])('preserves service error $status: $message on $method $path', async (endpoint) => {
    ctx.services.consultation[endpoint.service].mockRejectedValue(new ApiError(endpoint.status, endpoint.message));

    const res = await callEndpoint(ctx, endpoint, ctx[endpoint.token]);

    expect(res.status).toBe(endpoint.status);
    expect(res.body.message).toBe(endpoint.message);
  });
});
