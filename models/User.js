const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["doctor", "patient", "admin"], required: true },
    specialty: { type: String, default: "Primary Care" },
    patientCode: { type: String, default: null },
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.models.User || mongoose.model("User", userSchema);
