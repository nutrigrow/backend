const crypto = require("crypto");
const prisma = require("../config/database");
const ApiError = require("../utils/ApiError");
const midtransClient = require('midtrans-client');
const childrenService = require("./children.service");
const {
  consultationAccessSchema,
  createFollowUpSchema,
} = require("../validators/consultation.validator");

const MIDTRANS_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY || '';
const MIDTRANS_CLIENT_KEY = process.env.MIDTRANS_CLIENT_KEY || '';
const isSandboxKey =
  MIDTRANS_SERVER_KEY.startsWith('SB-Mid-') || MIDTRANS_CLIENT_KEY.startsWith('SB-Mid-');
const MIDTRANS_IS_PRODUCTION =
  process.env.MIDTRANS_IS_PRODUCTION !== undefined
    ? process.env.MIDTRANS_IS_PRODUCTION === 'true'
    : process.env.NODE_ENV === 'production' && !isSandboxKey;
const MIDTRANS_READY = Boolean(MIDTRANS_SERVER_KEY && MIDTRANS_CLIENT_KEY);

let snap = null;
let coreApi = null;
if (MIDTRANS_READY) {
    snap = new midtransClient.Snap({
        isProduction: MIDTRANS_IS_PRODUCTION,
        serverKey: MIDTRANS_SERVER_KEY,
        clientKey: MIDTRANS_CLIENT_KEY
    });
    coreApi = new midtransClient.CoreApi({
        isProduction: MIDTRANS_IS_PRODUCTION,
        serverKey: MIDTRANS_SERVER_KEY,
        clientKey: MIDTRANS_CLIENT_KEY
    });
}

const mapMidtransToPaymentStatus = (transactionStatus, fraudStatus) => {
  const tx = String(transactionStatus || '').toLowerCase();
  const fraud = String(fraudStatus || '').toLowerCase();

  if (tx === 'capture') {
    if (fraud === 'challenge') return 'PENDING';
    if (!fraud || fraud === 'accept') return 'SUCCESS';
    return 'FAILED';
  }
  if (tx === 'settlement') return 'SUCCESS';
  if (tx === 'pending') return 'PENDING';
  if (tx === 'expire') return 'EXPIRED';
  if (tx === 'refund' || tx === 'partial_refund') return 'REFUND';
  if (tx === 'deny' || tx === 'cancel' || tx === 'failure') return 'FAILED';
  return 'PENDING';
};

const validateInput = (schema, value) => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues ?? result.error.errors ?? [];
  throw ApiError.badRequest(issues[0]?.message || 'Input tidak valid');
};

/**
 * Check availability for a specialist on a specific date
 */
const getAvailability = async (specialistId, dateStr) => {
  const parsedId = Number(specialistId);
  if (!Number.isInteger(parsedId) || parsedId <= 0) {
    throw ApiError.badRequest("ID spesialis tidak valid");
  }
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) {
    throw ApiError.badRequest("Format tanggal harus YYYY-MM-DD");
  }

  const [year, month, day] = String(dateStr).split('-').map(Number);

  const refDate = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const dayName = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    timeZone: 'Asia/Jakarta'
  }).format(refDate);

  const specialist = await prisma.profilAhliGizi.findUnique({
    where: { id: parsedId },
    select: {
      jadwal: true,
      isAvailable: true,
      user: {
        select: {
          isActive: true,
          deletedAt: true,
        },
      },
    },
  });

  if (
    !specialist ||
    !specialist.jadwal ||
    !specialist.isAvailable ||
    !specialist.user?.isActive ||
    specialist.user?.deletedAt
  ) {
    throw ApiError.notFound("Jadwal spesialis tidak ditemukan");
  }

  const { hari, waktu } = specialist.jadwal;

  if (!hari.includes(dayName)) {
    return []; 
  }

  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const midnightUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const startOfDay = new Date(midnightUtc - wibOffsetMs); 
  const endOfDay   = new Date(midnightUtc - wibOffsetMs + 24 * 60 * 60 * 1000 - 1);  

  const existingBookings = await prisma.konsultasi.findMany({
    where: {
      ahliGiziId: parsedId,
      jadwalSesi: {
        gte: startOfDay,
        lte: endOfDay
      },
      status: {
        in: ['BOOKED', 'CONFIRMED', 'IN_PROGRESS']
      }
    },
    select: { jadwalSesi: true }
  });

  const bookedTimes = existingBookings.map(b => {
    const wibOffset = 7 * 60 * 60 * 1000;
    const wibDate = new Date(b.jadwalSesi.getTime() + wibOffset);
    const hh = String(wibDate.getUTCHours()).padStart(2, '0');
    const mm = String(wibDate.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  });

  const now = new Date();
  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta'
  }).format(now);

  return waktu.map(t => {
    let isAvailable = !bookedTimes.includes(t);

    if (isAvailable && dateStr === todayStr) {
      const slotTime = new Date(`${dateStr}T${t}:00+07:00`);
      if (slotTime.getTime() <= now.getTime()) {
        isAvailable = false;
      }
    }

    return {
      time: t,
      isAvailable
    };
  });
};

