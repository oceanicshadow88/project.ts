import { Request } from 'express';
import httpStatus from 'http-status';
import * as Ticket from '../model/ticket';
import * as Type from '../model/type';
import * as User from '../model/user';
import * as Project from '../model/project';
import * as Status from '../model/status';
import type { McpTicket } from '../types/mcpTicket';

type GetTicketByKeyResponse = {
  status: number;
  result?: McpTicket;
};

export const getTicketByKey = async (req: Request): Promise<GetTicketByKeyResponse> => {
  const keyMatch = /^([A-Za-z0-9]+)-(\d+)$/.exec(req.params.ticketKey);
  if (!keyMatch) return { status: httpStatus.NOT_FOUND };

  const [, projectKey, ticketNumber] = keyMatch;

  const project = await Project.getModel(req.dbConnection).findOne({
    _id: req.apiToken?.project,
    tenant: req.tenantId,
    isDelete: false,
  }).lean();
  if (!project || project.key.toLowerCase() !== projectKey.toLowerCase()) {
    return { status: httpStatus.NOT_FOUND };
  }

  const ticket = await Ticket.getModel(req.dbConnection).findOne({
    project: req.apiToken?.project,
    ticketNumber: Number(ticketNumber),
    isActive: true,
  }).populate([
    { path: 'type', model: Type.getModel(req.dbConnection), select: 'name' },
    { path: 'status', model: Status.getModel(req.dbConnection), select: 'name' },
    { path: 'assign', model: User.getModel(req.tenantsConnection), select: 'name' },
    { path: 'reporter', model: User.getModel(req.tenantsConnection), select: 'name' },
  ]).lean();
  if (!ticket) {
    return { status: httpStatus.NOT_FOUND };
  }

  return {
    status: httpStatus.OK,
    result: {
      key: `${project.key}-${ticket.ticketNumber}`,
      title: ticket.title,
      status: ticket.status?.name ?? null,
      type: ticket.type?.name ?? null,
      priority: ticket.priority ?? null,
      assignee: ticket.assign?.name ?? null,
      reporter: ticket.reporter?.name ?? null,
      storyPoint: ticket.storyPoint ?? null,
      dueAt: ticket.dueAt ?? null,
      description: ticket.description ?? '',
    },
  };
};
