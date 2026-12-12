const express = require("express");
const AuditLog = require("../models/AuditLog");
const Visit = require("../models/Visit");
const { authenticate, requireRole } = require("../middleware/auth");

const router = express.Router();

router.use(authenticate, requireRole("doctor", "admin"));

router.get("/audit-logs", async (_req, res) => {
  try {
    const [logs, totalVisits, grantedConsentVisits, approvedVisits, purgedVisits] =
      await Promise.all([
        AuditLog.find().sort({ createdAt: -1 }).limit(100),
        Visit.countDocuments(),
        Visit.countDocuments({ consentStatus: "GRANTED" }),
        Visit.countDocuments({ status: "APPROVED" }),
        Visit.countDocuments({ status: "PURGED" }),
      ]);

    return res.json({
      logs,
      metrics: {
        totalVisits,
        grantedConsentVisits,
        approvedVisits,
        purgedVisits,
        speechProvider: "Sarvam AI Only",
        audioStoragePolicy: "ZERO_STORAGE (In-Memory Purge)",
      },
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load audit metrics." });
  }
});

module.exports = router;
