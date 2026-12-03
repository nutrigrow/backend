const express = require("express");
const router = express.Router();
const consultationController = require("../controllers/consultation.controller");
const { authenticate } = require("../middlewares/auth.middleware");
const { authorize } = require("../middlewares/role.middleware");
const validate = require("../middlewares/validate.middleware");
const {
  consultationIdSchema,
  createFollowUpSchema,
  routeIdSchema,
} = require("../validators/consultation.validator");

router.use(authenticate);

router.get("/availability/:specialistId", consultationController.getAvailability);
router.post("/book", consultationController.createBooking);
router.get("/me", consultationController.getMyConsultations);
router.patch("/:id/reschedule", validate(routeIdSchema), consultationController.reschedule);
router.patch("/:id/cancel", validate(routeIdSchema), consultationController.cancel);
router.patch("/:id/confirm-payment", validate(routeIdSchema), consultationController.confirmPayment);

// PPL II: Nutritionist endpoints
router.get(
  "/nutritionist/consultations/:consultationId/user-summary",
  authorize("AHLI_GIZI"),
  validate(consultationIdSchema),
  consultationController.getConsultationUserSummary
);
router.post(
  "/nutritionist/consultations/:consultationId/follow-up",
  authorize("AHLI_GIZI"),
  validate(createFollowUpSchema),
  consultationController.createFollowUp
);

// PPL II: User endpoint
router.get(
  "/user/consultations/:consultationId/follow-up",
  authorize("USER"),
  validate(consultationIdSchema),
  consultationController.getUserFollowUp
);

module.exports = router;