/**
 * Create a new booking
 */
const createBooking = async (userId, body) => {
  const { ahliGiziId, jadwalSesi, metode } = body;
  const date = new Date(jadwalSesi);
  if (Number.isNaN(date.getTime())) {
    throw ApiError.badRequest("Jadwal sesi tidak valid");
  }
  if (!['VIDEO_CALL', 'CHAT'].includes(metode)) {
    throw ApiError.badRequest("Metode konsultasi tidak valid");
  }

  const specialist = await prisma.profilAhliGizi.findUnique({
    where: { id: Number(ahliGiziId) },
    include: { user: true }
  });

  if (!specialist) throw ApiError.notFound("Spesialis tidak ditemukan");
  if (!specialist.isAvailable || !specialist.user?.isActive || specialist.user?.deletedAt) {
    throw ApiError.notFound("Spesialis tidak ditemukan");
  }

  const harga = metode === 'VIDEO_CALL' ? specialist.biayaVideoCall : specialist.biayaChat;
  const pajak = Math.round(harga * 0.1);
  const totalHarga = harga + pajak;

  const orderId = `CONS-${Date.now()}-${userId}-${crypto.randomBytes(2).toString('hex')}`;

  const { transaksi, konsultasi } = await prisma.$transaction(async (tx) => {
    const existing = await tx.konsultasi.findFirst({
      where: {
        ahliGiziId: Number(ahliGiziId),
        jadwalSesi: date,
        status: { in: ['BOOKED', 'CONFIRMED', 'IN_PROGRESS'] }
      }
    });
    if (existing) throw ApiError.badRequest("Jadwal sudah terisi, silakan pilih waktu lain");

    const createdTx = await tx.transaksi.create({
      data: {
        userId,
        midtransOrderId: orderId,
        jenisTransaksi: 'TELE_NUTRITIONIST',
        totalHarga,
        statusBayar: 'PENDING',
      }
    });

    const createdKonsultasi = await tx.konsultasi.create({
      data: {
        userId,
        ahliGiziId: Number(ahliGiziId),
        transaksiId: createdTx.id,
        jadwalSesi: date,
        metode,
        status: 'BOOKED',
      },
      include: {
        ahliGizi: {
          include: { user: { select: { nama: true } } }
        }
      }
    });

    return { transaksi: createdTx, konsultasi: createdKonsultasi };
  });

  let snapToken = null;
  let snapRedirectUrl = null;

  if (snap) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { nama: true, email: true }
    });
    const parameter = {
      transaction_details: {
        order_id: orderId,
        gross_amount: totalHarga
      },
      item_details: [
        {
          id: `CONS-${metode}`,
          price: harga,
          quantity: 1,
          name: `Konsultasi ${metode === 'VIDEO_CALL' ? 'Video' : 'Chat'} - ${specialist.user.nama}`
        },
        {
          id: 'TAX',
          price: pajak,
          quantity: 1,
          name: 'Pajak (10%)'
        }
      ],
      customer_details: {
        first_name: user?.nama || 'Pengguna NutriGrow',
        email: user?.email,
      }
    };

    const snapResponse = await snap.createTransaction(parameter);
    snapToken = snapResponse.token;
    snapRedirectUrl = snapResponse.redirect_url;

    await prisma.transaksi.update({
      where: { id: transaksi.id },
      data: { snapToken }
    });
  }

  return {
    konsultasi,
    snapToken,
    snapRedirectUrl,
    midtransClientKey: MIDTRANS_CLIENT_KEY || null,
    midtransIsProduction: MIDTRANS_IS_PRODUCTION,
    paymentGatewayConfigured: MIDTRANS_READY,
  };
};

