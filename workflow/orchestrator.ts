// Coordinates the agents and controls the ADLC workflow.
import { connectMcpClient } from '../clients/mcpClient';

export async function runWorkflow(ticketKey: string): Promise<void> {
  const mcp = await connectMcpClient();
  
  try {
    const ticket = await mcp.getTicket(ticketKey);
    console.log(JSON.stringify(ticket, null, 2));
  } finally {
    await mcp.close();
  }
}
