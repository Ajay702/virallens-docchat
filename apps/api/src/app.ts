import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { authRouter, requireAuth } from "./auth/auth.js";
import { chatRouter } from "./chat/routes.js";
import { documentsRouter } from "./documents/routes.js";
import { errorHandler, HttpError } from "./lib/http.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1); // behind the Next.js proxy
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Session cookies are SameSite=Lax; additionally refuse cross-site state changes.
  app.use((req, _res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD" && req.get("sec-fetch-site") === "cross-site") {
      return next(new HttpError(403, "Cross-site request blocked"));
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/documents", requireAuth, documentsRouter);
  app.use("/api/conversations", requireAuth, chatRouter);
  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));
  app.use(errorHandler);
  return app;
}
