import { handleAdminApi } from '../../lib/admin-api.mjs';

export const config = { maxDuration: 60 };

export default async function handler(request, response) {
  return handleAdminApi(request, response);
}
