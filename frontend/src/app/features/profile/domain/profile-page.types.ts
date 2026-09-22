export interface PasswordForm {
  currentPassword: string;
  newPassword: string;
  confirmation: string;
}

export interface MfaForm {
  password: string;
  code: string;
}

export interface SessionPreferenceForm {
  sessionDurationMinutes: number;
}


export type PasswordChangePayload = Pick<
  PasswordForm,
  'currentPassword' | 'newPassword'
>;
