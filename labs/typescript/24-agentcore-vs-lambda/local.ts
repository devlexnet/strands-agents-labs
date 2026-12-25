// Run one turn on your machine, with the session in .strands/. The same runTurn the two hosts call.
//
// npx tsx local.ts --session=vienna "Plan 8 to 11 January 2027 in Vienna for two, 12000 NOK."
import { runTurn } from './agent.js'

const sessionArg = process.argv.find((arg) => arg.startsWith('--session='))
const sessionId = sessionArg?.split('=')[1] ?? 'vienna'
const prompt = process.argv.slice(2).filter((arg) => !arg.startsWith('--session=')).join(' ')

const answer = await runTurn(sessionId, prompt || "What's in the trip so far?")
console.log(answer.reply)
console.log(`\n${answer.messages} messages in the session. Tokens: ${JSON.stringify(answer.usage)}`)
