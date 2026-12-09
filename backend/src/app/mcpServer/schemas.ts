import { z } from 'zod';

const ticketKey = z.string().trim().min(1).describe('Ticket key such as "TS-58"');

export const validateTicketTitleSchemas = {
  inputSchema: z.object({
    title: z.string().trim().min(1),
  }),
};

export const getTicketSchemas = {
  inputSchema: z.object({
    ticketKey,
  }),
};

export const updateTicketStatusSchemas = {
  inputSchema: z.object({
    ticketKey,
    status: z.string().trim().min(1).describe('Status name such as "In Progress"'),
  }),
};
