import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './workouts.controller.js';

export const workoutsRouter = Router();

workoutsRouter.get('/loans/:loanId/workouts', allowPermission('workouts.view'), controller.getLoanWorkouts);
workoutsRouter.post('/loans/:loanId/workouts', allowPermission('workouts.create'), controller.postLoanWorkout);
workoutsRouter.post('/workouts/:id/document', allowPermission('workouts.create'), controller.postWorkoutDocument);
workoutsRouter.get('/workouts/:id/document.pdf', allowPermission('workouts.view'), controller.getWorkoutDocumentPdf);
workoutsRouter.post('/workouts/:id/review', allowPermission('workouts.approve'), controller.postWorkoutReview);
workoutsRouter.post('/workouts/:id/apply', allowPermission('workouts.apply'), controller.postWorkoutApply);
