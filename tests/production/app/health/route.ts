import { account } from "../account/ledger.server"

export function GET(request: Request) {
  const headers = {"Cache-Control":"private, no-store"}
  const member = request.headers.get("cookie")?.includes("trial=")
  return Response.json({ instance: process.env.TRIAL_INSTANCE, member: member ? account(request) : null }, {headers})
}