/**
 * Get user's consultations
 */
const getMyConsultations = async (userId) => {
  let isNutritionist = false;
  if (prisma.user && prisma.user.findUnique) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    isNutritionist = user?.role === 'AHLI_GIZI';
  }

  const where = isNutritionist ? { ahliGizi: { userId } } : { userId };

  const consultations = await prisma.konsultasi.findMany({
    where,
    include: {
      ahliGizi: {
        include: { user: { select: { nama: true, avatarUrl: true } } }
      },
      user: {
        select: { id: true, nama: true, email: true, avatarUrl: true }
      },
      transaksi: {
        select: {
          id: true,
          midtransOrderId: true,
          totalHarga: true,
          statusBayar: true,
          snapToken: true,
          paidAt: true,
        }
      },
      followUp: true
    },
    orderBy: { jadwalSesi: 'desc' }
  });

  return consultations.map((c) => ({
    ...c,
    midtransClientKey: MIDTRANS_CLIENT_KEY || null,
    midtransIsProduction: MIDTRANS_IS_PRODUCTION,
  }));
};

/**
 * Reschedule consultation
 */
const reschedule = async (consultationId, userId, newJadwalSesi) => {
  const nextDate = new Date(newJadwalSesi);
  if (Number.isNaN(nextDate.getTime())) {
    throw ApiError.badRequest("Jadwal sesi baru tidak valid");
  }

  return prisma.$transaction(async (tx) => {
    const konsultasi = await tx.konsultasi.findUnique({
      where: { id: Number(consultationId) }
    });

    if (!konsultasi || konsultasi.userId !== userId) {
      throw ApiError.notFound("Konsultasi tidak ditemukan");
    }

    if (nextDate.getTime() <= Date.now()) {
      throw ApiError.badRequest("Jadwal baru harus berada di masa mendatang");
    }

    if (['DONE', 'CANCELLED'].includes(konsultasi.status)) {
      throw ApiError.badRequest("Konsultasi yang sudah selesai atau dibatalkan tidak dapat dijadwalkan ulang");
    }

    if (tx.konsultasi.findFirst) {
      const conflict = await tx.konsultasi.findFirst({
        where: {
          id: { not: konsultasi.id },
          ahliGiziId: konsultasi.ahliGiziId,
          jadwalSesi: nextDate,
          status: { in: ['BOOKED', 'CONFIRMED', 'IN_PROGRESS'] }
        }
      });
      if (conflict) {
        throw ApiError.badRequest("Jadwal baru sudah terisi, silakan pilih waktu lain");
      }
    }

    return tx.konsultasi.update({
      where: { id: Number(consultationId) },
      data: {
        jadwalSesi: nextDate,
        status: konsultasi.status === 'CONFIRMED' ? 'CONFIRMED' : 'BOOKED'
      }
    });
  });
};

/**
 * Cancel consultation
 */
const cancel = async (consultationId, userId, reason) => {
  const konsultasi = await prisma.konsultasi.findUnique({
    where: { id: Number(consultationId) }
  });

  if (!konsultasi || konsultasi.userId !== userId) {
    throw ApiError.notFound("Konsultasi tidak ditemukan");
  }

  if (konsultasi.status === 'DONE') {
    throw ApiError.badRequest("Konsultasi yang sudah selesai tidak dapat dibatalkan");
  }
  if (konsultasi.status === 'CANCELLED') {
    throw ApiError.badRequest("Konsultasi sudah dibatalkan sebelumnya");
  }

  return prisma.konsultasi.update({
    where: { id: Number(consultationId) },
    data: {
      status: 'CANCELLED',
      catatanKonsultasi: reason ? `Dibatalkan: ${reason}` : 'Dibatalkan oleh pasien'
    }
  });
};

