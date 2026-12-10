import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { deleteUserFiles } from "../documents/storage.js";
import { HttpError } from "../lib/http.js";

export const SESSION_COOKIE = "docchat_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, "must be at least 8 characters").max(200),
});

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: SESSION_TTL_SECONDS, algorithm: "HS256" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProd && process.env.COOKIE_SECURE !== "false",
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: "/",
  });
}

/** Resolves the session cookie to a user that still exists. 401 otherwise. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return next(new HttpError(401, "Please sign in"));
  let userId: string;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    userId = String(payload.sub);
  } catch {
    return next(new HttpError(401, "Your session has expired. Please sign in again."));
  }
  // A deleted account must not keep working with an old cookie.
  const { rowCount } = await pool.query("SELECT 1 FROM users WHERE id = $1", [userId]);
  if (!rowCount) return next(new HttpError(401, "Please sign in"));
  req.userId = userId;
  next();
}

export function uid(req: Request): string {
  if (!req.userId) throw new HttpError(401, "Please sign in");
  return req.userId;
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.aiProvider === "fake" ? 10_000 : 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
});

export const authRouter = Router();

authRouter.post("/signup", authLimiter, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const hash = await bcrypt.hash(password, 12);
  const result = await pool.query<{ id: string }>(
    "INSERT INTO users(email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id",
    [email, hash],
  );
  if (!result.rowCount) throw new HttpError(409, "An account with this email already exists. Try signing in.");
  setSession(res, result.rows[0].id);
  res.status(201).json({ user: { id: result.rows[0].id, email } });
});

// Equalise timing between "no such user" and "wrong password".
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email],
  );
  const ok = await bcrypt.compare(password, rows[0]?.password_hash ?? DUMMY_HASH);
  if (!rows[0] || !ok) throw new HttpError(401, "Email or password is incorrect");
  setSession(res, rows[0].id);
  res.json({ user: { id: rows[0].id, email } });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query("SELECT id, email, created_at FROM users WHERE id = $1", [uid(req)]);
  res.json({ user: rows[0] });
});

/** Deletes the account and everything derived from it. */
authRouter.delete("/me", requireAuth, async (req, res) => {
  const userId = uid(req);
  await pool.query("DELETE FROM users WHERE id = $1", [userId]); // cascades to every table
  await deleteUserFiles(userId);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});
