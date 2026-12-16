import { send, model, checkAccess, checkOrigin, sendError } from './_lib.js';

// Zeigt dem Browser, ob der Server bereit ist. Verrät keine Schlüssel.
export default function handler(req, res) {
  try { checkOrigin(req); } catch (e) { return sendError(res, e); }
  send(res, 200, { ok: true, configured: !!process.env.GEMINI_API_KEY, needsCode: !!process.env.ACCESS_CODE, authorized: checkAccess(req), model: model() });
}
