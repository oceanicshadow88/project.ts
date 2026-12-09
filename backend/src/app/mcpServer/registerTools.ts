import { McpServer } from '@modelcontextprotocol/server';
import { callRestApi } from './apiHelper';
import { getTicketSchemas, updateTicketStatusSchemas, validateTicketTitleSchemas } from './schemas';

export const registerTools = (server: McpServer): void => {
  server.registerTool(
    'validate_ticket_title',
    {
      description:
        'Validate a ticket title before creating a ticket.',
      ...validateTicketTitleSchemas,
    },
    ({ title }, context) => callRestApi({
      method: 'POST',
      path: '/v2/tickets/validate-title',
      body: { title },
    }, context),
  );
  
  server.registerTool(
    'get_ticket',
    {
      description:
        'Get a ticket by its key, e.g., "TS-58". Returns title, status and other details.',
      ...getTicketSchemas,
    },
    ({ ticketKey }, context) => callRestApi({
      method: 'GET',
      path: `/v2/mcp/tickets/${ticketKey}`,
    }, context),
  );

  server.registerTool(
    'update_ticket_status',
    {
      description:
        'Update the status of a ticket by its key, e.g., "TS-58". Use the status name such as "In Progress".',
      ...updateTicketStatusSchemas,
    },
    ({ ticketKey, status }, context) => callRestApi({
      method: 'PUT',
      path: `/v2/mcp/tickets/${ticketKey}/status`,
      body: { status },
    }, context),
  );
};
