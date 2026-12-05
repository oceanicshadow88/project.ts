import { Request } from 'express';
import httpStatus from 'http-status';
import { PopulateOptions } from 'mongoose';
import * as Ticket from '../model/ticket';
import * as Type from '../model/type';
import * as User from '../model/user';
import * as Project from '../model/project';
import * as Status from '../model/status';
import * as Activity from '../model/activity';
import { ActivityType } from '../types';
import type { McpTicket } from '../types/mcpTicket';

type GetTicketByKeyResponse = {
  status: number;
  result?: McpTicket;
};

type UpdateTicketStatusResponse = {
  status: number;
  result?: { key: string; status: string };
};

// Finds a ticket by key (e.g. "P1-7") in the API token's project
const findTicketByKey = async (req: Request, populate: PopulateOptions[]) => {
  const keyMatch = /^([A-Za-z0-9]+)-(\d+)$/.exec(req.params.ticketKey);
  if (!keyMatch) return null;

  const [, projectKey, ticketNumber] = keyMatch;

  const project = await Project.getModel(req.dbConnection).findOne({
    _id: req.apiToken?.project,
    tenant: req.tenantId,
    isDelete: false,
  }).lean();
  if (!project || project.key.toLowerCase() !== projectKey.toLowerCase()) return null;

  const ticket = await Ticket.getModel(req.dbConnection).findOne({
    project: req.apiToken?.project,
    ticketNumber: Number(ticketNumber),
    isActive: true,
  }).populate(populate).lean();
  if (!ticket) return null;

  return { project, ticket };
};

export const getTicketByKey = async (req: Request): Promise<GetTicketByKeyResponse> => {
  const found = await findTicketByKey(req, [
    { path: 'type', model: Type.getModel(req.dbConnection), select: 'name' },
    { path: 'status', model: Status.getModel(req.dbConnection), select: 'name' },
    { path: 'assign', model: User.getModel(req.tenantsConnection), select: 'name' },
    { path: 'reporter', model: User.getModel(req.tenantsConnection), select: 'name' },
  ]);
  if (!found) return { status: httpStatus.NOT_FOUND };

  const { project, ticket } = found;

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

export const updateTicketStatus = async (req: Request): Promise<UpdateTicketStatusResponse> => {
  const found = await findTicketByKey(req, [
    { path: 'status', model: Status.getModel(req.dbConnection), select: 'name' },
  ]);
  if (!found) return { status: httpStatus.NOT_FOUND };

  const { project, ticket } = found;
  const escaped = req.body.status.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const newStatus = await Status.getModel(req.dbConnection).findOne({
    tenant: req.tenantId,
    name: new RegExp(`^${escaped}$`, 'i'),
  }).lean();
  if (!newStatus) {
    return { status: httpStatus.BAD_REQUEST };
  }

  const result = { key: `${project.key}-${ticket.ticketNumber}`, status: newStatus.name };
  if (String(ticket.status?._id) === String(newStatus._id)) {
    return { status: httpStatus.OK, result };
  }

  await Ticket.getModel(req.dbConnection).updateOne({ _id: ticket._id }, { status: newStatus._id });

  await Activity.getModel(req.dbConnection).create({
    user: req.apiToken?.createdBy,
    ticket: ticket._id,
    operation: ActivityType.UPDATE,
    field: 'Status',
    prevValues: ticket.status?.name ? [ticket.status.name] : [],
    afterValues: [newStatus.name],
  });

  return { status: httpStatus.OK, result };
};
