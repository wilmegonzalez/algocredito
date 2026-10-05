import { Router } from 'express';
import { passkeysRouter } from './passkeys/passkeys.routes.js';

import { authRouter as authModuleRouter } from './auth/auth.routes.js';
import { profileRouter } from './profile/profile.routes.js';
import { sessionsRouter } from './sessions/sessions.routes.js';
import { mfaRouter } from './mfa/mfa.routes.js';

export const authRouter = Router();
authRouter.use(authModuleRouter);
authRouter.use(mfaRouter);
authRouter.use(passkeysRouter);
authRouter.use(profileRouter);
authRouter.use(sessionsRouter);
