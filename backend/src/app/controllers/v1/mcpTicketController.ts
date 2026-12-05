import { Request, Response } from 'express';
import { validationResult } from 'express-validator';
import httpStatus from 'http-status';
import { asyncHandler } from '../../utils/helper';
import { getTicketByKey as findTicketByKey } from '../../services/mcpTicketService';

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

  // TODO: read ticketKey and status from req.params and req.body, call service, map service status to response
  return res.status(httpStatus.NOT_IMPLEMENTED).json({ message: 'Not implemented' });
});
