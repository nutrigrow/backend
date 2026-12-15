const prisma = require("../config/database");
const ApiError = require("../utils/ApiError");

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const WIB_DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const WIB_WEEKDAY_FORMAT = new Intl.DateTimeFormat("id-ID", {
  weekday: "long",
  timeZone: "Asia/Jakarta",
});

/**
 * Compute next available slot using pre-fetched booking timestamps (avoids N+1 DB queries)
 */
const computeNextAvailableFromBookings = (jadwal, bookedTimestamps, now = new Date()) => {
  if (!jadwal || !Array.isArray(jadwal.hari) || !Array.isArray(jadwal.waktu) || jadwal.hari.length === 0 || jadwal.waktu.length === 0) {
    return null;
  }

  const { hari, waktu } = jadwal;
  const sortedWaktu = [...waktu].sort();

  const bookedByDate = new Map();
  for (const ts of bookedTimestamps) {
    const wibDate = new Date(new Date(ts).getTime() + WIB_OFFSET_MS);
    const dateKey = wibDate.toISOString().slice(0, 10);
    const timeStr = `${String(wibDate.getUTCHours()).padStart(2, "0")}:${String(wibDate.getUTCMinutes()).padStart(2, "0")}`;
    if (!bookedByDate.has(dateKey)) bookedByDate.set(dateKey, new Set());
    bookedByDate.get(dateKey).add(timeStr);
  }

  const todayWibStr = WIB_DATE_FORMAT.format(now);
  const [ty, tm, td] = todayWibStr.split("-").map(Number);

  for (let i = 0; i < 7; i++) {
    const noonUtc = new Date(Date.UTC(ty, tm - 1, td + i, 5, 0, 0)); // 12:00 WIB
    const dateStr = WIB_DATE_FORMAT.format(noonUtc);
    const dayName = WIB_WEEKDAY_FORMAT.format(noonUtc);

    if (!hari.includes(dayName)) continue;

    const bookedTimes = bookedByDate.get(dateStr);
    for (const t of sortedWaktu) {
      if (i === 0) {
        const slotTime = new Date(`${dateStr}T${t}:00+07:00`).getTime();
        if (slotTime <= now.getTime()) continue;
      }

      if (!bookedTimes || !bookedTimes.has(t)) {
        if (i === 0) return `Hari ini, ${t}`;
        if (i === 1) return `Besok, ${t}`;
        return `${dayName}, ${t}`;
      }
    }
  }

  return null;
};

/**
 * Get all specialists with filtering and pagination
 * @param {Object} filter - Filter options (search, category)
 * @param {Object} options - Pagination options (page, limit)
 */
const getAllSpecialists = async (filter = {}, options = {}) => {
  const { search, category } = filter;
  const page = Math.max(1, Number.parseInt(options.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(options.limit, 10) || 9));
  const skip = (page - 1) * limit;

  const where = {
    isAvailable: true,
    user: {
      is: {
        isActive: true,
        deletedAt: null,
      },
    },
  };

  if (category && category !== "Semua") {
    where.spesialisasi = category;
  }

  if (search) {
    where.OR = [
      { user: { is: { nama: { contains: search, mode: "insensitive" } } } },
      { spesialisasi: { contains: search, mode: "insensitive" } },
      { gelar: { contains: search, mode: "insensitive" } },
      { bio: { contains: search, mode: "insensitive" } },
    ];
  }

  const [total, specialists] = await Promise.all([
    prisma.profilAhliGizi.count({ where }),
    prisma.profilAhliGizi.findMany({
      where,
      include: {
        user: {
          select: {
            nama: true,
            avatarUrl: true,
            isActive: true,
            deletedAt: true,
          },
        },
      },
      skip,
      take: limit,
      orderBy: { pengalamanTahun: "desc" },
    }),
  ]);

  const now = new Date();
  const specialistIds = specialists.map((s) => s.id);
  const bookedBySpecialist = new Map();

  if (specialistIds.length > 0 && prisma.konsultasi?.findMany) {
    const [ty, tm, td] = WIB_DATE_FORMAT.format(now).split("-").map(Number);
    const windowStart = new Date(Date.UTC(ty, tm - 1, td, 0, 0, 0, 0) - WIB_OFFSET_MS);
    const windowEnd = new Date(Date.UTC(ty, tm - 1, td + 7, 0, 0, 0, 0) - WIB_OFFSET_MS - 1);

    const bookings = (await prisma.konsultasi.findMany({
      where: {
        ahliGiziId: { in: specialistIds },
        jadwalSesi: { gte: windowStart, lte: windowEnd },
        status: { in: ["BOOKED", "CONFIRMED", "IN_PROGRESS"] },
      },
      select: { ahliGiziId: true, jadwalSesi: true },
    })) || [];

    for (const b of bookings) {
      if (!bookedBySpecialist.has(b.ahliGiziId)) bookedBySpecialist.set(b.ahliGiziId, []);
      bookedBySpecialist.get(b.ahliGiziId).push(b.jadwalSesi);
    }
  }

  const specialistsWithAvailability = specialists.map((s) => ({
    ...s,
    nextAvailable: computeNextAvailableFromBookings(s.jadwal, bookedBySpecialist.get(s.id) || [], now),
  }));

  return {
    specialists: specialistsWithAvailability,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
};

/**
 * Get specialist by ID
 * @param {number} id - Specialist ID
 */
const getSpecialistById = async (id) => {
  const specialistId = Number(id);
  if (!Number.isInteger(specialistId) || specialistId <= 0) {
    throw ApiError.badRequest("ID spesialis tidak valid");
  }

  const specialist = await prisma.profilAhliGizi.findUnique({
    where: { id: specialistId },
    include: {
      user: {
        select: {
          nama: true,
          avatarUrl: true,
          isActive: true,
          deletedAt: true,
        },
      },
    },
  });

  if (!specialist) {
    throw ApiError.notFound("Spesialis tidak ditemukan");
  }

  if (!specialist.isAvailable || !specialist.user?.isActive || specialist.user?.deletedAt) {
    throw ApiError.notFound("Spesialis tidak ditemukan");
  }

  const now = new Date();
  let bookings = [];
  if (prisma.konsultasi?.findMany) {
    const [ty, tm, td] = WIB_DATE_FORMAT.format(now).split("-").map(Number);
    const windowStart = new Date(Date.UTC(ty, tm - 1, td, 0, 0, 0, 0) - WIB_OFFSET_MS);
    const windowEnd = new Date(Date.UTC(ty, tm - 1, td + 7, 0, 0, 0, 0) - WIB_OFFSET_MS - 1);
    bookings = (await prisma.konsultasi.findMany({
      where: {
        ahliGiziId: specialist.id,
        jadwalSesi: { gte: windowStart, lte: windowEnd },
        status: { in: ["BOOKED", "CONFIRMED", "IN_PROGRESS"] },
      },
      select: { jadwalSesi: true },
    })) || [];
  }

  return {
    ...specialist,
    nextAvailable: computeNextAvailableFromBookings(
      specialist.jadwal,
      bookings.map((b) => b.jadwalSesi),
      now
    ),
  };
};

module.exports = {
  getAllSpecialists,
  getSpecialistById,
};
