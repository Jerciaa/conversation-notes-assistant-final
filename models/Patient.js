const mongoose = require("mongoose");

const patientSchema = new mongoose.Schema(
  {
    patientCode: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    age: { type: Number, default: 35 },
    gender: { type: String, default: "Unspecified" },
    phone: { type: String, default: "" },
    availabilityStatus: {
      type: String,
      enum: ["AVAILABLE_NOW", "IN_CALL", "OFFLINE"],
      default: "AVAILABLE_NOW",
    },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.models.Patient || mongoose.model("Patient", patientSchema);
