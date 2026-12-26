// Coordinates the agents and controls the ADLC workflow.
import { connectMcpClient } from '../clients/mcpClient';

export async function runWorkflow(ticketKey: string): Promise<void> {
  const mcp = await connectMcpClient();
  
  try {
    const ticket = await mcp.getTicket(ticketKey);
    console.log(JSON.stringify(ticket, null, 2));

    const updated = await mcp.updateTicketStatus(ticketKey, 'In Progress');
    console.log(`${updated.key} status: ${updated.status}`);
  } finally {
    await mcp.close();
  }
}
