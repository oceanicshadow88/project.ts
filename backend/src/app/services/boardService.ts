/* eslint-disable @typescript-eslint/no-unused-vars */
import { Mongoose, Types } from 'mongoose';
import * as Board from '../model/board';
import * as Ticket from '../model/ticket';
import * as User from '../model/user';
import * as Status from '../model/status';
import * as Sprint from '../model/sprint';
import * as Activity from '../model/activity';
import { ActivityType } from '../types';
import { replaceId } from './replaceService';
import { Request } from 'express';
import httpStatus from 'http-status';

export const findTicketsByBoardId = async (
  sprintId: string,
  dbConnection: Mongoose,
  filter: any,
  tenantConnection: any,
) => {
  const ticketModel = Ticket.getModel(dbConnection);
  const UserFields = 'avatarIcon name email';
  const userModel = await User.getModel(tenantConnection);

  const tickets = await ticketModel.find({ ...filter, sprint: sprintId }).populate({
    path: 'assign',
    model: userModel,
    select: UserFields,
  });

  return tickets;
};

export const getBoard = async (req: Request) => {
  const { boardId } = req.params;
  const boardModel = Board.getModel(req.dbConnection);
  const board = await boardModel.findById(boardId).populate('statuses');
  return replaceId(board);
};

export const getAllBoards = async (req: Request) => {
  const boardModel = Board.getModel(req.dbConnection);
  const board = await boardModel.find({ tenant: req.tenantId }).populate('statuses');
  return replaceId(board);
};

// A board with its statuses populated, after replaceId has turned _id into id
export interface IProjectBoard {
  id: string;
  title: string;
  statuses: (Status.IStatus & { id: string })[];
}

// Boards owned by the project, plus boards its sprints use (older boards have no project field)
export const getProjectBoards = async (
  req: Request,
  projectId: string,
  sprintBoardIds: string[],
): Promise<IProjectBoard[]> => {
  const boardModel = Board.getModel(req.dbConnection);
  const boards = await boardModel
    .find({
      tenant: req.tenantId,
      $or: [{ project: projectId }, { _id: { $in: sprintBoardIds } }],
    })
    .populate('statuses');
  return replaceId(boards);
};

// Only find the board if it belongs to this tenant and project
// (older boards have no project field, so allow them if one of the project's sprints uses them)
const findProjectBoard = async (req: Request) => {
  const { boardId, projectId } = req.params;
  const boardModel = Board.getModel(req.dbConnection);
  const sprintModel = Sprint.getModel(req.dbConnection);
  const board = await boardModel.findOne({ _id: boardId, tenant: req.tenantId });

  if (!board) {
    return null;
  }
  if (board.project) {
    return board.project.toString() === projectId ? board : null;
  }
  const isUsedByProject = await sprintModel.exists({ project: projectId, board: boardId });
  return isUsedByProject ? board : null;
};

export const addStatusToBoard = async (req: Request) => {
  const { name } = req.body;
  const statusModel = Status.getModel(req.dbConnection);
  const board = await findProjectBoard(req);

  if (!board) {
    return null;
  }

  const slug = name.toLowerCase().replace(/\s+/g, '-');

  let status = await statusModel.findOne({ slug, tenant: req.tenantId });
  if (!status) {
    status = await statusModel.create({ name, slug, tenant: req.tenantId });
  }

  const isOnBoard = board.statuses.some(
    (id) => id.toString() === status._id.toString(),
  );

  if (!isOnBoard) {
    board.statuses.push(status._id);
    await board.save();
  }

  return replaceId(await board.populate('statuses'));
};

export const reorderBoardStatuses = async (req: Request) => {
  const { statusIds } = req.body;
  const board = await findProjectBoard(req);

  if (!board) {
    return null;
  }

  const currentStatusIds = board.statuses.map((id) => id.toString());

  const isSameSet =
    statusIds.length === currentStatusIds.length &&
    new Set(statusIds).size === statusIds.length &&
    statusIds.every((id: string) => currentStatusIds.includes(id));

  if (!isSameSet) {
    return null;
  }

  board.statuses = statusIds;
  await board.save();

  return replaceId(await board.populate('statuses'));
};

type RemoveStatusFromBoardResponse = { status: number; result?: IProjectBoard };

// Removes a status column from a board, moving its tickets to the replacement column
export const removeStatusFromBoard = async (
  req: Request,
): Promise<RemoveStatusFromBoardResponse> => {
  const { projectId, statusId } = req.params;
  const { replacementStatusId } = req.body;
  const board = await findProjectBoard(req);

  if (!board) {
    return { status: httpStatus.BAD_REQUEST };
  }

  const boardStatusIds = board.statuses.map((id) => id.toString());
  if (!boardStatusIds.includes(statusId)) {
    return { status: httpStatus.BAD_REQUEST };
  }
  // A board needs at least one column
  if (boardStatusIds.length === 1) {
    return { status: httpStatus.BAD_REQUEST };
  }

  const ticketModel = Ticket.getModel(req.dbConnection);
  const statusModel = Status.getModel(req.dbConnection);
  const tickets = await ticketModel
    .find({ project: projectId, status: statusId })
    .select('_id')
    .lean();

  // Move tickets to another column
  if (tickets.length > 0) {
    const isValidReplacement =
      replacementStatusId !== statusId && boardStatusIds.includes(replacementStatusId);
    if (!isValidReplacement) {
      return { status: httpStatus.BAD_REQUEST };
    }

    const statuses = await statusModel
      .find({ _id: { $in: [statusId, replacementStatusId] }, tenant: req.tenantId })
      .lean();
    const getStatusName = (id: string) =>
      statuses.find((status) => status._id.toString() === id)?.name;
    const prevName = getStatusName(statusId);
    const afterName = getStatusName(replacementStatusId);
    const ticketIds = tickets.map((ticket: { _id: Types.ObjectId }) => ticket._id);

    await ticketModel.updateMany({ _id: { $in: ticketIds } }, { status: replacementStatusId });
    await Activity.getModel(req.dbConnection).insertMany(
      ticketIds.map((ticketId: Types.ObjectId) => ({
        user: req.userId,
        ticket: ticketId,
        operation: ActivityType.UPDATE,
        field: 'Status',
        prevValues: prevName ? [prevName] : [],
        afterValues: afterName ? [afterName] : [],
      })),
    );
  }

  board.statuses = board.statuses.filter((id) => id.toString() !== statusId);
  await board.save();

  // Statuses are shared across the tenant, so only delete it if nothing else uses it
  const [isOnOtherBoard, isUsedByTicket] = await Promise.all([
    Board.getModel(req.dbConnection).exists({ tenant: req.tenantId, statuses: statusId }),
    ticketModel.exists({ status: statusId }),
  ]);
  if (!isOnOtherBoard && !isUsedByTicket) {
    await statusModel.deleteOne({ _id: statusId, tenant: req.tenantId });
  }

  return { status: httpStatus.OK, result: replaceId(await board.populate('statuses')) };
};
