import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import path from "path";
import fs from "fs";
import router from "./routes";
import { logger } from "./lib/logger";
import { auditHttpMiddleware } from "./lib/audit-logger";
import {
  isOriginAllowed,
  securityHeadersMiddleware,
  httpsEnforcementMiddleware,
  blockDirectApiNavigationMiddleware,
  csrfProtectionMiddleware,
  apiRateLimiter,
} from "./lib/security";

const app: Express = express();

// Trust reverse proxy (Plesk Nginx / HTTPS terminating proxy)
app.set("trust proxy", 1);

app.use(httpsEnforcementMiddleware);
app.use(securityHeadersMiddleware);
app.use(
  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

const duplicateRequests = new Map<string, number>();
app.use((req, res, next) => {
  const startedAt = Date.now();
  const safePath = req.path.split("/").map((part) => (/^\d+$/.test(part) || part.length > 32 ? ":id" : part)).join("/");
  const key = `${req.method} ${safePath}`;
  const previousAt = duplicateRequests.get(key);
  duplicateRequests.set(key, startedAt);
  res.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    if (process.env.NODE_ENV !== "production") {
      logger.debug("http_request", { method: req.method, endpoint: safePath, status: res.statusCode, durationMs, duplicate: previousAt !== undefined && startedAt - previousAt < 1000 });
      if (durationMs >= 1000) logger.warn("slow_http_request", { method: req.method, endpoint: safePath, durationMs, status: res.statusCode });
    }
    if (res.statusCode >= 500) logger.error("http_request_failed", { method: req.method, endpoint: safePath, status: res.statusCode, durationMs });
    if (duplicateRequests.get(key) === startedAt) duplicateRequests.delete(key);
  });
  next();
});

// ------------------------------------------------------------
// API ROUTES
// ------------------------------------------------------------

app.use(
  "/api",
  blockDirectApiNavigationMiddleware,
  apiRateLimiter,
  csrfProtectionMiddleware,
  auditHttpMiddleware,
  router,
);
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "not_found", message: "API endpoint not found" });
});

// ------------------------------------------------------------
// PRODUCTION FRONTEND
// ------------------------------------------------------------
//
// Frontend build:
// artifacts/susruta-hospital/dist/public
//
// In Plesk:
// /httpdocs/artifacts/susruta-hospital/dist/public
//
// React Router handles routes such as:
// /admin
// /doctor
// /portal
// /portal/dashboard
// etc.
// ------------------------------------------------------------

const frontendDistPath = (() => {
  const candidates = [
    path.resolve(import.meta.dirname, "../susruta-hospital/dist/public"),
    path.resolve(import.meta.dirname, "../../susruta-hospital/dist/public"),
    path.resolve(process.cwd(), "Susruta_Hospital/artifacts/susruta-hospital/dist/public"),
    path.resolve(process.cwd(), "artifacts/susruta-hospital/dist/public"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return path.resolve(process.cwd(), "artifacts/susruta-hospital/dist/public");
})();

// ------------------------------------------------------------
// PUBLIC LOGO ROUTE
// ------------------------------------------------------------
app.get(["/logo.png", "/assets/logo.png"], (_req, res) => {
  const candidatePaths = [
    path.resolve(frontendDistPath, "logo.png"),
    path.resolve(import.meta.dirname, "../susruta-hospital/dist/public/logo.png"),
    path.resolve(import.meta.dirname, "../../susruta-hospital/dist/public/logo.png"),
    path.resolve(import.meta.dirname, "../susruta-hospital/public/logo.png"),
    path.resolve(import.meta.dirname, "../../susruta-hospital/public/logo.png"),
    path.resolve(import.meta.dirname, "lib/assets/logo.png"),
    path.resolve(import.meta.dirname, "../src/lib/assets/logo.png"),
    path.resolve(process.cwd(), "Susruta_Hospital/artifacts/susruta-hospital/dist/public/logo.png"),
    path.resolve(process.cwd(), "Susruta_Hospital/artifacts/susruta-hospital/public/logo.png"),
    path.resolve(process.cwd(), "Susruta_Hospital/artifacts/api-server/src/lib/assets/logo.png"),
    path.resolve(process.cwd(), "artifacts/susruta-hospital/dist/public/logo.png"),
    path.resolve(process.cwd(), "artifacts/susruta-hospital/public/logo.png"),
    path.resolve(process.cwd(), "artifacts/api-server/src/lib/assets/logo.png"),
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      res.setHeader("Content-Type", "image/png");
      return res.sendFile(p);
    }
  }
  return res.status(404).send("Logo not found");
});

// Serve frontend static files
app.use(express.static(frontendDistPath));

// ------------------------------------------------------------
// DEVELOPMENT REDIRECT
// ------------------------------------------------------------
//
// When running the backend locally on port 5000 in development,
// redirect frontend routes to Vite on port 5173.
//
// In production, this redirect is NOT used.
// ------------------------------------------------------------

app.use(
  (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (
      process.env.NODE_ENV !== "production" &&
      !req.path.startsWith("/api")
    ) {
      const host = req.get("host") || "";

      if (host.includes(":5000")) {
        return res.redirect(
          `http://localhost:5173${req.originalUrl}`,
        );
      }
    }

    next();
  },
);

// ------------------------------------------------------------
// REACT SPA FALLBACK
// ------------------------------------------------------------
//
// Direct browser requests such as:
//
// /admin
// /doctor
// /portal
// /portal/dashboard
//
// must return index.html so React Router can handle them.
//
// API routes are excluded.
// ------------------------------------------------------------

app.get("/{*splat}", (req, res, next) => {
  if (
    req.path.startsWith("/api") ||
    req.path.startsWith("/uploads")
  ) {
    return next();
  }

  return res.sendFile(
    path.join(frontendDistPath, "index.html"),
  );
});

// ------------------------------------------------------------
// GLOBAL ERROR HANDLER
// ------------------------------------------------------------

app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    logger.error("api_error", { name: err?.name, code: err?.code });

    if (
      err?.code === "28P01" ||
      err?.message?.includes("password authentication failed")
    ) {
      res.status(500).json({
        error: "service_unavailable",
        message: "Service temporarily unavailable. Please try again later.",
      });
      return;
    }

    if (
      err?.code === "ECONNREFUSED" ||
      err?.message?.includes("connect ECONNREFUSED")
    ) {
      res.status(500).json({
        error: "service_unavailable",
        message: "Service temporarily unavailable. Please try again later.",
      });
      return;
    }

    res.status(500).json({
      error: "internal_server_error",
      message: "An unexpected error occurred. Please try again.",
    });
  },
);

export default app;
