// The .env file is agents/.env, found next to this file whatever folder the agent is run from
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('.env', import.meta.url)), quiet: true });

const CLAUDE_API_KEY = process.env.CLAUDE_API_KEY;
export {
  CLAUDE_API_KEY,
};
