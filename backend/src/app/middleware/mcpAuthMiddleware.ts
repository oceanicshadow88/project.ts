import { Request, Response, NextFunction } from 'express';
import status from 'http-status';
import { PUBLIC_DB, tenantDBConnection, tenantsDBConnection } from '../database/connections';
import { authenticateApiToken } from '../services/apiTokenService';
import { asyncHandler } from '../utils/helper';

const getBearerToken = (req: Request) => /^Bearer +(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];

export const mcpAuthMiddleware = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const token = getBearerToken(req);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    return res.sendStatus(status.UNAUTHORIZED);
  }

  const dbConnection = await tenantDBConnection(PUBLIC_DB);
  const tokenOwner = await authenticateApiToken(dbConnection, token);
  if (!tokenOwner) {
    res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
    return res.sendStatus(status.UNAUTHORIZED);
  }

  // MCP requests have no Origin header, so the tenant comes from the token
  req.dbConnection = dbConnection;
  req.tenantsConnection = await tenantsDBConnection();
  req.tenantId = tokenOwner.tenant;
  req.apiToken = { project: tokenOwner.project, createdBy: tokenOwner.createdBy };

  return next();
});
