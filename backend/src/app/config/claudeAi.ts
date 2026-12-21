import dotenv from 'dotenv';
dotenv.config();

const CLAUDE_MODEL = process.env.CLAUDE_MODEL;
export { CLAUDE_MODEL };
