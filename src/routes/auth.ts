import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, queryOne } from '../config/database';
import { User, UserPublic } from '../models/user';
import { generateToken } from '../middleware/auth';
import { AppError, ConflictError } from '../utils/errors';

const router = Router();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'developer', 'viewer']).optional().default('developer'),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

router.post('/register', async (req: Request, res: Response) => {
  const { email, password, role } = registerSchema.parse(req.body);

  const existing = await queryOne<User>(
    'SELECT id FROM users WHERE email = $1',
    [email]
  );
  if (existing) {
    throw new ConflictError('Email already registered');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const [user] = await query<User>(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, $3)
     RETURNING id, email, role, created_at`,
    [email, passwordHash, role]
  );

  const token = generateToken({
    userId: user.id,
    email: user.email,
    role: user.role,
  });

  res.status(201).json({
    user: { id: user.id, email: user.email, role: user.role },
    token,
  });
});

router.post('/login', async (req: Request, res: Response) => {
  const { email, password } = loginSchema.parse(req.body);

  const user = await queryOne<User>(
    'SELECT * FROM users WHERE email = $1',
    [email]
  );
  if (!user) {
    throw new AppError(401, 'Invalid credentials', 'UNAUTHORIZED');
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    throw new AppError(401, 'Invalid credentials', 'UNAUTHORIZED');
  }

  const token = generateToken({
    userId: user.id,
    email: user.email,
    role: user.role,
  });

  res.json({
    user: { id: user.id, email: user.email, role: user.role },
    token,
  });
});

export default router;