/**
 * Confirm payment — verifies actual Midtrans transaction status before updating to SUCCESS/CONFIRMED
 */
const confirmPayment = async (konsultasiId, userId) => {
  const konsultasi = await prisma.konsultasi.findUnique({
    where: { id: Number(konsultasiId) },
    include: { transaksi: true }
  });

  if (!konsultasi || konsultasi.userId !== userId) {
    throw ApiError.notFound("Konsultasi tidak ditemukan");
  }

  if (konsultasi.status === 'CANCELLED' || konsultasi.status === 'DONE') {
    throw ApiError.badRequest("Status konsultasi tidak dapat dikonfirmasi");
  }

  // Idempotent return if already paid
  if (konsultasi.transaksi?.statusBayar === 'SUCCESS') {
    if (konsultasi.status === 'CONFIRMED') return konsultasi;
    return prisma.konsultasi.update({
      where: { id: Number(konsultasiId) },
      data: { status: 'CONFIRMED' }
    });
  }

  if (!konsultasi.transaksiId || !konsultasi.transaksi?.midtransOrderId) {
    throw ApiError.badRequest("Data transaksi konsultasi tidak ditemukan");
  }

  if (!coreApi) {
    throw ApiError.badRequest("Midtrans belum dikonfigurasi di server");
  }

  let statusResponse;
  try {
    statusResponse = await coreApi.transaction.status(konsultasi.transaksi.midtransOrderId);
  } catch (error) {
    throw ApiError.badRequest(`Gagal memverifikasi status pembayaran Midtrans: ${error.message}`);
  }

  const nextStatus = mapMidtransToPaymentStatus(
    statusResponse?.transaction_status,
    statusResponse?.fraud_status
  );

  if (
    statusResponse?.gross_amount !== undefined &&
    Math.round(Number(statusResponse.gross_amount)) !== konsultasi.transaksi.totalHarga
  ) {
    throw ApiError.badRequest("Nominal transaksi Midtrans tidak sesuai");
  }

  if (nextStatus !== 'SUCCESS') {
    if (nextStatus === 'FAILED' || nextStatus === 'EXPIRED') {
      await prisma.transaksi.update({
        where: { id: konsultasi.transaksiId },
        data: { statusBayar: nextStatus }
      });
    }
    throw ApiError.badRequest(`Pembayaran belum selesai (status: ${statusResponse?.transaction_status || 'unknown'})`);
  }

  return prisma.$transaction(async (tx) => {
    await tx.transaksi.update({
      where: { id: konsultasi.transaksiId },
      data: {
        statusBayar: 'SUCCESS',
        midtransTransactionId: statusResponse.transaction_id || konsultasi.transaksi.midtransTransactionId,
        paymentType: statusResponse.payment_type || konsultasi.transaksi.paymentType,
        paidAt: new Date()
      }
    });
    return tx.konsultasi.update({
      where: { id: Number(konsultasiId) },
      data: { status: 'CONFIRMED' }
    });
  });
};

// ============================================
// NUTRITIONIST-ENDPOINT FUNCTIONS (PPL II)
// ============================================

/**
 * Get consultation user summary — called by nutritionist before session.
 */
const getConsultationUserSummary = async (consultationId, userId) => {
  const ids = validateInput(consultationAccessSchema, { consultationId, userId });
  const konsultasi = await prisma.konsultasi.findUnique({
    where: { id: ids.consultationId },
    include: {
      user: { select: { id: true, nama: true } },
      ahliGizi: { include: { user: { select: { id: true, nama: true } } } },
    },
  });

  if (!konsultasi) throw ApiError.notFound("Konsultasi tidak ditemukan");
  if (konsultasi.ahliGizi.user.id !== ids.userId) throw ApiError.forbidden("Anda tidak memiliki akses ke konsultasi ini");

  const balita = await prisma.balita.findFirst({
    where: { userId: konsultasi.userId },
    orderBy: { createdAt: "asc" },
    take: 1,
    select: { id: true, namaDepan: true, namaAkhir: true, tanggalLahir: true, jenisKelamin: true },
  });

  if (!balita) throw ApiError.notFound("Data anak tidak ditemukan");

  const summary = await childrenService.getGrowthSummary(balita.id, konsultasi.userId);

  return {
    consultation_id: String(konsultasi.id),
    child_name: summary.child_info.name,
    child_info: {
      child_id: summary.child_info.child_id,
      name: summary.child_info.name,
      age_months: summary.child_info.age_months,
      gender: summary.child_info.gender,
      latest_anthropometry: summary.child_info.latest_anthropometry,
    },
    ai_assessment: summary.ai_assessment,
    recent_health_logs: summary.recent_health_logs,
    disclaimer: summary.disclaimer,
  };
};

