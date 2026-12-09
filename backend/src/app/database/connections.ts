import { dataConnectionPool } from '../utils/dbContext';
import mongoose from 'mongoose';
import * as Tenant from '../model/tenants';
import config from '../../app/config/app';
const PUBLIC_DB = 'publicdb';
mongoose.set('strictQuery', false);

const options = {
  useNewURLParser: true,
  useUnifiedTopology: true,
  maxPoolSize: 10,
  socketTimeoutMS: 30000,
};

const tenantDBConnection = async (tenant: string) => {
  if (!dataConnectionPool || !dataConnectionPool[tenant]!) {
    const dataConnectionMongoose = await mongoose.createConnection(
      config.publicConnection.replace(PUBLIC_DB, tenant),
      options,
    );
    dataConnectionPool[tenant] = dataConnectionMongoose;
    const tenantModel = await Tenant.getModel(dataConnectionMongoose);
    await tenantModel.find({});
    return dataConnectionMongoose;
  }

  return dataConnectionPool[tenant];
};

// TS-74: tenant and identity data (tenants, users, stripe*) now lives in publicdb.
// It was copied there by TS-72 (console/migrateTenantsToPublicDb.ts). The old
// tenants DB is no longer read here, so every req.tenantsConnection points at publicdb.
const tenantsDBConnection = async () => {
  return tenantDBConnection(PUBLIC_DB);
};

export { PUBLIC_DB, tenantsDBConnection, tenantDBConnection };
