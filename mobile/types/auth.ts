export interface User {
  id: number;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: 'student' | 'teacher' | 'admin';
  is_active: boolean;
  personal_code: string;
  is_verified?: boolean;
  total_points?: number;
  level?: number;
  avatar_url?: string | null;
  /** free | basic (student $9) | premium (teacher $5) */
  subscription_plan?: string | null;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  refresh_token?: string | null;
}
