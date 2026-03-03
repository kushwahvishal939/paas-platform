export interface User {
  id: string;
  email: string;
  password_hash: string;
  role: 'admin' | 'developer' | 'viewer';
  created_at: Date;
  updated_at: Date;
}

export type UserPublic = Omit<User, 'password_hash'>;

export type Role = User['role'];
