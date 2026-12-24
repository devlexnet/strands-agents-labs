// The agent on Lambda. Invoke it with {"sessionId": "...", "prompt": "..."}.
//
// Everything outside the handler runs once per copy of the function, in the init phase. measure.ts reads how long that took.
import { runTurn } from './agent.js'

export const handler = async (event: { sessionId: string; prompt: string }) => runTurn(event.sessionId, event.prompt)
