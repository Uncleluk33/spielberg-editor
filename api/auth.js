import { passcodeMatches, passcodeRequired, PASSCODE_HEADER } from "../lib/auth.js";
import { json } from "../lib/http.js";

export async function GET(request) {
  const required = passcodeRequired();
  const authorized = required ? passcodeMatches(request.headers.get(PASSCODE_HEADER) || "") : true;
  return json(200, { ok: true, required, authorized });
}
