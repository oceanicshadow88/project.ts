// Coordinates the agents and controls the ADLC workflow.
import { connectMcpClient, type Ticket } from '../clients/mcpClient';
import { runCodingAgent } from '../agents/codingAgent/codingAgent';

// Temporary: there is no planning agent yet, so the ticket itself is used as the plan.
const toPlan = (ticket: Ticket): string =>
  `${ticket.key}: ${ticket.title}\n\n${ticket.description}`;

export async function runWorkflow(ticketKey: string): Promise<void> {
  const mcp = await connectMcpClient();
  let ticket: Ticket;

  try {
    ticket = await mcp.getTicket(ticketKey);
    const updated = await mcp.updateTicketStatus(ticketKey, 'In Progress');
    console.log(`${updated.key} status: ${updated.status}`);
  } finally {
    await mcp.close();
  }

  // Temporary: replace with the planning agent's output once that agent exists
  const plan = toPlan(ticket);
  console.log(`Implementation plan:\n${plan}\n`);

  const result = await runCodingAgent(plan);
  if (result?.subtype !== 'success' || result.is_error) {
    throw new Error(`Coding agent failed: ${result?.subtype ?? 'no result'}`);
  }
  console.log(`Coding agent finished in ${result.num_turns} turns`);
}
