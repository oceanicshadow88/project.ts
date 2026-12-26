// Entry point of the ADLC workflow: yarn adlc <TICKET-KEY>
import { runWorkflow } from './workflow/orchestrator';

const ticketKey = process.argv[2];

if (!ticketKey || !/^[A-Z]+-\d+$/.test(ticketKey)) {
  console.error('Usage: yarn adlc <TICKET-KEY>, e.g. TS-59');
  process.exit(2);
}

console.log(`Starting ADLC workflow for ${ticketKey}`);

runWorkflow(ticketKey).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
