import { z } from 'zod';

export const bootstrapAdminSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  fullName: z.string().trim().min(2, 'Укажите имя сотрудника').max(150),
  password: z
    .string()
    .min(10, 'Пароль должен содержать минимум 10 символов')
    .max(128, 'Пароль слишком длинный'),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Укажите корректный email').max(255),
  password: z.string().min(1, 'Введите пароль').max(128),
});

export const firebaseLoginSchema = z.object({
  idToken: z.string().min(10, 'Недействительный токен авторизации'),
});

export const updateSettingSchema = z.object({
  value: z.unknown(),
  description: z.string().max(500).optional(),
});

export const enqueueTestJobSchema = z.object({
  note: z.string().trim().max(200).optional(),
});

export type BootstrapAdminInput = z.infer<typeof bootstrapAdminSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type FirebaseLoginInput = z.infer<typeof firebaseLoginSchema>;
export type UpdateSettingInput = z.infer<typeof updateSettingSchema>;
export type EnqueueTestJobInput = z.infer<typeof enqueueTestJobSchema>;
