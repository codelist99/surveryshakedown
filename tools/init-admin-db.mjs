import { many, one, query, schema } from '../lib/database.mjs';

for (const statement of schema.split(';').map(value => value.trim()).filter(Boolean)) {
  await query(statement);
}
const database = await one('SELECT current_database() name');
const tables = await many("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
console.log(JSON.stringify({
  database: database.name,
  tableCount: tables.length,
  tables: tables.map(item => item.tablename)
}));
