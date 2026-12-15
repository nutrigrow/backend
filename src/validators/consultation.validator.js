const { z } = require("zod");

// Prisma Int IDs are stored as signed 32-bit integers.
const positiveIdSchema = z
  .union([z.number(), z.string().regex(/^\d+$/).refine((value) => value === value.trim())])
  .refine(
    (value) => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 2147483647,
    { message: "ID harus berupa bilangan bulat positif yang valid" },
  );

const consultationIdSchema = {
  params: z.object({
    consultationId: z.string().pipe(positiveIdSchema),
  }),
};

const routeIdSchema = {
  params: z.object({
    id: z.string().pipe(positiveIdSchema),
  }),
};

const consultationAccessSchema = z
  .object({ consultationId: positiveIdSchema, userId: positiveIdSchema })
  .transform(({ consultationId, userId }) => ({
    consultationId: Number(consultationId),
    userId: Number(userId),
  }));

const requiredText = (field) =>
  z.string({ error: `${field} harus berupa teks` }).trim().min(1, `${field} wajib diisi`);

const calendarDateSchema = z
  .string({ error: "next_evaluation_date harus berupa teks tanggal" })
  .regex(/^(?!0000)\d{4}-\d{2}-\d{2}$/, "Gunakan format tanggal YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, { message: "next_evaluation_date harus berupa tanggal kalender yang valid" });

const createFollowUpSchema = {
  params: consultationIdSchema.params,
  body: z.object({
    nutrition_status_evaluation: requiredText("nutrition_status_evaluation"),
    dietary_recommendations: requiredText("dietary_recommendations"),
    next_evaluation_date: calendarDateSchema,
    special_notes: z.string({ error: "special_notes harus berupa teks" }).trim().nullable().optional(),
  }),
};

module.exports = {
  positiveIdSchema,
  routeIdSchema,
  consultationIdSchema,
  consultationAccessSchema,
  createFollowUpSchema,
};
