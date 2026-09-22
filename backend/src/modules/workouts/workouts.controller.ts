import type { RequestHandler } from 'express';
import * as service from './workouts.service.js';

export const getLoanWorkouts: RequestHandler = (req, res, next) =>
  service.getLoanWorkouts(req, res, next);
export const postLoanWorkout: RequestHandler = (req, res, next) =>
  service.postLoanWorkout(req, res, next);
export const postWorkoutReview: RequestHandler = (req, res, next) =>
  service.postWorkoutReview(req, res, next);
export const postWorkoutApply: RequestHandler = (req, res, next) =>
  service.postWorkoutApply(req, res, next);
export const postWorkoutDocument: RequestHandler = (req, res, next) =>
  service.postWorkoutDocument(req, res, next);
export const getWorkoutDocumentPdf: RequestHandler = (req, res, next) =>
  service.getWorkoutDocumentPdf(req, res, next);