/**
 * Create or correct follow-up note — called by nutritionist after session.
 */
const createFollowUp = async (consultationId, userId, body) => {
  const ids = validateInput(consultationAccessSchema, { consultationId, userId });
  const { nutrition_status_evaluation, dietary_recommendations, next_evaluation_date, special_notes } =
    validateInput(createFollowUpSchema.body, body);

  const konsultasi = await prisma.konsultasi.findUnique({
    where: { id: ids.consultationId },
    include: {
      ahliGizi: { include: { user: { select: { id: true, nama: true } } } },
    },
  });

  if (!konsultasi) throw ApiError.notFound("Konsultasi tidak ditemukan");
  if (konsultasi.ahliGizi.user.id !== ids.userId) throw ApiError.forbidden("Anda tidak memiliki akses ke konsultasi ini");
  if (konsultasi.status !== "DONE") throw ApiError.badRequest("Follow-up hanya dapat dibuat setelah sesi konsultasi selesai");

  const followUp = await prisma.followUp.upsert({
    where: { konsultasiId: ids.consultationId },
    update: {
      nutritionStatusEvaluation: nutrition_status_evaluation,
      dietaryRecommendations: dietary_recommendations,
      nextEvaluationDate: new Date(next_evaluation_date),
      specialNotes: special_notes || null,
    },
    create: {
      konsultasiId: ids.consultationId,
      nutritionStatusEvaluation: nutrition_status_evaluation,
      dietaryRecommendations: dietary_recommendations,
      nextEvaluationDate: new Date(next_evaluation_date),
      specialNotes: special_notes || null,
    },
  });

  return followUp;
};

/**
 * Get follow-up result — called by user/pasien.
 */
const getUserFollowUp = async (consultationId, userId) => {
  const ids = validateInput(consultationAccessSchema, { consultationId, userId });
  const konsultasi = await prisma.konsultasi.findUnique({
    where: { id: ids.consultationId },
    include: {
      followUp: true,
      ahliGizi: { select: { gelar: true, user: { select: { nama: true } } } },
    },
  });

  if (!konsultasi) throw ApiError.notFound("Konsultasi tidak ditemukan");
  if (konsultasi.userId !== ids.userId) throw ApiError.forbidden("Anda tidak memiliki akses ke konsultasi ini");

  if (!konsultasi.followUp) {
    throw ApiError.notFound("Belum ada catatan follow-up untuk konsultasi ini");
  }

  const nutritionistName = konsultasi.ahliGizi.gelar
    ? `${konsultasi.ahliGizi.gelar} ${konsultasi.ahliGizi.user.nama}`
    : konsultasi.ahliGizi.user.nama;

  return {
    follow_up_id: String(konsultasi.followUp.id),
    consultation_id: String(konsultasi.id),
    nutritionist_name: nutritionistName,
    consultation_date: konsultasi.jadwalSesi.toISOString().slice(0, 10),
    updated_at: konsultasi.followUp.updatedAt,
    evaluation_summary: {
      status_label: konsultasi.followUp.nutritionStatusEvaluation,
      recommendations: konsultasi.followUp.dietaryRecommendations,
      next_evaluation_date: konsultasi.followUp.nextEvaluationDate,
      special_notes: konsultasi.followUp.specialNotes,
    },
  };
};

module.exports = {
  getAvailability,
  createBooking,
  getMyConsultations,
  reschedule,
  cancel,
  confirmPayment,
  getConsultationUserSummary,
  createFollowUp,
  getUserFollowUp,
};
