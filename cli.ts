// Entry point of the ADLC workflow: yarn adlc <TICKET-KEY>
const ticketKey = process.argv[2];

if (!ticketKey || !/^[A-Z]+-\d+$/.test(ticketKey)) {
  console.error('Usage: yarn adlc <TICKET-KEY>, e.g. TS-59');
  process.exit(2);
}

// TODO: call the orchestrator in workflow/orchestrator.ts once it exists
console.log(`Starting ADLC workflow for ${ticketKey}`);
console.log('The orchestrator is not implemented yet, so no further steps ran.');
