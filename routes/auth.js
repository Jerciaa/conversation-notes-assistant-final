const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const AuditLog = require("../models/AuditLog");
const { authenticate, JWT_SECRET } = require("../middleware/auth");

const router = express.Router();

router.post("/login", async (req, res) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const requestedRole = typeof req.body?.role === "string" ? req.body.role.trim().toLowerCase() : "";

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password strings are required." });
    }

    const user = await User.findOne({ email });
    if (!user || typeof user.passwordHash !== "string" || user.passwordHash.length === 0) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    if (requestedRole && user.role !== requestedRole) {
      return res.status(403).json({
        error: `Account belongs to the ${user.role} portal, not the ${requestedRole} portal.`,
      });
    }

    const token = jwt.sign(
      {
        userId: user._id.toString(),
        role: user.role,
        email: user.email,
      },
      JWT_SECRET,
      { expiresIn: "12h" }
    );

    await AuditLog.create({
      actorId: user._id,
      actorRole: user.role,
      action: "USER_LOGIN",
      details: { email: user.email, role: user.role },
    });

    return res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        specialty: user.specialty,
        patientCode: user.patientCode,
        patientId: user.patientId,
      },
    });
  } catch (err) {
    console.error("Auth login error:", err);
    return res.status(500).json({ error: "Authentication failed." });
  }
});

router.get("/me", authenticate, async (req, res) => {
  return res.json({
    user: {
      id: req.user._id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
      specialty: req.user.specialty,
      patientCode: req.user.patientCode,
      patientId: req.user.patientId,
    },
  });
});

router.get("/demo-accounts", (_req, res) => {
  return res.json({
    doctor: {
      email: "dr.anjali@convo.local",
      role: "doctor",
      name: "Dr. Anjali Rao",
    },
    patients: [
      { email: "arjun@convo.local", role: "patient", name: "Arjun Menon", patientCode: "PAT-103" },
      { email: "meera@convo.local", role: "patient", name: "Meera Krishnan", patientCode: "PAT-102" },
      { email: "ravi@convo.local", role: "patient", name: "Ravi Kumar", patientCode: "PAT-101" },
    ],
  });
});

module.exports = router;
