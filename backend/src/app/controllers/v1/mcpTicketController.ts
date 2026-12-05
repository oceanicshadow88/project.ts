import { Request, Response } from 'express';
import { validationResult } from 'express-validator';
import httpStatus from 'http-status';
import { asyncHandler } from '../../utils/helper';
import {
  getTicketByKey as findTicketByKey,
  updateTicketStatus as changeTicketStatus,
} from '../../services/mcpTicketService';

export const getTicketByKey = asyncHandler(async (req: Request, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.sendStatus(httpStatus.UNPROCESSABLE_ENTITY);
  }

  const response = await findTicketByKey(req);
  if (response.status !== httpStatus.OK) {
    return res.sendStatus(response.status);
  }
  return res.status(httpStatus.OK).json(response.result);
});

export const updateTicketStatus = asyncHandler(async (req: Request, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.sendStatus(httpStatus.UNPROCESSABLE_ENTITY);
  }

  const response = await changeTicketStatus(req);
  if (response.status !== httpStatus.OK) {
    return res.sendStatus(response.status);
  }
  return res.status(httpStatus.OK).json(response.result);
});
