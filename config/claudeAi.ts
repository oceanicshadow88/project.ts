import dotenv from 'dotenv';
import { resolve } from 'node:path';

// Load the root .env for both backend and agents.
dotenv.config({ path: resolve(__dirname, '../.env') });

const CLAUDE_API_KEY = process.env.CLAUDE_API_KEY;
export { CLAUDE_API_KEY };