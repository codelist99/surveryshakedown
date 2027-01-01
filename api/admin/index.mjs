import { handleAdminApi } from '../../lib/admin-api.mjs';

export default async function handler(request, response) {
  return handleAdminApi(request, response);
}
