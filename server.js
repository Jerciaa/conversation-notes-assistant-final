require("dotenv").config();
const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");

// Register core Mongoose models upfront (including User for .populate("doctorId"))
require("./models/User");
require("./models/Patient");
require("./models/Visit");
require("./models/AuditLog");

const { ensureSampleData } = require("./seed/sampleData");
const authRoutes = require("./routes/auth");
const visitsRoutes = require("./routes/visits");
const patientPortalRoutes = require("./routes/patientPortal");
const adminRoutes = require("./routes/admin");

let lastDbError = null;
let sampleDataSeeded = false;

function getConfiguredMongoUri() {
  return (
    process.env.MONGODB_URI ||
    process.env.MONGO_URI ||
    process.env.DATABASE_URL ||
    ""
  ).trim();
}

function createApp() {
  const app = express();

  app.use(
    cors({
      origin: process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(",") : true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    const dbConnected = mongoose.connection.readyState === 1;
    return res.json({
      ok: true,
      service: "convo-notes-assistant",
      aiProvider: "sarvam-ai",
      zeroAudioStorage: true,
      dbConnected,
      dbReadyState: mongoose.connection.readyState,
      dbError: dbConnected ? null : lastDbError,
      timestamp: new Date().toISOString(),
    });
  });

  // Fail fast with clear JSON if database is still connecting or misconfigured
  app.use(["/api/auth", "/api/visits", "/api/patient-portal", "/api/admin"], (req, res, next) => {
    if (req.path === "/demo-accounts") return next();
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        error: lastDbError
          ? `Database unavailable: ${lastDbError}`
          : "Database is still connecting. Please retry in a few seconds.",
      });
    }
    return next();
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/visits", visitsRoutes);
  app.use("/api/patient-portal", patientPortalRoutes);
  app.use("/api/admin", adminRoutes);

  const clientDistPath = path.join(__dirname, "client", "dist");
  if (fs.existsSync(clientDistPath)) {
    app.use(express.static(clientDistPath));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      return res.sendFile(path.join(clientDistPath, "index.html"));
    });
  }

  // Ensure API errors always return structured JSON
  app.use((err, _req, res, _next) => {
    console.error("Unhandled Express error:", err);
    res.status(err.status || 500).json({ error: err.message || "Internal server error." });
  });

  return app;
}

async function connectDatabase() {
  const configuredUri = getConfiguredMongoUri();
  const fallbackUri = "mongodb://127.0.0.1:27017/convo_notes_assistant";
  const targetUri = configuredUri || fallbackUri;
  const isRemoteUri = Boolean(
    configuredUri && !configuredUri.includes("127.0.0.1") && !configuredUri.includes("localhost")
  );

  try {
    await mongoose.connect(targetUri, {
      serverSelectionTimeoutMS: isRemoteUri ? 15000 : 1500,
    });
    lastDbError = null;
    if (!sampleDataSeeded) {
      await ensureSampleData();
      sampleDataSeeded = true;
    }
    return true;
  } catch (err) {
    lastDbError = err.message;
    const canFallbackInMemory =
      process.env.NODE_ENV !== "production" && !isRemoteUri;

    if (canFallbackInMemory) {
      try {
        console.warn(
          `Local MongoDB (${targetUri}) unavailable (${err.message}). Starting embedded MongoMemoryServer...`
        );
        const { MongoMemoryServer } = require("mongodb-memory-server");
        const memServer = await MongoMemoryServer.create();
        await mongoose.connect(memServer.getUri());
        lastDbError = null;
        if (!sampleDataSeeded) {
          await ensureSampleData();
          sampleDataSeeded = true;
        }
        return true;
      } catch (memErr) {
        lastDbError = memErr.message;
      }
    }

    console.error("MongoDB connection error:", lastDbError);
    return false;
  }
}

async function startServer() {
  const port = Number(process.env.PORT) || 5000;
  const host = "0.0.0.0";

  const app = createApp();
  const httpServer = await new Promise((resolve) => {
    const srv = app.listen(port, host, () => {
      console.log(`Convo Notes Assistant server listening on http://${host}:${port}`);
      resolve(srv);
    });
  });

  const connected = await connectDatabase();
  if (!connected) {
    const retryTimer = setInterval(async () => {
      if (mongoose.connection.readyState === 1) {
        clearInterval(retryTimer);
        return;
      }
      const ok = await connectDatabase();
      if (ok) {
        console.log("MongoDB reconnected and sample data verified.");
        clearInterval(retryTimer);
      }
    }, 5000);
    retryTimer.unref?.();
  }

  return httpServer;
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error("Server startup failed:", err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
